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
| Disk checks below `SHARE_DISK_WARN_FREE_PERCENT` (10%) free | `SHARE_ALERT_DISK_LOW` | 1 |
| Image bytes linked to shares | `SHARE_ALERT_ASSET_BYTES` | 1 GiB |
| Image uploads refused for quota | `SHARE_ALERT_QUOTA_REFUSALS` | 50 |
| Uploads of a blocked image (451) | `SHARE_ALERT_BLOCKED_HITS` | 1 |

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
can write under any name. Removing one thread without ending the share
(`delete-comment`) is not built yet; until it is, end the share (§4) if
the thread must go.

`inspect` prints the share's status, dates and size, its reports, the
document's text one block per line, and its image sources (inline images
show only their type and size). Text written by strangers is printed with
control characters and bidirectional overrides replaced, so it can't
drive the terminal. Add `--json` for machine output.

Then decide:

- **Nothing wrong:** `bun scripts/share-admin.ts dismiss <report-id>`.
- **Remove it:** go to §4.
- **Unsure or legal hold needed:** export the evidence first (§5), then
  decide.

## 4. Take a share down

```bash
bun scripts/share-admin.ts end <share-id> --reason removed --preserve
```

- `--preserve` first writes the evidence (§5) to
  `<dirname DB_PATH>/quarantine/<share-id>/` (folder 0700, files 0600,
  outside any serving path). If that write fails, nothing is ended.
  Without `--preserve` no copy is kept (an older copy is deleted) and the
  takedown can't be undone.
  Whether to preserve is a legal question; preserve by default until the
  owner's legal advice says otherwise.
- The share ends as `removed`: its stored document is deleted, its name is
  tombstoned, and its open reports are marked `actioned`.
- **Its images** (S-A2): with `--preserve` they are copied into the
  quarantine folder's `assets/` first. Then every image file no other share
  links is deleted from `<dirname DB_PATH>/assets/`. An image another share
  also has (byte for byte) stays for that share; block it (§4a) if it must
  go everywhere.
- The running Hocus process notices within `SHARE_ENDED_POLL_SECONDS` (10)
  and closes every live connection. Readers then see "This document was
  removed by the server operator." The share's links never sync again.
- Log line: `share_removed_by_operator` (share id only).

A share that already ended (its owner stopped it, or it expired) is
reported as such and its open reports are marked `actioned`; there is
nothing left to remove.

## 4a. Images: review and block

```bash
bun scripts/share-admin.ts assets <share-id>               # hash, type, size, dimensions, upload time
bun scripts/share-admin.ts assets <share-id> --out DIR     # also write the files for review
bun scripts/share-admin.ts block-asset <hex> --reason "report 12"
```

- `assets` prints each image's full SHA-256. Full hashes of reported images
  are evidence: they appear only in this tool's output, never in logs
  (logs keep the first 8 characters).
- **Whether and how the operator may look at reported images is a legal
  question (image store Q3).** `--out` writes the files (folder 0700,
  files 0600) only when asked; follow the legal advice before opening them.
- `block-asset` first commits the hash to the blocklist. From that moment
  no share serves it (`410`) and no upload can put it back, even one still
  streaming (`451` when it tries to link). Then it copies the file to
  `<dirname DB_PATH>/quarantine/blocked/<hex>.<ext>` (folder 0700, file
  0600) as evidence and deletes it from the serving path. **If the copy
  fails** (full disk, permissions), the command says so and exits 1: the
  file stays on disk but is never served; fix the folder and run the same
  `block-asset` again to finish. **If `block-asset` failed to copy, re-run
  it before `end`.** (`end` never deletes a blocked file, so the evidence
  waits for the re-run either way.) A crash at any point leaves the hash
  blocked. A re-run that finds neither the file nor a copy in
  `quarantine/blocked/` warns and exits 1: nothing of the image is kept.
  Every share that had the image keeps its link, so its readers get `410`
  and see "This image was removed by the server operator."; new uploads of
  the same bytes get `451` and count in the `blocked_hash_hits` alert.
  Quarantine and export copies are kept (evidence). **How long to keep
  `quarantine/blocked/` is the owner's decision from the legal advice
  (image store Q3);** delete copies by hand when that period ends. The
  asset sweep only walks `assets/`, never `quarantine/`. The reason is one
  line (no newlines or tabs) of at most 200 characters: a report number,
  not the content. Log line: `share_asset_blocked_by_operator` with the
  hash prefix, the number of shares and `evidence_copy_failed`.
- **The blocklist matches exact bytes only.** Any re-encode of the image
  gets past it; perceptual matching (PhotoDNA, Safer) needs vetted access
  and is part of the Gate 4 legal advice.
- A blocked image no longer counts toward `MAX_ASSET_STORE_BYTES`: its
  bytes are gone. While a share links it, its row stays and that share's
  readers keep getting `410`. Once no live share links it (its shares
  ended), the asset sweep may drop the row; `restore` then rebuilds it from
  a verified copy (the share's quarantine copy or
  `quarantine/blocked/`), without the file, so a restored share still
  shows the image as removed (`410`).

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
| `assets.json`, `assets/` | Its images: the list (hash, type, size, dimensions, upload time, blocked) and a copy of each file still on disk |

Folders are 0700 and files 0600. Move exports off the server only as the
legal advice says; delete them when the retention period ends.

## 6. Undo a takedown made by mistake

```bash
bun scripts/share-admin.ts restore <share-id>
```

Works only for the latest takedown of a share, made with `end --reason
removed --preserve`, from its `quarantine/<share-id>/` copy, and only once:
the copy's `share.json` records that takedown's `ended_at`, which must match
the share (it is written before the share ends), and after a restore the
copy moves out of quarantine to `exports/<share-id>-restored-<time>/` as a
record. A takedown without
`--preserve` deletes any older copy, so a share removed for good can't come
back from an earlier one.

It puts the document back (a share that never stored a document comes back
empty: `--preserve` then writes no `document.ystate`) and its images. The
manifest is not trusted: each copy must hash to its name and be a PNG,
JPEG, WebP or GIF, and its type and size come from the bytes. A blocked
image is linked again without its file, so readers still see it as removed
(`410`). It lifts the tombstone
and reopens the share with its old tokens; its 30-day expiry restarts.
`removed` is final for readers who saw it, and their page no longer holds
the link's secret, so **readers must open the original link again** (the
owner can resend it). Shares ended any other way (stopped by the owner,
reset, expired) never come back. Log line: `share_restored_by_operator`.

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
criterion): create a share with images, report it from `/s/` with "An
image in this document", see the alert, run `inspect` and `assets`, block
one image (a reader sees it removed; uploading it again gets 451), take
the share down with `--preserve`, watch a reader's page show "removed",
restore it (the blocked image stays removed), and take it down again.
