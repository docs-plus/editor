# Desktop plan: Phase 2 status and coordination decisions (2026-11-22, updated 2026-12-06)

A snapshot for anyone joining the desktop and local-first work. The plan itself is
[`2026-11-15-desktop-local-first-design.md`](../specs/2026-11-15-desktop-local-first-design.md) (v8);
its §8.4 tables define every PR row named here. This file records where each row
stands and the decisions made while executing it. It does not change the plan.

This update checks every row against `main` at `dd1bf8f` (#435, 2026-12-05),
with `git log`, the code and `gh issue list --state all`. Since the last
update (`c57b825`, `v0.3.0`, 2026-11-30) these landed:
- wave 3, batches A to D (2026-12-01): A to C (#252, #307) merged as one commit through #321, then D (#340);
- batch #227 (2026-11-30, after the `v0.3.0` tag);
- wave 4, batches E and F (#379, #385, #388, 2026-12-01 and 2026-12-02), and
  the single PRs #377 and #384 (2026-12-01);
- wave 5, batches A and B (#403, #406, 2026-12-02);
- batches C and D (#416, #420, 2026-12-02 and 2026-12-03);
- single PRs through the merge queue: #389, #390, #391, #393 (2026-12-02), #419 (2026-12-03) and #424 to #451 (2026-12-05).

## Where things stand

Production auto-deploys `main` after green CI (`AUTO_DEPLOY=on` since 2026-11-17).
The last deploy before this update was `dd1bf8f` at 21:54 UTC on 2026-12-05.
`v0.3.0` (2026-11-30) is still the latest web release. No `desktop-v*` tag
exists yet.

On 2026-12-03 production turned on the features that had landed dark (#417,
in batch #420), through the tracked `deploy/production.env`:
- on: shares, comments, smart chips, presence, the web Settings dialog,
  touch organise, tablet input, prose autocorrect and the product pages;
- held: My documents (`NEXT_PUBLIC_LIBRARY=0`), until the library has its
  own origin (D11, "Waiting on the owner"). On 2026-12-06 the owner turned it
  on at tiny.docs.plus, accepting the shared origin until then (#460).

"Batch #n" is the `integrate/…` PR that merged the row. GitHub marks the
included PRs merged. Some show as closed, but a comment on each says its
code reached `main` through a batch (checked with `git cherry`):
- wave 3 (#321 or #340): #240, #244, #248, #255, #276, #324, #325 and #333;
- earlier: #162, #177 and #188.

The editor-chunk fence's ledger (`EDITOR_CHUNK_LEDGER_BYTES`) is 31,301 B,
counted on the build production ships. Since #475 CI measures the fences on
two builds: the default one and one with `deploy/production.env` applied
(`Bundle fences (production flags)`); the default build's fence is the
production fence less `EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES` (8,102 B).

### Phase 2 rows (through `v0.3.0`) and their follow-ups

| Row | What | State |
|---|---|---|
| Phase 1 | Web fixes P1.1, P1.1b, P1.2, W1, A0, F1–F3, F5; spikes S1–S6 | Merged |
| P2.1 | `DocSession` and `DocStore` ports (#119), `local-session`, the batcher, `MemoryDocStore` and the framework-free contract suite (#121) | Merged |
| P2.1c | `useYjsDocument` reads `DocSession` from context (#133) | Merged (batch #139) |
| P2.2 | Editor accepts no provider, stable Awareness, `WriteGate`, the decoration host, the editor-chunk fence (#123). Status chip injected from the composition root (#134) | Merged (batch #164) |
| P2.3 | Tab list behind the `DocumentIndex` port (#122) | Merged |
| P2.4a, P2.4b | Desktop static export (#127). Dev bridge, `DesktopRoot`, the `local` Playwright project, the route allowlist (#136) | Merged (batch #164) |
| P2.5 | Electron shell (#135) and its review fixes; link and deep-link hardening (#181); the `Desktop shell (gate)` check (#182); the #106 quit test (#200). Linux spellcheck offline with a bundled en-US dictionary (#205, closes #100) | Merged. Linux bundles only en-US (`desktop/main/dictionaries.ts`) |
| P2.5 quit | Windows quit when a large document's window doesn't answer (#430): an out-of-process exit watcher (#432), with 5 s for teardown before it acts (#451, closes #449) | Merged (2026-12-05) |
| P2.5b | The direct renderer-to-storage-worker port, measured first ([note](../../research/2026-11-30-p2-5b-storage-port.md), #249) | Measured, deliberately not built. The note recommends keeping the `client.ts` path; a storage `utilityProcess` is the owner's alternative |
| P2.6 | SQLite storage worker (#125); daily copy in a terminable thread (#128); Windows: close the copy's files before deleting the partial (#140). A quit during a daily copy stays inside the 2 s budget (#235, #392; closes #223) | Merged (batches #147, #321, #403) |
| P2.6d–f | Library format 2 and the relationship layer (#170); `LibraryIndex` on SQLite (#171); repair and rebuild (#172); lock waits (#185); the power-cut test (#189) | Merged (batches #180, #184, #187, #190) |
| P2.6b, P2.6c | The library's asset store (#208); inline images move into it on open (#211) | Merged (batch #222) |
| Library wiring | The SQLite library in the packaged app (#198) and its four gaps (#212) | Merged (batches #214, #222) |
| P2.7a, P2.7b | Files sidebar, Quick Open, Move to… (#132); lists, sort, filters, tags (#148, #177) | Merged (batches #139, #174, #180) |
| P2.8a, P2.8b | Headless schema, Markdown export (#146). Import, daily snapshots, Show in Finder (#210) | Merged (batches #164, #222) |
| P2.8+, P2.10+ | Export with images and File › Send a Copy (#348, #375); print waits for every image (#352); web Download with images (#362) | Merged (batch #379) |
| P2.9a | Window chrome, the native menu and the context menu (#203) | Merged (batch #222) |
| P2.9b | The Settings window, Back up now, Restore This Version (#216). Follow-ups: the readable backup folder (#238), Restore from backup (#245), Export all (#250, #303), failing backups shown in every window (#291), Show backup file (#297), unused images cleaned from the backup folder (#298), restore after a reinstall (#319) | Merged (batches #222, #340) |
| P2.9c-1 | Page engine (`lib/prefs/`), no on-screen controls (#161) | Merged (batch #178) |
| P2.9c-2 | The Page popover (#197); styles, fonts, letter spacing (#218). Follow-ups: Arabic-script and Hebrew fallback faces (#233), the palette's prefs actions (#246), page width per document on desktop (#262), reset every document's width (#275) | Merged (batches #214, #222, #321) |
| P2.11 | Find and replace (#158) | Merged (batch #184) |
| P2.12 | Engines and print (#156), the paste hook (#179), the surfaces (#209) | Merged (batches #180, #184, #222) |
| P2.13 | Right-to-left blocks (#220). Follow-ups: « » for quotes in Arabic-script text (#228); the heading drag grip on the start side (#231), the only heading gutter control in the editor | Merged (batches #222, #321) |
| Markdown paste guard | Linear tokenizers and the cost backstop (#217), paste rules capped (#219), the paste worker (#221), Tiptap 3.35.1 (#225). Cost fixes: #232, #272, #280, #300, #305 | Merged (batches #222, #227, #321, #340) |
| OF1, OF2 | Analytics compiled out of desktop (#194); embeds wait for a click (#204); remote images with the per-document consent (#242) | Merged (#194; batches #214, #321) |
| LJ1 | `library.json` v1, strict reader and adapters (#236) | Merged (batch #340) |
| B0 | The long-document spike and T20's marks (#269); LD1 outline and heading-size work from it (#310, #314, #317) | Merged (batch #340) |
| Heading extensions | Portable fold, filter, drag and scale (#196) | Merged (batch #214) |

### Phase 3: release

| Row | What | State |
|---|---|---|
| P3.1 | `release-desktop.yml` (#230); `SHA256SUMS` and the web release record (B3, #234) | Merged (batch #321). No tag run yet; the first manual dry run passed on 2026-12-06 |
| P3.2 | Signing in the release workflow: macOS codesign, notarytool and stapler (#261); Windows Azure Artifact Signing in two passes (#287) | Merged (batch #321). Unsigned until the owner sets the credentials |
| P3.3 | The update feed (#240, through #321) and its local test feed (Q11, #244) | Merged. The feed host is the owner's ([update feed](../../operations/desktop-update-feed.md)) |
| P3.4 | Runbooks, beta program, `SECURITY.md`, issue templates (#229); Report a Problem and the bundled What's New (#239) | Merged (batch #321). Exit criterion (the runbook followed once on a beta) still open |
| P3.5 | The desktop privacy section and install help, drafted (#243) | Merged as drafts (batch #321), for the owner's sign-off |
| Brand | Download screenshots (B8, #286), press kit and Gate 5 checklist (B9, #288), the mark from one SVG (#337), app and document icons (#342), `/releases` and its feed (B6, #259), product copy (B7, #263), `/download` (OB4, #293) | Merged (batches #321, #340, #379) |

### Live sharing and comments (Phase 4)

| Row | What | State |
|---|---|---|
| P4.0 | Sync foundations: reducer, format 3, identity, Live ports (#276, through #321) | Merged |
| P4.1, P4.2a–d | Share server (#151) | Merged (batch #178) |
| P4.2e, P4.2f | Abuse reports, `share-admin` and alerts (#341); the root allowlist, log only (#339); the comments validator behind `HOCUS_COMMENTS` (#349); `share-admin delete-comment` (#354) | Merged (batches #379, #388). The allowlist stays log-only until the production audit |
| P4.3 | Web `/s/[id]` handoff page and share view (#277) | Merged (batch #321) |
| P4.4 | Share service, sealed secrets, consent window (#304); sync driver and live flow (#309); Trash prompts and forks (#323); images in shares (#335, #338, #343, #368) | Merged (batches #340, #379) |
| P4.5 | Join a shared document (#333, through #340) | Merged |
| P4.6, P4.7, P4.8 | Schema floor for live shares (#290); presence (#295); version history and the Updated marker (#274, #301) | Merged (batch #321) |
| P4.9 to P4.12 | Comments core (#162); the UI (#253, #265, #308); bubble P5 (#292); comments in shares and copies (#355, #372, #376); suggested replacements (#294) | Merged (batches #178, #340, #379, #388) |
| Gate 4 and S-A2 | Share hardening (#347); image abuse tooling (#357) | Merged (batch #379). Awareness spoofing still open |

### Web library, links, onboarding, phones, languages, tests

| Row | What | State |
|---|---|---|
| W2 | IndexedDB storage (#150); `IdbDocumentIndex` (with W5) | Engine merged. W2 isn't done: see "Still open" |
| W3 to W9 | Writer lease (#247); route and shell (#266); UI (#296); storage states (#283, #328); archive, reminders, Export all, Import (#260, #264, #270, #278, #331, #332); backup folder (#356); Copy to My documents (#326) | Merged (batches #321, #340, #379). On in production since 2026-12-06 (#460), on tiny.docs.plus until `LIBRARY_HOST` |
| W11, W12, W13 | Image store and its wiring (#255, through #321; #313); soak and the nightly Firefox run (#327); web Settings dialog (#346) | Merged (batches #321, #340, #379). W13 is on in production |
| IM1–IM4 | Import engine (#359), `.docx` (#363), folders, zips, Obsidian vaults (#367), the web library's Import on it (#371); tables sliced by rows (#395, #410) | Merged (batches #385, #406, #416). HTML files, Notion zips and TextBundle (Gate 5) aren't built |
| LK2 to LK5 | ⌘K link picker (#256); smart chips (#302, #320, #322); `[[` (#268); link card, phone sheet, Linked from, closed headings (#237, #248, #267, #279, #284, #329); links in exports (#273) | Merged (batches #321, #340) |
| SR1 | Search operators, chips and states (#345) | Merged (batch #379) |
| OB1–OB3, TM1 | Teaching Playground (#258), shortcut sheet and hints (#271), What's New pill (#285), templates (#311) | Merged (batch #340) |
| Phones | M19 (#251), M20a (#254), M21 (#350), M22 (#281), M23 (#360), M24 (#366), M26 (#365, #370), M27 (#289), M28 (#306) | Merged (batches #321, #340, #379). M25 not built. M18 is the owner's |
| L1a, L2 | `lazyWithMessages` and `i18n:draft` (#361); the sweep (#257, #315, #316, #318); one formatter engine (#409) | Merged (batches #340, #379, #416). The owner shipped L2 as built (2026-12-01) |
| Q6, Q7, Q9, Q11, Q15, Q17 | Flake quarantine and TESTING.md layers (#344); the `browsers` job (#369); visual baselines (#351, #383); golden libraries (#358); perf trends (#364) | Merged (batches #379, #385). Q4 (`nightly-desktop.yml`) and Q10 (`security-scan.yml`) aren't built |

### Sync guard and fixes since 2026-12-01

| Area | PRs | State |
|---|---|---|
| Hocus update guard | Own future clocks (#377), pending overlaps (#384), split map entries (#398, #378), forged map entries (#411, #399), another person's next clocks (#419, #413, #414), collected plants (#426, #421), unverified deletes on reconnect (#434, #428), the device's client ids (#425, #422) | Merged. #428 stays open for its rest (below) |
| Tables | Cell spans bounded (#407); one fill (#418, #415); ragged tables (#435, #423); separated borders (#437, #439) | Merged |
| Editor | Clicks and keys after a selection move (#396); Home and End per visual line (#408); both windows' first words kept (#441, #436); a copy to a new document past the size limit (#433, part of #431) | Merged. #431 stays open |

## Still open (2026-12-06)

Checked against `main` at `dd1bf8f`.

**Open issues** (PRs as of 2026-12-06):
- #442: deletes over offline clocks no peer could have seen (#457).
- #443: a Hocus rolled back alone pauses every editor after #434.
- #444: a lost concurrent title-id write taken for a squat.
- #445: concurrent edits around an inline node in a paragraph holding two
  windows' texts.
- #446: a just-joined document briefly shows "This document is in Trash"
  (draft #452).
- #450: decide which table cells windows show from the schema (#455).
- #431: a stored table with thousands of rows in Firefox, and paste-and-clear
  growing a document past the cap (#433 and #437 landed parts).

**Engineering:**
- **W2's exit:** the `DocStore` and `IdbDocumentIndex` contract suites in
  Chromium, Firefox and WebKit (the index run stays with Q7), and the strict-commit typing comparison in `perf` (web library
  §2.2). The `browsers` job runs the library UI specs, not the suite.
- **W10** (web sharing) and **M25** (share links on phones): not built.
- **Linux spellcheck:** only the en-US dictionary is bundled, so Settings'
  Spelling languages (preferences row 15) waits for more.
- **P2.5b:** measured, deliberately not built (above).
- **Awareness spoofing** (cosmetic): an awareness update can name other
  client ids (plan §8.4, Phase 4, "Gate 4 follow-ups").
- **T22:** the typing p95 while the derive queue drains (`T22_TYPING=1`)
  still needs a run on a quiet machine.
- **The comments typing gate** stays opt-in (`PERF_COMMENTS=1`): CI runners
  measured 1.052 and 1.109 against the 1.05 limit (#388).
- **Phones, after M18:** the native-undo handler (D41: built only if M18
  shows native undo changes the DOM). The phone Help page waits on a web
  Help surface (P3.4).
- **The iPad O8b spike** (bubble design §13.2): the docked selection bar on a
  real iPad, so it needs the owner's iPad (as M18 needs phones).
- **Legal pages:** B4 (the `/privacy` restructure) and B5's `/terms` are not
  built, though shares and comments are on in production since #417. #460
  added `/privacy`'s `#my-documents` and `#shared-documents` sections.
- **Not built:** Q4 `nightly-desktop.yml`, Q10 `security-scan.yml`, HTML,
  Notion and TextBundle import (Gate 5), and the web library's per-document
  width.

**Waiting on the owner:**
- The M1 and Windows typing runs and the IME checks (#107–#109); the quit
  check with ⌘Q and Alt+F4 on all three OSes (#207); the real-device phone
  checks (M18).
- Signing enrolment (D-U-N-S, Apple Developer, Windows signing). The
  `desktop-release` environment, its credentials and the `desktop-v*` tag
  ruleset don't exist yet.
- The update feed host (DNS, TLS, the Linux signing key).
- The trademark search (D33) and `PRIVACY_CONTACT`.
- DNS, a certificate and a Traefik route for `my.tiny.docs.plus` (D11).
  My documents runs on tiny.docs.plus until they exist (#460); moving needs
  a plan for the documents browsers stored there.
- Confirming on the host that the `ws.tiny.docs.plus` Traefik route sends
  `/api/shares/*` (PUT included) to Hocus (#417's Deploy note). The repo
  can't show it.
- The production database audit before the root allowlist enforces
  (P4.2f-1).
- The takedown runbook's placeholders: response target, evidence retention
  and who may run `share-admin`.
- The beta program: the feedback alias, private vulnerability reporting
  (off), the testers, approving the privacy and install-help drafts,
  and the `<owner>` signature in the onboarding email.
- Legal advice for B5 (`/terms`), a Gate 4 item.
- Filing the upstream Tiptap and marked issues drafted in #217 and #219.
- Search-linking Q3: links never resolve for collaborators in v1 unless the
  owner reverses it.
- #428: whether to authenticate client ids, which would close the whole
  squat class (#413, #414, #421, #422, #428).
- P2.5b: keep the `client.ts` path, or move the storage worker into a
  `utilityProcess`.

## Decisions made while executing

Each was made by the coordinator under the owner's delegation, unless marked
as the owner's own.

- **D-A1 stays "keep the storage worker"**, provisional until the owner's M1
  and Windows typing runs (#107, #108). P2.5b's measurement (#249)
  recommends keeping it.
- **Daily copy (P2.6 decision 5): a batched table copy in a terminable
  `worker_thread`,** not `VACUUM INTO`. `VACUUM INTO` can't be interrupted, and
  it held a Windows quit for about 9 s. The copy runs inside one read
  transaction, keeps the schema verbatim, and runs `integrity_check` before an
  atomic rename. A quit deletes the partial file and its rollback journal
  (#392). The upgrade path is `VACUUM INTO` in an Electron `utilityProcess`,
  recorded in the architecture spec.
- **Editor-chunk ledger.** The owner decided on 2026-11-22 that byte budgets
  no longer block features or need approval. A PR that grows the editor
  chunk measures the growth, records a ledger line and raises the fence by
  the same amount (`AGENTS.md`, "Editor-chunk budget"). The ledger was
  2,231 B on 2026-11-22, 5,117 B after wave 2, and is 31,301 B now, after
  #475 recorded the 1,716 B production's flags had added unmeasured and
  batch 5 its 1,639 B: #493's 664 B caret fix, #501's 274 B task-list
  checkboxes, #468's 40 B of interface-text isolation, #497's 30 B
  sandbox links and the 631 B every Turbopack module id cost when the
  build's module count passed the point where they grow a digit, #476
  its 1,070 B palette typed-ahead search, #506 and #503's 645 B of
  task-box contrast and keyboard access, batch 8's 1,100 B (#520's
  remote caret edit mapping, #519's table column floor and #521's sankey
  floor), #526's 131 B keeping a folded Mermaid head on one row on
  phones, #523's 935 B that keep a caret before the same letter
  through a collaborator's block split or join, and #529's 8 B that stop
  a repeated list item pulling that caret.
- **Bubble redesign:** approved as recommended (#124, spec §13.5); P1–P4
  shipped together in #183; P5 shipped after P4.10 (#292). P3.2 (Page
  width ▸) was dropped; P2.9c-2 owns all page-width UI.
- **P2.9c-1 ships with no on-screen controls.** Existing visitors see the
  `classic` state, pixel-identical to `main`. P2.9c-2 adds the Page popover.
- **The dev bridge is a stand-in.** The `local` project proves the renderer
  over `MemoryDocLibrary`, not the real IPC path. The differences are listed
  in architecture §11.
- **Land dark.** Server and library features ship behind flags that default
  to off, with a test pinning each default, because every merge deploys.
  Production turns them on in `deploy/production.env` (#417, the owner's
  decision of 2026-12-03); My documents is held there until its origin
  exists.
- **i18n L2 ships as built** (the owner's, 2026-12-01): `t(key, english)`
  with stable dotted keys; English ships no catalog.
- **Retention purge on** (the owner's decision, #138). Every run backs up
  before deleting.

## How work merges

- The merge queue is on for `main` (ruleset, since 2026-11-22 09:55 UTC).
  The required checks are `Lint, typecheck, unit tests, build`,
  `Playwright (Chromium)` and `Desktop shell (gate)`.
- PRs that would conflict in `CHANGELOG.md` or the ledger go through the
  queue as one `integrate/…` batch (waves 3 to 5, batches C and D). Other
  PRs go through the queue on their own.
- `main`'s CI never cancels a started run (#143), so every merge's run
  finishes and the newest commit deploys.
- Every non-trivial PR gets an independent staff review: security for
  transport, Electron and the server; ProseMirror and Yjs for the editor.
  Visible UI also needs the owner's design review with screenshots.

## Estimates (head-of-engineering review, 2026-11-22)

Not re-estimated since 2026-11-22.

| Milestone | Estimate | What decides it |
|---|---|---|
| Gate 2: unsigned internal builds | About 2027-01-11 | Four preference PRs in a row, each with a design review |
| Gate 3: signed builds for 10 testers | About 2027-02-22 | Signing enrolment and the trademark answer |
| v1 | About early May 2027; stable about July | About 220 owner-hours at about 10 a week |
