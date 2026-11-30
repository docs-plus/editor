# Desktop plan: Phase 2 status and coordination decisions (2026-11-22, updated 2026-11-30)

A snapshot for anyone joining the desktop and local-first work. The plan itself is
[`2026-11-15-desktop-local-first-design.md`](../specs/2026-11-15-desktop-local-first-design.md) (v8);
its §8.4 tables define every PR row named here. This file records where each row
stands and the decisions made while executing it. It does not change the plan.

The 2026-11-30 update checks every row against `main` at `44d48d8` (batch #190).
Merge batches #139 to #190 landed on 2026-11-22.

## Where things stand

Production auto-deploys `main` after green CI (`AUTO_DEPLOY=on` since 2026-11-17).
The last Deploy workflow run, on 2026-11-22 at 16:21 UTC, deployed `44d48d8`
(batch #190). No commit has reached `main` since.

"Batch #n" is the `integrate/…` PR that merged the row. GitHub marks the
included PRs merged; a few show as closed (#162, #177, #188) but their code
is on `main` through the batch.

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
| P2.5 | Electron shell (#135), with the security-review fixes. Link and deep-link hardening after the review (#181). The `Desktop shell (gate)` check (#182) | Merged (batches #178, #184). Linux spellcheck stays off (#100, open) |
| P2.6 | SQLite storage worker (#125); daily copy in a terminable thread (#128) | Merged |
| P2.6 fix | Windows: close the copy's files before deleting the partial (#140) | Merged (batch #147) |
| P2.6d, P2.6e, P2.6f | Library format 2 and the relationship layer (#170); the P2.7b `LibraryIndex` port on SQLite (#171); repair and rebuild (#172). Lock waits and derived rows at `synchronous=NORMAL` (#185); the power-cut test (#189) | Merged (batches #180, #184, #187, #190). Nothing in the app uses P2.6e yet (see "Still open") |
| P2.6b, P2.6c | Desktop asset storage, inline-image migration | Not started. A1 and P2.5 have merged |
| P2.7a | Files sidebar, Quick Open, Move to… in `components/library/` (#132) | Merged (batch #139) |
| P2.7b | List views, sort, filters, tags (#148); new documents join Recent at once (#177) | Merged (batches #174, #180) |
| P2.8a | Headless schema module, Markdown export, filename cleaning (#146) | Merged (batch #164) |
| P2.8b | Import, open a backup, Show in Finder | Not started. P2.5 and P2.8a have merged |
| P2.9c-1 | Page engine (`lib/prefs/`), no on-screen controls (#161) | Merged (batch #178) |
| P2.9c-2, P2.9a, P2.9b | Page UI, window chrome, backups | Not started. P2.9c-1 and P2.5 have merged |
| P2.11 | Find and replace (#158) | Merged (batch #184) |
| P2.12 | Part 1 (#156): block move and duplicate, the Markdown paste rule, the word count engine (E3), print stylesheet, all at 0 B of editor chunk. Part 2 (#179): the paste hook, on its owner-approved 152 B ledger line | Both parts merged (batches #180, #184). Row open: the one-time paste hint and every surface (see "Still open") |
| A1 | Shared asset core (image store §9), on the §6.2 fallback until U1 (#166) | Merged (batch #178) |
| W2 | Web library storage on IndexedDB, behind `NEXT_PUBLIC_LIBRARY=0` (#150) | Merged dark (batch #174) |
| L0 | Translation-ready foundation (#153) | Merged (batch #174) |
| P4.1, P4.2a–d | Share server, behind `HOCUS_SHARES=off` (#151) | Merged dark (batch #178) |
| P4.9 | Comments core (#162). It registers `comment.add` (`lib/editor-actions/comment-actions.ts`), offered only in an editor marked with `setCommentGate` | Merged dark (batch #178) |
| M20 | Phone keyboard inset (#157) | Merged (batch #178) |
| Q1, Q5 | Seeded test fixtures and the nightly streak tracker (#152) | Merged (batch #174). Q7 is not started |
| LK1 | Document links core (#154) | Merged (batch #187) |
| Bubble redesign | P0, the plugin-free controller (#130). P1–P4 in one PR (#183): bubble v2, quick insert (Suggested, the "/" hint and footer, the `+` on empty lines), the grouped ⋯ (BQ4), the phone Insert sheet | Merged (batch #187). P5 waits on P4.10 |
| CI | Shards, one gate check, merge queue support (#141); `main` runs never cancelled (#143); shards packed by duration (#175); drafts run checks only (#176); the desktop shell gate (#182); four shards, two perf jobs, parallel unit tests (#186); shard timings averaged across runs (#188) | Merged. The merge queue is on, and `Desktop shell (gate)` is a required check (ruleset, 2026-11-22) |
| Security | Web links only to https, http and mailto (#168); Bun 1.4.5 (#160) | Merged (batches #178, #187) |
| Ops | Retention purge on (#138), after four dry runs (2026-11-19 to 2026-11-22) | Merged (batch #139) |
| Docs | Phase 2 status (#144); offline data model revision (#159); links UX review (#163); smart chips (#167); link card (#173) | Merged |

## Still open (2026-11-30)

Checked against `main` at `44d48d8`. Nothing below is built.

- **The desktop library is not wired into the packaged app.**
  `components/desktop/desktop-root.tsx` still opens one document per window
  ("The library UI (P2.7) replaces the single document"). The IPC contract
  (`desktop/shared/ipc-contract.ts`) has only `index.create` of the
  `index.*` channels. P2.6e's `RpcLibraryIndex`
  (`lib/platform/desktop/library-index-rpc.ts`) is used only by tests and
  the storage harness. The P2.6e CHANGELOG entry says "the composition root
  (P2.5) wires it in". P2.5 has merged and does not, so read that as still
  to do. The old entry is left as written.
- **P2.9c-2:** the Page popover and every page-width control.
- **P2.9a, P2.9b:** window chrome and menus; backups and the mirror.
- **P2.8b:** import, open a backup, Show in Finder.
- **P2.6b, P2.6c:** desktop asset storage and the inline-image migration.
- **LK4a:** `lib/headless/derive.ts`, the derive queue and `derive.put`.
- **P2.12 surfaces:** word count and block move have no menu entry, ⋯ item
  or sheet. `lib/word-count.ts` and `extensions/block-move/` have no caller
  in the app. The one-time paste hint is not built.
- **P2.10:** Download on the web.
- **OF1:** analytics off on desktop. `app/layout.tsx` still renders
  `<GoogleAnalytics />` with no `APP_TARGET` check.
- **Q7:** the `firefox` project and the per-PR browsers job.
- **P2.13:** right-to-left documents (its exit depends on Q7).
- **OF2:** the offline placeholder for embeds.
- **P2.5b:** the direct renderer-to-storage-worker `MessageChannelMain` port.
- **LJ1:** `library.json` v1. Only the platform-only field list exists
  (`lib/library-format/fields.ts`, from W2).
- **B0:** the long-document spike.
- **P4.10:** the comments UI. Bubble P5 (the 💬 icon) waits on it.
- **Linux spellcheck** stays off until bundled dictionaries are proven
  offline (`desktop/main/spellcheck.ts`, issue #100).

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
  `EDITOR_CHUNK_LEDGER_BYTES` is 2,231 B. **Superseded the same day by the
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
- The merge queue is on for `main` (ruleset, 2026-11-22). The required
  checks are `Lint, typecheck, unit tests, build`, `Playwright (Chromium)`
  and `Desktop shell (gate)`. Queue PRs instead of building batches by hand.
- Every non-trivial PR gets an independent staff review: security for
  transport, Electron and the server; ProseMirror and Yjs for the editor.
  Visible UI also needs the owner's design review with screenshots.

## Waiting on the owner

- Code signing enrolment (D-U-N-S, Apple Developer, Windows signing).
- The trademark search (D33).
- `PRIVACY_CONTACT`.
- DNS for the separate web library origin (D11).
- The M1 and Windows typing runs and the IME checks (#107–#109).
- The real-device phone checks (M18).

Done since 2026-11-22: the merge queue is on, and the bubble P1–P4 design
review approved everything as recommended. The page-width entry left the
bubble work (P2.9c-2 owns it). The bubble work got its own 26 B ledger
line; OB2's 10 B line is still listed on its own (details spec §1 rule 5).

## Estimates (head-of-engineering review, 2026-11-22)

Not re-estimated on 2026-11-30.

| Milestone | Estimate | What decides it |
|---|---|---|
| Gate 2: unsigned internal builds | About 2027-01-11 | Four preference PRs in a row, each with a design review |
| Gate 3: signed builds for 10 testers | About 2027-02-22 | Signing enrolment and the trademark answer |
| v1 | About early May 2027; stable about July | About 220 owner-hours at about 10 a week |
