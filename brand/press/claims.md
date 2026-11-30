# Claims table

Every public claim about the TinyDocy desktop app, and the test that backs it
(brand design §3.5 rule 1, test and release strategy §5.8: "no marketing
claim the tests don't back"). The Gate 5 launch issue copies this table and
ticks each row against the release candidate's CI run. A claim whose status
isn't **backed** is cut from the copy, or its test is written, before the
product pages turn on (`NEXT_PUBLIC_PRODUCT_PAGES`).

`tests/unit/brand/claims.test.ts` checks that every product feature in
`lib/site-config.ts` has a row here and that every test file named below
exists.

| Claim | Where it's said | Backed by | Status |
|---|---|---|---|
| Works offline | `PRODUCT_ANSWER`, Works offline (`PRODUCT_FEATURES`), `DOWNLOAD_SUBHEAD`, press kit | `tests/electron/offline.spec.ts` (a whole session, from start to quit, sends nothing off the machine; Chromium's net-log) | **backed** |
| Nothing you write leaves this computer unless you share it or keep backups in a cloud folder | `PRIVACY_PROMISE`, `llms.txt`, press kit | `tests/electron/offline.spec.ts`; `tests/e2e/desktop-seams.spec.ts` (boot sends nothing off the app origin, analytics included); `tests/e2e/local/local-library.spec.ts` (only the storage host's socket) | **backed** for local use; the sharing half waits for Phase 4 |
| The only automatic network request is an update check | `PRODUCT_ANSWER`, press kit ("Network" fact), announcement draft | `tests/electron/offline.spec.ts` covers a session with no update check (none exists yet); P3.3 (#240) needs that spec extended to allow exactly the feed host and nothing else once updates check | **not yet** (P3.3) |
| Update checks send only the app version and your system | `PRIVACY_PROMISE`, `PRODUCT_ANSWER` | P3.3 (#240): needs a test that captures the update request and finds nothing but the feed URL and the user agent | **not yet** |
| No account | `PRODUCT_ANSWER`, No account (`PRODUCT_FEATURES`), `DOWNLOAD_SUBHEAD` | No sign-in code exists. `tests/unit/brand/claims.test.ts` refuses a sign-in or log-in route under `app/` | **backed** |
| The app sends no usage data | No account (`PRODUCT_FEATURES`), press kit | `tests/e2e/desktop-seams.spec.ts` (no analytics request even with consent stored); `tests/electron/offline.spec.ts`. The strategy's privacy test (§1.10: a seeded title never reaches diagnostics or a request) is still to write | **backed** for analytics; the diagnostics half is **not yet** |
| Spelling is checked on your computer | privacy draft, press kit (by implication) | `tests/electron/offline.spec.ts` (Linux loads the bundled dictionary, and nothing is downloaded) | **backed** |
| Stays on your computer: a library folder | Stays on your computer (`PRODUCT_FEATURES`), `llms.txt` | `tests/electron/library.spec.ts` (the library on SQLite), `tests/electron/offline.spec.ts` | **backed** |
| Readable backups you can open without the app | Stays on your computer (`PRODUCT_FEATURES`) | P2.9b readable backups / T5 mirror folder: needs a round-trip test that opens a backup without the app | **not yet** |
| Share when you choose; stop sharing at any time | Share when you choose (`PRODUCT_FEATURES`), `PRODUCT_ANSWER`, `DOWNLOAD_SUBHEAD` | Phase 4 (P4.2–P4.4): the share refusal matrix and the stop-sharing e2e | **not yet** (Gate 4) |
| Fold, drag and filter sections, with an outline | Structured documents (`PRODUCT_FEATURES`), press kit | `tests/e2e/fold.spec.ts`, `tests/e2e/drag.spec.ts`, `tests/e2e/filter.spec.ts` | **backed** |
| Find your documents with no connection (Quick Open) | Works offline (`PRODUCT_FEATURES`), press kit | `tests/electron/library.spec.ts` (Quick Open on the SQLite library), with `tests/electron/offline.spec.ts` | **backed** |
| Mac, Windows and Linux | Mac, Windows and Linux (`PRODUCT_FEATURES`), `PRODUCT_PLATFORMS`, OG image | `.github/workflows/desktop-shell.yml` (installers and the `electron` specs on all three OSes) | **backed** |
| Free and open source (MIT) | `PRODUCT_ANSWER`, `PRODUCT_PLATFORMS`, press kit | `LICENSE` | **backed** |
| macOS 13 or later | `PRODUCT_OPERATING_SYSTEMS`, press kit | Electron 45's minimum (Electron 44 and later need macOS 13); confirm on the oldest tester Mac | **backed** by Electron; re-check at each Electron major |
| Official downloads are linked only from tiny.docs.plus/download | `llms.txt` | Process: the release runbook publishes links only there and in tester emails | n/a (process) |
