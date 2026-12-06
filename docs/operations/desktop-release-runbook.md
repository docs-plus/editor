# Desktop Release Runbook

How a TinyDocy desktop build goes from `main` to testers and users: cadence,
the release checklist, staged rollout, halt, rollback, hotfixes, security
releases, key compromise and renewals. The beta program (testers, feedback,
triage) is in [desktop-beta-program.md](desktop-beta-program.md).

Design background: the [test and release strategy](../superpowers/specs/2026-11-16-test-release-strategy.md)
§4–§5 (this runbook is its Q13) and the [desktop plan](../superpowers/specs/2026-11-15-desktop-local-first-design.md)
Phase 3 (P3.1–P3.5).

**Status (2026-12-06, checked against `main` at `dd1bf8f`).** Steps that
need a part that isn't built, or a setting that isn't made, name it:

| Part | PR | State |
|---|---|---|
| Release workflow (`release-desktop.yml`: the tag sets the version, the `desktop-release` environment, provenance and SBOM attestations) | P3.1, #230 | built. The owner's repository settings don't exist yet: the `desktop-release` environment (the owner as required reviewer, `desktop-v*` tags only) and the `desktop-v*` tag ruleset. No `desktop-v*` tag exists; the first manual run (a dry run: unsigned, version `0.0.0-dryrun.<run>`, no attestations) passed on 2026-12-06 at `dd1bf8f` |
| `SHA256SUMS` beside the release files | B3, #234 | built: the `release` job writes it, and `scripts/desktop-web-release.ts` turns it into `lib/desktop-release.json` for the download page |
| Signing and notarization | P3.2, #261, #287 | built in `release-desktop.yml`, waiting on credentials: `sign-mac` (codesign, `notarytool`, `stapler`) and `sign-windows-app` and `sign-installer` (Azure Artifact Signing). With no credentials set a tag run says "unsigned" and passes the files on ([signing runbook](desktop-signing-runbook.md)). Until then builds are unsigned (Gate 2 only), and testers accept the Gatekeeper and SmartScreen steps |
| Update feed (`stable` and `beta`, `stagingPercentage`, halt, the macOS `zip` target, install on quit) | P3.3, #240 | built (electron-updater on a generic feed, `desktop/main/updater/`). An unsigned build only checks and offers **Download update**. The feed host (DNS, TLS, the Linux signing key) is the owner's ([update feed](desktop-update-feed.md), "Owner actions"); until it exists, testers install each build from a direct link |
| Crash reporter (`crashReporter.start({ uploadToServer: false })`) | strategy §4.6, #456 | built: main starts it before `ready` (`desktop/main/crash-reports.ts`); minidumps stay in `app.getPath('crashDumps')` (on Windows `%LOCALAPPDATA%\TinyDocy\Crashpad`), are never uploaded, and each start keeps the newest 10, none older than 30 days. How a tester finds a dump is an owner decision (see [Crash triage](#crash-triage)) |
| Release notes script and the bundled What's New | P3.4 (Q14), #239 | built (`scripts/desktop-release-notes.ts`, `desktop/whats-new/`) |
| `nightly-desktop.yml` (the durability set on 3 OSes) | Q4 | not built. Use `desktop-shell.yml` and `desktop-storage-soak.yml` by `workflow_dispatch` for the hotfix evidence set. |
| Live sharing on by default (Share and Join, through production) | P4.4, #469 | release builds share by default; see [Live sharing](#live-sharing) |

**Exit criterion (plan P3.4):** this runbook has been followed once on a beta.
Still open: no beta has been tagged. Record that run in [Dry runs](#dry-runs)
at the end.

## Roles and names

| Role | Who | Does |
|---|---|---|
| Release manager (O) | **OWNER: fill in name** | Approves the release job, edits the feed, signs off the checklist, halts. |
| QA (prepares) | **OWNER: fill in name, or "owner"** | Opens the `desktop-release` issue, attaches the evidence. |
| Release-check volunteers | **OWNER: fill in tester IDs (one Windows, one Linux)** | The real-machine install and N-1 → N update on machines the owner doesn't have. |
| Backup release manager (K15) | **OWNER: fill in name, or "none"** | Can halt the feed if the owner is away. Needs feed-host access, nothing else. |

Names go here, not tester names: testers are only ever their IDs (T01–T10).

## Versions and tags

| Line | Tag | Released by |
|---|---|---|
| Web | `vX.Y.Z` | `release.yml` (GitHub Release with generated notes) |
| Desktop | `desktop-vX.Y.Z[-beta.N]` | `release-desktop.yml` (P3.1) → the feed host |

| Gate | Desktop version | Channel | Who |
|---|---|---|---|
| Gate 2 | `0.1.0-internal.N`, unsigned, not on the feed | none | owner and up to 2 technical testers |
| Gate 3 | `0.2.0-beta.1` onward | `beta` | the 10 testers |
| Gate 5 | `1.0.0-beta.1` onward | `beta` (the download page says "Beta") | public |
| Stable v1.0 | `1.0.0` | `stable` opens | public |

- **semver:** minor for features, patch for fixes, major only when a release
  drops a supported OS or a library format reader.
- **`format_version`, `DOC_SCHEMA` and `CLIENT_SCHEMA` are not the app
  version.** Every release note states them.
- **Tag hygiene.** `release.yml` triggers on `v*`; `desktop-v…` doesn't start
  with `v`, so a desktop tag never publishes a web release. A unit test pins
  both directions (Q12, with P3.1). A tag ruleset limits `desktop-v*` to the
  owner.
- A desktop GitHub Release, if one is made for notes, uses `--latest=false`
  so the repository page keeps pointing at the web release. Update files are
  never attached to a GitHub Release: the app reads only the feed host.

## Cadence

| Period | Cadence | Content |
|---|---|---|
| Gate 3 → Gate 5 | **Beta weekly**: cut Monday from `main` if the train rule holds, out Tuesday | Everything merged. Testers get the week's focus task with it. |
| After Gate 5 | **Beta weekly, stable every 4 weeks**: promote the beta that spent 7 or more days at 100% with no S0 or S1 | Upgrade Electron at least every second major (K13). A release with an Electron major gets a full extra beta week. |
| Any time | Hotfix and security releases | See [Hotfix](#hotfix) and [Security releases](#security-releases-within-7-days). |

**Train rule** (a weekly beta ships when all hold):

- CI is green on the commit.
- The durability set (T1–T8 and T16–T18; T9–T15 and T19 once they exist)
  passed on the last 2 nights.
- There is no open S0.

The 7-day nightly streak is for gates only (`scripts/nightly-streak.ts`,
strategy §1.6). If the train rule fails, the train waits; the scope doesn't
change.

## The release, step by step

1. **Open the release issue** from the `desktop-release` template (New issue
   › Desktop release checklist). Title: `Desktop <version>`. Every later
   step ticks a box there.
2. **Release-prep PR** to `main` (branch `release/desktop-<version>`):
   - Run `bun scripts/desktop-release-notes.ts --version <version>`. It
     collects the `Desktop:` lines merged since the last `desktop-v*` tag
     into `desktop/whats-new/<version>.md`.
   - Edit that file: at most 6 bullets in user voice, plus the format and
     schema line. Security fixes say "Security" and name no exploit detail
     before 100%.
   - Add `## Desktop <version>` under `## [Unreleased]` in `CHANGELOG.md`,
     pointing at the notes file.
   - Don't bump `version` in `package.json`. **The tag is the source of
     truth:** the release job builds with
     `-c.extraMetadata.version=<version>` from `desktop-v<version>` (#230).
   - Merge it through the queue like any PR.
   - **Blocking while desktop sharing is on (#469):** the desktop privacy
     text describes sharing (`privacy-desktop-draft.md` open item 5,
     published on `/privacy`). Until it does, it says "Nothing from your
     documents" reaches a server, which a build that shares makes false:
     don't tag.
3. **Tag** the merged commit on `main`:
   `git tag -a desktop-v<version> -m "TinyDocy <version>" <sha> && git push origin desktop-v<version>`.
4. **Approve the release job** in the `desktop-release` environment (P3.1).
   Check that it is green: provenance, SBOM, signature and notarization
   verified, and the bundle check found no dev-bridge or test-hook marker.
   Spot-check one file as in [Verifying a release file](#verifying-a-release-file).
5. **Install it yourself** (owner's Mac) from the feed's direct link, and run
   Check for Updates from the previous build (N-1 → N).
6. **Release-check volunteers** do the same on Windows and Linux, and tick
   the real-machine row.
7. **Start the rollout** by editing the feed ([Staged rollout](#staged-rollout)).
8. **Tell the testers:** a one-line note to the beta list with the version
   and the week's focus task.
9. **Close the issue** when the rollout reaches 100%, with a link to the
   notes file.

The checklist in the template is the strategy's §4.4 plus §5.3; keep the two
in step when either changes.

### Verifying a release file

The release job writes `SHA256SUMS` (hex SHA-256, one line per file) beside
the installers (#234) and attests each file's build provenance (#230).
Testers get the sums by email with the download links (strategy §5.8).

```sh
# The file matches the published sum (macOS: shasum -a 256 -c):
sha256sum -c SHA256SUMS --ignore-missing
# The file was built by our release workflow from that tag:
gh attestation verify <file> --repo docs-plus/editor \
  --signer-workflow docs-plus/editor/.github/workflows/release-desktop.yml \
  --source-ref refs/tags/desktop-v<version>
```

## Live sharing

Release builds share by default (P4.4, #469): Share, Join, Copy link and
Manage sharing are on, through the one production pair, the sync server
`wss://ws.tiny.docs.plus` with links that name `tiny.docs.plus`
(`KNOWN_SHARE_ENDPOINTS` in `desktop/main/share-endpoint.ts`). The release
workflow already builds with `NEXT_PUBLIC_HOCUS_URL=wss://ws.tiny.docs.plus`;
a release build whose sync server is any other has sharing off, so links
naming `tiny.docs.plus` never send their tokens elsewhere.

| Build | Sharing | Turn it off / on |
|---|---|---|
| Release (`--flavor release`, the published installers) | **on**, production pair only | `TINYDOCY_SHARING=0` in the app's environment turns it off on one machine |
| Test (`--flavor test`, the `electron` specs) and unbundled dev runs | off | `TINYDOCY_SHARING=1` with a local Hocus and `TINYDOCY_SHARE_LINK_HOST` (tests/TESTING.md, "Share consent") |

**Nothing reaches the server until someone shares.** Opening a Local
document sends no request: `share.info` answers from main without asking
the server. The app asks `/api/info` only when the person presses Share;
joining a link, resetting a link and a live document reach the server as
before. If Share finds sharing off on the server, the reason shows beside
the button ("Sharing is turned off on the server right now. You can still
send a copy."), which stays pressable: each press asks the server again, so
Share works again once the server's `HOCUS_SHARES` is back on, with no
restart.

**The server side, in `ecosystem.config.cjs`:**

- `HOCUS_SHARES` is the kill switch installed apps obey (`readonly` keeps
  existing shares readable, `off` ends them for every app). Use it, not a
  new build, to stop sharing in an incident.
- `HOCUS_ALLOWED_ORIGINS` must include `app://tinydocy`: a live document's
  socket opens from the app's window with that `Origin`. Without it every
  desktop live document is refused at the upgrade. `deploy-config.test.ts`
  checks it.
- The share HTTP endpoints (`HOCUS_SHARE_ORIGINS`) need nothing for the
  desktop: main calls them through `net.fetch`, which sends no `Origin`.
- `HOCUS_ASSETS` is `readonly` in production (owner, 2026-12-03). While it
  is, a document with images can't be shared: the consent window disables
  Share with "The server isn't taking images right now. Remove the images
  to share this document live, or send a copy." Documents without
  images share normally. Turning it `on` is the owner's call.

**Before the first release with sharing on:** the desktop privacy text
needs its shared-documents section (`privacy-desktop-draft.md`, open item
5), and the share takedown runbook (`share-takedown-runbook.md`) is the
on-call procedure for reported shares.

## Staged rollout

electron-updater (in the installed app, #240) reads `stagingPercentage`
(0–100) from each OS's manifest on the feed (`latest.yml`,
`latest-mac.yml`, `latest-linux.yml`, and the `beta*.yml` files);
electron-builder only writes the manifests. It is edited on the feed host,
not rebuilt.

| Channel | Schedule |
|---|---|
| `beta` | 100% after the owner's own install and update check. With 10 testers percentages mean nothing. From `1.0.0-beta.1` (public beta), use the stable schedule. |
| `stable` | Day 0: 10% → day 2: 30% → day 4: 60% → day 7: 100%. Each step needs no new S0 or S1 since the last one and a checked Report-a-Problem inbox. |

Each step is one edit per manifest; note the time in the release issue.

## Halt

Do all three the same day a plausible S0 arrives, or when an update itself
fails for more than one person.

1. **Set `stagingPercentage: 0`** in every affected OS's manifest on the
   feed. Never a small percentage: a manual Check for Updates may bypass
   staging unless the value is exactly 0 (unverified report, to be confirmed
   in P3.3). New downloads stop within 5 minutes (P3.3 exit criterion).
   **A halt stops new downloads only:** an app that already downloaded the
   update still installs it when it quits (install on quit, #240). Ship the
   fix as a higher version; that reaches those installs too.
2. **Post a note** on the download page (from Gate 5) or email the testers
   (before it): "Hold off on updating; your documents are safe."
3. **Open an incident issue** (S0 or S1) linking the release issue.

Rehearse the halt on the beta channel once per gate and tick it in that
gate's release issue.

## Rollback means roll forward

The app never downgrades (`allowDowngrade = false`, set by P3.3 right before
every update check). A bad release is replaced by a higher version:

1. Halt (above).
2. Fix forward through the [hotfix](#hotfix) path, or revert the bad change
   on `main` and ship that as the next patch.
3. Never take a version off the feed in place of a newer one: an installed
   N stays on N until N+1 arrives.

## Hotfix

1. Fix PR to `main` with a regression test that fails on `main` first.
2. If `main` holds unreleased work that isn't ready, cut
   `desktop-release/X.Y` at the bad tag and cherry-pick the fix there. CI
   runs on PRs into that branch.
3. Tag `desktop-vX.Y.(Z+1)` and roll it out on the stable schedule,
   compressed to 0 → 50 → 100% within 24 hours when the fix is small and
   the halt is in effect.

**Hotfix evidence set** (replaces the streak, which counts only `main`):

- CI green on the exact commit.
- One `workflow_dispatch` run of `nightly-desktop.yml` on that commit
  (durability and `electron` on 3 OSes), green. Until Q4 lands:
  `desktop-shell.yml` and `desktop-storage-soak.yml` by `workflow_dispatch`.
- The real-machine install and N-1 → N update from the checklist.
- The waiver recorded in the release issue.
- **No waiver for a release that changes `format_version`:** that needs the
  full streak.

## `format_version` bumps ship in two steps

A newer library is read-only in an older app (T6), so a bad bump can't be
rolled back by shipping older code.

1. **Release N** ships the reader for the new format and the migration, both
   dormant.
2. **Release N+1** turns the writer on, only after N spent 14 days at 100% on
   stable. It runs `VACUUM INTO` before migrating (D-A6); T5 and T6 cover
   that exact pair in the nightly.
3. If N+1 is bad, N+2 fixes forward. The pre-migration copy stays available
   through Restore from a daily snapshot.

A bump never shares a release with an Electron major. The server-side
schema floors (`HOCUS_MIN_CLIENT_SCHEMA`, `CLIENT_SCHEMA` for shares) follow
the [schema rollout runbook](schema-rollout-runbook.md#desktop-builds).

## Security releases within 7 days

The clock starts when an advisory or report arrives (`SECURITY.md`, an
Electron security release, a dependency CVE, or our own finding) and ends at
100% on stable.

1. **Day 0:** triage within 1 working day. Open a private security advisory
   on GitHub (or a private issue note) for our own bugs; link the upstream
   advisory for Electron and dependencies.
2. **Electron fixes need the `minimumReleaseAge` override** (below), because
   a fix release is younger than the 3-day supply-chain hold.
3. **Ship to beta** the same day the hotfix evidence set is green. **Ship to
   stable** on a compressed schedule: 25% → 100% within 48 hours.
4. **Disclose** after 100%, in the CHANGELOG and the release notes
   ("Security: …", naming the advisory).

### The `minimumReleaseAge` override

Every `bunfig.toml` (the root, `desktop/build/`, `desktop/smoke/`,
`desktop/storage-harness/`) holds `minimumReleaseAge = 259200` (3 days), so
`bun add` and `bun update` never resolve a version younger than that. An
Electron security release is too young by definition. The override is a
per-package exception, never a lower age:

1. In the fix PR, add the exception to the `[install]` section of each
   `bunfig.toml` whose `package.json` pins `electron` (the root,
   `desktop/smoke/`, `desktop/storage-harness/`), with a comment naming the
   advisory and the expiry date (3 days after the fix version was
   published):

   ```toml
   [install]
   minimumReleaseAge = 259200
   # Security override: GHSA-<id> (Electron 45.3.3). Expires 2026-12-05;
   # remove it in a follow-up PR on or after that date.
   minimumReleaseAgeExcludes = ["electron"]
   ```

2. Pin the exact fixed version (`"electron": "45.3.3"`) in each of those
   `package.json` files and in `electronVersion` of
   `desktop/build/electron-builder.yml` (`electron-pins.test.ts` requires one
   version everywhere), then run `bun install` in each folder so its
   `bun.lock` records it.
3. Name the advisory in the PR body and the CHANGELOG entry.
4. **A follow-up PR removes every exception** on or after the expiry date.
   Put it on the release issue's checklist so it isn't forgotten.

`tests/unit/ci/release-hygiene.test.ts` refuses an exception without a real
advisory id (the `GHSA-<id>` placeholder above fails it, as does
`GHSA-xxxx-xxxx-xxxx`) and an `Expires YYYY-MM-DD` comment directly above
it. It doesn't fail on a date in the past: that would turn `main` red for
every unrelated PR, so the removal is a row in the release issue instead.

## Windows Defender and SmartScreen false positives

A new signed build can be flagged by Microsoft Defender (a detection name such
as `Trojan:Win32/Wacatac`) or warned about by SmartScreen ("Windows protected
your PC") until it builds reputation.

**SmartScreen warning, no detection.** Expected for a new OV-signed build or
a new version; it fades as installs build reputation. The install help page
tells users to choose More info › Run anyway. Don't submit anything unless it
persists for a week.

**Defender detection** (the installer is quarantined or deleted):

1. Confirm the file is ours: compare its SHA-256 with the release's
   `SHA256SUMS` (#234), check its provenance with `gh attestation verify`
   ([Verifying a release file](#verifying-a-release-file)), and check the
   signature (`Get-AuthenticodeSignature
   .\tinydocy-<version>-setup.exe` shows our publisher name and `Valid`).
2. Halt the Windows manifest if more than one person is blocked.
3. Submit it at the Microsoft Security Intelligence portal,
   <https://www.microsoft.com/wdsi/filesubmission>:
   - Sign in as **Software developer** (a Microsoft account; the owner's).
   - Product: **Microsoft Defender Antivirus** (Windows 11).
   - Upload the installer from the release artifacts (not a tester's copy).
   - Detection: **Incorrectly detected as malware/malicious**, and paste the
     detection name from the tester's Protection history.
   - Notes: "Open-source Electron app, signed by <publisher>, release
     desktop-v<version>, SHA-256 <sum>, built by GitHub Actions with
     provenance at <attestation link>."
4. Record the submission ID in the release issue. Microsoft usually answers
   within a few days; when it reports the definition update, ask the tester
   to update Defender (Windows Security › Virus & threat protection ›
   Protection updates) and reinstall.
5. If it repeats on every release, check the installer with other engines
   (upload the hash, not the file, to a multi-engine scanner) and raise it
   with the signing provider.

### The exit watcher's PowerShell on every quit (#430)

Every quit on Windows starts a hidden
`powershell.exe -NoLogo -NoProfile -NonInteractive -InputFormat None -Command …`
(System32's Windows PowerShell, a child of `TinyDocy.exe`) that waits up
to 5 s for the app to exit and runs `Stop-Process -Force` on it if it
hasn't (`desktop/main/exit-watcher.ts`). It is not detached, so it sits in
libuv's kill-on-close job object, which only the app holds, and ends with
the app; no `powershell.exe` outlives a
quit. Endpoint-security tools (EDR,
Defender's attack surface reduction rules) may flag an app that spawns
PowerShell; point a tester or an IT team at this note. Blocking it is safe:
when PowerShell is blocked (AppLocker, WDAC) the watcher never starts and
the quit goes on as before #430, unwatched. The `exit` diagnostics mark
still says `watcher: spawned`, which means only that the spawn returned.

On macOS and Linux the watcher is `/bin/sh` with `PATH`
`/usr/bin:/bin:/run/current-system/sw/bin` (the last one for NixOS). Where
`sleep` or `cat` is in none of them, it kills nothing, and the quit goes on
unwatched. A quit the watcher ended is logged as `exit_forced_last_run` on
the next launch.

Only when a quit really hangs, the app stays alive up to 5 s after
`app.exit()` (1 s before #449), still holding the single-instance lock. A
launch in that time, or the relaunch Restart Now starts on Windows and
Linux, finds the lock taken and exits without opening anything; the user
starts the app again. A healthy quit ends well before the watcher acts.

## Key and credential compromise

Treat any suspicion as real. The order matters: stop distribution first.

1. **Halt** every manifest on the feed (`stagingPercentage: 0`).
2. **Revoke** what leaked:
   - Apple Developer ID certificate: revoke in the Apple Developer account
     (Certificates, IDs & Profiles) and ask Apple Developer Support to
     revoke notarization tickets for builds signed after the leak.
   - Windows: Azure Artifact Signing, rotate the identity validation and
     remove the federated credential; an OV certificate, ask the CA to
     revoke it with the compromise date.
   - Feed-host credentials and the GitHub `desktop-release` environment
     secrets: rotate, and review the environment's deployment history.
3. **Audit:** compare every manifest and artifact on the feed with the
   release job's `SHA256SUMS` (#234) and its provenance attestations
   (`gh attestation verify`, [above](#verifying-a-release-file)); delete
   anything that doesn't match.
4. **Re-sign and ship** a new patch version with the new identity. On
   Windows a new certificate restarts SmartScreen reputation; say so in
   the notes.
5. **Tell users** in the release notes and, before Gate 5, by email:
   what happened, which versions are affected, and what to do.
6. Write it up in the incident issue within 7 days.

## Renewals

| What | Renews | Lead time | Who | Where it's tracked |
|---|---|---|---|---|
| Apple Developer Program membership | yearly | 30 days | **OWNER: fill in** | **OWNER: fill in date** |
| Developer ID Application certificate | 5 years | 60 days | **OWNER: fill in** | **OWNER: fill in date** |
| Windows signing (Azure Artifact Signing identity validation, or an OV certificate) | per provider (OV: 1–3 years) | 60 days | **OWNER: fill in** | **OWNER: fill in date** |
| Feed host domain and TLS | yearly (TLS: automatic, check it) | 30 days | **OWNER: fill in** | **OWNER: fill in date** |
| Feedback alias (D31) | with the mail domain | 30 days | **OWNER: fill in** | **OWNER: fill in date** |
| `desktop-release` environment reviewers | when a reviewer changes | none | owner | repository settings |

A lapsed certificate stops releases, not installed apps: builds signed while
it was valid keep running. Put each date in a calendar with the lead time.

## Crash triage

- **Dumps stay local** (strategy §4.6): main calls
  `crashReporter.start({ uploadToServer: false })` before `ready`
  (`desktop/main/crash-reports.ts`), with no `submitURL`. A crash of main,
  a window or a helper process writes a minidump under
  `app.getPath('crashDumps')`, the `Crashpad` folder in the app's
  `userData` folder (`~/Library/Application Support/TinyDocy/Crashpad` on
  macOS, `~/.config/TinyDocy/Crashpad` on Linux). On Windows they stay
  local beside the library, `%LOCALAPPDATA%\TinyDocy\Crashpad`, never in
  the roaming `%APPDATA%` profile a domain can copy to its server
  (`localCrashDumpsDir()`; the folder is made with its parents first, and
  if it can't be, the dumps go to `userData`'s `Crashpad` and
  `crash_dumps_dir_failed` is logged). Nothing is ever uploaded. The
  operating system's own crash reporting still follows the person's system
  settings (`ignoreSystemCrashHandler` stays off).
- **Where the `.dmp` files are:** Crashpad writes each dump to
  `Crashpad/pending/` or `Crashpad/completed/` (macOS and Linux, each with
  a `.meta` beside it), or `Crashpad\reports\` on Windows.
- **Retention:** each start keeps the newest 10 dumps and deletes any
  older than 30 days (`pruneCrashDumps()`, best effort, logged as
  `crash_dumps_pruned`). Crashpad's own limits would keep about 128 MB for
  a year, and a dump outlives Delete Forever, Empty Trash and an uninstall.
- **A dump can hold document text** (whatever the crashed process had in
  memory), so a tester attaches one to an email only by choice, never
  automatically.
- **Getting a dump from a tester: not built, owner decision.** The specs
  say Copy Diagnostics lists the dumps and attaches one only after a second
  consent (architecture §9, strategy §4.5), and Copy Diagnostics comes with
  P2.9a. Until then, ask the tester for the newest `.dmp` file in the
  folder above.
- **Symbolicate** with `bunx --bun electron-minidump <dump>`, which fetches
  Electron's symbols from `symbols.electronjs.org`. The app ships no native
  modules of its own (`node:sqlite` is part of Electron). If one is ever
  added, keep `dump_syms` output for every shipped version beside the
  release artifacts.
- **JavaScript errors** come from the diagnostics log codes. The release
  issue records the `IPC_BUILD` SHA, so a log maps to its commit.

## Dry runs

The plan's P3.4 exit criterion: this runbook was followed once on a beta.
Add a row per rehearsal.

| Date | Version | Steps followed | What changed in this runbook |
|---|---|---|---|
| | | | |
