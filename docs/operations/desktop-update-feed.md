# Desktop update feed runbook

How the TinyDocy desktop app finds and installs updates, what the owner provisions, and how to halt a rollout. Plan P3.3 ([desktop plan](../superpowers/specs/2026-11-15-desktop-local-first-design.md) §7 "Updates", §8.3, §8.5, risk K8), [test strategy](../superpowers/specs/2026-11-16-test-release-strategy.md) §4.1 and §5.5, [spike S3](../research/2026-11-16-spike-s3-packaging-updates.md).

## What the app does

- **One feed, never GitHub.** The app reads a generic [electron-updater](https://www.electron.build/docs/features/auto-update) feed on the owner's host. This repo's GitHub Releases hold the web `v*` tags, so the app refuses any GitHub host at build time and at run time, and every request of the updater's network session that leaves the feed's origin (a redirect included) is cancelled.
- **Where the URL comes from.** `desktop/build/build.ts` builds it in from `TINYDOCY_UPDATE_FEED_URL`, or `DEFAULT_UPDATE_FEED_URL` in `desktop/shared/app-identity.ts` (`https://updates.tiny.docs.plus/desktop/`) when unset. It must be `https:` with no credentials, query or hash. The `publish` block in `desktop/build/electron-builder.yml` names the same default; a unit test keeps them equal.
- **No check in dev or tests.** An unpackaged run never checks. A test build checks only a feed a test names (`TINYDOCY_UPDATE_TEST_FEED`, a test hook compiled out of release builds), so CI installers never reach the real feed.
- **When.** One check a minute after launch, then every 4 hours, plus **Check for Updates…** (TinyDocy menu on macOS, Help elsewhere) and **Check Now** in Settings › Updates.
- **What a check sends.** A GET of the channel file (`latest-mac.yml`, `beta-linux.yml`, …) with a cache-busting `noCache=` query. The app drops electron-updater's `x-user-staging-id` header: the rollout percentage is decided on the computer, from a random number that never leaves it.
- **Install.** With "Download and install updates automatically" on (the default), an update downloads in the background and installs when TinyDocy quits. **Restart Now** (Settings › Updates, the "ready" pill, TinyDocy › Restart to Update…) installs and relaunches after every window has saved. The app never restarts by itself. With the setting off, TinyDocy still checks and shows "TinyDocy 1.4 is available." with **Download and Install**, which checks again before downloading.

### Channels

| `updates.channel` | Stored? | electron-updater `channel` | Reads |
|---|---|---|---|
| not chosen (default) | never: computed from the version, a `-beta.N` build is Beta, a plain version Stable | setter not called; the provider's options carry `beta` for a prerelease build | `latest*.yml`, or `beta*.yml` for a prerelease build |
| Stable (chosen) | yes | `latest` | `latest*.yml` |
| Beta (chosen) | yes | `beta` | `beta*.yml`. Stable builds write these too (`generateUpdatesFilesForAllChannels`), so Beta installs get stable releases. |

The channel setter turns electron-updater's `allowDowngrade` on. The app assigns `allowDowngrade = false` after it, immediately before every check, so moving from Beta to Stable never installs an older stable build. "Rollback" means shipping a higher version (test strategy §5.6).

### Per platform

| Install | How it updates |
|---|---|
| macOS (DMG, the `zip` is the update payload), **signed** build (`TINYDOCY_UPDATE_MAC_TEAM_ID`) | in-app, checked by the code signature (Squirrel.Mac) |
| Windows (NSIS), **signed** build | in-app, silent installer at quit or relaunch. Each downloaded installer's Authenticode signature must name the build's publisher (`TINYDOCY_UPDATE_PUBLISHER_NAME`, written into the updater's `publisherName`), or it isn't installed. |
| Windows or macOS, **unsigned** build (every Gate 2 build: no `TINYDOCY_UPDATE_PUBLISHER_NAME` on Windows, no `TINYDOCY_UPDATE_MAC_TEAM_ID` on macOS) | **Download update**. Without a publisher name electron-updater would install any installer the feed served on Windows, and Squirrel.Mac refuses updates to an unsigned app (spike S3 row 2d). |
| Linux AppImage, build with a manifest key | in-app, only after the channel file's signature checks out (below) |
| Linux `.deb`, an AppImage built without the key, any other Linux build | **Download update**: TinyDocy checks and says "TinyDocy 1.4 is available. Download it from the website to update." with a [Download] button (`DOWNLOAD_PAGE_URL`). The `.deb` stays here until the owner checks the `pkexec dpkg -i` prompt on a real desktop (plan §7). |
| The x64 build on an Arm Mac (Rosetta) | Settings › Updates says so. electron-updater installs the Apple silicon zip with the next update. |
| The x64 build on Windows on Arm | Settings › Updates says so, with [Download] for the Arm build. |

## Owner actions (plan §8.3)

1. **DNS and TLS for the feed host.** Point `updates.tiny.docs.plus` (or the host the release builds name with `TINYDOCY_UPDATE_FEED_URL`) at static storage that serves `https://<host>/desktop/`. Any static host works: object storage behind the subdomain, or a Traefik static route on the existing server.
2. **Cache headers.** The channel files must not be cached for more than a minute: `Cache-Control: no-cache` (or `max-age=60` at most) on `*.yml` and `*.yml.sig`. The app adds `noCache=` to each request, so a CDN that keys on the query is fine too. Installers can be cached forever (their names carry the version).
3. **No redirects off the host.** The app cancels any request that leaves the feed's origin.
4. **The Linux signing key.** Generate it once, offline:

   ```bash
   bun scripts/update-feed.ts keygen --out ~/secure-folder
   ```

   It writes `update-signing-key.pem` (mode 0600; never commit it, keep a backup with the other release secrets) and prints the public key. Release builds take the public key as `TINYDOCY_UPDATE_PUBLIC_KEY` (the release workflow, P3.1). A build without it gives Linux users **Download update**.
5. **The signing values (P3.2 sets them on tag builds).**
   - **Windows:** the repo variable `WINDOWS_PUBLISHER_NAME`, which the release job passes as `TINYDOCY_UPDATE_PUBLISHER_NAME`, must be the certificate's **full subject DN** (for example `CN=docs.plus GmbH, O=docs.plus GmbH, L=Berlin, C=DE`), exactly as Windows shows it. A bare CN would match any certificate issued with that CN. The value turns on in-app updates on Windows, and every downloaded installer's Authenticode signature is checked against it before it is installed.
   - **Known limit (upstream):** electron-updater checks the signature with PowerShell (`Get-AuthenticodeSignature`). If PowerShell can't run on a computer (blocked by policy, missing), it **fails open** and accepts the installer. The feed's HTTPS and the owner-only feed host are then the remaining protection.
   - **macOS:** `TINYDOCY_UPDATE_MAC_TEAM_ID`, the Apple Team ID the build is signed with. It turns on in-app updates on macOS; Squirrel.Mac checks each update against the running app's own signature.
   - A build without the value for its OS is treated as unsigned and offers **Download update**.
6. **Re-sign the Linux channel files at least every 30 days.** Each signature expires (30 days by default, 90 at most, `--days`); an expired one is refused and Linux installs stop finding updates until it is signed again. `stage` and `sign` both renew it. Put it on the release calendar.

## Feed layout

electron-builder writes the channel files beside the installers (`--publish never`; the release job uploads):

```
desktop/
  latest.yml  beta.yml                      Windows
  latest-mac.yml  beta-mac.yml              macOS (lists both arm64 and x64 zips)
  latest-linux.yml  beta-linux.yml          Linux x64
  latest-linux-arm64.yml  beta-linux-arm64.yml
  *.yml.sig                                 Linux only: the signed envelopes
  tinydocy-1.4.0-setup.exe  tinydocy-1.4.0-*.zip  tinydocy-1.4.0-*.AppImage  …
```

A manifest that names a file on another origin is refused.

### Signing the Linux channel files

```bash
bun scripts/update-feed.ts sign --key update-signing-key.pem \
  --feed https://updates.tiny.docs.plus/desktop/ desktop/latest-linux*.yml desktop/beta-linux*.yml
```

Each `.sig` is a JSON envelope signed with Ed25519 over the channel file's name, the feed URL, the version, an issue time, an expiry and the SHA-512 of the file's exact bytes. The app refuses a file:

- whose signature, digest, name, feed or version doesn't match
- issued more than a day in the future, or already expired
- **older than the newest it has accepted** for that file, or a different file with the same issue time, so an old manifest can't be replayed (for example the 100 % one from before a halt)
- issued before the app itself was built (`TINYDOCY_BUILD_TIME`), so a fresh install can't be fed an old one either

Check a copy with:

```bash
bun scripts/update-feed.ts verify --public <base64> --feed <url> desktop/latest-linux.yml
```

Any edit to a Linux channel file needs a new signature; `stage` signs again for you.

## Staged rollout (test strategy §5.5)

```bash
bun scripts/update-feed.ts stage 10 --key update-signing-key.pem --feed <url> desktop/latest*.yml
```

sets `stagingPercentage: 10` in each file and signs the Linux ones again. Stable steps: 10 % on day 0, 30 % on day 2, 60 % on day 4, 100 % on day 7. Beta goes to 100 % after the owner's own install and check.

## Halt (plan §8.5)

1. On a copy of the feed, set the percentage to **0** in every channel file of the release, then upload:

   ```bash
   bun scripts/update-feed.ts stage 0 --key update-signing-key.pem --feed <url> desktop/latest*.yml desktop/beta*.yml
   ```

   Always 0, never a small percentage: with electron-updater 6.8.11 an install is offered the update only when its own number is below the percentage, so 0 reaches nobody, a manual **Check for Updates** included (checked in P3.3: `AppUpdater.isStagingMatch` has no manual-check path).
2. New downloads stop as soon as the edited files are served: within 5 minutes with the cache headers above (P3.3's exit criterion).
3. On Windows and Linux, an install that already downloaded the release drops it at its next check (every 4 hours, or Check Now) and doesn't install it at quit. On macOS, Squirrel.Mac installs an update it already holds when TinyDocy quits. An install that has the release keeps it: ship a fixed, higher version.
4. Post a note on the download page and open an S0 or S1 incident issue (test strategy §5.5).

To resume, `stage` the percentage you want. To replace the release, publish a higher version.

## Checking it

- `bun test tests/unit/desktop/shell/update-feed.test.ts`: the feed URL rules, the channel rule with `allowDowngrade` reset last, the signature envelope, halting, install at quit.
- `bun test tests/unit/desktop/shell/local-update-feed.test.ts`: electron-updater itself against a local feed over HTTP (channels, downgrade, halt, signed manifests and replays).
- A local feed to try a build against: `bun scripts/fixtures/local-update-feed.ts <dir> --port 8787` serves `<dir>` at `http://127.0.0.1:8787/feed/`; a test build checks it with `TINYDOCY_UPDATE_TEST_FEED=http://127.0.0.1:8787/feed/`.
- The app's diagnostics log `update_feed_resolved` (mode and reason), `update_check_failed`, `update_manifest_refused` (with the reason), `update_downloaded`, `update_withdrawn` and `update_request_refused`, never a URL.
