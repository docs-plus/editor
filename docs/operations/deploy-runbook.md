# Deploy runbook

Production (tiny.docs.plus) deploys through the **Deploy** GitHub workflow
(`.github/workflows/deploy.yml`). It can be started by hand at any time. Once
the owner turns automatic deploys on, it also starts by itself when CI passes
on a push to `main` (a merged pull request) and deploys that commit.

## Automatic deploys

Automatic deploys are **off** until the repository variable `AUTO_DEPLOY` is
`on`. Turn them on only after the [one-time setup](#one-time-setup) is done,
including the first manual deploy (its last step). Production has had
`AUTO_DEPLOY=on` since 2026-11-17.

```bash
gh variable set AUTO_DEPLOY --body on    # turn on
gh variable set AUTO_DEPLOY --body off   # turn off (deleting the variable also turns it off)
```

When on, the workflow listens for the **CI** workflow to complete on `main`
(`workflow_run`). It deploys only when that CI run succeeded and was started
by a push; CI runs for pull requests, forks included, never deploy. GitHub
runs the copy of `deploy.yml` on `main`, so a pull request cannot change what
it does. Deploys by hand work whatever the variable says.

CI on `main` never cancels a run once it has started, so every started run
finishes and deploys its commit. Runs on `main` queue in commit order, and
GitHub keeps only one waiting run: when several pull requests merge close
together, the run already going finishes, the newest commit waits, and the
commits in between are covered by the newest one's deploy (a newer commit
includes everything before it). Deploys run one at a time, and
`scripts/deploy.sh` never moves backwards. Pull request runs are still
cancelled by a newer push to the same pull request.

While automatic deploys are off, the Deploy runs that CI starts show as
skipped. Turning them on does not deploy what merged in the meantime: deploy
by hand, or wait for the next merge.

## Deploying by hand

```bash
gh workflow run deploy.yml                 # deploy the tip of main
gh workflow run deploy.yml -f ref=<sha>    # deploy a specific commit of main
gh run watch "$(gh run list --workflow deploy.yml -L1 --json databaseId --jq '.[0].databaseId')"
```

Or use GitHub: Actions → Deploy → Run workflow.

## What a deploy does

The workflow:

1. Resolves the commit and refuses it unless it is on `main` and its `ci.yml`
   run on `main` passed. If that run is still going, it waits for it.
2. Connects over SSH with a key that can only run `scripts/deploy.sh`.

On the host, `scripts/deploy.sh`:

1. Refuses anything but a full commit SHA. It also refuses a commit that is
   not on `origin/main`, a live checkout with local changes, or a commit
   older than the one deployed. It only moves forward. It also refuses a
   commit whose `.tool-versions` pins another Bun than the host's
   `bun --version` (exit 11), before building or restarting anything; see
   [Upgrading Bun](#upgrading-bun).
2. Builds Next.js in a second checkout (`../editor-build`) while the site keeps
   serving. If the build fails, nothing is restarted.
3. Fast-forwards the live checkout, runs `bun install --frozen-lockfile`,
   restarts `editor-hocus` from `ecosystem.config.cjs` and waits for port 3848.
4. Swaps the new `.next` in (the old one becomes `.next.prev`), restarts
   `editor-next` and waits for port 3847 to answer. If it doesn't, the old
   build goes back.
5. Registers `editor-purge` with PM2, or updates it, without purging (see
   [Scheduled jobs](#scheduled-jobs)). If that fails, the run fails, but the
   new build stays live.
6. When the operator token file (`secrets/hocus-admin-token`) exists, runs
   `bun scripts/share-admin.ts ping` against Hocus's operator socket and
   prints the result (share takedown runbook §3a). It never fails the
   deploy. A failed ping is expected while `HOCUS_SHARES` is off, because
   Hocus opens no socket then. With shares on, a failure means the socket
   didn't start: look for `admin socket refused` in Hocus's log.

PM2 restarts use `ecosystem.config.cjs --only <app> --update-env`, so the env
in that file applies on every deploy. Keep production env changes in the file
on `main`, never only in the PM2 dump.

Deploys are serialised by the workflow's `deploy-production` concurrency group
and by a lock on the host. Only runs that will deploy join that group; a
skipped run gets a group of its own, so it can never cancel a deploy that is
waiting. A release that needs extra operator steps says so in its CHANGELOG
"Deploy" note. With automatic deploys on, turn them off before merging such a
release, do the steps, deploy by hand, then turn them on again.

## Production feature flags

Features ship dark: each one's flag is off by code default, so CI, the e2e
suites, the nightly production build and `make dev` test them off unless a
test turns one on itself. The one exception is CI's `Bundle fences
(production flags)` job, which builds with production's flags to measure the
editor and library chunk fences on the build production ships (#475).
Production turns them on in two tracked files:

| What | Where | Takes effect |
| --- | --- | --- |
| Build-time flags (`NEXT_PUBLIC_*`, and `LIBRARY_ALLOW_SHARED_ORIGIN`) | `deploy/production.env` | the build of the deploy that runs a `deploy.sh` already containing the copy step |
| Server settings (`HOCUS_SHARES`, `HOCUS_ASSETS`, `HOCUS_COMMENTS`, `HOCUS_SHARE_ORIGINS`) | `editor-hocus` `env` in `ecosystem.config.cjs` | every deploy (PM2 restarts with `--update-env`) |

`scripts/deploy.sh` copies `deploy/production.env` from the build checkout
(at the commit being deployed) to `.env.production.local` there, after the
host's `.env.production` and before `bun run build`. Next.js ranks
`.env.production.local` above `.env.production`, so the host file keeps the
host's own values (`NEXT_PUBLIC_HOCUS_URL`, `NEXT_PUBLIC_SITE_URL`, the GA id,
the privacy contacts) and the tracked flags win for any key both set. Bun
loads neither file itself, because the deploy runs with `NODE_ENV` unset.

`deploy/production.env` is in git and inlined into public JavaScript, so it
holds only public switches. `tests/unit/ci/production-env.test.ts` allows
only the keys it lists, each with a short flag value, and checks that only
`deploy.sh` and CI's bundle fences (`scripts/production-flags.ts`) read the
file. Secrets stay on the host: the operator token in
`secrets/` (share takedown runbook §3a), and anything else in the host's
environment.

**Turning a feature on or off.** Change its line in `deploy/production.env`
(or the Hocus setting in `ecosystem.config.cjs`) in a pull request. The
deploy after it merges builds with the new value. Server and web halves
that belong together (shares, comments) go in the same pull request. If the
flag grows the editor or library chunk, `Bundle fences (production flags)`
fails until the pull request records a ledger line for the measured bytes
(`scripts/check-editor-chunk-size.ts`, `scripts/check-library-chunk-size.ts`).

- To switch one off fast, set it to its off value (`0`, `off`, or for the
  Hocus modes `readonly` to keep what exists and refuse new writes) rather
  than deleting the line, so the file still says what production runs.
- Turning `HOCUS_SHARES` off keeps the `shares` table and the asset files on
  disk; turning it on again brings the same shares back.
- Sharing from My documents (`NEXT_PUBLIC_LIBRARY_SHARING=1`, W10) calls
  the share API from the library's origin. While the library is at
  `/library` on the sandbox, that origin is already in `HOCUS_SHARE_ORIGINS`.
  When `LIBRARY_HOST` is set, add `https://<LIBRARY_HOST>` to both
  `HOCUS_SHARE_ORIGINS` and `HOCUS_ALLOWED_ORIGINS` in the same pull
  request, or shares and joins from the library fail their CORS and socket
  checks.
- The host's `.env.production` should not set the feature flags. If it does,
  the tracked file still wins, so removing them there is only tidying.

**My documents on the sandbox's origin (owner, 2026-12-06).** `NEXT_PUBLIC_LIBRARY=1`
serves My documents at `https://tiny.docs.plus/library`, next to the
sandbox. The owner accepted the shared-origin risk (web library design
W-D8, §5.5), so `deploy/production.env` also sets
`LIBRARY_ALLOW_SHARED_ORIGIN=1`; without it `next build` refuses a library
with no `LIBRARY_HOST`. With the library on, the sandbox's tab and install
icons are grey and its manifest is named "TinyDocy Sandbox" (brand design
§2.3); icons already on iOS Home Screens keep the old ones until removed
and added again. Shares from this origin need nothing more:
`HOCUS_SHARE_ORIGINS` already lists `https://tiny.docs.plus`.

To move it to its own origin later (D11): add DNS, a certificate and a
Traefik route for `my.tiny.docs.plus` to Next.js (3847); set
`LIBRARY_HOST=my.tiny.docs.plus` in `editor-next`'s env (runtime routing)
and in the host's `.env.production` (the build derives
`NEXT_PUBLIC_LIBRARY_ORIGIN`, which the sandbox's links and Copy to My
documents use); remove `LIBRARY_ALLOW_SHARED_ORIGIN` from
`deploy/production.env`; and add `https://my.tiny.docs.plus` to
`HOCUS_SHARE_ORIGINS`. **Plan the move of stored documents first.** A
browser keeps My documents per origin, so what people stored at
`tiny.docs.plus/library` stays there, and once `LIBRARY_HOST` is set the
sandbox's `/library` redirects to the new origin, which leaves no page that
can open the old copies (not even to Export all). Nothing in the code moves
them yet: decide on a migration (for example a release that keeps the old
page reachable with Export all, or a hand-over like Copy to My documents)
before setting `LIBRARY_HOST`.

To turn My documents off again, set `NEXT_PUBLIC_LIBRARY=0` (and drop
`LIBRARY_ALLOW_SHARED_ORIGIN`). `/library` then says it is turned off and
never deletes what browsers store.

**A change to `deploy.sh` itself** applies from the deploy after the one
that pulls it in: the live checkout's old copy runs first. When this
mechanism first landed, the first deploy after the merge restarted Hocus with
the new `ecosystem.config.cjs` env but built Next.js without the flags; a
second deploy of the same commit (`gh workflow run deploy.yml`) built with
them. A later change to `deploy/production.env` alone needs one deploy.

## Scheduled jobs

Production has one, defined in `ecosystem.config.cjs` and run by PM2:

| App | Runs | What it does |
| --- | --- | --- |
| `editor-purge` | daily at 03:17, host-local time (`cron_restart: "17 3 * * *"`) | `bun scripts/purge-retention.ts`: deletes documents idle for `RETENTION_DAYS` (30) and tombstones older than `TOMBSTONE_RETENTION_DAYS` (90), as `PURGE_MODE` allows. |

- It is a job, not a server: it exits when done (`autorestart: false`), so
  `pm2 ls` shows it as `stopped` between runs. PM2 starts it again at the
  cron time.
- **Only the cron purges.** Every deploy runs `pm2 startOrRestart
  ecosystem.config.cjs --only editor-purge --update-env` to add the app or
  update its env. PM2 cannot do that without starting a run, so `deploy.sh`
  first writes a marker, `.purge-skip-next` (the time, next to `db.sqlite`).
  The run finds it, deletes it, logs `retention_purge_registered` and exits
  without reading or backing up anything. A marker older than 10 minutes is
  ignored.
- A deploy during a cron run (03:17) stops that run. The purge's batch rolls
  back and a half-written backup is never kept, so the next night's run
  simply does the work.
- Other starts do run it: `bunx pm2@6.0.14 restart editor-purge` (a run by
  hand) and `pm2 resurrect` after a host reboot.
- It shares `storageEnv` (`DB_PATH` and any retention variables) with
  `editor-next` and `editor-hocus`, so it purges the database they use with
  the same windows. Put new retention settings in `storageEnv`, and
  `SHARE_EXPIRY_DAYS` too: Hocus and the asset sweep must agree on when a
  share has expired.
- Its output is in `bunx pm2@6.0.14 logs editor-purge`.
- After it is first started, run `bunx pm2@6.0.14 save`, so it survives a
  host reboot with the other apps.

### `PURGE_MODE`

A purge deletes documents for good. `PURGE_MODE` in the `editor-purge` env
says what a run may do:

| Value | What a run does | Log event |
| --- | --- | --- |
| `off` | nothing | `retention_purge_skipped` |
| `dry-run` (the file's value, and the default) | lists what an `on` run would delete; changes nothing | `retention_purge_dry_run` |
| `on` | backs the database up, then deletes, then ends expired shares, then sweeps share images | `retention_purge_backup_written`, then `retention_purge_completed` (`_retry` after a busy first try), then `share_expiry_completed`, then `share_asset_sweep_completed` |
| `on`, a step failing | a failed backup stops the run before anything is deleted or ended; any later step that fails is logged, the steps after it still run, and the run exits 1 | `retention_purge_backup_failed`, `retention_purge_failed`, `share_expiry_failed`, `share_asset_sweep_failed` |

**Kept documents.** `PURGE_KEEP_DOCUMENTS` in the `editor-purge` env lists
exact document names (comma-separated, at most 64) the purge never deletes
or tombstones, idle or closed. Production lists the showcase's eight ids
(`docs/operations/showcase-seed.md`, "Retention"). Each run logs the kept
documents it skipped as `keptCount` and `keptNames` (in the dry run and in
`retention_purge_completed`); entries that aren't valid document names, or
past the 64th, are left out and logged as `retention_purge_keep_ignored`.
Only exact names count, so no visitor can pick a name that escapes
retention. A change reaches the app on the next deploy (`startOrRestart
--update-env`).

`share_expiry_completed` lists the shares ended (`endedIds`) and the ones
skipped because the write lock stayed taken (`busyIds`, ended by the next
run or connection). The sweep's `skippedDeletes` counts the same for images.

- **Dry run.** `wouldDeleteNames` (`wouldDeleteCount`) is exactly what an
  `on` run would delete now: at most 100 documents, the longest idle first.
  `staleTotal` is the whole backlog; an `on` run works through it 100 per
  run. `expiredTombstoneCount` is the tombstones it would drop.
  `shareExpiry.expiredShareIds` is the shares an `on` run would end.
- **Backup.** Before deleting anything, an `on` run copies the database with
  `VACUUM INTO` into `backups/` next to `DB_PATH`
  (`/opt/projects/editor.docs.plus/backups/`, git-ignored, mode 700). The
  copy is written as `*.partial` and renamed when complete. If the backup
  fails, the run logs `retention_purge_backup_failed`, exits 1 and deletes
  nothing.
  - Each run writes `db-<UTC time>.sqlite`, deleted after **14 days** by
    age, not by count, so extra runs cannot push out the copies from before
    a purge.
  - `db-first.sqlite` is the backup the first real purge wrote (2026-11-22,
    before shared documents existed). It is **kept forever**, so it keeps
    every sandbox document the purge later deleted, including content taken
    down or deleted by its author. When a takedown must be complete, or
    once the snapshot is no longer needed, delete it by hand. Runs never
    write it again (#460): a deleted `db-first.sqlite` stays deleted, so no
    permanent copy ever holds shared documents. The privacy page says so.
  - Check there is room for about 17 copies of `db.sqlite` next to the
    live database: the first, up to 15 daily (a 14-day-old copy survives
    when the run 14 days earlier started later in the day), and the one
    being written. With the 8 MiB document cap (#534), 2,000 documents and
    2,000 shares can make the database about 32 GiB, so a purge's peak is
    the live database and up to 16 dated copies, about 17 × 32 GiB ≈
    544 GiB, plus `db-first.sqlite` (small: written before shares
    existed).
- **Restore** a document from a backup by copying its `documents` row back
  and deleting its `document_tombstones` row, with Hocus stopped. Restoring
  the whole file loses every edit made since the backup.
- **Turning it on.** The file shipped with `dry-run`. Production switched
  to `on` on 2026-11-22 (#138), after four daily dry runs that each listed
  the same 2 idle documents. To review runs, on the host:
  ```bash
  bunx pm2@6.0.14 logs editor-purge --lines 50 --nostream | grep retention_purge
  ```
  Over a plain `ssh host '…'` command, use `~/.bun/bin/bunx`, because a
  non-login shell doesn't have `~/.bun/bin` on `PATH`.
  When the listed documents are ones that should go, change `PURGE_MODE` to
  `on` in `ecosystem.config.cjs` in a pull request. The deploy after it merges
  updates the app (without purging); the next 03:17 run writes its backup
  and does the first real purge. (Production's first run, on 2026-11-22,
  wrote `db-first.sqlite`; runs no longer write a permanent copy.) To stop
  purging, set `off` (or back to `dry-run`) the same way. For an immediate stop on
  the host, `bunx pm2@6.0.14 stop editor-purge`, which also stops its cron
  (the next deploy registers it again).

## CI checks and the merge queue

CI (`.github/workflows/ci.yml`) reports three checks that the `main` ruleset
(**Protect main**) requires. Their names are what the ruleset matches, so they
must not change:

| Check | Job | What it covers |
| --- | --- | --- |
| `Lint, typecheck, unit tests, build` | `checks` | audit, Biome, ESLint, typecheck, unit tests, production build on the code defaults, its editor and library chunk fences |
| `Playwright (Chromium)` | `e2e-gate` | passes only when the four `Playwright shard N/4` jobs, `Playwright perf (typing budget)` and `Playwright perf (features)` passed, or when the pull request changes only `docs/**` or Markdown files (outside `desktop/**`) and they were skipped |
| `Bundle fences (production flags)` | `fences` | a production build with `deploy/production.env` applied as `deploy.sh` applies it, then the editor and library chunk fences and the desktop-only code check on that build (#475); runs on every event, drafts and docs-only changes included; required since 2026-12-08 (owner decision), so flag-on growth can't merge unrecorded |

The desktop shell workflow (`.github/workflows/desktop-shell.yml`) adds a
fourth check for the ruleset:

| Check | Job | What it covers |
| --- | --- | --- |
| `Desktop shell (gate)` | `gate` | passes only when `Renderer export (Linux)` and the three `Package, install and test` legs passed, or when a pull request is a draft or changes none of the shell's paths and they were skipped; in the merge queue it always builds |

The shard, perf and `Changed files` jobs are not required on their own:
`Playwright (Chromium)` always runs and fails if any of them failed, was
cancelled or was skipped when it should have run. A failing test is annotated
at its file and line on the run, and the merged HTML report is uploaded as the
`playwright-report` artifact.

### Turning the merge queue on (owner, once)

Without the queue, a pull request is only known to pass against the `main` it
last ran on. The merge queue runs CI (`merge_group` event) on `main` plus the
pull requests ahead of it, and merges only what passed. CI already runs on
`merge_group`; turning the queue on is a repository setting for an admin:

1. Settings → Rules → Rulesets → **Protect main** → Add rule →
   **Require merge queue**:
   - Merge method: **Merge commit** (what `main` uses today).
   - Build concurrency: **1** (each entry runs about 18 jobs: 12 of CI and
     6 of the desktop shell, and GitHub's free plan runs 20 jobs at a time
     across the organisation, so two entries would leave nothing for pull
     requests). The group fills in the wait below, so one entry still merges
     several pull requests.
   - Merge limits: minimum **1**, maximum **5**; wait **1 minute** to fill
     a group, so pull requests queued together usually land as one push to
     `main`, one CI run and one deploy, without holding a lone one back.
   - Only merge non-failing pull requests: on (**All green**).
   - Status check timeout: **60 minutes**.
2. In the same ruleset, keep **Require status checks to pass** with exactly
   `Lint, typecheck, unit tests, build`, `Playwright (Chromium)`,
   `Bundle fences (production flags)` and `Desktop shell (gate)` (source:
   GitHub Actions). Do not add the shard,
   perf, `Changed files`, renderer or package jobs.
3. Save, then merge pull requests with **Merge when ready** (or
   `gh pr merge <n> --auto --merge`) instead of the merge button.

Draft pull requests run the checks and fences jobs only: `Playwright (Chromium)` passes
on a draft with a notice, and marking it ready for review starts the full
run. Agent sessions open their pull requests as drafts and mark them ready
when they are; a draft cannot enter the merge queue. The merge queue and
`main` always run every suite, and the gate fails if one was skipped there.

### Requiring the desktop shell (owner, once)

`Desktop shell (gate)` runs on every pull request and in the merge queue, so
it can be required. In **Protect main** → **Require status checks to pass**
→ Add checks, add `Desktop shell (gate)` (source: GitHub Actions), or with the
API:

```bash
gh api repos/docs-plus/editor/rulesets/26847251 \
  | jq '{name, target, enforcement, conditions, bypass_actors,
         rules: [.rules[] | if .type == "required_status_checks"
           then .parameters.required_status_checks += [{context:
             "Desktop shell (gate)", integration_id: 15368}]
           else . end]}' \
  | gh api -X PUT repos/docs-plus/editor/rulesets/26847251 --input -
```

Or with the API (the PUT replaces the ruleset, so this adds the rule to the
current one):

```bash
gh api repos/docs-plus/editor/rulesets/26847251 \
  | jq '{name, target, enforcement, conditions, bypass_actors,
         rules: (.rules + [{type: "merge_queue", parameters: {
           merge_method: "MERGE", grouping_strategy: "ALLGREEN",
           max_entries_to_build: 1, min_entries_to_merge: 1,
           max_entries_to_merge: 5, min_entries_to_merge_wait_minutes: 1,
           check_response_timeout_minutes: 60}}])}' \
  | gh api -X PUT repos/docs-plus/editor/rulesets/26847251 --input -
```

Notes:

- A merge queue run never deploys: its event is `merge_group` on a
  `gh-readonly-queue/main/...` branch. The push that lands the group on `main`
  runs CI again, and that run deploys.
- Any workflow later added to the required checks needs a `merge_group:`
  trigger too, or the queue waits for it until the timeout.
- To turn the queue off, delete the rule from the ruleset; the checks stay
  required.

## One-time setup

Do these in order. Automatic deploys stay off (`AUTO_DEPLOY` unset) until the
last step.

0. **Check the host.** Run these on the host from a plain SSH command, not an
   interactive login, because the forced command doesn't get a login shell:
   ```bash
   ssh <user>@<host> 'command -v bun git flock curl; git -C /opt/projects/editor.docs.plus remote -v'
   ssh <user>@<host> 'git -C /opt/projects/editor.docs.plus fetch --dry-run origin main && echo fetch-ok'
   ```
   - `bun` must resolve (the script adds `~/.bun/bin` to PATH).
   - The fetch must work without your SSH agent. A public HTTPS `origin` does.
   - Every deploy restarts both apps with `--update-env` from
     `ecosystem.config.cjs`, so compare what the running apps have with the
     file and move anything missing into the file on `main` first:
     ```bash
     bunx pm2@6.0.14 env 4   # editor-hocus
     bunx pm2@6.0.14 env 2   # editor-next
     ```

1. **Deploy key**, on your own machine. It needs no passphrase and is used for
   nothing else:
   ```bash
   ssh-keygen -t ed25519 -N "" -C tinydocy-deploy -f ~/.ssh/tinydocy_deploy
   ```
2. **Authorise it on the host**, for the user that owns
   `/opt/projects/editor.docs.plus` and runs PM2. The `restrict,command=…`
   prefix limits the key to the deploy script:
   ```bash
   echo "restrict,command=\"/opt/projects/editor.docs.plus/scripts/deploy.sh\" $(cat ~/.ssh/tinydocy_deploy.pub)" \
     | ssh <user>@<host> 'cat >> ~/.ssh/authorized_keys'
   ```
   The host also needs `flock` and `curl` (both standard on Ubuntu).
3. **The host key** for strict host checking. Check its fingerprint against
   the server's own (`ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub` on the
   host):
   ```bash
   ssh-keyscan -t ed25519 <host> > /tmp/tinydocy_known_hosts
   ssh-keygen -lf /tmp/tinydocy_known_hosts
   ```
4. **GitHub environment and secrets** (repository admin):
   ```bash
   gh api -X PUT repos/docs-plus/editor/environments/production
   gh secret set DEPLOY_HOST --env production --body "<host>"
   gh secret set DEPLOY_USER --env production --body "<user>"
   gh secret set DEPLOY_SSH_KEY --env production < ~/.ssh/tinydocy_deploy
   gh secret set DEPLOY_KNOWN_HOSTS --env production < /tmp/tinydocy_known_hosts
   # only if SSH is not on port 22:
   gh secret set DEPLOY_PORT --env production --body "<port>"
   ```
   Then allow only `main` to deploy to it, so a workflow edited on another
   branch can never read these secrets:
   ```bash
   gh api -X PUT repos/docs-plus/editor/environments/production \
     -F 'deployment_branch_policy[protected_branches]=false' \
     -F 'deployment_branch_policy[custom_branch_policies]=true'
   gh api -X POST repos/docs-plus/editor/environments/production/deployment-branch-policies \
     -f name=main -f type=branch
   ```
   (Or in Settings → Environments → production → Deployment branches and tags.)
   Adding required reviewers there makes every deploy wait for approval in
   GitHub.
5. **Bring the script onto the host once.** The forced command runs
   `scripts/deploy.sh` from the live checkout, which only has it after it
   is pulled. Pull once by hand, with no install or restart. Hocus keeps
   running from memory, and Next.js keeps serving `.next`:
   ```bash
   ssh <user>@<host> 'cd /opt/projects/editor.docs.plus && git pull --ff-only'
   ```
   Changes to `deploy.sh` always take effect on the deploy after the one that
   pulls them in.
6. **First manual deploy.** `gh workflow run deploy.yml`, then watch it. If
   the host is already at the tip of `main`, the script finds nothing to
   fast-forward, then rebuilds and restarts both apps. It also registers
   `editor-purge` (no run; its first is the next 03:17, as a dry run): save
   the PM2 list so the job survives a reboot:
   ```bash
   ssh <user>@<host> 'cd /opt/projects/editor.docs.plus && bunx pm2@6.0.14 save'
   ```
   (That is a normal login, not the deploy key, which can only run the
   script.)
7. **Turn automatic deploys on**, only once step 6 succeeded:
   ```bash
   gh variable set AUTO_DEPLOY --body on
   ```

## Upgrading Bun

`.tool-versions` pins the Bun that CI tests with and the host runs. A deploy
refuses a commit that pins another Bun than the host's (exit 11, nothing
built or restarted), so a pull request that changes `.tool-versions` needs
the host upgraded between its merge and its deploy:

1. With automatic deploys on, turn them off, then merge the pull request.
2. Install exactly the pinned version on the host. `bun upgrade` installs the
   latest release, which may be newer than the pin, so use the installer with
   the version tag:
   ```bash
   ssh <user>@<host> 'curl -fsSL https://bun.com/install | bash -s "bun-v1.4.5"'
   ssh <user>@<host> '~/.bun/bin/bun --version'   # prints 1.4.5
   ```
   The running apps keep their old Bun until they restart.
3. Deploy by hand (`gh workflow run deploy.yml`) and watch it. It restarts
   both apps on the new Bun, and `editor-purge` uses it from its next run.
4. Turn automatic deploys on again.

If a deploy fails with exit 11, nothing changed on the host: install the Bun
the message names, then deploy again.

## Rollback

- **Next.js only:** on the host, swap the builds and restart:
  ```bash
  cd /opt/projects/editor.docs.plus
  mv .next .next.bad && mv .next.prev .next && bunx pm2@6.0.14 restart editor-next
  ```
- **Hocus older than the bundle (compatibility, not a procedure):**
  `scripts/deploy.sh` always deploys Hocus and Next.js together from
  `main`, and there is no supported way to roll back Hocus alone. If a
  Hocus older than the bundle does end up serving (for example one
  restarted by hand from an older checkout), editors keep working when
  that Hocus refuses overlapping clocks (`update_overlap`, #414 and later)
  and serves at least the client schema floor
  (`docs/operations/schema-rollout-runbook.md`); older ones are not
  supported. A Hocus from before #434 never echoes sync checks (#443).
  Each editor connection then waits out four unanswered checks (about 2.5
  minutes, re-syncing after each of the first three) and then works as
  before #434 for the rest of that connection: it acknowledges by the
  provider's count and doesn't pause. The cost: until Hocus is rolled
  forward, deletes over a reconnecting person's offline clocks apply as
  they arrive, so #428's planted-delete attack is open again; and
  deletes over the text a reconnect re-sends show up to 2.5 minutes late.
  See "Sync checks" in `docs/operations/abuse-guardrails-runbook.md`.
- **Code:** revert the change on `main` with a pull request, then run the
  workflow again. The script never moves the checkout backwards.
- **Schema:** never roll back below the client schema floor; see
  `docs/operations/schema-rollout-runbook.md`.

## Revoking

Turn automatic deploys off (`gh variable set AUTO_DEPLOY --body off`), then
delete the key's line from the host's `~/.ssh/authorized_keys` and the
`DEPLOY_SSH_KEY` secret. The workflow then fails at the SSH step.
