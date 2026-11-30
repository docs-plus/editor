# Desktop plan: Phase 2 status and coordination decisions (2026-11-22, updated 2026-11-30)

A snapshot for anyone joining the desktop and local-first work. The plan itself is
[`2026-11-15-desktop-local-first-design.md`](../specs/2026-11-15-desktop-local-first-design.md) (v8);
its §8.4 tables define every PR row named here. This file records where each row
stands and the decisions made while executing it. It does not change the plan.

This update checks every row against `main` at `c57b825` (batch #222, tagged
`v0.3.0`). Merge batches #139 to #190 landed on 2026-11-22; #194, wave 1
(#214) and wave 2 (#222) landed on 2026-11-30.

## Where things stand

Production auto-deploys `main` after green CI (`AUTO_DEPLOY=on` since 2026-11-17).
On 2026-11-30 the Deploy workflow deployed `607cd92` (#194) at 12:59 UTC,
`0e00af1` (wave 1, #214) at 14:11 UTC and `c57b825` (wave 2, #222) at
16:37 UTC. The `v0.3.0` release was published at 16:39 UTC.

"Batch #n" is the `integrate/…` PR that merged the row. GitHub marks the
included PRs merged; a few show as closed (#162, #177, #188) but their code
is on `main` through the batch. The editor-chunk fence's ledger
(`EDITOR_CHUNK_LEDGER_BYTES`) is 5,117 B after wave 2.

| Row | What | State |
|---|---|---|
| Phase 1 | Web fixes P1.1, P1.1b, P1.2, W1, A0, F1–F3, F5; spikes S1–S6 | Merged |
| P2.1 | `DocSession` and `DocStore` ports (#119), `local-session`, the batcher, `MemoryDocStore` and the framework-free contract suite (#121) | Merged |
| P2.1c | `useYjsDocument` reads `DocSession` from context (#133) | Merged (batch #139) |
| P2.2 | Editor accepts no provider, stable Awareness, `WriteGate`, the decoration host, the editor-chunk fence (#123) | Merged |
| P2.2 follow-up | Status chip injected from the composition root (#134) | Merged (batch #164) |
| P2.3 | Tab list behind the `DocumentIndex` port (#122) | Merged |
| P2.4a | Desktop static export, `bun run build:desktop` (#127) | Merged |
| P2.4b | Dev bridge, `DesktopRoot`, the `local` Playwright project, the desktop route allowlist (#136) | Merged (batch #164) |
| P2.5 | Electron shell (#135), with the security-review fixes. Link and deep-link hardening after the review (#181). The `Desktop shell (gate)` check (#182). A regression test for the #106 quit with a 500-heading document (#200). Linux spellcheck on, offline, with a bundled en-US dictionary (#205, closes #100) | Merged (batches #178, #184, #214) |
| P2.6 | SQLite storage worker (#125); daily copy in a terminable thread (#128) | Merged. #223 (open): on Windows a quit during a daily copy can pass the 2 s shutdown budget |
| P2.6 fix | Windows: close the copy's files before deleting the partial (#140) | Merged (batch #147) |
| P2.6d, P2.6e, P2.6f | Library format 2 and the relationship layer (#170); the P2.7b `LibraryIndex` port on SQLite (#171); repair and rebuild (#172). Lock waits and derived rows at `synchronous=NORMAL` (#185); the power-cut test (#189) | Merged (batches #180, #184, #187, #190). The packaged app uses P2.6e since #198 |
| P2.6b | Images in the library's asset store: content-addressed files under `<library>/assets/`, `asset.put`/`has`/`recount`, `app://tinydocy/_asset/<hex>` (#208) | Merged (batch #222) |
| P2.6c | Inline (`data:`) images move into the asset store on open (#211) | Merged (batch #222) |
| Library wiring | The SQLite library in the packaged app: the files sidebar, lists, Quick Open and Move to… over one guarded `index.<op>` channel per storage op, with a per-window library-work budget (#198). Four follow-up gaps: rename in another window's document, reopen after a reload, the 390 px pill (#212) | Merged (batches #214, #222) |
| P2.7a | Files sidebar, Quick Open, Move to… in `components/library/` (#132) | Merged (batch #139) |
| P2.7b | List views, sort, filters, tags (#148); new documents join Recent at once (#177) | Merged (batches #174, #180) |
| P2.8a | Headless schema module, Markdown export, filename cleaning (#146) | Merged (batch #164) |
| P2.8b | Import (`.md`, `.markdown`, `.txt`, `.tinydoc`) in a dedicated import worker, Open With, the backup question, Export, daily snapshots, Show in Finder (#210) | Merged (batch #222) |
| P2.9a | Window chrome, the native menu and the context menu (#203) | Merged (batch #222) |
| P2.9b | The Settings window, Back up now and Restore This Version (#216) | Merged (batch #222). The readable backup folder (the mirror), Restore from backup… and Export all… are follow-ups |
| P2.9c-1 | Page engine (`lib/prefs/`), no on-screen controls (#161) | Merged (batch #178) |
| P2.9c-2 | The Page popover and ⋯ › Page width (#197); the other page styles, bundled fonts, letter spacing and `/licenses` (#218) | Merged (batches #214, #222). Follow-ups in "Still open" |
| P2.10 | Web Download as `.tinydoc` and `.md` (#213). The `.tinydoc` is the shared `TINYDOC2` file (`lib/tinydoc/format.ts`, seam S8) | Merged (batch #222) |
| P2.11 | Find and replace (#158) | Merged (batch #184) |
| P2.12 | Part 1 (#156): the engines and print stylesheet. Part 2 (#179): the paste hook. Surfaces (#209): ⋯ › Block (move up, move down, duplicate), ⋯ › Document (word count, print), the palette, the phone's Aa sheet and the one-time paste hint | Merged (batches #180, #184, #222) |
| P2.13 | Right-to-left document blocks: `dir="auto"` per block, Text direction in Align ▾, a stored `dir` override (#220) | Merged (batch #222). Follow-ups in "Still open" |
| Markdown paste guard | Linear tokenizers (`extensions/markdown-linear`) and a cost backstop, so pathological text pastes as plain text instead of freezing the tab; two `bun patch`es of Tiptap (3.35.1 since #225) (#217). Paste rules capped per textblock and per paste (`extensions/paste-rule-budget`, #219). Markdown converted in a Web Worker with a 150 ms deadline (`lib/markdown/paste-worker.ts`, #221) | Merged (batch #222) |
| A1 | Shared asset core (image store §9), on the §6.2 fallback until U1 (#166) | Merged (batch #178) |
| W2 | Web library storage on IndexedDB, behind `NEXT_PUBLIC_LIBRARY=0` (#150) | Merged dark (batch #174) |
| L0 | Translation-ready foundation (#153) | Merged (batch #174) |
| P4.1, P4.2a–d | Share server, behind `HOCUS_SHARES=off` (#151) | Merged dark (batch #178) |
| Seams | The tolerant link-fragment parser (S1b, #199), the HKDF label registry (S1c, #201), share deep links that keep their server (S5b, #202), the `TINYDOC2` writer (S8, in #213) | Merged (batches #214, #222). Nothing joins shares yet (P4.5) |
| P4.9 | Comments core (#162). It registers `comment.add` (`lib/editor-actions/comment-actions.ts`), offered only in an editor marked with `setCommentGate` | Merged dark (batch #178) |
| M20 | Phone keyboard inset (#157) | Merged (batch #178) |
| Q1, Q5 | Seeded test fixtures and the nightly streak tracker (#152) | Merged (batch #174) |
| Q7 | The `firefox` Playwright project, nightly in 4 shards (#215) | Merged (batch #222). Informational (`continue-on-error`, outside the streak) until it has a green week. The web library's per-PR `browsers` job waits on W2's library specs |
| LK1 | Document links core (#154) | Merged (batch #187) |
| LK4a | The headless derive and the derive queue (#192); the queue runs in the packaged app's library window, through `derive.next`/`derive.put`/`derive.release` (#206) | Merged (batches #214, #222) |
| OF1 | Analytics compiled out of the desktop build, asserted by `build:desktop` (#194) | Merged |
| OF2 | Embeds and remote media wait for a click on desktop (#204) | Merged (batch #214). Remote images' Load (the per-document consent) is a P2.9b follow-up |
| Bubble redesign | P0, the plugin-free controller (#130). P1–P4 in one PR (#183): bubble v2, quick insert, the grouped ⋯ (BQ4), the phone Insert sheet | Merged (batch #187). P5 waits on P4.10 |
| Heading extensions | Fold, filter, drag and scale import only each other, `@tiptap/*` and `@floating-ui/dom` (#196) | Merged (batch #214) |
| CI | Shards, one gate check, merge queue support (#141); `main` runs never cancelled (#143); shards packed by duration (#175); drafts run checks only (#176); the desktop shell gate (#182); four shards, two perf jobs, parallel unit tests (#186); shard timings smoothed across runs (#188); nightly starts again and the docs.plus update gets its desktop check (#193) | Merged. The merge queue is on, and `Desktop shell (gate)` is a required check |
| Security | Web links only to https, http and mailto (#168); Bun 1.4.5 (#160) | Merged (batches #178, #187) |
| Ops | Retention purge on (#138), after four dry runs (2026-11-19 to 2026-11-22) | Merged (batch #139) |
| Docs | Phase 2 status (#144); offline data model revision (#159); links UX review (#163); smart chips (#167); link card (#173); plans and specs synced with `main` (#195) | Merged |

## Still open (2026-11-30)

Checked against `main` at `c57b825`.

**Gate 2, waiting on the owner:**
- The M1 and Windows typing runs and the IME checks (#107–#109).
- The manual quit check after typing, with ⌘Q and Alt+F4, on all three OSes (#207).
- The real-device phone checks (M18).
- Code signing enrolment (D-U-N-S, Apple Developer, Windows signing), the
  trademark search (D33), `PRIVACY_CONTACT`, and DNS for the separate web
  library origin (D11).
- Naming the internal testers.

**Engineering:**
- **#223:** on Windows, quitting during a daily copy can pass the 2 s
  shutdown budget.
- **T22 typing ratio:** the typing p95 while the derive queue drains
  (`T22_TYPING=1`) still needs a run on a quiet machine.
- **Tiptap 3.35:** done in #225 (replaces #191): every `@tiptap/*` package on
  3.35.1 and y-tiptap 3.3.1, with the three Tiptap patches re-made unchanged,
  and the daily update workflow now fails when a patched package is held back
  or a patch no longer applies.
- **Upstream issues:** drafted in the bodies of #217 (Tiptap and marked
  tokenizers) and #219 (paste rules). The owner files them.
- **The paste-cost cap and the specs:** #217's test pastes the first
  64 KiB of every spec and `tests/TESTING.md`. The architecture spec sits at
  a cost of 984,303 against `MARKDOWN_PASTE_MAX_COST` (1,000,000), so a long
  edit there can fail it (#222 split two paragraphs to fit).
- **P2.9c-2 follow-ups:** per-document width on desktop (`doc_view`, the
  popover's "This document" section), the palette's prefs actions
  (`lib/editor-actions/prefs-actions.ts`) and the Arabic and Hebrew fallback
  faces (§5.13).
- **P2.13 follow-ups:** « » by script in the smart-quotes gate, and the
  heading fold, drag and filter gutters on the start side of RTL headings.
- **OF2 follow-up:** Load for remote images, with the per-document consent,
  in P2.9b's scope.
- **P2.9b follow-ups:** the readable backup folder (the mirror), Restore
  from backup… and Export all….
- **LK4:** the hovercard and Linked from UI on top of LK4a.
- **P2.5b, LJ1, B0:** the direct renderer-to-storage-worker port,
  `library.json` v1 (only `lib/library-format/fields.ts` exists) and the
  long-document spike.
- **Phase 3 (P3.1–P3.5):** the release workflow, signing, the update feed,
  support and docs, and the privacy-policy update.

**v1 specs not started:** the comments UI (P4.10 on; bubble P5 waits on
it), the web library W3–W12, LK2–LK5, onboarding, phones M19 on, and i18n
L2.

## Decisions made while executing

Each was made by the coordinator under the owner's delegation, unless marked
as the owner's own.

- **D-A1 stays "keep the storage worker"**, provisional until the owner's M1
  and Windows typing runs (#107, #108).
- **Daily copy (P2.6 decision 5): a batched table copy in a terminable
  `worker_thread`,** not `VACUUM INTO`. `VACUUM INTO` can't be interrupted, and
  it held a Windows quit for about 9 s. The copy runs inside one read
  transaction, keeps the schema verbatim, and runs `integrity_check` before an
  atomic rename. A quit deletes the partial file. The upgrade path, now that
  P2.5 exists, is `VACUUM INTO` in an Electron `utilityProcess`, recorded in
  the architecture spec.
- **Editor-chunk ledger.** P2.2 is recorded at +294 B and P2.1c at +275 B
  (details spec §1 rule 5, citing risk K14). The owner later approved three
  more lines on 2026-11-22: P2.12's paste hook (152 B, #179), the bubble and
  quick insert work (26 B, #183) and P4.10 (420 B, not yet spent).
  `EDITOR_CHUNK_LEDGER_BYTES` was 2,231 B then; it is 5,117 B after wave 2.
  **Superseded the same day by the
  owner:** byte budgets no longer block features or need approval. A PR that
  grows the editor chunk measures the growth, records a ledger line and
  raises the fence by the same amount (`AGENTS.md`, "Editor-chunk budget").
- **Bubble redesign:**
  - The owner approved the design "as recommended" (#124), and P1–P4 as
    built at the design review ("Approve all as recommended", spec §13.5).
  - Turn into → Text inside a list or quote unwraps it.
  - P3.2 (Page width ▸) is dropped; P2.9c-2 owns all page-width UI.
  - P5 waited on P4.9. P4.9 has merged and registers `comment.add`, so P5
    now waits on the comments UI, P4.10.
  - P1–P4 shipped together in #183 (the review's decision 1), not in the
    planned order P3.1, P2, P4, P1.
- **P2.9c-1 ships with no on-screen controls.** Existing visitors see the
  `classic` state, pixel-identical to `main`. P2.9c-2 adds the Page popover.
- **The dev bridge is a stand-in.** The `local` project proves the renderer
  over `MemoryDocLibrary`, not the real IPC path. The differences are listed
  in architecture §11.
- **Land dark.** Server and library features (P4.x, W2, later S-A1) ship
  behind flags that default to off, with a test pinning each default, because
  every merge deploys.
- **Retention purge on** (the owner's decision, #138). Every run backs up
  before deleting.

## How work merges

- Reviewed PRs merged through `integrate/…` branches, so CI ran once.
  GitHub then marks each included PR merged.
- `main`'s CI used to cancel an in-progress run on a newer push. #143 stops
  that: started `main` runs always finish.
- The merge queue is on for `main` (ruleset, since 2026-11-22 09:55 UTC).
  Waves 1 and 2 (#214, #222) were `integrate/…` batches put through it. The required
  checks are `Lint, typecheck, unit tests, build`, `Playwright (Chromium)`
  and `Desktop shell (gate)`. Queue PRs instead of building batches by hand.
- Every non-trivial PR gets an independent staff review: security for
  transport, Electron and the server; ProseMirror and Yjs for the editor.
  Visible UI also needs the owner's design review with screenshots.

## Waiting on the owner

The owner's Gate 2 items are listed under "Still open". Done since
2026-11-22: the merge queue is on, and the bubble P1–P4 design review
approved everything as recommended. The page-width entry left the bubble
work (P2.9c-2 owns it). The bubble work got its own 26 B ledger line; OB2's
10 B line is still listed on its own (details spec §1 rule 5).

## Estimates (head-of-engineering review, 2026-11-22)

Not re-estimated on 2026-11-30.

| Milestone | Estimate | What decides it |
|---|---|---|
| Gate 2: unsigned internal builds | About 2027-01-11 | Four preference PRs in a row, each with a design review |
| Gate 3: signed builds for 10 testers | About 2027-02-22 | Signing enrolment and the trademark answer |
| v1 | About early May 2027; stable about July | About 220 owner-hours at about 10 a week |
