# Share Takedown Runbook

How the operator handles abuse reports on live shares (`/s/<id>` links)
and takes a share down. Plan §6 "Abuse reporting", "Operator tool" and
"Alerts" (P4.2e). Sharing is off in production (`HOCUS_SHARES=off`), so
none of this applies until the owner turns it on at Gate 4.

The legal side (what the operator must do about reported content, how
fast, how long evidence is kept, and whether reported images may be
viewed) comes from the owner's legal advice before Gate 4. This runbook
provides the mechanisms; the **response target** and **evidence
retention** below are placeholders for the owner to fill.

| Item | Value |
|---|---|
| Response target for a report | _owner to set before Gate 4_ (suggested: within 24 hours) |
| Evidence retention (`quarantine/`) | _owner to set from legal advice_ |
| Who may run `share-admin` | _owner to name_ (anyone with SSH to the server) |

## 1. How reports arrive

- A reader clicks **Report** on `/s/<id>` (the handoff page or the share's
  header bar), picks a reason and, optionally, an email address for a
  reply. The page posts `{reason, contact?, thread_id?}` to
  `POST /api/shares/<id>/report` on the Hocus server. It never sends the
  link's secret.
- Reasons: `illegal` (Illegal content), `spam` (Spam or scam), `image` (An
  image in this document), `other` (Something else). `thread_id` is set
  when a comment is reported (P4.11).
- **What is stored:** the share id, the reason, the thread id and the
  contact. No IP address, no token, no free text. The contact is cleared
  after `SHARE_REPORT_CONTACT_DAYS` (90) by the hourly sweep.
- **Limits:** `SHARE_REPORT_RATE_LIMIT` (5) per address per hour (an IPv6
  /48 shares 8×), `SHARE_REPORT_GLOBAL_LIMIT` (100) per hour across the
  server, and at most `SHARE_REPORTS_PER_SHARE` (20) open reports stored
  per share (more are counted in alerts but not stored).
- Every well-formed report gets the same `202`, whether the share exists,
  has ended or is over its cap, so the endpoint tells a prober nothing.
- If the share server can't be reached (sharing off, an outage), the form
  offers an email to `PRIVACY_CONTACT` instead. Treat those emails the
  same way: copy the share id from the subject and run the steps below.

## 2. Alerts

Every hour the Hocus process compares that hour's counts with thresholds
from env and, if any count reached its threshold, sends one alert with
every count (counts only: no share ids, addresses or contacts).

| Count | Env | Default |
|---|---|---|
| Shares created | `SHARE_ALERT_SHARES_CREATED` | 100 |
| Failed share tokens | `SHARE_ALERT_FAILED_TOKENS` | 300 |
| Throttle bans (all sockets) | `SHARE_ALERT_BANS` | 10 |
| Reports on live shares | `SHARE_ALERT_REPORTS` | 1 |

`0` turns an alert off. Each alert is one log line
`{"type":"alert","over":[…],"counts":{…}}` in the Hocus log, and is also
POSTed as JSON to `SHARE_ALERT_WEBHOOK_URL` when set (https, or
`http://localhost`/`127.0.0.1` for a relay on the box). The body has a
`text` field that chat webhooks show as is; point it at a mail relay's
HTTP endpoint to get email. A failed POST logs
`share_alert_webhook_failed` and is not retried (the log line is the
record).

Check that alerts work after enabling sharing: set
`SHARE_ALERT_REPORTS=1`, send a report to a test share, and wait for the
next hourly alert.

## 3. Triage a report

All commands run on the server, as the user Hocus runs as, against the
production `DB_PATH`:

```bash
cd /opt/projects/editor.docs.plus
export DB_PATH=/path/to/db.sqlite   # the same file Hocus uses

bun scripts/share-admin.ts list-reports            # open reports, newest first
bun scripts/share-admin.ts list-reports --all      # include dismissed and actioned
bun scripts/share-admin.ts inspect <share-id>      # status, reports, text, image list
bun scripts/share-admin.ts comments <share-id>     # threads: authors, times, first 80 characters
```

A report with a `thread=` id is about one comment thread: `comments`
lists every thread of the share's last stored state (Hocus stores a few
seconds after an edit) with its author name and id, time, open or
resolved, and each message's first 80 characters, made terminal-safe the
same way. Names and author ids are not verified: anyone with the edit link
can write under any name. To remove one thread and keep the share, use
`delete-comment` (§3a) instead of ending the share.

`inspect` prints the share's status, dates and size, its reports, the
document's text one block per line, and its image sources (inline images
show only their type and size). Text written by strangers is printed with
control characters and bidirectional overrides replaced, so it can't
drive the terminal. Add `--json` for machine output.

Then decide:

- **Nothing wrong:** `bun scripts/share-admin.ts dismiss <report-id>`.
- **Remove one comment thread:** go to §3a.
- **Remove the whole share:** go to §4.
- **Unsure or legal hold needed:** export the evidence first (§5), then
  decide.

## 3a. Remove one comment thread

A report with a `thread=` id, or a thread found with `comments`, can be
removed on its own; the share and the rest of its discussion stay.

### One-time setup (owner, before shares launch)

Run as the user that owns `/opt/projects/editor.docs.plus` and runs PM2
(the same user Hocus runs as):

```bash
cd /opt/projects/editor.docs.plus
install -d -m 700 secrets run                       # owner-only; git ignores both
( umask 077; openssl rand -base64 32 > secrets/hocus-admin-token )
ls -ld secrets run && ls -l secrets/hocus-admin-token  # drwx------ and -rw-------
bunx pm2@6.0.14 startOrRestart ecosystem.config.cjs --only editor-hocus --update-env
```

- `ecosystem.config.cjs` turns the socket on only when
  `secrets/hocus-admin-token` exists: it passes Hocus the **path** of the
  token file (`HOCUS_ADMIN_TOKEN_FILE`) and the socket path
  (`HOCUS_ADMIN_SOCKET`, `run/hocus-admin.sock`), never the token, so the
  token is not in PM2's environment and every deploy (which restarts with
  `--update-env`) keeps the socket.
- The token file is the only source of the token (there is no token
  variable). Hocus reads it without following symlinks and checks the open
  file itself.
- Hocus checks before opening the socket. Any problem is logged as
  `[hocus] admin socket refused: …` and Hocus keeps serving without the
  socket (never a crash):
  - the token file must be a regular file (not a symlink or a FIFO) owned
    by its user, with no group or other bits (0600), in a directory nobody
    else can write to;
  - `run/` must be its own, with no group or other write (Hocus creates it
    0700 if it is missing, but never its parents);
  - the path must be absolute and short enough;
  - an existing socket is replaced only if it is stale and its own;
  - nothing else at the path is ever replaced.
- Sharing must be on (`HOCUS_SHARES`); otherwise Hocus logs
  `admin socket off: sharing is off` and opens nothing.
- Only the socket's own directory is checked, not its parents: it decides
  who can replace the socket, and its parent is the app checkout, owned by
  the same user.

### Turn the socket off

Delete the token file, then restart Hocus:

```bash
rm /opt/projects/editor.docs.plus/secrets/hocus-admin-token
bunx pm2@6.0.14 restart ecosystem.config.cjs --only editor-hocus --update-env
```

PM2's `--update-env` keeps variables the file no longer sets, so Hocus
may still get `HOCUS_ADMIN_TOKEN_FILE`; a missing token file means off, and
Hocus logs `admin socket off: no token file at …`, not a refusal. To clear
PM2's stored variables as well:
`bunx pm2@6.0.14 delete editor-hocus`, then
`bunx pm2@6.0.14 start ecosystem.config.cjs --only editor-hocus`.

### After every deploy, and before using it

```bash
export HOCUS_ADMIN_SOCKET=/opt/projects/editor.docs.plus/run/hocus-admin.sock
export HOCUS_ADMIN_TOKEN_FILE=/opt/projects/editor.docs.plus/secrets/hocus-admin-token
bun scripts/share-admin.ts ping      # "Hocus answered on …", exit 0
```

Every deploy runs the same `ping` when the token file exists (its result
shows in the deploy log and never fails the deploy). If `ping` fails,
read Hocus's log for the `admin socket refused` line.

### Remove a thread

```bash
bun scripts/share-admin.ts export <share-id>               # evidence first, if it may be needed (§5)
bun scripts/share-admin.ts delete-comment <share-id> <thread-id>
```

- **What it deletes:** the thread's head, anchors, status and every message,
  through the running Hocus, as a server write on the share's document.
  Every open client receives the deletion at once, and Hocus stores the
  document right away, so the stored state no longer has it. A share
  nobody has open is loaded, changed, stored and unloaded.
- **Why the socket, not the database:** writing the database directly
  would be overwritten by Hocus's next store. The **operator socket** is a
  Unix socket, created owner-only (0600) in an owner-only directory, so
  only the user Hocus runs as can reach it. It has no TCP port and no
  Traefik route. Each request needs the token.
- **Before sending the token,** the CLI checks that the socket is owned
  by the user running it, in a directory nobody else can write to, so
  nobody else can stand in for Hocus and collect it.
- **Exit codes:**
  - 0: deleted (it prints how many keys).
  - 1: Hocus refused (`401` wrong token, `404 missing-thread`,
    `missing-share` or `share-ended`), or the socket isn't reachable or
    safe.
  - 2: bad or extra arguments, or the variables are unset.
- **Logging:** Hocus logs every request on the socket as
  `hocus_admin_request` (method, path, status, `share_id`, `thread_id`,
  result; never the token).
- **Then mark the report:** `bun scripts/share-admin.ts dismiss <report-id>`
  (the report was handled without ending the share).

## 4. Take a share down

```bash
bun scripts/share-admin.ts end <share-id> --reason removed --preserve
```

- `--preserve` first writes the evidence (§5) to
  `<dirname DB_PATH>/quarantine/<share-id>/` (folder 0700, files 0600,
  outside any serving path). If that write fails, nothing is ended.
  Without `--preserve` no copy is kept and the takedown can't be undone.
  Whether to preserve is a legal question; preserve by default until the
  owner's legal advice says otherwise.
- The share ends as `removed`: its stored document is deleted, its name is
  tombstoned, and its open reports are marked `actioned`.
- The running Hocus process notices within `SHARE_ENDED_POLL_SECONDS` (10)
  and closes every live connection. Readers then see "This document was
  removed by the server operator." The share's links never sync again.
- Log line: `share_removed_by_operator` (share id only).

A share that already ended (its owner stopped it, or it expired) is
reported as such and its open reports are marked `actioned`; there is
nothing left to remove.

## 5. Export evidence

```bash
bun scripts/share-admin.ts export <share-id>            # to <dirname DB_PATH>/exports/<id>-<time>/
bun scripts/share-admin.ts export <share-id> --out DIR  # somewhere else
```

The folder holds:

| File | What |
|---|---|
| `document.ystate` | The stored Yjs state, byte for byte (the evidence) |
| `document.txt` | Its text, one block per line, then its image sources |
| `share.json` | The share row: status, dates, size, schema; never token hashes or the creator's IP hash |
| `reports.json` | Every report on the share, contacts included |

Folders are 0700 and files 0600. Move exports off the server only as the
legal advice says; delete them when the retention period ends.

## 6. Undo a takedown made by mistake

```bash
bun scripts/share-admin.ts restore <share-id>
```

Works only for a share ended with `end --reason removed --preserve`, from
its `quarantine/<share-id>/document.ystate`. It puts the document back,
lifts the tombstone and reopens the share with its old links; its 30-day
expiry restarts. Readers reconnect on their next retry (a reader whose
page already showed "removed" reloads). Shares ended any other way
(stopped by the owner, reset, expired) never come back. Log line:
`share_restored_by_operator`.

## 7. Emergencies

- **Turn sharing read-only everywhere:** `HOCUS_SHARES=readonly` and
  restart Hocus with `--update-env` (existing shares readable, no new
  shares or edits). Reports still work.
- **Turn sharing off:** `HOCUS_SHARES=off` and restart: every share
  refuses as before; nothing is deleted. Reports then fall back to email.
- **Turn comments off:** `HOCUS_COMMENTS=readonly` (reading, resolving,
  re-anchoring and deleting still work; no new threads, replies or edits)
  or `HOCUS_COMMENTS=off` (every comment write except deletes is refused),
  then restart Hocus with `--update-env`. `/api/info.features.comments`
  reports the mode.
- **A flood of reports:** the limits above hold; lower
  `SHARE_REPORT_GLOBAL_LIMIT` if needed. Reports never change a share by
  themselves.

## 8. Rehearsal

Gate 4 needs this runbook followed once on staging (image store S-A2 exit
criterion): create a share, report it from `/s/`, see the alert, inspect,
take it down with `--preserve`, watch a reader's page show "removed",
restore it, and take it down again.
