# Changelog

All notable changes to TinyDocy. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). TinyDocy is deployed
continuously from `main`, so entries are grouped by merged pull request rather
than by version number. Each entry lists anything an operator has to do when
deploying it. Tagged releases (`vX.Y.Z`, from v0.1.0) bundle the entries merged
since the previous tag.

## [Unreleased]

### Changed: a document may grow to 8 MiB, inside a memory budget for the server (#534)

#### Changed

- **Production's per-document cap is 8 MiB, up from 2 MiB** (owner,
  2026-12-08, instead of the near-cap warning in #511). Paste-and-clear
  cycles grow a document with its history (40 cycles of an 8 KiB paste
  store 2 MiB), so a document that turned read-only near 2 MiB now keeps
  taking edits; past 8 MiB it is refused as before (`document_too_large`,
  the read-only notice and **Copy to a new document**). `make dev`, the
  nightly colour soak and the `doc-near-cap` fixture (now 7.6 MiB) follow
  production.
- **The frame and outbound buffer caps follow the document caps.**
  `HOCUS_MAX_PAYLOAD_BYTES` defaults to the largest document cap plus
  64 KiB (at least 2 MiB; 8,454,144 B in production) and
  `HOCUS_BACKPRESSURE_LIMIT_BYTES` to twice that (at least 8 MiB). A
  client sends a whole document as one frame (Copy to a new document, a
  share's first upload, a large paste) and receives one on its first sync.
  With the 2 MiB frame cap, a 3 MiB paste never reached the server: the
  socket closed with 1009 and reconnected about 160 times a minute, which
  the throttle bans. A copy of a document with 4.4 MB of content now
  uploads in one frame. Hocus warns at startup if the frame cap is set
  below the largest document cap.
- **A memory budget for every loaded document together**
  (`HOCUS_MAX_LOADED_DOC_BYTES`, off by default, 32 MiB in production).
  The size cap is per document, so without it a few connections holding
  hostile documents could grow Hocus without bound: one 8.28 MB update of
  193,000 one-letter paragraphs takes Hocus from 54 MiB to about 1 GiB.
  Past the budget, Hocus refuses to load another document and refuses
  edits that add content, with reason `server_busy`; deletions pass, and
  the tab list and Playground are outside it. Clients stop instead of
  reconnecting: the editor turns read-only with "The server is busy right
  now…" and **Reload**; the `/s/` page retries with its backoff and pauses
  with Retry after five refused edits; desktop live share pauses as busy
  and retries with its backoff.
- **Production allows 12 sockets per IP, down from 30**
  (`WS_SOCKETS_PER_IP`). Bun holds a whole frame, up to the 8 MiB frame
  cap, before Hocus sees it, so each socket can pin one: 30 sockets from
  one address holding unfinished frames took Hocus to 292 MiB. A browser
  tab multiplexes every document on one socket.
- **Only an Auth frame stops a new socket's auth timer.** Any complete
  frame used to, so a socket could clear it with one junk frame.
- **Bundle ledger:** +61 B gz on the editor chunk group with production's
  flags, +62 B in the default build (the `server_busy` notice in
  `DocumentNotice`). Clean builds on `main` at 9f0973c, then the branch:
  production's flags 424,471 → 424,532 B, default 416,368 → 416,430 B.
  `EDITOR_CHUNK_LEDGER_BYTES` 31,301 → 31,362;
  `EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES` 8,102 → 8,101.

#### Measured

On a local Hocus and Next dev at the new cap (Chromium, macOS, Bun 1.4.5):
a 7.5 MiB stored document of 63,000 short paragraphs opened in a fresh
browser in 3.2 s (editor shown) and 3.5 s (server synced), loaded from
SQLite and synced to a fresh client in 0.3 s, and a second window saw
edits both ways. It took Hocus from about 50 MiB to about 450 MiB RSS.
One store of it costs about 75 ms (encode plus the load check). A
document grown to 2.8 MB by paste-and-clear cycles stayed editable. The
guard counts every update since the last store, so pasting several MiB
within one store window (at most 10 s) is still refused below the real
size. With the 32 MiB budget, hostile documents (8.28 MB of one-letter
paragraphs each) took Hocus to 1,937 MiB RSS with three and 2,513 MiB
with four; the fifth was refused (`server_busy`) and RSS stayed there.

#### Deploy

`scripts/deploy.sh` restarts `editor-hocus` from `ecosystem.config.cjs`
with `--update-env`, which applies the new values: `MAX_DOC_SIZE_BYTES`
(8388608), `HOCUS_MAX_LOADED_DOC_BYTES` (33554432) and
`WS_SOCKETS_PER_IP` (12), plus the frame and buffer defaults. Nothing
manual, but:

- **Size the memory budget to the host.** Hocus spends about 60x a
  document's encoded size on ordinary text and up to about 130x on a
  hostile shape, so 32 MiB means about 2.5–4 GiB of Hocus RSS at worst.
  The host is shared with other services: lower the budget in
  `ecosystem.config.cjs` if that is too much
  (`docs/operations/abuse-guardrails-runbook.md`).
- Don't set `HOCUS_MAX_PAYLOAD_BYTES` or `HOCUS_BACKPRESSURE_LIMIT_BYTES`
  on the host.
- Watch Hocus's memory after the deploy: PM2's `max_memory_restart: 256M`
  for `editor-hocus` measures only the `bun run hocus` wrapper, not the
  server, so it neither restarts nor bounds the server.
- Disk: with up to 2,000 documents (`MAX_TOTAL_DOCUMENTS`) and 2,000
  shares (`MAX_TOTAL_SHARES`) at 8 MiB each, the database can reach about
  32 GiB, up from 8 GiB, and the purge's backups copy it: a dated
  `VACUUM INTO` copy each day kept 14 days, plus `db-first.sqlite` kept
  forever. A purge writes the new copy before it deletes the oldest, and
  a 14-day-old copy survives when the run 14 days earlier started later in
  the day, so at its peak the disk holds the live database and up to 16
  dated copies: about 17 × 32 GiB ≈ 544 GiB at worst, plus
  `db-first.sqlite`.
- **Check free disk on the host before deploying**, against that worst
  case.

### Fixed: a key pressed as a library dialog closes keeps its focus (#544)

#### Fixed

- **The library took focus back a frame after Quick Open, Move to… or a
  row's menu closed**: `focusSoon` in
  `components/library/library-context.tsx` focused the old row on the next
  animation frame, even though Base UI had already returned focus. A key
  pressed in that frame (type-ahead or an arrow in the tree) was undone. On
  a loaded phone a frame can take 100 ms or more, and a CI run caught it
  with Work selected and Archive focused. It now focuses only when focus
  went nowhere (the body): a press outside on a browser where Base UI
  skips the return (Chrome on Android), or a return that failed. A new
  test in `library-sidebar.spec.ts` slows every frame to 450 ms and types
  straight after Esc; the axe test drops the frame wait #541 gave it.
- **Bundle ledger:** +19 B gz on the library chunk group (production's
  flags, 123,278 → 123,297 B); `LIBRARY_CHUNK_LEDGER_BYTES` 102,135 →
  102,154. Editor chunk unchanged.

#### Deploy

- Nothing to deploy.

### Fixed: the Linked-from row-cap unit test inserts its links in one commit (#542)

#### Fixed

- **Tests:** "Linked from past the row cap" (`format-2-ops.test.ts`) now
  inserts its 2,250 links in one commit instead of one each (about 450
  commits of setup instead of 2,700). Each commit waits for the disk, so
  the test took 0.3 to 1 s on CI, and once 5.4 s on a loaded runner,
  failing the required unit check past bun's 5 s default. It checks the
  same rows. No product code changes.

#### Deploy

- Nothing to deploy.

### Fixed: the library axe test types only after Quick Open's focus return (#541)

#### Fixed

- **Tests:** "axe finds nothing in the sidebar, Quick Open and Move to…"
  (`library-sidebar.spec.ts`) now waits, after Esc closes Quick Open, for
  the dialog to leave and two animation frames before it types "work" to
  reach the Work folder. Quick Open's dialog gives the row focus back as
  it unmounts, and `focusSoon` (`library-context.tsx`) focuses it again a
  frame later. In a merge-queue run that frame came late: the type-ahead
  had reached Work and `focusSoon` moved focus back to Archive, so the
  test failed both tries (Work selected, Archive focused). No product code
  changes.

#### Deploy

- Nothing to deploy.

### Fixed: the bubble's tab-switch listener test waits for the continue chip (#540)

#### Fixed

- **Tests:** "tab switch with the bubble open leaves no root and no
  listeners" (`selection-bubble.spec.ts`) now waits, up to
  `LAZY_CHUNK_TIMEOUT_MS`, for the continue chip's chunk before its first
  listener count. The chip's recorder adds a `visibilitychange` and a
  `pagehide` listener when that chunk loads on the first idle after the
  editor mounts; under `next dev` on a busy CI runner it loaded after the
  first count, so the second count read one more of each and the test
  failed both tries (#539's run). The last count polls for up to 5 s, for
  the last editor's recorder, which installs on its own first idle; a leak
  still fails. No product code changes.

#### Deploy

- Nothing to do.

### Fixed: the English strings snapshot lists "Toggle task" (#539)

#### Fixed

- **`i18n-english.spec.ts` failed on every local run**: #503 added the
  palette's "Toggle task" action without updating
  `tests/e2e/fixtures/i18n-english-strings.json`, and CI skips that spec
  outside `feat/l2-*` branches, so nothing caught it. The snapshot is
  regenerated (`UPDATE_I18N_SNAPSHOT=1`), and its only change is the one
  added line.

#### Deploy

- Nothing to deploy.

### Changed: every e2e first open of the palette waits for its chunks (#538)

#### Changed

- **Tests:** every first Alt+/ on a page in the e2e suite now waits up to
  15 s for the palette's search to take focus (`openPalette` in
  `tests/e2e/helpers/palette.ts`, `PALETTE_FIRST_OPEN_MS`) instead of
  Playwright's 5 s, and types only after it. The palette's chunks (about
  1.4 MB under `next dev`) can take past 5 s on a busy CI runner; a test in
  `rtl-interface-text.spec.ts` failed both tries in a merge-queue run that
  way. Covered: the i18n surface capture (`captureSurfaces`), the palette leak cycle, Document and Download from the palette,
  the Mermaid template, Comment and Comments in the web and library
  editors, Restore after Remove a format, the palette's chunk budget, and
  the opens after a failed palette or engine chunk comes back. The Recently
  closed menu, its own lazy chunk, waits `LAZY_CHUNK_TIMEOUT_MS` on its
  first open. Later waits keep their defaults; no product code changes.

#### Deploy

Nothing to deploy.

### Changed: the RTL palette test waits for the palette's first open (#537)

#### Changed

- **`rtl-interface-text.spec.ts` waited only 5 s for the palette**: a first
  open loads the palette's lazy chunk, which can take over 5 s on a busy CI
  dev server, and it failed both tries in #531's merge-queue run. It now
  uses `paletteFocus` (15 s) like every other palette first open. Batch 9
  also merges #530, #531, #532 and #533.

#### Deploy

- Nothing to deploy.

### Fixed: the iPhone nightly's print test no longer times out (#531)

#### Fixed

- **`Print on a phone` timed out on the nightly's Mobile WebKit job**: it
  typed 45 lines of about 26 letters (about 1,200 keys), and while the
  job's parallel workers share the runner's CPU, Linux WebKit types at
  21–25 ms a key, which ran past the 30 s timeout. The code before the
  overnight batches (1207a20) timed out the same way on a re-run and passed
  on retry once it ran alone, so it is CPU contention, not slower typing in
  the app; the job's 10 new phone tests made a quiet retry unlikely. The
  test now types `Line N.` in one action (about 70% fewer keys, the same
  45 paragraphs and pages) and is marked slow.

#### Deploy

- Nothing to deploy.

### Fixed: the Your formats tests wait for their lazy chunk (#533)

#### Fixed

- **Tests:** the first wait on Your formats after the Text style dropdown
  opens (the "Your formats" group, "Save selection as format…" and the
  Remove a format submenu, in `paint-format`, `toolbar-row` and `palette`
  specs) now allows up to 15 s (`LAZY_CHUNK_TIMEOUT_MS`, as #528 did for
  the "/" menu and shortcut sheet) instead of Playwright's 5 s. Your
  formats is its own chunk, fetched on the dropdown's first open, and
  under `next dev` on CI each new page fetches it again from a busy dev
  server: #530's CI ran past 5 s on both tries with the menu open and
  only the built-in styles drawn. The phone Aa sheet's formats ship in
  the phone bar chunk, which is on screen before the sheet opens, so its
  tests keep their timeouts.

#### Deploy

Nothing to deploy.

### Fixed: a repeated list item or quoted paragraph no longer pulls your caret after a collaborator splits or joins your block (#532)

#### Fixed

- **A collaborator's Enter before your caret in a list item sent your
  next keystroke to another item with the same text**: in a list
  `quickbrown` / `middle` / `quickbrown`, with your caret after `quickbr`
  in the first item, a collaborator's Enter after `qu` made your `!` land
  in the last item (`qu` / `ickbrown` / `middle` / `quickbr!own`). It now
  stays in your item (`qu` / `ickbr!own` / `middle` / `quickbrown`), also
  in a nested list, in a blockquote's paragraphs, and when a deletion
  across two items joins yours to the one before. Upstream's recovery
  matches a block by its text and recurses into lists and quotes, and
  #527's duplicate check compared top-level blocks by identity, but the
  split or join makes the whole list or quote a new node. The
  y-tiptap patch's `unchangedElsewhere` now compares the text block the
  recovery found with the old document's text blocks at any depth (one
  walk, only when the edit mapping found nothing), so an unchanged item
  with the same text is dropped as a duplicate. Top-level paragraphs
  behave as before.

#### Deploy

Nothing to do. The editor chunk group grows 8 B gz with production's
flags and 14 B in the default build (y-tiptap's sync plugin is eager),
measured with clean builds on `main` at 1b08ad9 (424,463 → 424,471 B and
416,354 → 416,368 B) and recorded in the D23 ledger:
`EDITOR_CHUNK_LEDGER_BYTES` 31,293 → 31,301 B and
`EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES` 8,108 → 8,102 B.

### Changed: `Bundle fences (production flags)` is a required check (#530)

#### Changed

- **The production-flags bundle check now gates merges**: the owner added
  `Bundle fences (production flags)` to the `Protect main` ruleset on
  2026-12-08, so editor-chunk growth with production's flags on can't merge
  without a ledger line. The deploy runbook, `tests/TESTING.md` and
  `AGENTS.md` now say so, as does the `ci.yml` header comment.

#### Deploy

- Nothing to deploy.

### Fixed: your caret stays before the same letter when a collaborator splits or joins its paragraph (#527)

#### Fixed

- **A collaborator's Enter or paste of paragraphs before your caret in
  your paragraph moved your caret to the end of the first half**: with
  your caret after `quick` in `quickbrown`, a collaborator's Enter after
  `qu` made your next keystroke give `qu!` / `ickbrown`, and a paste of
  `X` / `Y` there gave `qu!X` / `Yickbrown`. They now give `qu` /
  `ick!brown` and `quX` / `Yick!brown`. y-tiptap writes a split by typing
  one half's letters again in a new Yjs text, so Yjs left your caret at
  the split, and upstream's recovery kept it there.
- **A collaborator's Backspace at the start of your paragraph (or Delete
  at the end of the one before, or a deletion into it) sent your caret to
  the end of the document**: Yjs lost the caret along with the joined
  paragraph. It now stays before the same letter (`abcdqui!ckbrown`).
- The y-tiptap patch maps such a caret (and both ends of a selection)
  through the text blocks the change replaced and made around it, with a
  block boundary as one more token, using #520's edit mapping
  (`blockSplitOrJoined`, `blocksAround`). Another paragraph with your
  paragraph's old text no longer pulls the caret there (upstream's
  recovery matches a block by its text; an unchanged copy, found by
  identity among every old block, is dropped, `unchangedElsewhere`), and a
  paste or deletion of any size before the caret is mapped without a
  table. A remote keystroke inside your paragraph costs four extra node
  lookups. A split or join in a 50,000-character paragraph costs about 0.3
  ms more. On a new 10,000-case judge fuzz of splits, joins, pastes and
  cross-block deletions (a third with two paragraphs of the same text),
  2,448 cases are fixed and 127 got worse. Most of the worse cases are a
  caret inside a span the collaborator deleted, or repeated letters, where
  any of several places fits the change equally well. The in-block judge
  is unchanged (1 fixed, 0 worse in 10,000). Upstream has the same bug,
  and a repeated item in your paragraph's own list can still pull the
  caret (#529); the report is in
  `docs/upstream/y-tiptap-block-split-caret.md`.

#### Deploy

Nothing to do. The editor chunk group grows 935 B gz with production's
flags and 918 B in the default build (y-tiptap's sync plugin is eager).
This was measured with clean builds on `main` at aa6d3a7 with #526
(423,528 → 424,463 B and 415,436 → 416,354 B) and recorded in the D23
ledger: `EDITOR_CHUNK_LEDGER_BYTES` 30,358 → 31,293 B and
`EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES` 8,091 → 8,108 B. The library chunk
group is unchanged (123,279 B gz).

### Fixed: a folded Mermaid head stays on one row on phones (#526)

#### Fixed

- **A folded Mermaid block's head wrapped onto four lines at phone
  width** (#515): the package's head is a `1fr auto` grid whose second
  column keeps the labelled actions' width while they are hidden, so at
  390 px "Mermaid source · 3 lines hidden" got about 60 px and wrapped
  one word per line (a 56 px head instead of 32 px). The summary's column
  can now shrink and the summary truncates with an ellipsis, and a folded
  head whose content box is narrower than 480 px (504 px with its padding;
  a container query on the head, not the viewport) shows Syntax, Copy and
  Show source as icons on 24 px targets, each
  keeping its accessible name; touch keeps the package's 44 px icons. In
  a right-to-left page the English summary keeps its own direction, so it
  starts with "Mermaid" and still sits at the head's start, also in a
  list or quote whose stored direction differs from the page's; Firefox
  draws its ellipsis at the cut end too, and the whole summary column
  still unfolds. Open heads get the same icons, so the fold button keeps
  its shape and place under the pointer when it toggles. The Default page
  at 1280 px is unchanged (its 524 px head is pixel-identical to `main` in
  both looks, light and dark, both directions); narrower desktop pages at
  small text sizes, list items and table cells get the icons too (the
  480 px leaves room for wider system fonts). `mermaid-source-pane.spec.ts`
  covers 1280, 390 and 320 px in both looks, light and dark, left to
  right and right to left, and `mobile/mermaid-head-phone.spec.ts` the
  phone projects with 44 px targets. An upstream note for
  `@docs.plus/extension-mermaid` is in
  `docs/upstream/extension-mermaid-head-wrap.md`.

#### Changed

- **Bundle ledger:** +131 B gz on the editor chunk group in both builds
  (CSS). Clean builds on `main` at aa6d3a7 (batch 8), then the branch:
  production's flags 423,397 → 423,528 B, default 415,305 → 415,436 B;
  library unchanged (123,279 B). `EDITOR_CHUNK_LEDGER_BYTES` 30,227 →
  30,358; `EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES` stays 8,091 and
  `LIBRARY_CHUNK_LEDGER_BYTES` 102,135.

### Changed: the "/" menu and shortcut sheet tests wait for their lazy chunk (#528)

#### Changed

- **Tests:** the first open of the "/" menu and the keyboard shortcut
  sheet in a page waits up to 15 s (`LAZY_CHUNK_TIMEOUT_MS` in
  `tests/e2e/helpers/lazy-chunk.ts`) instead of Playwright's 5 s. Under
  `next dev` on CI every new page fetches the lazy chunk again from a dev
  server busy with the other workers' pages; that open usually took 1.3 to
  4.5 s and, after batch 8's timings re-packed the shards, ran past 5 s in
  #526's merge queue run and #527's CI. The review found no product bug:
  ⌘/ and "/" wait for the chunk and open when it lands, and production
  serves it prebuilt.
  Nothing to deploy.

### Changed: batch 8 lands #520, #519 and #521 on batch 7

#### Changed

- **Batch 8** merges the remote caret's edit mapping (#520, #496), the
  table column floor on phones (#519, #505) and the sankey floor on
  phones (#521, #507), since each edits this file's top and the ledgers.
  #519's narrow-column query is 29em of the page's text rather than
  25rem, so a large text size in a mid-width window gets the floor too
  (the re-check's finding; every desktop page is still left out). Clean
  builds of the batch: editor chunk group 423,399 B gz with production's
  flags (+1,100 B on batch 7) and 415,308 B in the default build
  (+1,117 B); library group 123,279 B (+3 B). Recorded:
  `EDITOR_CHUNK_LEDGER_BYTES` 30,227, `EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES`
  8,091 and `LIBRARY_CHUNK_LEDGER_BYTES` 102,135; each fence has 0 B left.
  The three entries below give each PR's growth measured alone.

#### Deploy

- Nothing to deploy.



### Fixed: a Mermaid sankey keeps its labels apart on a phone (#521)

#### Fixed

- **A sankey's node labels overlapped at phone width**: Pele lays a
  diagram out at its host's width and shrinks a sankey to fit (down to
  160 px), so in a 308 px phone column "Browsed trees 34" ran over "Left
  early 14" and labels crossed the next column's nodes. A sankey's host
  now keeps at least 480 px (wide enough for Linux's wider system font,
  which still overlapped at 440 px) and the diagram preview scrolls
  sideways instead; the page never scrolls, and the whole picture stays
  reachable. Desktop pages at their default text size already give the
  diagram more room; Compact at Narrow and the narrower pages at the
  smallest text sizes, where the same labels overlapped, get the floor
  too. Gantt and timeline stay as they were (they scale
  down or stack). Print fits the paper. The cause is in Pele's sankey
  fit; the upstream report is ready to file in
  `docs/upstream/pele-sankey-narrow-labels.md`.

#### Deploy

Nothing to do. The editor chunk group grows 60 B gz in both builds (CSS),
measured with clean builds on `main` at 646240c and recorded in the D23
ledger: `EDITOR_CHUNK_LEDGER_BYTES` 27,373 → 27,433 B;
`EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES` stays at 7,894 B. The library chunk
group is unchanged (123,273 B).

### Fixed: tables scroll sideways on a phone instead of splitting words (#519)

#### Fixed

- **A table with four or more columns split its words mid-letter on a
  phone** (#505: "Guid/es", "Plannin/g"): under `table-layout: fixed`
  cells ignore `min-width`, so at 390 px five columns were squeezed to
  68 px each and nothing scrolled. In a page column narrower than 29em of
  its text (every phone, a narrow desktop window, and a large text size
  in a mid-width window), a table is now never
  narrower than about 12 letters (`12ch` plus the cell's padding, so it
  follows the text size and font) for each column without a stored
  width, plus the stored widths (`setColumnFloor` in the table view
  counts them), and scrolls sideways inside its own wrapper; the page
  never scrolls. A container query on the table's wrapper decides, so
  desktop pages (Narrow at the smallest text size is 420 px) keep their
  layout: tables that fit draw exactly as before, with no sideways
  scroll. A table wider than the page through stored column widths now
  scrolls in its wrapper at any width instead of being cut off at the
  page's edge. Columns resized by hand keep their widths, and print
  still fits a table to the page. The classic phone metrics snapshot
  moves 24 px: its table no longer wraps words onto extra lines.

#### Deploy

Nothing to do. The editor chunk group grows 218 B gz with production's
flags and 237 B in the default build, measured with clean builds on
`main` at 646240c and recorded in the D23 ledger:
`EDITOR_CHUNK_LEDGER_BYTES` 27,373 → 27,591 B and
`EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES` 7,894 → 7,875 B. The library chunk
group is unchanged (123,273 B).

### Fixed: your caret follows a collaborator's edits on both sides of it (#520)

#### Fixed

- **A collaborator's change that edited text on both sides of your caret
  and added or deleted a hard break or smart chip in your paragraph put
  your next keystroke in the wrong place**: with your caret after `quick`
  in `quickbrown`, one change (offline edits arriving together) that
  typed `XY` at the start, a break after `qu` and `Z` before `wn` gave
  `XYqu⏎!ickbroZwn`; it now gives `XYqu⏎ick!broZwn`. The y-tiptap patch
  maps the caret's (and a selection's) offset through a diff of the
  paragraph's letters and inline nodes before and after the change, in
  as many places as the change edited, and keeps it where the edits that
  add and remove the fewest letters put it (`mapThroughEdit`, replacing
  #493's one-region `placeByTextOffset`).
- **The cases #493 made worse than before are fixed**: a caret before a
  break or chip whose Yjs anchor was rewritten, or at the start of a
  rewritten text, read as lost and fell back to a worse guess. Every offset
  is now checked against the change's cheapest readings first. On a 25,000-
  case fuzz judged against where the collaborator really edited, 1,827
  cases that #493 got wrong are right and 40 it got right are wrong: in
  36, the collaborator typed and deleted the same letter around the caret
  in one change, and in 4 deleted a break or chip and added one back,
  which no client can tell from the cheaper edit (pinned as a known
  limit). The comparisons for one restored selection (both ends of a
  range together) fill at most 65,536 table cells (`MAX_EDIT_CELLS`,
  about 0.2 ms); a larger change around the caret, such as a paste over
  more than about 120 characters, goes to upstream's recovery as before.
  The blocks' common start and end are found once per call, so a remote
  keystroke in a 50,000-character paragraph with a break costs about
  twice what it did before #493, not four times. Upstream has the same
  bug; the report is updated in
  `docs/upstream/y-tiptap-hard-break-caret.md`.

#### Deploy

Nothing to do. The editor chunk group grows 828 B gz with production's
flags and 829 B in the default build (y-tiptap's sync plugin is eager),
measured with clean builds on `main` at 646240c and recorded in the D23
ledger: `EDITOR_CHUNK_LEDGER_BYTES` 27,373 → 28,201 B and
`EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES` 7,894 → 7,893 B. The library chunk
group grows 2 B with production's flags (123,273 → 123,275 B), so
`LIBRARY_CHUNK_LEDGER_BYTES` is 102,129 → 102,131 B.

### Changed: batch 7 lands #514 and #517 on batch 6

#### Changed

- **Batch 7** merges the showcase seed (#514) and the task boxes' contrast
  and keyboard access (#517) onto batch 6 (#522: #513, #518, #492), since
  each edits this file's top and #517 the ledgers. Clean builds of the
  batch: editor chunk group 422,299 B gz with production's flags (+44,411 B
  over the baseline) and 414,191 B in the default build (+36,303 B);
  library group 123,276 B. Recorded: `EDITOR_CHUNK_LEDGER_BYTES` 29,127
  (#512's 39 B, #492's 1,070 B and #517's 645 B on batch 5's 27,373),
  `EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES` 8,108 and
  `LIBRARY_CHUNK_LEDGER_BYTES` 102,132. Both editor fences and the
  library fence have 0 B left.

#### Deploy

- See #514's entry: `PURGE_KEEP_DOCUMENTS` reaches `editor-purge` on the
  next deploy.

### Fixed: task boxes you can see and reach from the keyboard (#506, #503)

#### Fixed

- **An open task's box was nearly invisible** (#506): its border and fill
  were about 1.2:1 against the page in light and dark, so a list of done
  and open tasks read as "some items have boxes". The open box's border is
  now the editor's mid grey (`--tt-gray-*-a-500`): 4.0:1 in light and
  4.8:1 in dark, in the new look and `classic` (WCAG 1.4.11 asks 3:1).
  The done box and increased contrast are unchanged, and on paper every
  box prints with the done box's dark outline.
- **Tab on a focused task box indented the text instead of moving
  focus** (#503): the box's keys reached the editor, so Tab and Shift+Tab
  ran indent or list sink and lift on the block holding the hidden caret.
  A focused box now takes Tab and Shift+Tab as focus moves, Space toggles
  its task and keeps focus there (it used to jump to the old caret), and
  Escape puts the caret at the end of that task's first line.
- **The boxes are out of the Tab order**: the editor is one Tab stop (Tab
  indents inside it), so a long task list is never a run of stops, and
  before this only Shift+Tab from after the editor reached the boxes.
  Screen readers still reach and press them.
- **Mod+Alt+Enter toggles the task the caret is in** (⌘⌥Enter on macOS,
  Ctrl+Alt+Enter elsewhere), as one undo step of its own, also right
  after typing. Mod+Enter was taken (the line break, and leaving a code
  block). It is in the shortcut sheet under Lists and in the palette as
  Toggle task, but not in the "/" menu, which only makes blocks.
- The touch-target comment in `list-node.scss` no longer claims 24 px in
  `classic`, whose 18.4 px rows keep the target one line tall.
- `tests/e2e/task-list.spec.ts` checks each fix in Chromium and Firefox
  (each new test fails on `main`), with a unit twin in
  `tests/unit/extensions/task-item.test.ts`. Six Linux Chromium visual
  baselines (classic desktop light and dark, the compact page at each
  width) show the darker open boxes; only those boxes' pixels changed.
- Editor chunk group +667 B gz with production's flags (+415 B in the
  default build) and library group +4 B on `main` at 646240c; landed in
  batch 7 on batch 6 it measures +645 B (+399 B default) and +3 B, which
  the ledgers record (see the batch 7 entry).

### Added: the showcase seed (#514)

#### Added

- **The showcase seed's content** (`lib/showcase/content/`, spec
  `docs/superpowers/specs/2026-12-06-showcase-seed.md`): Thimbleleaf, a
  fictional six-person team about to launch a pocket field guide to city
  trees, and the eight documents of their workspace: a launch plan (the
  hub), a product spec, field research, an engineering design note, weekly
  sync notes, a 2027 roadmap, a Persian field guide and a beta
  retrospective. **The sandbox demo shows no comment threads and no smart
  chips:** the content authors both (threads with replies and resolved
  threads, chips between documents), but the sandbox server refuses them,
  so the seed checks the threads without writing them and turns chips into
  links. Media appear where the team would use them: the launch film's
  references (Blender Foundation open movies on YouTube and Vimeo, CC BY
  3.0) and temp music (Kevin MacLeod on Spotify, CC BY 4.0), music for the
  launch walks on SoundCloud (Scott Buckley, CC BY 4.0), the example post
  from X's own oEmbed docs, the Playground's illustration as a wireframe,
  and a generated video and chime bundled under `public/showcase/` (CC0,
  53 KB and 35 KB, regenerated by `bun scripts/showcase-media.ts`). Every
  embed, image and media src is listed in `lib/showcase/content/media.ts`
  with its licence and where that licence is stated. The sync note's
  sample payload uses rounded coordinates that point at no city.
  `buildShowcase()` returns it all as data for the writer, pure and
  deterministic, with UUID-shaped heading ids derived from each slug.
- **Coverage and validity tests** (`tests/unit/showcase/`): every document
  parses against the headless schema and needs no schema repair once in
  Yjs; every schema node and mark appears unless excluded with a reason
  (`inventory.ts`: only Loom, which has no verifiable openly licensed
  video, and the upload placeholder), and so does every feature on the
  inventory: heading levels, alignment, right-to-left blocks, every
  highlight, text colour and text size the toolbar offers (read from
  `lib/text-style-tokens.ts`, so a new token fails the test until it's
  shown), code languages, twelve kinds of Mermaid diagram, table spans and
  a resized column, a resized image, captioned embeds of each kind,
  bundled video and audio, and media wrapped left and right. Every embed,
  image and media src is one `media.ts` lists, and each bundled file
  exists and stays under 300 KB; every `showcase:` reference resolves;
  comment quotes occur once, within one block; each document stays under
  24 KiB of Yjs and all eight under 96 KiB.
- **`bun scripts/showcase-preview.ts [slug…]`** prints the showcase as
  Markdown through the headless export, with its comment threads.
  Screenshots, one top view per document in light and dark, plus the
  media sections (launch film, walk card, colour key, launch-walk music,
  shared post):
  `docs/design/showcase-seed/`.
- **`bun run seed:showcase`** (`scripts/seed-showcase.ts`,
  `lib/showcase/writer/`): an operator command that fills a sandbox with
  the showcase documents and lists them as tabs right after Playground.
  It checks everything before writing. `--dry-run` stops there and
  connects to nothing, so it needs no `--yes-remote` even for a remote
  server; writing to one does. It writes as an ordinary client. Document
  ids are derived from `--namespace` and the slug, and `--print-ids`
  prints them as a `PURGE_KEEP_DOCUMENTS` line. Content is replaced in
  place in one transaction, each write is confirmed by a sync check and
  read back, and connections are paced under Throttle. A closed showcase
  tab is reopened through the restore API, and `--reset` puts the tabs
  back in story order. Cross-document references become
  `?doc=<id>#<heading>` links. Runbook: `docs/operations/showcase-seed.md`.
- **`PURGE_KEEP_DOCUMENTS`** for the daily retention purge
  (`scripts/purge-retention.ts`): comma-separated exact document names it
  never deletes or tombstones, idle or closed (a kept closed document
  only loses its closure). Exact names only, so no visitor can name a
  document out of retention; invalid entries and any past the 64th are
  ignored and logged (`retention_purge_keep_ignored`), and every run logs
  the kept documents it skipped (`keptCount`, `keptNames`). Kept names are
  left out in the query, so they never take a batch's place. Production's
  `editor-purge` keeps the default-namespace showcase, and a unit test
  checks the list matches the seed.

#### Deploy

- The next deploy gives `editor-purge` its new `PURGE_KEEP_DOCUMENTS` env
  (`scripts/deploy.sh` runs `pm2 startOrRestart ecosystem.config.cjs
  --only editor-purge --update-env`); nothing else to do. Deploy before
  seeding production, or at least within 30 days of it, so the purge
  never reaches the showcase.
- `public/showcase/` (88 KB of media) ships with the build. The seed
  itself is an operator command and nothing runs it; see the runbook
  before seeding a server.

### Fixed: typing while a slow palette open loads goes to its search (#492)

#### Fixed

- **A slow first Alt+/ no longer splits keystrokes** (#476): while the
  palette's chunks load, what the writer types (Option and AltGr
  characters too, and a plain Backspace) is kept for its search, never
  put in the document, and the best match is highlighted once it opens.
  Keys are kept until the palette's first frame has put them in the
  search, so none typed while it lands is lost; a plain Enter, ↑, ↓,
  Page Up or Page Down typed before then is dropped and keeps the open,
  so nothing runs or moves unseen. Esc drops the open and what it kept.
  Any other local input drops the open, puts what was kept back in the
  document, inserted at the caret or after a selected range (which stays
  selected), so a cancel never loses or replaces a character, and does
  what it normally does: ← or →, a shortcut, a modified Enter or
  Backspace, a dead key or IME input, a click, a paste or dictation, an
  undo or redo (the text goes back after the undo, at the restored caret
  if the undo rewrote its block), a mark toggled at the caret, focus
  moving into another text field, or a tab switch (into the document
  left). A failed load puts it back too. The palette never lands later
  and takes focus mid-word. A collaborator's edit keeps the open. A wait
  past 400 ms says "Opening actions…" once, and its pill goes when the
  wait ends.
- **Editor chunk ledger:** +1,070 B gz with production's flags, +1,102 B in
  the default build (`EDITOR_CHUNK_LEDGER_BYTES` 28,443,
  `EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES` 7,862); the library chunk is
  unchanged. The hold is eager: it has to catch keys before the chunk
  arrives and give them back if it never does.

### Fixed: a desktop window whose first library load failed loads it later (#516)

#### Fixed

- **Desktop: a window whose first library load failed kept an empty
  sidebar all session.** When storage is slow at launch the index gives
  up on its first load after about 3.75 s of retries, and nothing tried
  again, so the sidebar stayed empty and a trashed document's notice said
  "Restore it to keep editing" with no way to restore until a relaunch.
  `RpcLibraryIndex` now loads again 5 s, 15 s and 30 s after the failure,
  then every minute, 10 tries in all (one load each, well inside the
  window's library budget), and at once when a "library changed" event
  shows storage answering. Closing or quitting the window, or a load that
  succeeds, ends the schedule and clears its timer; a window whose library
  loaded schedules nothing. The person hears of the first failure only.
  A change event and a scheduled try that overlap load once: each checks
  again when its turn on the chain comes, since two loads of a large
  library use about the window's whole budget. After a quit or close
  flush a change event starts no first load.
  Once the library loads, the sidebar fills and the library's Trash state
  takes over from the open-time flag (#480), so Restore works. A unit test
  drives the schedule with a fake clock, and an electron test brings the
  library up with `__tinydocyLibraryUp` after the first load failed.

#### Deploy

- Nothing to deploy. Desktop only: the web editor and library chunks
  don't change.

### Fixed: a trashed document reopened at launch is read-only from its first frame (#480)

#### Fixed

- **Desktop: a document in Trash that the app reopened at launch could take
  edits** while the window had no library lists to tell it the document
  was trashed. A window opens its document only after its first library
  load, but when that load fails (storage slow to answer at launch: the
  index gives up after its retries) the window opened the document with
  no lists, and the Trash check treated "not loaded" as "listed". Storage
  now answers with the document's content: `doc.open` returns a `trashed`
  bit, read from the same `docs` row the load already reads, and the
  shell records it before the editor can mount (`withTrashAtOpen` in
  `components/desktop/doc-listing.ts`). Until the library's first load is
  in, that answer decides: a trashed document shows the Trash notice and
  is read-only from its first frame; any other document is editable at
  once, with no extra call and no wait (0.0 ms from mount to editable in
  the new electron test). Once the lists load they decide, as before. A
  test-build hook, `TINYDOCY_TEST_LIBRARY_DOWN=1`, refuses library calls
  until a spec brings the library up; it folds out of release builds like
  the others.

#### Deploy

- Nothing to deploy. Desktop only: the web editor and library chunks
  don't change.

### Fixed: the Mermaid block's source pane no longer draws a code block inside it (#512)

#### Fixed

- **A folded Mermaid source left an empty band under its head, and an
  open one was a second bordered box** (#508): the code-block `pre` rule
  (margin, padding, border, radius, background) reached the Mermaid
  block's source `pre`, whose package rules are all `:where()`. The rule
  now skips it (`:not(:where(.mermaid-diagram__source > pre))`, same
  specificity as before), so folded, the head sits on the diagram (the
  gap was about 82 px) and open, the source fills the pane flush under
  the block's one border. Code blocks elsewhere are unchanged. The
  source's text stays at code size. `mermaid-source-pane.spec.ts` covers
  both looks in light and dark, plus Copy and Syntax. An upstream note
  for `@docs.plus/extension-mermaid` is in
  `docs/upstream/extension-mermaid-source-host-pre.md`.

#### Changed

- **Bundle ledger:** +39 B gz on the editor chunk group in both builds
  (CSS). Clean builds against `main` at 646240c: production's flags
  420,545 → 420,584 B, default 412,651 → 412,690 B; library unchanged
  (123,273 B). `EDITOR_CHUNK_LEDGER_BYTES` 27,373 → 27,412;
  `EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES` stays 7,894 and
  `LIBRARY_CHUNK_LEDGER_BYTES` 102,129. No visual baseline changes: the
  baseline fixture has no Mermaid block.

#### Deploy

- Nothing to deploy.

### Changed: batch 5 lands #493, #497, #501 and #495 together

#### Changed

- **Bundle ledgers for the batch** (`integrate/2026-12-06-batch-5`, on
  `main` at 5d5864d): the four PRs' lines below sum to +1,008 B gz with
  production's flags and +959 B in the default build. Together they push
  the production-flags build past the module count at which Turbopack
  writes every module id with one more digit (5 → 6, found in #497),
  which costs +631 B gz on the editor chunk group and +376 B on the
  library group with no code of its own; the default build, with fewer
  modules, stays at 5 digits. Clean builds of the batch: editor 420,545 B
  gz with production's flags and 412,651 B by default, library 123,273 B.
  `EDITOR_CHUNK_LEDGER_BYTES` is 27,373, `EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES`
  7,894 and `LIBRARY_CHUNK_LEDGER_BYTES` 102,129. The ledger lines in the
  PRs' own entries below were measured on their own and are superseded by
  these totals.

#### Deploy

- Nothing to deploy.

### Fixed: a collaborator's hard break before your caret no longer moves your next keystroke (#493)

#### Fixed

- **A collaborator's Shift+Enter earlier in your paragraph moved your
  next keystroke one place early** (#470): with your caret at the end of
  `quickbrown` and a break added after `qu`, typing `!` gave
  `qu⏎ickbrow!n`. A hard break (or a smart chip) takes a position but no
  text, and y-tiptap's selection recovery took the caret's new offset for
  a misplaced one and put it back at its old offset in the paragraph. A
  break near the end of the paragraph also moved the caret before it.
  The y-tiptap patch now keeps the caret's (and a selection's) offset in
  the paragraph's text when a collaborator adds or deletes inline nodes
  in it, and the side of the nodes it was on (the line, for breaks). Text
  the same change edits on one side of the caret is mapped through, as
  when offline edits arrive in one update (`placeByTextOffset`). In a run
  of one letter (`aaaa`, the `ll` in `all`), where that edit reads as
  before or after the caret, the caret goes where Yjs puts it only while
  the item it is anchored to survived. A small share of cases (about 0.5%
  of a 25,000-case fuzz) now land worse than before, where that check reads
  a deleted node or a rewritten text as lost; they and text edited on both
  sides of the caret in that one change are #496. Upstream has the same
  bug; the report is ready to file in
  `docs/upstream/y-tiptap-hard-break-caret.md`.

#### Deploy

Nothing to do. The editor chunk group grows 664 B gz with production's
flags and 643 B in the default build (y-tiptap's sync plugin is eager),
measured with clean builds on `main` at 80fec89 and recorded in the D23
ledger: `EDITOR_CHUNK_LEDGER_BYTES` 25,734 → 26,398 B and
`EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES` 7,216 → 7,237 B. The library chunk
group shrinks 1 B with production's flags (122,799 → 122,798 B), so
`LIBRARY_CHUNK_LEDGER_BYTES` stays at 101,655 B.

### Added: open a listed sandbox document from a `?doc=` link (#497)

#### Added

- **`<site>/?doc=<documentId>#<headingId>` opens that sandbox tab at that
  heading** (search-linking §4.8; the showcase seed writes these links).
  On load, once the shared tab list has synced, a listed id becomes the
  active tab as a tab click makes it, the caret goes to the end of the
  heading and the heading scrolls to the top (`goToHeading`), and `doc` and
  the fragment leave the URL (`history.replaceState`, the rest kept). An id
  that isn't listed or fails the app's id rules is ignored and stripped; a
  URL never creates, reopens or restores a document. The link wins over
  the Continue chip: a document opened at a heading this way gets no
  offer for that visit. The jump waits for the document's server sync, and
  the reader's first input (pointer, key, wheel, touch) or another tab
  drops it.
- **Following such a link inside a document switches tabs in place**: a
  click on the link opens its preview card (in reading mode too), and the
  card's link switches tabs with no load and no new browser tab.
  Mod-click, middle-click and every other link open a new browser tab as
  before; the sandbox now passes the editor a link host with only
  `navigate`, and the new tab honours the link on load.

#### Changed

- **Bundle ledgers:** the editor chunk group grows 30 B gz with
  production's flags (P) and 5 B in the default build (D), measured with
  clean builds on `main` at 80fec89: `EDITOR_CHUNK_LEDGER_BYTES` 25,734 →
  25,764 B, `EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES` 7,216 → 7,241 B. The
  library chunk group grows 1 B (122,799 → 122,800 B):
  `LIBRARY_CHUNK_LEDGER_BYTES` 101,655 → 101,656 B. The link hook lives in
  `editor-app.tsx` rather than a module of its own: one more module took
  the build past the point where Turbopack widens every module id by a
  digit (+623 B gz on the editor group). `main` with this change sits one
  module below that point, so the next change that adds a module pays it.

#### Deploy

- Nothing to deploy.

### Fixed: task-list checkboxes show again (#501)

#### Fixed

- **Task-list checkboxes were invisible in every editor** (the sandbox, My
  documents and desktop) since the Tiptap 3.33.0 update (2026-11-08), not
  only since 3.35.1 as #500 first thought. Tiptap's task item now hides the
  span inside the checkbox label with an inline style and keeps the
  checkbox's accessible label text there. Our styles drew the box and tick
  on that span, and the real input is invisible, so nothing showed.
- The box and tick are now drawn on the label (`::before` and `::after`),
  keyed on the item's `data-checked`, with the same size, colours, dark mode
  and right-to-left side as before, centred on the task's first line at
  every text size (the old offset sat the box about 5 px low in classic).
  A read-only editor still never toggles a task, and shows no pointer.
- Only the box takes a press. The invisible input lies over it, so Tiptap
  cancels its mousedown: in Firefox, a press in a right-to-left task list
  otherwise moved the selection and the click never reached the label. A
  press in the gap before the text or above the box places the caret like
  text instead of toggling (Firefox and WebKit also moved the caret
  there). On touch the target grows to 24 px wide and up to 24 px tall,
  never past one line.
- Done tasks stay apart from open ones in forced colours (a Highlight box
  with a HighlightText tick) and in print (the box's fill and tick print
  without background graphics). Increased contrast gives the open box the
  page's border colour (3:1 or better) and a 3 px focus ring.
- `tests/e2e/task-list.spec.ts` checks each of these, plus the accessible
  label and the focus ring, and passes in Chromium, Firefox and WebKit (now
  in the hand-run `webkit` project too). The Linux Chromium visual
  baselines were made while the boxes were missing; they now include them.
- Editor chunk group +274 B gz in both builds and library group +1 B, both
  recorded in the ledgers.

#### Deploy

- Nothing to deploy.

### Fixed: punctuation on the wrong side of English text in right-to-left menus (#495)

#### Fixed

- **English interface text keeps its punctuation at its end in a
  right-to-left interface** (#468, languages design §4.6): "Page…" no
  longer reads "…Page", nor "Already the last block." ".Already the last
  block". The shared primitives put each run of text in its own `<bdi>`
  (`isolateText`, `components/ui/isolate-text.tsx`): menu items, submenu
  triggers, checkbox and radio items, group labels and reason lines,
  tooltips, buttons, and dialog, sheet and popover titles and
  descriptions. The text takes its direction from its first letter and
  still starts at the interface's start, so a translated label reads right
  to left. The registry's menu labels, the palette's rows, Recently
  closed's note, the presence count ("1 user online"), the Page popover's
  hints and My documents' first run do the same. Labels from the registry
  now start at the row's right in RTL, like every other item, instead of
  next to the shortcut.
- **Placeholders**: the editor's hint renders inside FSI…PDI, and an
  input's hint in RTL takes its own direction (`unicode-bidi: plaintext`,
  Chromium and WebKit; Firefox ignores it there), so "Search actions…"
  keeps its "…" at its end.
- **Shortcuts and Markdown hints read left to right**: the palette's
  shortcuts ("⌘B", was "B⌘") and the tooltips' Markdown syntax.
- A disabled menu item whose label is plain text (Recently closed's
  "Nothing closed recently") now dims like the others: its text is an
  element, which the dimming rule reaches.

#### Changed

- **Bundle ledgers**, clean builds against `main` at 1207a20: the editor
  chunk group grows 40 B gz with production's flags and 37 B in the
  default build (`isolateText` in the eager tooltip and button
  primitives, and the placeholder's alternative text, 8 B), so
  `EDITOR_CHUNK_LEDGER_BYTES` is 25,774 and
  `EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES` 7,219 (details spec §1 rule 5);
  the library chunk group grows 97 B, so `LIBRARY_CHUNK_LEDGER_BYTES` is
  101,752.

#### Deploy

Nothing to do.

### Fixed: a share-stop unit test that raced a loaded runner (#502)

#### Fixed

- **`web-share-host.test.ts` waited a fixed 10 ms for a cross-tab stop
  message** and failed in a merge-queue run when the runner was busy (the
  message hadn't been handled yet). The two waits that expect a message now
  poll for it, up to 4 s, and the checks that expect no message wait for a
  read queued behind the listener's own instead of a fixed 10 ms, so a slow
  runner can't make them pass without testing anything.

#### Deploy

- Nothing to deploy: tests only.

### Changed: a Hocus that ignores sync checks is told in one round trip (#494)

#### Changed

- **Faster fallback when Hocus is rolled back alone** (#464, follow-up to
  #443's review): Hocus handles a connection's frames in order and a
  current one echoes a sync check before it reads the next frame, so when
  the acknowledgement of a frame sent after a check arrives before the
  check's echo, the server ignored the check. Sessions now count the
  frames Hocus acknowledges (`lib/sync/check-overtake.ts`) and send a
  two-byte empty update right behind each check until the connection's
  first echo, so on a Hocus older than #434 they fall back one round trip
  after reconnecting instead of after about 2.5 minutes of re-syncs (10,
  20, 40 and 80 s), each of which cost the server a sync step 2 over the
  whole document. A session counts only on a socket its provider was
  attached to as that socket opened, so an acknowledgement left over from
  an earlier session of the same document on a shared socket can't be
  taken for its own (#494 review). So after a Hocus-only rollback only
  the sessions attached across the reconnect get the fast fallback: every
  document opened later on that socket, including the first editor
  document of a fresh page load once the tab list has opened it, still
  takes the slow path (about 2.5 minutes), which stays as the backstop,
  as does any count that can't be trusted. A current Hocus, however slow its
  echo, never falls back. The abuse runbook's sync-check section explains
  why nobody else can trigger the fallback.

#### Deploy

- Nothing to do. Each connection sends one more two-byte frame until its
  first echo; Hocus applies it as a no-op and acknowledges it. Keep the
  guard's echo synchronous in `beforeHandleMessage` (runbook).

### Added: bundle fences on the build production ships (#491)

#### Added

- **`Bundle fences (production flags)`** (CI job `fences`): builds with
  `deploy/production.env` applied as `scripts/deploy.sh` applies it (as
  `.env.production.local`), on a runner of its own, and runs the editor and
  library chunk fences and the desktop-only code check on that build with
  `--production-flags` (`scripts/production-flags.ts` reads the file). The
  fences follow production's flags from now on; before, CI measured only the
  default build, with every dark feature off.

#### Changed

- **The ledgers count the build production ships.** Clean builds on `main`
  at 92cbe06 measured production's flags 1,716 B over the editor fence
  (+41,018 B against +39,302 B; the default build +33,802 B) and 79 B over
  the library fence (122,799 B against 122,720 B), from PRs that turned
  flags on with no line. Both are recorded: `EDITOR_CHUNK_LEDGER_BYTES`
  24,018 → 25,734 B, `LIBRARY_CHUNK_LEDGER_BYTES` 101,576 → 101,655 B.
- **The default build keeps a fence of its own:** the production fence less
  `EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES` (7,216 B, what production's flags
  add), so dark code can't grow it unrecorded either. A PR records its
  production-build growth as the ledger line and moves that constant by the
  difference between the two builds (details spec §1 rule 5).

#### Deploy

- Nothing to deploy. Owner: add `Bundle fences (production flags)` to the
  **Protect main** ruleset's required checks (recommended; deploy runbook,
  "CI checks and the merge queue").

### Added: W10's retry test and the first share's backup reminder (#486)

#### Added

- **The first share makes the backup reminder due at once** (web library
  §8.2): a share's secrets never go into a backup, so its content should.
  The library records its first live share once (`first_shared_at`), and
  the pill shows until the next Export all; only a snooze chosen after the
  share postpones it.
- **`SHARE_FAILED_TOKENS_WINDOW_MS`** (Hocus, default 60000): the window
  both failed-token limits count over. Under `NODE_ENV=production` it is
  floored at 60000, so it can only make throttling stricter.
- **Retry exit test** (`tests/e2e/library-share-retry.spec.ts`): a share
  over its failed-token limit refuses a joined browser as
  `share_unavailable`; it shows Paused, never Ended, keeps its link and
  reconnects by itself once the window passes. The sharing chip carries
  `data-connection` for it.

#### Deploy

Nothing to do: the window keeps its one-minute default. When sharing
turns on (`NEXT_PUBLIC_LIBRARY_SHARING=1`), the library chunk group
measures 122,035 B gz with comments on, 1,385 B over the library fence,
which CI measures with sharing off: the PR that turns it on adds that
ledger line and raises
`LIBRARY_CHUNK_LEDGER_BYTES` by the same amount.

### Added: add a live share to My documents (#478)

#### Added

- **Add to My documents** on the `/s/` page, next to Continue in browser,
  behind `NEXT_PUBLIC_LIBRARY_SHARING` with `NEXT_PUBLIC_LIBRARY` (both off
  by default). It opens the
  library's join address, `/library/join` (`/join` on the library's own
  host), with the share in the URL fragment only. The library clears the
  fragment from the address bar and history as soon as it reads it, asks
  before it stores anything, then opens the document syncing live.
- **W10's exit test** (`tests/e2e/library-share.spec.ts`): share from My
  documents, join in a second browser, edit both ways, stop sharing. It
  runs in the chromium project; CI's e2e build turns the flag on.
- A joined document's sharing chip has no Manage sharing: only the owner
  can stop or reset the link.
- Joining a share this library already holds opens its document, out of
  Trash if it was there; two tabs joining one link at once open the same
  document. If sharing didn't load, the page says so instead of dropping
  the link, and a build without sharing still clears a join link's secret
  from the address bar.

#### Deploy

Nothing to do: the flag is off. When `LIBRARY_HOST` is set, add the
library's origin to `HOCUS_SHARE_ORIGINS` and `HOCUS_ALLOWED_ORIGINS` (deploy
runbook, Production feature flags).

### Added: share live from My documents (#473)

#### Added

- **Share live from My documents**, behind the new build flag
  `NEXT_PUBLIC_LIBRARY_SHARING` (off by default): the open document gets
  **Share live**, a consent dialog, then the sharing chip with Copy link and
  Manage sharing (Reset link, Make view-only, Stop sharing), as on desktop.
  Every Live state uses desktop's chip copy, with "this browser" where
  desktop says "this computer".
- **The web share host** (`lib/platform/web/library/web-share-host.ts`)
  answers desktop's `share.*` calls in the page, so `useLiveShare`, the
  share flow and the sync driver (with its retry contract) run unchanged.
  Only the tab that writes the document shares it; a share half made by a
  closed tab is stopped by the next tab that holds that document.
- **The consent dialog** says that this browser keeps the only key that can
  stop the link, with Safari's 7-day line in a Safari tab (§8.3).
- **Stop-sharing key** (Q2 = a): Manage sharing › **Save a stop-sharing
  key…** copies the key or downloads it as a file, and asks for the new one
  after Reset link. **Stop a link with a key…** in the This browser card
  stops a link with a saved key, even after the browser lost the library.
- **Images:** the web never uploads them (production runs `HOCUS_ASSETS`
  read-only). The consent dialog says how many stay in this browser; a
  document's images already on the share are fetched, checked against
  their hash and stored in the library.
- **No request on open:** as desktop since #469, `share.info` answers
  from the switch the last Share found (on until one finds it off), and
  Share stays pressable while the server has sharing off, so each press
  asks again.
- My documents' CSP allows the Hocus socket and its HTTP origin only while
  the flag is on, and a production build shares only through the build's
  sync server (never the e2e hook's).
- **Across tabs:** the tab uploading a share holds a lock on it until it
  commits or cancels, and commits or cancels only the share it began, so
  a tab that took the document over with Edit here anyway can't stop that
  upload, and a late Cancel never ends the new writer's share. A share a
  closed tab left half made no longer blocks Share live in the tab that
  took over the document. Stop a link with a key in one tab takes the
  document's writer tab to Local; a tab believes that message only once
  the share is gone from its own storage.

#### Deploy

Nothing to do: the flag is off, and `deploy/production.env` now says so.
To turn it on, set `NEXT_PUBLIC_LIBRARY_SHARING=1` with
`NEXT_PUBLIC_LIBRARY=1` and `NEXT_PUBLIC_SHARES=1`, and make sure the
library's origin is in `HOCUS_SHARE_ORIGINS`. Without `LIBRARY_HOST` a
production build with it on fails unless
`LIBRARY_SHARING_ALLOW_SHARED_ORIGIN=1` is set too: on the sandbox's
origin a sandbox script could read every share secret, so that is the
owner's call. With it on, a production build also needs
`NEXT_PUBLIC_HOCUS_URL` (shares go only to the build's sync server).

### Added: one share client for desktop and the web library (#467)

#### Added

- **`lib/sharing/share-client.ts`:** going live, committing, cancelling,
  Reset link, Make view-only, Stop sharing, Stop syncing here and joining
  now live in one host-free module. Desktop main runs it over its storage
  worker (`desktop/main/share-service.ts` is now a thin adapter), and the
  web library (W10) will run it in the page.
- **`lib/sharing/share-keys.ts`:** a share's secrets made with WebCrypto:
  `e` and the owner secret from `crypto.getRandomValues`, tokens derived
  with HKDF `deriveBits`, and only the three SHA-256 hashes for the server.
  A test checks it against desktop main's Node derivation and the frozen
  S1c vectors.
- **`IdbSecretStore`** (`lib/platform/web/library/idb-secret-store.ts`): the
  web library's `remotes` store, with the checks desktop storage makes (one
  share per document, no template or trashed document, a status change or
  delete only for its own share id). Secrets are stored unencrypted, as the
  web library design §8.2 decides, and never exported.
- **`stopWithKey`:** stops a share with a pasted owner token (the
  stop-sharing key, Q2). A wrong key is refused, never read as stopped.

Nothing is visible yet: the web library's sharing UI comes in the next
pull requests, behind its own flag.

### Returning sandbox browsers move to the new page look (#453)

#### Changed

- **Owner decision (2026-12-06):** a browser that used the sandbox before
  the page settings shipped gets the new page look (Default) on its next
  visit, not the pixel-exact previous look (`classic`). New browsers
  already got it.
  - The boot script (`lib/prefs/boot-script.ts`) reads the `classic`
    marker that earlier builds wrote to `tinydocy-look` for every returning
    browser as missing and writes `new` in its place, before the first
    paint, so there is no flash of the old look and the move happens once.
  - A page style or setting chosen in Settings or the Page popover is a
    stored page slot, which always wins over the marker, so it stays as
    chosen. A browser that left the previous look and pressed its Undo
    can't be told apart from one that never chose, and moves too.
  - The previous look stays in the code under a new `classic-kept` marker,
    which nothing in the app writes yet; the e2e suites and the visual
    baselines seed it for the `classic` checks. Whether readers get a way
    back to it is an open owner question.
  - With storage blocked, or under `NEXT_PUBLIC_REMEMBER_CHOICES=0`, the
    page now shows Default instead of the previous look.
  - The e2e suites now run in the new look unless a test seeds
    `classic-kept` (`tests/e2e/helpers/look.ts`); the visual baselines are
    unchanged.
  - `BOOT_SCRIPT_SHA256` is gone: nothing used it, since the desktop and
    library CSPs hash the built page's inline scripts.

#### Deploy

- Client only. **Returning visitors' page look changes on their next
  visit:** text at 16 px with 1.6 line spacing in a 624 px card instead of
  15 px, 1.15 and 648 px. Those whose operating system asks for more
  contrast also get the high-contrast page (`data-contrast="more"`), which
  the boot script skips only in the previous look. Nothing to do on the
  host.

### Fixed: the caret stays in view after a long paste in the Default look (#481)

#### Fixed

- **After a long paste or insert, the caret could end up off screen.**
  Top-level blocks that have never rendered take an estimated height
  (`content-visibility: auto`), and ProseMirror scrolls to the caret using
  those estimates. A frame later the blocks near the screen render at their
  real height and push the caret down. The estimates fit the classic look,
  but a Default paragraph is about half as tall again, so after 40 pasted
  paragraphs the caret ended up as much as a screen below the visible area.
  Firefox showed it even with scroll anchoring on. In Chromium, scroll
  anchoring usually hid it.
- `CaretBlockVisible` now settles the scroll. After a scroll that moves the
  caret to another top-level block, it measures the caret's distance from
  the editor's top each frame. When layout moves the caret, it runs the
  scroll again, until the caret holds still for two frames (at most 12
  frames). Typing in the caret's block and a collaborator's change never
  start it. A wheel, touch or pointer press ends it: a scroll up renders
  blocks above the caret too, and the settle would otherwise pull the page
  back to the caret.
- Every look but classic estimates blocks in the page's own lines, so the
  estimates follow text size and spacing: 4 lines a paragraph (`4lh`),
  1 a heading (`1lh`), and `9em` for lists, quotes, code and tables.
  Classic keeps its rem values.

### Fixed: folder renames, moves, Trash and restore survive an immediate reload (#484)

#### Fixed

- **A library change could undo itself on reload:** renaming a folder,
  moving a document, or trashing or restoring one in My documents and
  reloading at once could bring back the previous state. The sidebar
  shows the change at once, but its save to IndexedDB was still in
  flight, and the browser aborts that save when the page unloads. On a
  production build the `library-backup-folder` "after a move, Trash,
  restore and folder rename" test failed 3 runs in 12.
  - The index now writes its unsaved changes to `localStorage` in
    `pagehide`, next to #479's document journal, and replays them when
    the library next opens, before it reads the rows
    (`lib/platform/web/library/idb-document-index.ts`).
  - Each index write stores a commit marker in the same transaction, so
    the replay applies only what never committed, and nothing at all when
    another tab has written since: it never brings back what another tab
    deleted or undoes a newer move.
  - Limits: any write by another tab since (even opening a document
    there) drops this tab's whole entry, and of two tabs that journaled
    against the same marker only the one replayed first applies. An entry
    over 256 K characters (a move of about 2,400 documents at once) is not
    kept. Entries carry a version and are checked field by field; a
    corrupt one is dropped and never stops My documents from opening.
  - Deploy window: a tab still on the code before this fix writes without
    the marker, so a newer tab's replay can undo a delete or move it made
    after the newer tab's last write. It closes once every tab reloads.

### Fixed: a rename in My documents survives an immediate reload (#479)

#### Fixed

- **A renamed document could come back with its old title:** renaming a
  document in the My documents sidebar and reloading at once could show
  the previous title again. The rename shows at once, but its save to
  IndexedDB was still in flight, and the browser aborts that save when the
  page unloads. On a production build the `library-route` rename test
  failed in about 1 run in 10.
  - The tab now writes what it hasn't saved yet to `localStorage` in
    `pagehide`, which finishes before the page goes. When My documents
    next starts, it opens each such document (whether or not anyone
    reopens it), saves what IndexedDB lacks, then removes the entry
    (`lib/platform/web/library/unload-journal.ts`). This covers the last
    second of typing before a reload, too.
  - Bounded: one entry per document, at most 256 KiB and 1,000 queued
    edits (checked before merging, so `pagehide` stays quick), scoped to
    the library's id, dropped after 14 days unread or when the document
    is purged or isn't in the library; **Delete my library** removes them
    all.

### Fixed: the daily purge ends expired shares (#471)

#### Fixed

- **An expired share stayed on the server until its link was next used.**
  Only a connection ended a share past its expiry, so one nobody opened
  again kept its document and comments for good. The daily `editor-purge`
  run (`PURGE_MODE=on`) now ends every expired share after the retention
  purge and before the asset sweep (`endExpiredShares` in
  `lib/sharing/share-store.ts`): it deletes the document, tombstones its
  name and unlinks its images, exactly as a connection would, with reason
  `expired`. Hocus closes any open connection within
  `SHARE_ENDED_POLL_SECONDS`.
- Each share ends in its own `IMMEDIATE` transaction whose `UPDATE`
  re-checks the expiry against the row as it is then, so a share edited or
  first saved after the run listed it is never ended. A share that finds
  the write lock taken is retried (`withBusyRetry`, as the asset sweep
  does); one that stays busy is skipped (`busyIds`) and the rest still end.
- A failed document purge no longer stops the run: it logs
  `retention_purge_failed`, then share expiry and the asset sweep still run,
  and the run exits 1. A failed backup still stops everything.
- The privacy page now says a shared document is deleted 30 days after its
  last edit "(within a day)".

#### Deploy

- No host change. The first `on` run after this deploy ends every share
  already past its expiry and logs them as `share_expiry_completed`
  (`endedCount`, `endedIds`, `busyCount`, `busyIds`); a dry run lists them
  under `shareExpiry`. `share_expiry_failed` or `retention_purge_failed`
  means the run exits 1; the next run retries. The deploy runbook's
  `PURGE_MODE` table lists every event.

### Fixed: X posts in My documents show as link cards (#474)

#### Fixed

- **An X post in My documents showed a blocked embed:** a bare link above
  an empty box, with Content Security Policy errors. My documents' CSP
  blocks X's `widgets.js` (web library §5.5), and the static link card was
  desktop-only. Library documents (desktop and My documents) now draw X
  posts as the card: who posted, the link, and Open on X. Nothing is loaded
  from X. The sandbox keeps X's embed.
- The asset kit takes the card as an option (`drawX`), and the image store
  host (`store-images.ts`), which only library hosts import, passes it. The
  kit never imports the card itself: the share view uses the kit too, so
  an import would ship the card to every web build. With
  `NEXT_PUBLIC_LIBRARY` off no build carries it; with it on, only the image
  store host's chunk and its stylesheet do, which `check-web-build.ts` now
  allows there and nowhere else.

#### Bundle

- With production's flags the sandbox's editor chunk group grows 5 B gz
  (418,531 → 418,536 B, clean builds): the kit's desktop branch now
  `require`s the card, so the web build drops it. CI's flag-off build is
  unchanged (411,314 B). The library chunk group is unchanged (120,124 B).
  Ledger 23,636 → 23,641.

### Deploy: My documents on in production, on tiny.docs.plus (#460)

#### Added

- **My documents is on in production** (`NEXT_PUBLIC_LIBRARY=1` in
  `deploy/production.env`; owner decision, 2026-12-06): the personal
  library stored in this browser, at `https://tiny.docs.plus/library`,
  with the sandbox's Public chip and My documents link. It is served on
  the sandbox's own origin until `LIBRARY_HOST` (D11) exists: the owner
  accepted the shared-origin risk of web library design W-D8 (§5.5), so
  the file also sets `LIBRARY_ALLOW_SHARED_ORIGIN=1`, which `next build`
  needs to allow a library without `LIBRARY_HOST`. Share images stay
  read-only (`HOCUS_ASSETS=readonly`).
- **The sandbox's grey icons and "TinyDocy Sandbox" name** ship with the
  flag (brand design §2.3, v8). With `NEXT_PUBLIC_LIBRARY=1` the web build
  rewrites `/favicon.ico` and `/icon.svg` to grey icons drawn at build time
  (`app/tab-icons/[id]`), the Apple touch icon and the sandbox manifest's
  icons draw the grey plate, and the sandbox manifest and Home Screen title
  are "TinyDocy Sandbox", with the `short_name` "Sandbox" (Android cuts
  longer labels; the manifest `id` stays `/`). My documents keeps
  amber: its page links `/tab-icons/amber.*` and an amber Apple touch icon,
  and its manifest uses new `library-*` icon ids. The grey favicon lightens
  in dark mode (not in the spec; for the design review). The grey icons
  revalidate on every use (`public, max-age=0, must-revalidate`, as on
  `main`), never with a static route's year-long `s-maxage`. The desktop
  export and flag-off builds are unchanged.
- **`/privacy` gains `#my-documents` and `#shared-documents`**, written from
  what the code does: library documents stay in this browser and reach no
  server; shared documents are stored on the server unencrypted, readable
  by link holders, end when their sharer stops sharing or 30 days after
  their last edit; comments, the report path, IP hashing, backups and how to
  delete data. The sandbox section gets `#sandbox`. The owner still has to
  read this copy (the privacy draft's approval is pending).

#### Fixed

- **Links to My documents no longer point at `my.tiny.docs.plus`**, which
  has no DNS yet: the sandbox intro and `/download` use `LIBRARY_HREF`, the
  library's own origin when `LIBRARY_HOST` gives it one
  (`NEXT_PUBLIC_LIBRARY_ORIGIN`), else `/library` on this site.
  `NEXT_PUBLIC_LIBRARY_SITE_URL` is gone.
- **The purge never writes a new `db-first.sqlite`.** The one kept forever
  is production's from 2026-11-22, before shared documents existed; a run
  that finds it missing writes only a dated copy (kept 14 days), so no
  permanent backup can hold shares. `/privacy` now says so.
- **An ended share's images go in the next daily sweep**:
  `ASSET_UNREFERENCED_GRACE_HOURS` defaults to 23, not 24, so a run a day
  later is always past it and `/privacy`'s "within three days" holds.

#### Known gaps

- **Nothing shipped creates a live share yet.** Web sharing from the library
  (W10) isn't built, and the desktop app's sharing is off unless
  `TINYDOCY_SHARING=1`; `/s/` links work for shares made by other clients.
- **My documents' editor doesn't mount comments** yet, so
  `NEXT_PUBLIC_COMMENTS=on` reaches live shares only.
- The daily database backups hold shares for 14 days.
- **Moving to `LIBRARY_HOST` later strands what browsers stored here:** the
  sandbox's `/library` then redirects, so nothing can open the old copies.
  Plan a migration first (deploy runbook, "Production feature flags").
- On the shared origin the library page also lists the root's grey
  `favicon.ico` (Next always lists it first), before its amber icons.

#### Bundle

- With the library on, the sandbox's editor chunk group grows 4,170 B gz in
  production's build (17 chunks instead of 12: the library route is the
  editor's second importer; no library code enters the group). Recorded in
  the D23 ledger (`EDITOR_CHUNK_LEDGER_BYTES` 19,466 → 23,636); CI's
  flag-off build is unchanged.

#### Deploy

- The flag takes effect in the build of the deploy that merges this; no
  host change. The first deploy turns My documents on for every visitor.
- Icons already on iOS Home Screens won't update: people who added the
  sandbox keep the amber icon until they remove it and add it again.
- Returning visitors may see the amber tab icon for a while: Next links
  `favicon.ico` under the amber file's content hash, so a browser that
  cached it under that URL keeps it until it revalidates.
- `HOCUS_SHARE_ORIGINS=https://tiny.docs.plus` already covers this origin.

### Fixed: Copy to My documents could open no consent dialog (#477)

#### Fixed

- **A sandbox document copied to My documents sometimes never asked for
  consent:** the new library window showed nothing. The effect that starts
  `receiveCopy` (`components/library-web/library-root.tsx`) re-ran when the
  lazy images host arrived and replaced the `library` object; its cleanup
  cut `window.opener`, so the rerun had no sandbox to listen to and the
  copy arrived unheard. It now depends only on whether the library is open,
  so it runs once per window. In `library-copy.spec`, the consent test and
  "Cancel stores nothing" each failed 7 of 12 runs against a production
  build; with the fix, the whole spec passed 32 of 32. No editor chunk
  change.

### Security: a reload or a discarded tab remembers what it sent (#442)

#### Security

- **A reload or a discarded tab while offline still lost the offline text
  to the #442 plant.** The new page load takes the earlier load's id in
  from the device copy (#422) but knew nothing of what that load sent, so
  deleted content planted with the person's placement at those offline
  clocks passed the re-send's check and the held deletes applied. It
  reproduced against a real Hocus with a reloaded real session ("some
  text" on both sides).
  - Each session now keeps a synchronous record in `localStorage` of the
    highest clock of each client id it handed to an open socket, per
    document (`lib/offline/sent-record.ts`). The copy's own save is
    debounced and can't hold this: frames flushed at a reconnect go out
    after it, and another tab can save or send a copy holding this tab's
    text before this tab saves. A record behind what landed would re-issue
    that text and undo a peer's delete of it; one ahead of it would hide a
    plant from the owner's check.
  - The ids a session owns: its own id on every transaction sent while
    connected (before the provider sends it, only when it changed), and
    every owned id when the socket flushes (`connect`) and as each copy
    save captures the document (which also keeps the keys from expiring).
    The current id is 0 before anything was sent, so a load that never
    connected is bounded too. The typing budget is unchanged (`perf`
    project, 10 and 50 headings, 500-heading toolbar).
  - Another tab's id whose offline text this tab relays from the copy in
    its sync step 2: recorded only once the server echoes the check after
    that step 2, only when the server held nothing past the device's
    record of the id (past it someone else wrote, such as a plant at the
    owner's offline clocks), and only if no frame with other items at
    those clocks reached this tab first (a plant landing while the step 2
    was on its way; the server's broadcast of the relay itself matches).
  - Hocus batches update broadcasts to the end of the event-loop turn
    (`flushDelay: 0`) but sent a sync check's echo at once, so a plant
    applied in the same turn as a relay's step 2 reached the relaying tab
    after the echo and went unseen. The guard now flushes the document's
    pending broadcasts before each echo it sends
    (`lib/security/hocus-document-guard.ts`), so everything applied before
    a check reaches every connection before its echo. Checks are
    rate-limited (20 a minute per connection), and the root sweep's delete
    is queued in its releasing update's own transaction, so the two still
    go out together.
  - An id taken in from the device copy starts from the highest any
    session recorded, so offline clocks no session sent are re-issued at
    the first sync, as within one page load. Every sync also counts what
    other tabs recorded sending of this session's ids, so text another tab
    relayed and had echoed is not re-issued (this closes #457's "honest
    relay" gap). Without a record (copies saved before this change, or
    storage blocked) an id has no bound and falls back to the re-send's
    check, as before.
  - Each session writes keys of its own,
    `tinydocy-sent/<client>/<writer>/<document>`, and only ever raises
    them, so two tabs never race on a key. It holds a Web Lock while it
    lives and writes nothing until that lock is granted; a page load that
    takes ids in folds the keys of sessions that are gone into its own, so
    a document keeps about one key per id and open session. Nothing is
    written without Web Locks, where no load takes an id in. A sync reads
    the records once.
  - An id's record is never partly removed, which could leave a lower
    writer's standing. A write that fails (storage full) removes every
    writer's key for that id and leaves a tombstone: the id reads as
    unrecorded (no bound, the re-send's check) and no session writes it
    again until the tombstone is 14 days old, when any copy that could
    name it is gone. An id expires once its newest key is 14 days old.
    Records go with the copies: a closed or swept document's, "Delete
    offline copies", `NEXT_PUBLIC_OFFLINE_CACHE=0`, and ids the copy no
    longer names.

#### Known gaps

- Frames in flight when the socket dropped are still only covered by the
  re-send's check (#428); browsers without Web Locks take no ids in, as
  before.
- A relaying tab that closes or loses its socket after sending another
  tab's offline text and before the server's echo records nothing, so that
  text's record stays at the owner's lower value. The owner's reconnect, or
  a later page load taking the id in, then re-issues the text that landed,
  undoing a peer's delete of it made in between. Chosen over recording at
  send, which would let a plant landing while the relay is on its way hide
  from the owner's check (engineering lead's call, open to the owner).
- `localStorage` reaches disk asynchronously: after a whole-browser crash
  or a power loss right after a frame goes out, the record can come back
  at an older, lower value that survived on disk, and the next load
  re-issues that text (undoing a peer's delete of it).

#### Deploy

- Nothing beyond the usual deploy, which restarts Hocus before Next. Adds
  `tinydocy-sent/<client>/<writer>/<document>` keys to `localStorage`.
  Against a Hocus without the flush before echoes, a plant racing a relay
  in one server turn can still be recorded past.

### Security: never apply deletes over offline clocks no peer could have seen (#442)

#### Security

- **Deleted content planted with a person's predicted placement at their
  offline clocks deleted their offline text.** Client ids aren't
  authenticated. While Bob is offline, Mallory writes deleted content under
  his id at his next clocks, anchored next to his last caret in awareness
  (Bob typing on at the end of his text is predictable). The server can't
  compare deleted content, so Bob's reconnect re-send passed as a repeat,
  the server echoed his sync check, and the deletes held over his clocks
  (#434) applied: his offline text was gone, on his side and for everyone.
  It reproduced on `main` against a real Hocus with Bob's real session.
  - A session now records, per client id, the highest clock it handed to
    an open socket (`lib/sync/sent-clocks.ts`). It takes a snapshot when
    each connection opens, before HocuspocusProvider flushes the frames it
    queued offline. The socket flushes them on its first message, which
    can be another document's, and emits `connect` right before; that
    comes after the session's sync step 1 went out, and Hocus handles a
    connection's frames in order.
  - When the server's sync step 1 holds an id's clocks past that snapshot,
    no peer could have seen them, so someone else wrote there. The session
    re-issues that id from its last acknowledged clock before answering
    (`verifyOnSync` in `lib/sync/overlap-verify.ts`). It doesn't wait for
    a refusal, and it neither re-sends nor holds those clocks. Deletes over
    them then hit only the given-up id. A frame lost in flight under the
    same squat moves too, since a squat starts where the server's copy of
    the id ended.
  - The server's sync step 2 answers the state vector sent before the
    re-issue, so text others anchored on the given-up clocks would stay
    pending on the person's side for the rest of the connection. The
    session syncs again once the re-issue is out.
  - Everything counts as sent as soon as it might be: the document's own
    id after every transaction while the socket is open, and the whole
    document when the socket flushes its queue (`connect`), even when the
    socket drops before this document gets a frame. An under-count would
    re-issue an honest person's landed text. An over-count only leaves a
    squat to the re-send's check, as before.
  - Deleted text planted at a person's offline clocks in a paragraph of the
    attacker's own (#428) is now caught the same way, before the
    `placement` refusal. The held deletes still cover frames that were in
    flight when the socket dropped.

#### Known gaps

- Frames in flight when the socket dropped were sent, so a plant with the
  person's exact placement over only those still passes as a repeat. Only
  an authenticated client id closes that (#428).
- A reload or a discarded tab while offline was still exploitable: the
  new page load took the earlier load's id in from the device copy with no
  record of what that load sent. Closed by the entry above.
- An honest relay was re-issued needlessly. Another tab can restore the
  device copy and upload this tab's offline text while this tab is still
  offline. This tab then re-issued that text on its reconnect, and a peer's
  delete of it made in between was undone. Closed by the entry above where
  the browser has Web Locks and the server echoed the relaying tab's sync
  step 2 (a tab that closes before that echo still leaves it open).
- A re-issue starts at the last acknowledged clock, so it also moves this
  session's text that landed without an acknowledgement. The text is kept,
  but it can move relative to a peer's text written next to it (Bob's
  "Hello" and a peer's " world" after it can end up as " worldHello").

#### Deploy

- Nothing to do. Client only; no protocol, storage or server change.

### Fixed: a Hocus rolled back alone no longer pauses every editor (#443)

#### Fixed

- **A Hocus rolled back without the bundle paused editors.** Since #434,
  a session moves its acknowledged clocks only on sync-check echoes, and
  a Hocus older than #434 never echoes. On such a Hocus every reconnect
  after an edit held deletes, paused the document about 2.5 minutes later
  (`update_overlap`), and re-sent more each time.
- Every sync check now waits for its echo, also when nothing is held, and
  re-syncs when it goes unanswered (`lib/sync/overlap-verify.ts`). When
  the server has answered all `HOLD_RESYNCS` (3) re-syncs and no check on
  the connection was ever echoed, the server read the checks and ignored
  them: Hocuspocus answers a sync step 1 only after the frames before it,
  and a current Hocus echoes each check as it reads it. For the rest of
  that connection the session works as before #434: it acknowledges by
  the provider's count, holds nothing, and doesn't pause.
- **This can't be used to turn the protection off.**
  - One echo on the connection rules the fallback out, so a current Hocus
    that skips an echo still pauses as before. A current Hocus skips one
    only past `SYNC_CHECKS_PER_MINUTE` (20) per connection, and only the
    session's own checks count; an honest session sends about 6 a minute
    at most in steady state.
  - The unanswered count is now per connection, so a new connection can
    only fall back after its own server has answered its own re-syncs.
  - The fallback ends with the connection.
- A re-sync no longer resets the provider's count of unacknowledged
  frames (`forceSync()` sets it to 1), so a session with frames in flight
  never looks saved early: tab close keeps guarding them, and a deferred
  release keeps the session.

#### Still open

- While Hocus is rolled back, #428's planted delete at a reconnecting
  person's offline clocks is open again: on such a Hocus nothing tells an
  accepted re-send apart. Deletes over the text a reconnect re-sends show
  up to 2.5 minutes late there.

#### Deploy

Nothing to do. A Hocus older than the bundle (from #414 on) keeps editors
working; this is a compatibility guarantee, not a rollback procedure: see
"Rollback" in `docs/operations/deploy-runbook.md`.

### Fixed: a lost concurrent title-id write no longer doubles text for a moment (#444)

#### Fixed

- **Two windows typing first into one empty paragraph could briefly show
  a word twice.** About 1 run in 10 (found in #441). Each window's first
  edit also sets the title's id, two map entries at its first clocks. When
  Hocus took the other window's entries first, it collected this window's
  as they landed. Hocus merges what one turn broadcasts into one frame, so
  this window could get its own entries back, collected, together with
  the winning ones, before it saw them. `squattedClock`
  (`lib/sync/overlap-verify.ts`) took that for a squat and re-issued the
  window's text under a new client id, so other windows saw it twice until
  the delete arrived. The final text was always right.
- Deleted content over a live map entry is no longer a squat when the
  same frame deletes that entry and holds an entry at the same key,
  written from the same state under a higher client id. The frame's
  delete is what keeps every side converged (the other entry may itself
  be collected or deleted in that frame); the higher id only narrows the
  exemption to what a concurrent write that won looks like.
- **Squat checks are otherwise unchanged:** text and list items, an entry
  the frame leaves live, an entry under a lower client id or at another
  key, an item anchored elsewhere that once shared the entry's index key
  (the first text in the value the entry overwrote), and a plant with no
  winning entry are all still squats. The frame's entries are indexed
  once, so a crafted frame costs linear time.

### Docs: the submenu chevron follow-up is done (bubble design §17) (#461)

#### Changed

- **The bubble and quick insert design marks the submenu chevron
  follow-up done** (§13.5 decision 7, §17). #353 and #373 already point
  every submenu's chevron at the side it opened on, in both directions.
  Before and after shots of ⋯ › Appearance (LTR and RTL, light and dark,
  1400 and 900 px) are in `docs/design/t3-appearance-chevron-side/`. No
  code changes.

### Fix: a hard break added next to another window's text keeps its keystrokes (#445)

#### Fixed

- **Keystrokes lost or words doubled around a hard break.** In a
  paragraph two windows typed into first (it holds one Yjs text per
  window, #436), a hard break one window added at the boundary or inside
  the other's word lost a keystroke the other typed at the same moment,
  and both windows adding a break at once doubled a word
  (`quickbrownbrown`). In any paragraph, two breaks added at once inside
  one text could double letters (`quickbrownwn`, upstream y-tiptap), and
  deleting a hard break lost a keystroke typed after it at the same
  moment.
  - Cause, in `@tiptap/y-tiptap`: when a paragraph's inline nodes
    changed, the sync rewrote its first Yjs text with the text before the
    node and deleted the rest. A keystroke crossing that landed in a
    deleted text, and two windows splitting one text each moved
    everything after their split.
  - The y-tiptap patch's `alignInlineChildren` replaces `alignTextRuns`
    (#436). It compares the paragraph's characters and inline nodes with
    its Yjs texts and elements from both ends and writes the one changed
    range in place. A break at a boundary goes in between the texts. One
    inside a text splits only that text and moves its shorter side to a
    new text, so two splits on either side of its middle move nothing
    twice. Deleting a break leaves both texts, and no text is deleted.
    Paragraphs whose children already line up (plain typing) keep
    upstream's path, and the walk is linear in the paragraph's length:
    adding a break to a paragraph of 2,000 children costs about 0.1–0.3
    ms more, and typing into two texts of 50,000 characters is faster.
  - Editor chunk group +1,085 B gz (y-tiptap's sync plugin is eager;
    ledger line in `scripts/check-editor-chunk-size.ts`, measured with
    clean builds on `main` at dd1bf8f: 410,208 → 411,293 B).
- Tests: `tests/e2e/concurrent-first-typing.spec.ts` adds a race where
  both windows press Shift+Enter after their word at once and type on;
  every letter and both breaks must land once in both editors, both Yjs
  copies and on the server. Before the fix it doubled a word in 20 of 20
  runs (`alphabravo|xybravo|zw`); after it, 20 of 20 pass. A second
  block in `tests/unit/lib/y-concurrent-first-typing.test.ts`
  crosses updates headless for each reproduction in #445 (a break between
  the two texts or inside the other window's with a crossing keystroke,
  both windows adding a break at once, two splits of one text at offsets
  2 and 8), a break deleted under a crossing keystroke, and 300 seeded
  schedules of keystrokes, breaks and crossings; each fails on the patch
  before this fix. The convergence check now also compares both servers.
  `tests/unit/ci/tiptap-patches.test.ts` checks the new markers in both
  builds and that `alignTextRuns` is gone.

#### Known gaps

- Two windows splitting one text on the same side of its middle at the
  same moment still double the letters between their splits: a split
  moves characters to a new Yjs text, and no choice each window makes
  alone of which side to move avoids both moving the same ones. Three or
  more windows splitting one text at once always double, since two of
  them are on the same side. How often two windows hit it depends on the
  workload: 1–2 in 2,000 seeded schedules with the editor's caret restore,
  but 131 in 2,000 with random carets and deletes mixed in (review of
  this PR). Letters are doubled, never lost (`main` loses keystrokes in
  most of those schedules). Closing it for good means storing breaks as
  embeds inside the Y.XmlText, a document format change.
- A keystroke crossing a split, typed after letters that move, stays with
  the letters left behind: kept, not lost, as upstream. A concurrent
  delete or mark on the moved side is undone the same way (a deleted `w`
  comes back; a bold on `own` is lost), because the other window's edit
  hits the old letters, not the moved copies. `main` does the same.
- A text is never deleted, only emptied, so repeated break, select-all,
  delete and retype cycles leave empty Y.XmlText children (1,000 cycles:
  1,001 children, a keystroke 0.25 ms instead of 0.11 ms). Cleaning them
  up safely needs care: deleting a text a lagging peer still types into
  brings the lost keystroke back.
- Found, not fixed (#470): a collaborator's hard break earlier in your
  paragraph moves your next keystroke one place early, with no
  concurrency needed. Yjs resolves the caret right, but upstream
  y-tiptap's `recoverSelectionEndpoint` replaces it when the caret's
  offset in its block changed. `main` does the same.

### Fixed: Hocus fills the ragged tables windows show, read from the editor's schema (#450)

#### Fixed

- **Hocus and windows could disagree about which tables a document
  shows.** Hocus's load-time fill (#423) read tables with checks of its
  own, not the editor's content rules. y-tiptap drops any node whose
  children don't fit, with everything in it. On hand-written Yjs:
  - **A table windows lock stayed locked.** A big table above was dropped
    in every window (a cell holding only a `listItem`, a `hardBreak` or a
    paragraph in a paragraph; the table in a top-level paragraph), so the
    table below kept its spans, but Hocus counted the dropped table's spans
    and never filled it. Empty texts in a table's rows stopped Hocus too.
  - **Hocus filled a table windows show whole.** A cell windows drop made
    the rows look short: 1,000 cells were added, an extra column of empty
    cells once windows deleted the cell.
  - An unknown element, or text with an unknown mark, now drops only
    itself, as in windows, not its whole row or table.
- Hocus now decides with the editor's schema (`lib/table-fill-shown.ts`):
  one linear walk over each top-level block that holds a table. Only a
  table windows show as Yjs holds it is filled; one they show in part
  spends the span budget and is left to their schema repair.

#### Security

- The document guard now refuses a Yjs element named `text`
  (`schema_rejected`). y-prosemirror stores text as `Y.XmlText` and never
  writes one; a window's schema repair deletes it, so Hocus's fill and the
  repaired document could disagree.

#### Deploy

- Nothing to do. Hocus loads the editor's schema (about 12 MB of memory
  and 20 ms) with the first loaded document that holds a table, only with
  `HOCUS_TABLE_FILL_ON_LOAD` on.

### Added: the desktop app keeps crash reports on the computer (#456)

#### Added

- **Desktop: a crash now leaves a minidump on the computer, and nothing is
  uploaded.** Main starts Electron's crash reporter before `ready`
  (`desktop/main/crash-reports.ts`) with `uploadToServer: false` and no
  `submitURL`. A crash of main, a window or a helper process writes a
  minidump to `app.getPath('crashDumps')`, the `Crashpad` folder in the
  app's `userData` folder; on Windows it stays local in
  `%LOCALAPPDATA%\TinyDocy\Crashpad`, beside the library, never in the
  roaming profile. The operating system's own crash reporting still
  follows the person's system settings. A reporter that won't start is
  logged (`crash_reporter_failed`) and the app runs on.
- **Each start keeps the newest 10 dumps and deletes any older than 30
  days** (`pruneCrashDumps()`, best effort, with each dump's `.meta`).
  Crashpad's own limits would keep about 128 MB for a year, and a dump can
  hold document text that outlives Delete Forever, Empty Trash and an
  uninstall.
- The Windows folder is made with its parents before Crashpad uses it; if
  it can't be, the dumps go to `userData` (`crash_dumps_dir_failed`).
- `tests/electron/crash-reports.spec.ts` crashes a window and finds the
  minidump inside `userData`, with uploads off, and checks the pruning.
  On Windows it also launches with a temporary `LOCALAPPDATA` and a new
  test hook (`TINYDOCY_TEST_LOCAL_CRASH_DUMPS=1`) and finds the dump in
  `%LOCALAPPDATA%\TinyDocy\Crashpad`, made on that first launch. The release runbook's
  status table and Crash triage, and the privacy draft (a crash report can
  contain document text and leaves the computer only if the person attaches
  it), say what is built. How a tester finds a dump (Copy Diagnostics,
  P2.9a) is still to come.

#### Fixed

- **Desktop (macOS): after a normal quit, nothing of the app is left
  running.** The exit watcher (#430) now ends its whole process group when
  main exits. Before, it ended only itself, and its `sleep` ran out the 5 s
  delay. On macOS a child process inherits main's crash handler port, so
  that `sleep` kept Crashpad's handler, and the stderr it inherited, alive
  for those 5 s. Playwright's `app.close()` waited for them, and the #106
  quit spec failed on the macOS runner. `exit-watcher.test.ts` now checks
  that the watcher's group is gone after a healthy exit.

### Added: comments in My documents (#466)

#### Added

- **Comments in My documents.** A web library document now takes comments,
  as a Local desktop document does (comments design §6.3, D39): Comment in
  the selection bubble, the palette or ⌥⌘M, replies, Resolve and Reopen,
  the panel and Hide Comments. The writer owns the document, so they may
  resolve or delete any thread. Comments live in the document's own Yjs,
  so they stay in this browser with it and survive a reload.
  - The editor is given `{ lineage, kind: "library", role: "owner" }`. The
    lineage comes from the rows the library index already holds
    (`IdbDocumentIndex.lineageOf`), so a new document takes comments
    before its row is saved.
  - A document in Trash, or one open for editing in another tab, shows
    its comments read-only. Reading mode still takes comments.
  - The sandbox and the Playground still offer none.
- The e2e shards, nightly and the snapshot workflow build with
  `NEXT_PUBLIC_COMMENTS=on` (the `e2e-env` anchor also carries it to the
  perf and quarantine jobs, which open no library page), as production does. `library-comments.spec.ts`
  covers adding, replying, resolving and a reload.

#### Deploy

- Nothing to set: production already has `NEXT_PUBLIC_COMMENTS=on`
  (`deploy/production.env`) and `HOCUS_COMMENTS=on`. Library comments show
  once My documents is on.

### Changed: desktop sharing on by default in release builds (#469)

#### Changed

- **Desktop: live sharing is on in release builds.** P4.4b (the sync driver
  and the upload) and P4.4d (images) have merged, so Share, Join, Copy link
  and Manage sharing no longer need `TINYDOCY_SHARING=1` in a release build.
  They go through the one production pair: the server
  `wss://ws.tiny.docs.plus`, with links that name `tiny.docs.plus`. A
  release build with any other sync server still has sharing off.
  - `TINYDOCY_SHARING=0` turns sharing off on one machine.
  - Test builds and dev runs still share only with `TINYDOCY_SHARING=1`,
    so they never reach production unasked (`sharingOn`,
    `desktop/main/share-endpoint.ts`).
- **Opening a document no longer contacts the server.** `share.info`
  asked `/api/info` each time a document window opened, so with sharing on
  every Local document would have reached the server. It now answers from
  main with no request (plan Goal 1). Only Share asks `/api/info`. If
  Share finds sharing off on the server, the reason shows beside the button,
  which stays pressable: each press asks again, so Share recovers once the
  server's switch is back on, with no restart. The reply no longer carries
  `maxDocBytes`; nothing read it.

#### Fixed

- **Desktop live documents could not connect to production.** A live
  document's socket opens from the app's window with
  `Origin: app://tinydocy`, which production's `HOCUS_ALLOWED_ORIGINS`
  refused at the upgrade. `ecosystem.config.cjs` now allows it beside
  `https://tiny.docs.plus`, and `deploy-config.test.ts` checks both.

#### Deploy

- Restart Hocus with `--update-env` (the deploy does this) so
  `HOCUS_ALLOWED_ORIGINS` includes `app://tinydocy`. The web is unchanged.
- **Before the first desktop release with sharing on:**
  - The desktop privacy text needs its shared-documents section
    (`docs/operations/privacy-desktop-draft.md`, open item 5).
  - `HOCUS_ASSETS` is `readonly` in production, so a document with images
    can't be shared from the desktop until the owner turns it `on`.
  - See "Live sharing" in `docs/operations/desktop-release-runbook.md`.

### Fixed: a just-joined desktop document no longer flashes "in Trash" (#446)

#### Fixed

- **Desktop: right after joining a shared document, the window briefly said
  "This document is in Trash".** Main stores the joined document a moment
  before the library lists it, and the shell read any document missing
  from the lists as trashed. Now a document is trashed only when the
  library lists it in the Trash (`docListing` in
  `components/desktop/doc-listing.ts`):
  - A document or template in the Trash (a template is a Trash row only)
    still shows the notice and is read-only, also after a restart. Once
    shown as trashed it stays trashed while the library lists it nowhere,
    a guard for a future path: no desktop control empties the Trash yet,
    but `RpcLibraryIndex.purgeTrash` drops every Trash row at once, before
    storage would refuse to delete the open document.
  - A document listed nowhere yet keeps the loading skeleton (with the
    join's banner while it waits for its first sync) until the library
    lists it, for at most 2 s (`UNLISTED_WAIT_MS`): `doc.open` already
    found it, so a failed library reload never leaves the window waiting
    with nothing to say. After that it never waits for the library again.
  - `share-join.spec.ts` no longer waits for the notice to clear. Its
    Open Link… test is the regression test for #446: it watches the window
    and fails on `main` when the notice shows. The `tinydocy://` test
    watches every window as a guard only; there the window opens after
    storage has the document, so it passes on `main` too.
    `templates.spec.ts` moves an open template to Trash and reloads it.

### Nightly Firefox: a held-back Markdown paste returns at once (#462)

#### Fixed

- **A Markdown paste built a slice it threw away.** While the paste worker
  converts, the rule holds the paste back and `handlePaste` swallows it.
  ProseMirror still turned the text into a paragraph per line and parsed
  them first, only for that slice to be dropped: 184–223 ms of the paste
  event for 64 KiB of table rows in Firefox on CI (35–42 ms on an Apple M5
  Max; 18–27 ms in Chromium). A held-back paste now hands ProseMirror an
  empty slice, so the event takes 0–2 ms in both.
- **A dropped Markdown text could replace a later paste.** A drop asks the
  same parser, which held its text back for a `handlePaste` that never
  follows a drop. The next paste that skips the parser (any HTML paste, or
  a paste into a code block) then inserted the dropped text instead of
  its own. A drop is no longer held back; it gets ProseMirror's plain text,
  as before.
- **The palette's first open in `palette.spec.ts` waited 5 s.** The trace
  of the flaky nightly run shows Alt+/ handled at once and the palette's
  lazy chunks still loading at 5 s under `next dev`. Every first open on a
  page now waits `PALETTE_FIRST_OPEN_MS`, as `openPalette()` already did;
  one test typed its query before the palette had opened.

### Fixed: an edit inside a table under a long rowspan lands at once (#465)

#### Fixed

- **An edit inside a table under a long rowspan took about a second.**
  Every edit in a table gives it a new node, which prosemirror-tables maps
  again (`TableMap`). Once a table had a rowspan, its `findWidth` rescanned
  every earlier row for each row, so the time grew with the square of the
  row count: at 14,000 rows under one cell, 1.1 s per keystroke in Chromium
  and 1.0 s in Firefox. Firefox paid it again when the table first showed.
  `patches/prosemirror-tables@1.8.5.patch` keeps a running sum of the
  columns that spans carry into each row instead: 22–31 ms per keystroke
  in both engines (#431). The width it finds is unchanged for whole-number
  spans; a unit test checks it against the stock function on 500 random
  tables. Reported upstream as ProseMirror/prosemirror-tables#347; drop the
  patch once a release fixes it.
- `tests/unit/ci/prosemirror-tables-patch.test.ts` fails if prosemirror-tables
  moves off 1.8.5 (it comes in through `@tiptap/pm`'s `^1.8.5`), so a lockfile
  refresh drops or re-makes the patch instead of leaving it behind.

### Docs: status pages brought up to date with `main` (2026-12-06)

Documentation only; no app or server change.

- **Docs:** the Phase 2 status page gives every row's state on `main` at
  `dd1bf8f`: wave 3 (#321, #340), wave 4 (#379, #385, #388), wave 5
  (#403, #406), batches C and D (#416, #420) and the single PRs to #451. It
  covers Phase 3, live sharing and comments, the web library, links,
  onboarding, phones, languages and the sync guard. Its "Still open
  (2026-12-06)" lists the work in progress (#431, #442–#446, #450), the
  engineering left (W2's exit, W10, M25, Linux spelling languages, P2.5b,
  awareness spoofing, T22, the comments typing gate, the phone undo
  handler, the iPad O8b spike, the phone Help page, Q4, Q10, HTML, Notion
  and TextBundle import, the web per-document width, and the B4 and B5
  legal pages) and the owner's items.
- **Docs:** the desktop release runbook's status table says signing is
  built and waits on credentials, and the update feed waits on its host.
  It also says the `desktop-release` environment and the tag ruleset don't
  exist yet, and that no beta has been tagged, so its exit criterion is
  still open.
- **Docs:** the web library design's status line names what is built
  (W3–W9, W11–W13), what W2 still needs, and W10.
- **Docs:** the `#TBD` references now name #203, #216 and #218. The desktop
  UX spec's P2.9a notes list the menus as built: a Document menu (Save as
  Template…, Reset Playground…), no Format menu, and File's and Help's
  newer items.
- **Docs:** every spec and `tests/TESTING.md` is under 88% of
  `MARKDOWN_PASTE_MAX_COST` (the architecture spec is at 85%), so none
  needed splitting.

### Fixed: a large ragged table no longer makes the editor read-only (#423)

#### Fixed

- **A large ragged table made the editor read-only.** Only a client writing
  Yjs by hand makes a table whose rows have too few cells. Each window
  filled such a table and wrote the fill to Yjs with its next edit. At
  14,000 short rows that write was over 1 MB, so Hocus refused it
  (`ws_update_too_large`, `document_too_large`) and the editor went
  read-only.
- **Two windows could double a ragged table's cells.** When two windows'
  edits crossed, both wrote the fill.
- Who fills a ragged table now depends on the fill's estimated size:
  `fillSize` and `fillBytes` in `lib/table-fill.ts` count 96 B per cell
  and 48 B per attribute fix. The limit is `TABLE_FILL_CLIENT_MAX_BYTES`
  (64 KiB, or 682 empty cells):
  - **A fill of at most 64 KiB:** a window fills the table when it edits
    in it or places the caret in it, in the same transaction, so the fill
    reaches Yjs with that edit. It joins the edit's undo step; a fill made
    by placing the caret stays out of undo. A remote change shows the
    table as stored and never fixes or writes it, and a read-only window
    fills nothing.
  - **A fill past 64 KiB:** no window fills, writes or shows it. The table
    shows as stored with a short note above it ("This table is incomplete,
    so its layout can't be changed here.", `role="note"`), and its layout
    is locked (`extensions/table-span/table-lock.ts`):
    - The row, column, merge, split, header, cell-attribute and
      cell-selection commands report disabled through `editor.can()`, so
      the toolbar, menus, slash menu and shortcuts show them off.
    - prosemirror-tables' arrow keys, triple click, cell selection, fix-ups
      and column resizing stand aside. Pasted cells go in as their text.
    - A cell selection left over the table becomes a caret, so
      prosemirror-tables' map of it, which has holes, is never read.
    - The guard refuses local steps that change its rows, cells or spans.
    - Typing in its cells works.
  - **Hocus fills the large ones when a document loads.** It fills them in
    `afterLoadDocument` (`lib/table-fill-load.ts`), before any client
    syncs, under its own client id and with the editor's `fillTable`, so
    the next load opens them whole. It fills a table only when:
    - its fill is past the windows' limit, sized as a window sizes it (the
      same `fillSize`, which leaves out new cells' column widths, so no
      table is filled by both);
    - the editor keeps its spans as stored;
    - its fill is at most one cell per row;
    - its estimated update fits half of the room left under the
      document's cap (`TABLE_FILL_HEADROOM_SHARE`), counted in document
      order.

    It logs a fill as `[hocus] filled N cell(s) in M ragged table(s)` and
    a skip as `table_fill_skipped` (once per document, sizes only). The
    room it counts is the full fill, widths included. It assumes it is the
    document's only writer, so `HOCUS_TABLE_FILL_ON_LOAD` (`1` or `0`)
    turns it on or off. It is off by default with Redis (`HOCUS_REDIS=1`,
    which can run more than one instance), and Hocus says so once at
    startup. Production runs one instance with Redis, so it sets `1`.

    It maps tables in linear time (`lib/table-fill-map.ts`), finding the
    same width and problems as prosemirror-tables' `TableMap`, whose map is
    quadratic in rows under a rowspan. With it, 30,000 rows under one
    rowspan took 2.5-7 s per load on Hocus's one event loop, even with
    nothing to fill; now about 40-90 ms.

    It spends the windows' shared span budget on every table a window
    shows, in document order, before deciding whether to fill it: a table
    whose widths it can't read, or one a window shows only in part, still
    narrows the tables after it in every window. It matches what windows
    show for the shapes the tests cover (rows, cells and tables y-tiptap
    drops for text or a missing block); other hand-written shapes can
    still disagree (#450). A fill that
    throws is logged once per document as `table_fill_failed` (the error's
    name only) and the document loads as stored, so no load fails on it.
- **Why 64 KiB:** two windows whose edits cross can each write a small
  fill. At 64 KiB that doubling costs at most 128 KiB, 6% of production's
  2 MiB cap, and one fill is a single step. It is a code constant, not an
  environment setting, because windows and Hocus must read the same
  number.
- `fillTable` fills every short row at its end. prosemirror-tables puts the
  last short row's cells at its start in some cases (#1023). `fillTable`
  also sets new cells' column widths in the same pass, so one fill leaves
  the table whole.
- A table whose column widths only disagree is not locked. Up to 64 KiB a
  window sets them in one pass with its next edit there. Past it no window
  sets them: they stay as stored, and Hocus sets them on load.
  prosemirror-tables' `fixTables` would set them a step per cell on every
  keystroke there: typing one character in a header width over 3,000 rows
  took 52 s, now about 40 ms.
- prosemirror-tables 1.8.5 can throw when it pastes cells with some spans
  into a table (`No cell with offset … found`, `No table found`, a row's
  index out of range), as on `main`. That paste now falls back to the
  plain paste. Any other error from it is logged with `console.warn`
  before the fallback, and a paste that went in before a throw is not
  pasted again.
- A remote keystroke over the #423 table (14,000 short rows, two writable
  windows) takes about 94 ms here (median of three), against about
  335 ms before.
- Editor chunk group +1,907 B gz: the guard's sizing and locked-table
  filter (+633 B), `table-lock.ts` (about 1.2 KB) and the fill's table
  mapper (55 B). The ledger line is in `scripts/check-editor-chunk-size.ts`,
  after #436's, measured with clean builds on `main` at 99531a3:
  408,301 → 410,208 B. The details spec's ledger Total row, which #436
  left without its 119 B, now counts both lines.

#### Known gaps

- A locked table stays locked until Hocus loads the document again, after
  its last client leaves. An always-open document such as the playground
  waits for a Hocus restart.
- Hocus skips some tables, and they stay locked:
  - fills past half of the room under the cap, such as the #423 table at
    the 2 MiB cap (about 1.3 MB of fill);
  - fills past one cell per row.
- A remote change can make a small table ragged while the caret is in it.
  Its structure commands then stay off until this window's next edit or
  caret move there.
- Two windows that edit the same small ragged table before either has the
  other's change both write its fill, up to 64 KiB each. Offline copies
  do the same.
- A local prosemirror-tables operation that leaves a ragged table with
  more than 64 KiB of fill locks it until Hocus fills it on a later load,
  where `main` filled it. An example is pasting cells over a rowspan in a
  table of 700 or more rows.
- An editor build from before this change keeps filling and writing as it
  did until it reloads.
- A local change to a table left as stored keeps prosemirror-tables from
  fixing any table in that transaction (it fixes them all in one call), so
  an empty table changed in the same transaction is removed only by a later
  change to it.
- The note is in the interface language the page loaded with; a change
  of language shows on reload, as everywhere else.
- Hocus's load fill is not idempotent. If Hocus stops after clients have
  the fill but before its debounced store, the next load fills the table
  again, and each filled row ends up with an extra column of empty cells.
- Two tables past their span allowance in one document can be bounded
  differently by a window that changed one of them than by a fresh window,
  as on `main` (span guard).
- A window showing a large table under a rowspan still maps it with
  prosemirror-tables' `TableMap`, whose cost grows with the square of the
  rows, as on `main`: every window showing it pays it on each change to
  that table, local or remote (about 1 s a keystroke at 14,000 rows, about
  9 s at 30,000). Hocus uses the linear map.
- Hocus decides which rows and cells a window shows with its own checks,
  not the schema's content rules: for hand-written shapes beyond those the
  tests cover (blocks that don't fit a cell, element names the schema
  lacks) it can spend the span budget otherwise than windows, and fill a
  table they narrow or leave one they keep, within each table's span
  allowance (#450).
- y-tiptap 3.3.1 moves a caret in another block when two windows type
  into the same empty paragraph at once (its text merge), with or without
  tables.
- `@docs.plus/extension-hyperlink` autolinks text inside a remote change
  that spans several blocks, such as a table or list re-rendered from Yjs.
  y-tiptap never writes that link, so only that window shows it until its
  next reload. This happens without tables too and is not changed here.

#### Tests

- `tests/unit/extensions/table-fill-fuzz.test.ts` runs seeded ragged
  tables in two windows with overlapping relays. After each step:
  - (i) each window shows what a fresh window does;
  - (ii) relative positions round-trip within and across windows;
  - (iii) in the window that made the step, before the other window's
    changes arrive: Yjs gains no cell in a locked table, and no more than
    the step's own cells plus one fill (at most the limit) per table the
    step changed or the caret entered;
  - (iv) nothing throws.

  It runs 60 seeds by default (about 1,300 steps in 3 s). 10,000 seeds
  (222,358 steps, 7.8 minutes) passed on the final code, with #436's
  y-tiptap patch; 9 relays skipped the caret check for y-tiptap's text
  merge (31 before #436). Autolink is off in its windows (see Known gaps).
- `tests/unit/lib/table-fill-load.test.ts` and
  `tests/unit/scripts/hocus-table-fill.test.ts` cover the load-time fill.
  `tests/unit/lib/table-fill-map.test.ts` compares the linear map with
  `TableMap` (width, map, problems in order, fill size and fill) on 5,000
  seeded random tables and loads 30,000 rows under a rowspan within a
  time budget; `table-fill-map-fuzz.test.ts` compares them on 3,000
  hostile ones (24 rows, spans of 30 and more and now and then a million,
  empty, short and long width arrays, NaN, infinite, negative and 0
  widths, and whether it throws). The load test puts 11
  shapes of a crafted table above a spanned one and checks that Hocus
  fills the second exactly when y-tiptap's projection keeps its spans
  (those shapes only, #450), and that a fill that throws leaves the document loading.
  `table-fill.test.ts` covers the editor: the 682 and 683 rows edge (also
  with new cells that take column widths, read the same way by Hocus), the
  limit minus one, at and plus one byte, the disabled commands, the note
  (also with a catalog that loads after it), the paste fallback, TableMap
  safety, and typing in a 3,000-row table whose widths alone disagree
  (time budget). The Hocus test checks that Redis turns the load fill off
  and `HOCUS_TABLE_FILL_ON_LOAD=1` turns it back on, with a Redis of its
  own when `redis-server` is installed.
- `table-fill.spec.ts` covers the #423 table (no fill written, never
  read-only, remote keystrokes within budget), a short table and a load
  filled by Hocus. `table-span.spec.ts` covers a pasted locked table.

#### Deploy

- Hocus behaviour changes, so restart it with the deploy (`scripts/deploy.sh`
  already does). `ecosystem.config.cjs` gains `HOCUS_TABLE_FILL_ON_LOAD=1`
  for Hocus, which the deploy's PM2 restart (`--update-env`) picks up.
  Without it, Hocus with Redis skips the load fill and logs that at
  startup. No data changes. Each document with a large
  ragged table is filled once, on its next load: look for
  `[hocus] filled` lines and `table_fill_skipped` events.

### Desktop: the exit watcher no longer kills a slow but healthy quit (#449)

#### Fixed

- **A healthy quit could be killed and reported as a forced exit.** The
  exit watcher (#430) killed main if it was still alive 1 s after
  `app.exit()`. On the macOS runner Electron's ordinary teardown took
  longer than that after a clean quit (storage closed `clean`), so the
  self-test's app was SIGKILLed (exit 137); on a user's machine the next
  launch would have logged `exit_forced_last_run`.
  - **Fix:** `EXIT_BACKSTOP_MS` is now 5 s. In recent Desktop shell runs,
    teardown after `app.exit()` took up to 2.9 s on Windows
    (`quit-large-doc.spec.ts`), 1.5 s on macOS and under 0.1 s on Linux;
    a hung join lasts forever, so waiting longer costs nothing. On
    Windows the watcher's `Wait-Process` waits 5 s.
  - `desktop/build/self-test.ts` now says what ended the app: its own
    120 s limit (`timed out after 120000 ms`), a signal from elsewhere
    (`killed by SIGKILL`), or the exit watcher (when `exit-watcher.log`
    is in its temporary userData). It used to report every signal as
    `killed after 120000 ms`.
  - `quit-exit-watcher.spec.ts` blocks `beforeExit` for
    `EXIT_BACKSTOP_MS` + 1 s (was twice the backstop) and gives up on a
    hung app after 20 s (was 15 s).

### Test: stored-table opens wait for the table again (#447)

#### Fixed

- **`table-span.spec.ts` failed on busy CI runners:** "an honest sheet below
  300 hostile tables opens the same as when it was there first" timed out
  waiting 10 s for the editor, on unrelated pull requests and in the merge
  queue. The spec's `openStored` had waited for the table within 30 s
  (`goto` with `waitForEditor: false`), but #437 put back the plain open,
  with `goto`'s 10 s wait for `.tiptap`; that document takes about 9 s to
  show on a busy runner. The 30 s wait and its note in `tests/TESTING.md`
  are back. Test only.

### Desktop: quitting always ends the process (#430)

#### Fixed

- **The app could keep running after quit on Windows.** With a large
  document whose window didn't answer the quit flush, the quit coordinator
  waited 3 s, terminated the storage worker at 5 s and called `app.exit()`,
  but the process was still alive 15 s later (nightly, `windows-latest`,
  `quit-large-doc.spec.ts`; the same signature as #106).
  - **Why:** `app.exit()` stops main's loop at once, then teardown joins
    every worker thread. A terminated storage worker stuck in one native
    call (a SQLite step or checkpoint) is never joined, so the process
    hangs there. No timer in main can fire by then, and `process.exit()`
    takes the same path, so nothing inside main can end it.
  - **Fix:** just before `app.exit()`, main spawns an exit watcher
    (`desktop/main/exit-watcher.ts`): `/bin/sh` on macOS and Linux,
    System32's Windows PowerShell on Windows. On Windows it is not
    detached: a detached `powershell.exe` (no console) never ran its script
    on `windows-latest`, and a child Node doesn't detach joins libuv's
    kill-on-close job, which only main holds, so it ends with main: it
    writes its line before the kill (a failed write never stops the kill)
    and never outlives main. If main is still alive 1 s
    (`EXIT_BACKSTOP_MS`) later, the watcher kills it (SIGKILL; on Windows
    `TerminateProcess`, a non-zero exit code) and appends
    `forced_exit <UTC time>` to `exit-watcher.log` in userData. The next
    launch logs `exit_forced_last_run` and removes the file. A healthy quit
    ends first, and the watcher ends with it. It is armed after the
    updater's install at quit (`beforeExit`, now run by the quit
    coordinator), so a slow AppImage install is never cut short. On the
    normal path storage has closed or been terminated by then; the 6 s
    watchdog exits whatever is pending, so a checkpoint or the daily copy
    still running then can now be killed 1 s later (SQLite's WAL keeps
    every committed row). Spawning it takes about 1 ms (macOS). The
    `RunAsNode` fuse stays off: the watcher is not Electron.
  - The `exit` (and `watchdog_exit`) mark now says `watcher` (`spawned`,
    `failed`) and `watcherMs`. `spawned` means only that the spawn
    returned: a watcher that fails later (PowerShell blocked by AppLocker
    or WDAC, no `sleep` or `cat` on the watcher's fixed `PATH`) kills
    nothing, and the quit goes on unwatched, as before. A storage worker
    that shutdown terminates logs `storage_terminated` with the op it was
    running (op name only) and for how long, so the next hang names its
    native call.
  - An updater `beforeExit` that throws no longer stops `app.exit()` from
    running; the mark then carries `beforeExit: failed`.
  - Test hooks strand a worker thread in a SQLite query at quit
    (`TINYDOCY_TEST_STRANDED_THREAD=1`) and block `beforeExit` for a while
    (`TINYDOCY_TEST_SLOW_BEFORE_EXIT_MS`); both are release-bundle markers.
    `quit-exit-watcher.spec.ts` checks that the watcher ends the app (it
    hung past 15 s without it) and that a 2 s `beforeExit` still quits
    with code 0. Its cleanup ends the whole process tree on Windows
    (`taskkill /T /F`), where Playwright's process is main's parent.

#### Operations

- Every quit on Windows starts a hidden `powershell.exe` that endpoint
  security may flag; blocking it is safe (see the desktop release runbook,
  "The exit watcher's PowerShell on every quit").

### Fix: two windows typing first into one empty paragraph keep both words (#436)

#### Fixed

- **One window's first words could vanish:** when two windows typed their
  first letters into the same empty paragraph at nearly the same moment,
  one window's word was lost, or letters came out doubled or scrambled,
  for everyone. A two-window Playwright race lost or mangled text in 11 of
  30 runs; it now keeps both words in every run (100 of 100).
  - Cause, in `@tiptap/y-tiptap`: each window's first keystroke adds a
    Yjs text to the paragraph, so it holds two side by side, which
    ProseMirror joins into one text node. On the window's next keystroke
    the sync wrote that node back by rewriting the first Yjs text with the
    whole text and deleting the second, the other window's, whose later
    keystrokes then landed in a deleted text. The other window, owning the
    second text, also merged it into the first and deleted it on the next
    remote change, which lost keystrokes crossing it and moved its own
    caret before its first letter.
  - The y-tiptap patch (`patches/@tiptap%2Fy-tiptap@3.3.1.patch`) now
    splits the ProseMirror text across the Yjs texts and edits each in
    place (`alignTextRuns`; an insert at a boundary joins the left text),
    and no longer merges or deletes them. Clearing such a paragraph empties
    each text in place, as y-tiptap already did for one text, so a
    keystroke crossing the clear is kept. Only a block holding several Yjs
    texts side by side takes the new path; the check costs nothing
    elsewhere, so typing is unchanged. Not filed upstream yet.
  - Editor chunk group +119 B gz (y-tiptap's sync plugin is eager; ledger
    line in `scripts/check-editor-chunk-size.ts`, measured with clean
    builds on `main` at ebc2a0a: 407,727 → 407,846 B).
- Tests: `tests/e2e/concurrent-first-typing.spec.ts` (the two-window race
  against the dev Hocus, settling to one order in both editors, both Yjs
  copies and on the server) and `tests/unit/lib/y-concurrent-first-typing.test.ts`
  (crossed updates headless: every keystroke crossing, 300 random
  schedules, marks, a replace and a clear across both words with a
  crossing keystroke, surrogate pairs; each fails on the patch before this
  fix). `tests/unit/ci/tiptap-patches.test.ts` also checks that both
  builds no longer contain the text-merge calls.

#### Known gaps

- An inline node added in or next to one of the side-by-side texts still
  takes y-tiptap's old rewrite (#445): in a paragraph where A typed `quick`
  and B typed `brown`, a hard break A adds at the boundary or inside
  `brown` loses a crossing keystroke of B's, and both windows adding a
  break at once can double a word (`quickbrownbrown`). A paragraph holding
  one text keeps the keystroke, unless it already has a hard break: any
  paragraph with one takes the same rewrite (on `main` too, upstream
  y-tiptap), so deleting across the break loses a crossing keystroke.
- Found while testing, not fixed here (`lib/sync/`, #434's area): when
  both windows set the title's ids on their first edit, one window's
  entries lose the map conflict, and the server's sync step 2 then holds
  that window's clocks as deleted content while they are still live there.
  `squattedClock` (`lib/sync/overlap-verify.ts`) reads that as a squat and
  the window re-issues its items under a fresh client id, so the other
  window briefly shows its word twice before the delete arrives. The
  final text was right in every run.

### Security: hold deletes over a reconnect's own unverified clocks (#428)

#### Security

- **Deleted text planted at someone's offline clocks:** client ids aren't
  authenticated, so while a person is away someone can write text under
  their id at their next clocks, in a paragraph of the attacker's own that
  stays live, and delete only that text. When the person reconnects with
  offline edits at those clocks, their state vector already covers them, so
  the server's sync step 2 carries no structs there, only that delete. It
  used to delete their own live offline text on their side before the
  `placement` refusal of their re-send arrived, and the re-issue then moved
  text that was already deleted: lost for everyone. It needed no guessed
  placement, and it reproduced on `main` against a real Hocus.
  - From the server's sync step 1 until the reconnect re-send's outcome is
    known, a session now holds every received delete over the clocks that
    re-send covers (its own clocks past their last acknowledgement, stored
    ids from the device copy included) and applies the rest of each frame
    (`lib/sync/held-deletes.ts`, `verifyOnSync` in
    `lib/sync/overlap-verify.ts`).
  - The outcome is explicit, not read from the provider's count (which
    restarts at 1 on every open while frames queued offline are still in
    flight, so their acknowledgements ended the hold early): right after
    the re-send, the session sends a sync check, a stateless
    `tinydocy:sync_check:<nonce>` that Hocus echoes back to that connection
    only (`lib/sync/sync-check.ts`). Hocuspocus handles a connection's
    frames one at a time and the guard echoes from `beforeHandleMessage`,
    so an echo means every earlier frame was applied; a refusal closes the
    document before the check is read.
  - Echoed: the held deletes apply. This keeps the honest case: a peer
    deleted text whose acknowledgement the dropped socket lost, and it ends
    up deleted.
  - Refused, or the socket closed first: they are dropped. Yjs puts a
    document's whole delete set in every sync step 2, so the rejoin brings
    them again, after the re-issue, when they hit only the given-up ids.
  - Unanswered within 10 s (`HOLD_TIMEOUT_MS`; a slow uplink or a stalled
    server): dropped, and the session syncs again, waiting twice as long
    each time. After three re-syncs (`HOLD_RESYNCS`, about 2.5 min) the
    deletes stay held and the document pauses as after a refusal's last
    try, until a reload. An unanswered re-send never counts as accepted.
  - The hold wraps the provider's `onMessage` on that one instance; nothing
    in HocuspocusProvider is patched. Stopping it in any order leaves the
    provider whole.
  - Acknowledged clocks move on echoes too, to the state each check
    covered, then by counting the server's acknowledgements of later
    frames: the provider's count reached 0 with frames still in flight, so
    a frame lost with the socket could be recorded as acknowledged and a
    squat at its clocks went uncaught.
  - An echo after a refused frame (a read-only connection refuses without
    closing) acknowledges nothing, and every open, not only a close,
    forgets the checks before it, so a check sent before a detach and
    attach is never answered on the next connection.
  - The guard answers at most 20 checks a minute per connection and
    ignores malformed ones, logging `ws_sync_check_refused` once per
    document per window. It never relays them.
- **A pre-#399 copy racing in two tabs no longer stops on
  `schema_rejected`:** the server's overlap hint now names a `gc` conflict
  (`kind: "gc"`; older clients ignore the field), and a session skips the
  re-issue of a `gc` hint at an id that neither it nor its device copy ever
  wrote under (not its own id, no acknowledged or stored clock). Such an id
  is a forged map entry an old copy still holds, which the guard collected;
  re-issued as the session's own, it was refused for its schema on every
  reload. That tab keeps the forged value locally, as a reload already did.

#### Still open

- A plant with the person's exact placement and deleted content at their
  offline clocks: the server can't compare deleted content, so their
  re-send passes as a repeat and the held deletes apply, exactly as in the
  honest lost-acknowledgement case. Closed for clocks the session never
  sent by "deletes over offline clocks no peer could have seen" above
  (#442). It stays open for frames in flight when the socket dropped and
  for ids a page load takes in from the device copy; only an authenticated
  client id (the per-device secret proposal in #428, an owner decision)
  closes those.
- A Hocus rolled back without the bundle never echoes checks, so every
  editor pauses after a reconnect (#443).
- A `gc` plant at an id from a copy saved before #422 (it stored no ids):
  the session can't tell it from a forged entry, so it no longer re-issues
  it, and the document pauses after five refusals until a reload. Such
  copies gain stored ids on their next save.
- With `HOCUS_REDIS` across several instances, the guard's in-process
  writer tracking still counts a person whose connection moves instance as
  reconnected (production runs one instance). The desktop app has no
  acknowledged clocks or reconnect re-send, so neither change covers it.

#### Deploy

- Nothing to do. Hocus restarts with the deploy, before the new bundle is
  served. Clients from before this change keep working: they send no
  checks, and they ignore the hint's new field.
- A new bundle against a Hocus from before this change gets no echoes: its
  reconnect re-sends pause the document after about 2.5 min instead of
  applying anything. Roll Hocus back only together with the bundle.

### Nightly: a joined live document keeps one title; the Firefox axe check fits its budget (#440)

#### Fixed

- **Desktop: a joined document could open as "Untitled" with the shared
  title under an empty one** (nightly `share-join.spec.ts` on
  windows-latest, both attempts). A join opens ready but not confirmed
  until its first sync, and the editor mounted on its empty document.
  Tiptap's Yjs binding writes the editor's own empty title and paragraph
  into the document on its first view update (presence arriving, a
  focus), so when the first sync came later than that, as on a loaded
  Windows runner, the server's content landed beside them. Reproduced on
  macOS by delaying main's `share.state` answer: 2 or 3 of 5 joins had two
  titles.
  - The window now shows the skeleton until the join's first sync, the
    server's content arriving, or the join ending
    (`components/desktop/share/first-sync-gate.tsx`). Every other
    document is ready and confirmed at once and never waits; nothing can
    be typed into a join that has no content yet, which would have landed
    beside the server's title too. Once lifted it stays open and observes
    nothing more.
  - While it waits, a banner over the skeleton says why in the status
    chip's words ("Opening the live document…", "You're offline…", or the
    paused reason) with **Cancel joining**, so a join whose server is
    unreachable no longer looks like a page that is just slow.
  - Any sync now confirms the document, not only one that leaves Joining
    (`use-live-share.ts`).
- **Desktop: reopening a join that never synced made two titles too.**
  Main told a join from its empty storage, but the window stores the
  schema stamp before the first sync, so a join closed before its first
  sync (a reload, a document switch, a quit) read as Live next time and
  was seeded beside the shared title. Main now asks the share's row
  whether anything from the server was ever stored (`received`, the
  document's `remote_changed_at`, set by the first `remote` append; no
  library format change). The chip says Joining, not "Live · connecting",
  until then.
- **Desktop: Cancel did nothing during a join.** It only aborted a share's
  upload. During a join (Joining, Offline or Paused before the first
  sync) it now gives the join up through the sync reducer
  (`JOIN_CANCELLED`) and `share.stopSyncing`: an empty copy goes to Trash
  and the window shows the library ("Stopped joining. The empty copy is in
  Trash."); a copy that already holds text stays as a Local document. A
  paused join's chip offers Cancel too.
- **Desktop: renaming a join that never synced from the library** put a
  title heading of its own into the empty document, beside the shared
  title once it arrived. It is refused now: "This live document hasn't
  arrived yet. Rename it once it opens." (`awaiting_first_sync`).
- **Firefox nightly: the continue chip's axe test timed out.** It ran
  light and dark in one test, each a full open, leave and reopen (about
  15 s in Gecko on CI), past the 30 s test budget. Each theme is now its
  own test. Axe itself finishes in about 1 s; nothing hangs.

#### Tests

- `tests/unit/components/desktop/first-sync-gate.test.ts`: a join shows
  the skeleton, never the editor, until it is confirmed or the server's
  content is in; a Local document shows the editor at once; the editor
  shown while the document loads gives way to the skeleton once it is
  known to be a join; once lifted the gate stays open and stops observing;
  the banner's words follow the join (Joining, Offline, Paused) and its
  Cancel; one handle per document, given back on unmount.
- `tests/unit/components/desktop/live-share-first-sync.test.ts`: the first
  sync confirms a join whether the share read says Joining or Live;
  Cancel during a join leaves the share and hands an empty copy to the
  shell unseeded, keeps a copy holding text as Local, and goes on joining
  when main refuses.
- `share-handlers.test.ts`: a join reads as joining until its row has
  `received`, with the schema stamp stored; test builds hold only a
  never-synced join's connection. `format-3-live.test.ts`: `received`
  follows the first `remote` append only, not a migration or a local
  edit. `desktop-root.test.ts`: a never-synced join's rename is refused
  and nothing is written. `status-chip-present.test.ts`: a paused join
  offers Cancel.
- `share-join.spec.ts` holds the first sync (`__tinydocyJoinHold`, a
  test-build hook in main, absent from release bundles) so every run sees
  the skeleton and its banner before the content, then checks one title;
  a new test lets a join wait past the grace (Offline banner), cancels it
  and checks the library shows and the link asks again.

### Fixed: Firefox shows a table under a long rowspan at once (#431)

#### Fixed

- **A table under a long rowspan froze Firefox.** Gecko works out
  collapsed table borders in time quadratic in a rowspan's length. A
  stored table with one cell over 14,000 rows took 1.7 s of style and
  layout before it showed (stock Firefox 161 and Playwright's build;
  5 s or more on CI). Chromium took 0.12 s. Anyone can write such a table
  to the public sandbox through raw Yjs, so it could freeze every Firefox
  reader.
  - Editor tables now draw separated borders: each cell draws its right
    and bottom edge, and the table draws its top and left
    (`table-node.scss`). This is linear in both engines. The same table
    now lays out in 0.05 s in Firefox and is unchanged in Chromium.
  - In Chromium and Firefox, lines, cell sizes, header shading and the
    selection tint look the same. Where two lines cross, collapsed
    translucent borders painted the pixel twice, and now paint it once.
    The hovered column-resize handle now covers 1 px of the table's
    bottom edge in Firefox and Safari.
  - Safari draws inner grid lines as light as the outer edges (it painted
    shared collapsed borders twice, so they were darker). At 125% and 150%
    zoom it now draws the grid at all (collapsed 1 px borders vanished
    there), and each row is about 0.8 px taller.
- `table-span.spec.ts` times that table's layout in each engine. It
  fails on collapsed borders in Firefox (1.7 s against 0.4 s). Stored
  tables open within `goto`'s 10 s again, as in Chromium.
- The Page popover's axe check still skips in Firefox. Its "Page
  crashed" was a crash of Playwright's Linux Gecko build, not a page
  error: stock Firefox 161 runs the check clean.
- Editor chunk group +43 B gz, CSS only. The ledger line is in
  `scripts/check-editor-chunk-size.ts`, measured with clean builds on
  `main` at ebc2a0a: 407,727 → 407,770 B.

### Fixed: exported tables lay out fast in Firefox (#438)

#### Fixed

- **HTML export (Download as HTML, Send a copy):** exported tables drew
  collapsed borders, which Gecko lays out in time quadratic in a rowspan's
  length, so a hostile document with 14,000 rows under one cell took over
  a second to show once exported and opened in Firefox. On screen they now
  draw separated borders, the model editor tables use (#437), in
  `lib/export/html-page.ts`: about 30 ms in Firefox and Chromium.
  - In Chromium and Firefox the grid looks the same, light and dark, except
    where two lines cross (painted once now, not twice). Safari draws inner
    lines as light as the outer edges (it painted shared collapsed borders
    twice).
  - Printed, tables still collapse their borders, so a table split across
    pages keeps its top and left edges on each page.

### Fixed: a document over the size limit can be copied to a new one (#431)

#### Fixed

- **Paste-and-clear left a document read-only for good:** every deleted
  paragraph stays in a document as a tombstone of about 19 bytes (Yjs keeps
  it so concurrent and offline edits merge), so repeated paste-and-clear
  cycles took a document past `MAX_DOC_SIZE_BYTES` with almost no content
  left (40 cycles of an 8 KiB paste of one-word lines store 2 MiB, 0.1 KiB
  of it content). The server refused it and nothing said what to do.
  - The size notice now offers **Copy to a new document** in the sandbox
    (`lib/tab-copy.ts`, a lazy chunk). The content, cloned without its
    history and without its comments (they stay with the original), is
    written under a new document id. It is listed as a tab, right after its
    source, only once the server acknowledged it, so no visitor opens it
    half-made; it opens, with keyboard focus in it, if its source is still
    the open tab, and is announced either way.
  - One copy per document at a time: trying again, or the notice shown
    again, resumes it rather than making a second one.
  - Its deadline is 20 s for the new document's first sync; past that, the
    copy fails and nothing is listed. An upload already under way is never
    failed on time alone: past 20 s the notice says "Still saving the
    copy…" and waits until the server acknowledges it, refuses it, or the
    connection drops. Offline, it fails at once and says so. The tab limit
    and a refusal also keep the source open and say so.
  - The cap still counts history: tombstones are real memory and storage,
    and a cap on content alone would let anyone grow a document without
    bound by inserting and deleting. `bun scripts/measure-paste-clear-growth.ts`
    shows the split.
  - `DocumentIndex.create` takes an optional `id`, for a document written
    before it is listed; every implementation and both contract suites
    cover it.
  - A given id is listed only when it is a new-document UUID
    (`lib/platform/document-id.ts`), so no caller can list a system
    document or an arbitrary name through `create`.
  - A copy whose rejoin the server turns away after the write ends as
    offline and keeps the written copy, rather than failing it.
  - In dark mode the notice's text is dark on its light red background
    (about 6.9:1; light text there was 2.8:1).
  - Editor chunk group +412 B gz (ledger line in
    `scripts/check-editor-chunk-size.ts`).

### Security: a reload remembers the device's earlier client ids (#422)

#### Security

- **A long squat under an id from an earlier page load:** a page load
  restored from the device copy writes under a fresh client id. It used to
  forget the ids its earlier loads wrote under, so a squat at one of them
  (any run at least as long as that load's offline edits) went uncaught and
  left the copies apart for good, the #414 harm through a reload. A phone
  discarding the tab offline was enough.
  - The device copy now keeps the client ids this device wrote the document
    under, each with the clock the server last acknowledged
    (`lib/offline/local-doc-store.ts`, `lib/sync/acknowledged-clocks.ts`).
    A restored session takes them in before it connects, so its reconnect
    re-send and receive check cover them: the squat is refused with a hint
    and the offline edits move to a fresh id, as for a live squat.
  - Bounded: the 32 most recent ids per document (`OFFLINE_MAX_CLIENT_IDS`),
    merged across tabs, versioned, and read as none when malformed. An
    older tab's save keeps ids newer tabs wrote; given-up ids go first when
    the list is full. They go with the copy on expiry, removal and "Delete
    offline copies", and `NEXT_PUBLIC_OFFLINE_CACHE=0` still deletes
    everything.
  - One session per device owns each id, decided by a Web Lock
    (`tinydocy-client/<document>/<id>`, `lib/sync/client-locks.ts`), not by
    awareness. A session holds the lock of every id it writes under and
    takes one before treating a stored id as its own, so two tabs restoring
    the same copy (browser session restore) never re-issue an id twice, and
    presence someone fakes under a closed tab's id can't stop its recovery.
    A session whose lock request is refused leaves that id to the tab that
    holds it. The locks go when the session closes.
  - Earlier page loads' ids with no stored clock (copies from before this
    change) follow the same rule: re-issued only once their lock is taken.
  - An acknowledgement that moves a stored clock asks for a save (debounced
    with the copy's other saves), so a reload doesn't send again what the
    server holds.
- A copy saved before this change carries no ids, so the first reload of it
  is covered only as before; ids written from then on are kept.
- Without Web Locks (Lockdown Mode, Safari before 15.4) the rule from before
  this change applies: stored ids aren't taken in, so a reconnect re-sends
  everything the server holds of an earlier page load's id, and a hint
  re-issues it (the awareness check from before can't hold by then: the
  provider has already cleared other clients). A lock manager that rejects
  requests counts as none. A short squat is caught there as
  before; a long one still isn't, and two tabs restoring one copy together
  can both re-issue an id, as before.
- A session's write to the device copy now finishes before the session lets
  its locks go, and each save waits (up to 500 ms) for its id's lock first.
- An earlier page load's last deletes (a tab closed just before a reload)
  can reach the server and not the copy, which saves on a debounce, and
  Hocuspocus broadcasts a document's stored state as it loads it, so the
  reload can get those items again as deleted content over the copy's live
  ones. Under a stored id that is a delete the copy missed, never a squat:
  the deleted content stays deleted. A plant with the owner's placement and
  deleted content at a stored id therefore goes uncaught, as before (#428).
  A collected (GC) struct there counts as a missed delete only when the
  copy's item sits, at any depth (a list item's or a table cell's
  paragraph too), in a block deleted in the copy or in that same frame,
  with everything between collected in it as well (Yjs collects content
  only under a deleted block), so a collected plant over a reload's live
  offline edits is still caught and re-issued.
- The desktop app keeps its awareness rule for now; it has no stored ids.

#### Deploy

- Client only. Nothing to do.

### Security: collected structs planted at someone's next clock are refused (#421)

#### Security

- **A collected (GC) struct planted at a disconnected person's next clock
  (#421):** it needs no placement, only their client id and next clock,
  which their last awareness state shows. Hocus ends up holding those
  clocks collected through a GC struct, through items under their id that
  Yjs integrates collected (anchored on a collected struct, or inside a
  paragraph already deleted), or through items under their id in a
  paragraph the attacker deletes in the same update or a later one. Hocus
  skipped the person's frames over those clocks, collected the ones
  anchored on them, and its sync step 2 then deleted that text on their
  side too: their keystrokes were gone, and it looked like someone had
  deleted them.
  - Neither the write nor the collected struct can be told from honest
    ones: honest clients write unseen clocks as collected (text deleted
    with its paragraph), and every delete of a paragraph collects what
    others typed in it. So every collected struct now counts as a possible
    plant (`lib/security/collected-plants.ts`), the ones the guard collects
    itself too (forged map entries, #399): an attacker can steer the guard
    into collecting someone's next clocks.
  - An update that places an item over a collected struct in a type that
    is live on the server, or writes new clocks anchored on its own
    client's last clocks, collected, is refused with `update_overlap`
    (`ws_update_overlap`, `kind: "gc"`) and the hint #419 added, from the
    first of those collected clocks. The session re-issues its clocks
    under a fresh client id and rejoins with every edit. A connection
    typing on next to clocks it wrote itself passes: someone deleted the
    paragraph it is typing in.
  - Sync step 2 leaves collected structs out of its delete set, so a
    person reconnecting keeps their text until the re-issue. Honest copies
    lose nothing: Yjs collects only under a deleted item that stays in it.
  - The checks are binary searches: 60,000 collected runs and a frame of
    60,000 items anchored on them take about 90 ms and 45 ms (a linear
    scan took 2.5 s and 10 s in review).
  - Honest traffic that meets it: typing on, right after a reconnect or
    from another tab sharing the offline copy, after one's last text when
    someone else deleted its paragraph meanwhile. It logs a `gc` line,
    re-issues that text and what follows it, and converges with the
    paragraph deleted.
- **Tests:** the guard and a real Hocus, with plants sent collected,
  collected by the server in the same update or a later one, anchored on a
  collected struct, written into a deleted paragraph and as attributes,
  shorter and longer than the offline run, live and offline, and across a
  Hocus restart; a pending plant its owner's write cuts; a forged map
  entry at someone's next clocks that the guard collects; a timing test;
  honest traffic (offline, in
  one transaction, repeated, typing on in a deleted paragraph on the same
  connection, also against a real Hocus, and after a reconnect). The
  comments agreement test now gives each client one connection.

#### Known gaps

- A plant with deleted (not collected) content at a disconnected person's
  next clocks still drops their keystrokes, wherever it is placed: the
  server's sync step 2 deletes them on their side before the `placement`
  refusal arrives (#428).
- A page reload with unsynced offline edits starts a new client id, so a
  plant at the earlier load's id at least as long as those edits is never
  re-sent over and still drops them when the device copy doesn't store
  that id: copies saved before #422 (above) until they sync or expire (14
  days), ids past the 32 kept, and browsers without Web Locks.
- A device copy synced before #399 left pending structs out of sync step 2
  (2026-12-02) may hold a forged map entry live that the server holds
  collected; it keeps it. Copies not saved since then expire by 2026-12-16.
  A second tab racing the release re-sends it, re-issues it as its own and
  then stops on `schema_rejected` (#428).
- With `HOCUS_REDIS` across several instances, which connection wrote a
  client's last clocks is tracked per process: a connection moving to
  another instance counts as reconnected (production runs one).

#### Deploy

- Hocus only. It drops the `collected_runs` and `guard_collected_runs`
  tables and their triggers, if an unreleased build of this change created
  them. The web client already handles the hint.

### Nightly: Mobile WebKit and Mobile perf pass on CI runners

#### Fixed

- **Mobile WebKit (iPhone 15):** the job started `make dev` without
  `NEXT_PUBLIC_LIBRARY=1`, so `/library` said "My documents is turned off"
  and every `library-phone*` spec timed out (23 failures a night). It now
  starts the dev servers with My documents on, as CI's Playwright shards
  do, and warms `/library` before the tests. Two specs also failed on
  Linux WebKit alone: a download's name there has underscores for spaces
  (`Q4_plan.tinydoc`; Safari keeps the spaces), and the first `?lang=ar-XB`
  load on a cold dev server took longer than the 5 s poll (now 30 s).
- **Mobile perf:** the Aa sheet's first frame after a tap is CPU-bound
  (no request during the throttled taps); GitHub's runners measure about
  190 ms at 4× CPU against a 150 ms budget set on an M-series Mac, which
  measures 50–64 ms. That budget is now scaled for CI with `budget()`
  (`tests/helpers/time-budget.ts`); the cold load's network-bound budgets
  are unchanged.

### Tests: the nightly Firefox shards and unit-run comparison go green

#### Fixed

- **Firefox shards ran without My documents or the share view.** Nightly's
  `firefox` job started `make dev` without the `NEXT_PUBLIC_LIBRARY=1` and
  `NEXT_PUBLIC_SHARES=1` that CI's chromium shards use, so every library
  and share spec (about 40 a night) failed on a page that wasn't there. The
  job now builds them the same way and warms `/library`.
- **Gecko drops `clipboardData` from `new ClipboardEvent(...)`.** Every
  synthetic paste in `markdown-paste-size`, `paste-rule-budget`,
  `document-surfaces` and the two library image specs reached the editor
  empty in Firefox. They now attach the DataTransfer as an own property,
  as `helpers/clipboard-event.ts` already did.
- **Playwright's Gecko crashes ("Page crashed") on some role reads.** The
  Word count figures and the web Settings close check read the DOM
  instead; the Page popover's axe tests skip in Firefox
  (`GECKO_ROLE_CRASH`).
- **Chromium-only checks skip in Firefox:** the stored visual baselines
  (Linux Chromium pixels), the Persian-layout ⌘⇧F keys (CDP raw keys) and
  the page fonts' layout-shift checks (Layout Instability API, CDP).
- **Browser differences in the assertions:** the page font checks compare
  `font-family` without quotes (Gecko quotes only where it must); the
  300-table colspan paste allows Gecko twice the time (about 3× slower
  than Chromium there), and the stored-table opens wait for the table
  within 30 s, not 10 s for the editor (Gecko lays out 14,000 rows in
  over 10 s on CI).
- **Races a slow runner loses:** `toolbar-surfaces` reads the formatting
  row by name (a selected paragraph also shows the selection bubble's
  row, which has the same buttons); the Mermaid templates note is checked
  for contrast once the submenu has faded in; the pathological Markdown
  paste check gives each 64 KiB shape its own document (one document took
  the run past Hocus's 2 MiB cap, turned read-only, and the next paste
  never landed).
- **`hocus-shares.test.ts` takedown failed with `SQLITE_BUSY` under
  `--parallel`.** The test opened the operator's connection without the
  10 s busy timeout `scripts/share-admin.ts` uses, so a takedown that met
  Hocus's debounced store failed at once. Both share-admin suites now open
  it as the CLI does (`openOperatorDb`).
- The stress probe's links pass budget (8 ms) scales on CI like every
  other time budget (`budget()`); it measured 9.9 ms on a nightly runner.

### Dependencies: DOMPurify 3.5 and cross-spawn 7.1.1 for two high advisories

- **DOMPurify 3.4.17 → 3.5.0** (GHSA-hrxw-jjj6-2g2j): a nested `<form>`
  could make a template expression reassemble when `SAFE_FOR_TEMPLATES`
  output is parsed again. TinyDocy doesn't use `SAFE_FOR_TEMPLATES` (it
  sanitizes Mermaid SVG), but `bun audit --audit-level=high` fails every
  PR until the version moves. The floor in `package.json` is now `^3.5.0`.
- **cross-spawn 7.1.0 → 7.1.1** (GHSA-w3gc-668g-rf8f, command injection on
  Windows), a dev-only dependency of ESLint and shadcn, and of
  electron-builder in the desktop packaging (`desktop/build/bun.lock`,
  whose own audit fails the desktop packaging jobs); lockfiles only.
- Editor chunk group +535 B gz (upstream DOMPurify code; ledger line in
  `scripts/check-editor-chunk-size.ts`, measured with clean builds on
  `main` at 3ba2a2b: 407,192 → 407,727 B).

### Security: nobody can delete or lock out another person's next keystrokes (#413, #414)

#### Security

- **Deletes aimed at clocks nobody has written (#413):** client ids aren't
  authenticated, and awareness shows each person's id and next clock. A
  delete over clocks someone hasn't typed yet waited in Yjs's pending
  deletes and erased their keystrokes as they arrived, on the server and
  on every client. Hocus now keeps a pending delete only over the clocks
  its pending structs hold, and trims the rest after every update and when
  a document loads (`pending_deletes_trimmed`). It trims instead of
  refusing, the way it cuts other forged pending input, because honest
  clients relay pending deletes in their encoded state. Sync step 2 no
  longer sends the server's pending deletes either.
  - A pending struct planted where the person types next, matching their
    write (their predicted anchor with deleted content, or the very
    character), no longer keeps such a delete alive. Before an update is
    applied,
    Hocus drops pending deletes over every clock it writes, and cuts
    pending structs it overlaps unless it repeats them exactly. An honest
    re-send carries its own deletes, and an exact repeat (an old device
    copy relaying pending structs) stays.
- **A struct planted at someone's next clock (#414):** every update of
  theirs then overlapped it and was refused, so they lost each later edit
  until they reloaded, after five tries.
  - Pending plant: Hocus now cuts a pending plant and applies their update
    (`update_overlap_cut`, with a `kind`).
  - Integrated plant: Hocus still refuses (`ws_update_overlap`, with a
    `kind`), first sending the client a hint with the squatted client id
    and clock. That now includes a plant with the person's own placement
    and other live content (`kind: "content"`), which used to be skipped
    silently. The session then moves its own items from that clock to a
    fresh client id (`lib/sync/overlap-recovery.ts`), deletes what the
    server holds there, and rejoins. Every edit survives, with no reload,
    and presence and comment anchors follow the new id.
  - A plant with the person's own placement and deleted content agrees
    with anything, so Hocus skips their frames there. The session now
    checks each update it receives under an id it wrote against its own
    items, before Yjs applies it, and on a mismatch re-issues at once and
    deletes the squatted clocks on the server. An update holding only
    someone else's structs is ruled out from its header, undecoded.
  - Squats made while a session was offline: a reconnect now re-sends the
    session's clocks the server holds past their last acknowledgement
    (`lib/sync/overlap-verify.ts`), up to the server's state, so a run
    past a clock the server collected isn't refused. These squats used to
    be skipped, leaving the person's copy apart from everyone else's for
    good; now they are refused with a hint.
  - The sandbox and the web `/s/` view do all of this. The desktop app
    re-issues on a hint only.
- Rejoining after `update_overlap` no longer asks the server to close the
  document again; on the shared socket that close waited and ended the
  rejoin (`provider_initiated`).

#### Known gaps

- A plant at the person's next clock while they are disconnected (offline,
  or a disconnect that falls between their frame and the plant's
  broadcast; a connected session catches the broadcast) with deleted or
  collected (GC) content. Their frames there are skipped and, on
  reconnect, the server's delete set deletes them on their side too. The
  copies agree, but those keystrokes are lost (#421 covers the collected
  case; the deleted-content case stays open, #428).
- Desktop has no reconnect re-send or receive check yet.
- With Redis across several Hocus instances, a plant and the person's
  write reaching different instances can still leave the copies apart.
  This predates the change.
- A squatter who plants again at every fresh id is not limited: each plant
  the receive check catches re-issues at once, with no close, and each
  re-issue drops the person's undo history and rewrites every struct's
  origins, work that grows with the document. Plants the server refuses
  pause the person after five tries. Throttle and the logs are the answer.

#### Deploy

- Hocus and the web client deploy together as usual. An older client
  ignores the hint and keeps today's behaviour.

### Tests: the paste rules' growth check measures the fastest of three

#### Fixed

- `paste-rule-budget.spec.ts` "the rules' cost grows linearly" took one
  plain paste from one paste with the rules, at 32 KB and 64 KB. On a
  busy runner the plain paste alone could take as long, so the 32 KB cost
  hit its 1 ms floor and the ratio became the 64 KB time (69.9 and 105
  against a limit of 3 in #420's merge queue runs). It now takes the
  fastest of three of each; the check is unchanged.

### Production turns on the features that landed dark

#### Changed

- **Production feature flags live in git:** `deploy/production.env`
  holds the build-time switches production turns on, one comment each,
  and only public values (`tests/unit/ci/production-env.test.ts` allows
  only its listed keys, each with a short flag value, and checks that only
  `scripts/deploy.sh` reads the file). `deploy.sh` copies it from the
  build checkout to `.env.production.local` before `bun run build`;
  Next.js ranks that above the host's `.env.production`, which keeps its
  own values (Hocus URL, site URL, GA id, privacy contacts). Code defaults
  stay off, so CI, the e2e suites and the nightly production build are
  unchanged.
- **On in production:** live shares (`NEXT_PUBLIC_SHARES`), comments
  (`NEXT_PUBLIC_COMMENTS=on`), smart chips (`NEXT_PUBLIC_DOC_CHIPS`),
  presence (`NEXT_PUBLIC_PRESENCE`), the web Settings dialog
  (`NEXT_PUBLIC_WEB_SETTINGS`), touch organise
  (`NEXT_PUBLIC_TOUCH_ORGANISE`), tablet input
  (`NEXT_PUBLIC_TABLET_INPUT`), phone autocorrect
  (`NEXT_PUBLIC_PROSE_AUTOCORRECT=on`) and the product pages `/download`
  and `/releases` (`NEXT_PUBLIC_PRODUCT_PAGES`).
- **Held (owner, 2026-12-03):** My documents stays off
  (`NEXT_PUBLIC_LIBRARY=0`) until it has its own origin (`LIBRARY_HOST`,
  D11): on the sandbox's origin the sandbox's scripts could read it.
- **Hocus in production** (`ecosystem.config.cjs`): `HOCUS_SHARES=on`,
  `HOCUS_ASSETS=readonly` (no uploads: no shipped web client uploads share
  images, so `on` would only serve scripted clients),
  `HOCUS_COMMENTS=on` and `HOCUS_SHARE_ORIGINS=https://tiny.docs.plus`.
- **Known gaps, turned on anyway (owner):** `/download` says the desktop
  app isn't out yet and offers no download, `/releases` and its feed are
  empty, the product pages' My documents links point to
  `my.tiny.docs.plus`, which has no DNS yet, and the sandbox intro,
  `llms.txt` and `/download` still describe My documents while it is
  held. Smart chips (`NEXT_PUBLIC_DOC_CHIPS`) show nowhere until it is on.
- `scripts/deploy.sh` builds on the code defaults when the deployed commit
  has no `deploy/production.env`, so a revert or rollback still deploys.
- Docs: the deploy runbook's new "Production feature flags" section (how
  to turn one off again), the README's configuration tables and the share
  takedown runbook say where production's values live.

**Deploy:** two deploys of the merge commit, because `deploy.sh` changes
apply from the deploy after the one that pulls them in.
1. Before merging, on the host: check the `ws.tiny.docs.plus` Traefik
   route sends every path and method to Hocus (`/api/shares/*`, PUT
   included), that `dirname(DB_PATH)/assets` has room for
   `MAX_ASSET_STORE_BYTES` with more than 1 GiB free
   (`SHARE_DISK_MIN_FREE_BYTES`), and that the host backup copies
   `dirname(DB_PATH)/assets` along with `db.sqlite` (P4.4d Deploy note:
   `rsync --ignore-existing` plus `VACUUM INTO`). Optionally create the operator token
   (share takedown runbook §3a) and set up `SHARE_ALERT_WEBHOOK_URL`.
2. Merge. The automatic deploy restarts Hocus with shares and comments
   on and share images read-only, and builds Next.js **without** the flags (the live
   checkout's old `deploy.sh` runs).
3. Deploy the same commit again: `gh workflow run deploy.yml`. Its log
   shows `- Environments: .env.production.local, .env.production` in the
   build, and the site then serves the flags.
4. Check: `curl -s https://ws.tiny.docs.plus/api/info` lists
   `"features":{"shares":"on","comments":"on","assets":"readonly"}`;
   `/releases` and `/download` answer 200 (both 404 with the flag off);
   `/s/<a uuid>` shows the share handoff (404 with the flag off).
5. To turn one feature off later: its line in `deploy/production.env` (or
   its Hocus mode in `ecosystem.config.cjs`) in a pull request, then one
   deploy.

### Fix: a ragged table is filled once, not on every remote keystroke (#415)

#### Fixed

- **A collaborator's keystroke took 9–14 s in a writable window holding a
  large ragged table (#415):** prosemirror-tables' `fixTables` fills a
  short row with a step of its own, and y-tiptap hands the raw table
  back, as Yjs holds it, on every remote change until the window's next
  local edit writes the fill, so each keystroke refilled it, and Tiptap's
  `getChangedRanges` is quadratic in steps too. `TableSpanGuard` now
  fills a changed table the way `fixTable` does (same cells, same places,
  the same attribute fixes; `extensions/table-span/table-fill.ts`) in its
  one replace step, and keeps each raw table's whole fix and each raw
  row's fill, so a remote change that leaves the table alone gets the
  same node back and one in a cell refills only its row. The selection
  is mapped through the inserted cells. At 14,000 short rows with two
  windows open, a remote keystroke takes about 335 ms instead of
  9.4–9.9 s; at 7,000 rows it costs what the same table already whole
  does (about 130 ms). Read-only windows still show short rows short.
- **The caret left a filled cell on each remote keystroke:** y-tiptap
  restores a remote change's selection through its copy of the table as
  Yjs holds it, short rows and all, so a caret in a cell the window had
  filled in moved two rows on. The caret now moves with the deepest
  node around it that is unchanged: its table when the change was
  elsewhere, its row when a collaborator edited another row of the same
  table. Undo and redo keep y-tiptap's selection, where the undone edit
  was. A remote edit in the caret's own row still moves it, as on `main`.
- Nothing new reaches Yjs: the fill is still written with the window's
  next local edit, never from a remote change, so two windows that fill
  the same table at once can't add its cells twice. Writing it from
  every window as soon as it fills would: Yjs keeps both windows'
  inserts, the doubled row makes every other row short, and each window
  would fill those again. Editor chunk: +1,145 B gz.

#### Tests

- `tests/unit/extensions/table-fill.test.ts` (serial: timing budget):
  `fillTable` matches `fixTables` on every problem shape and 300 seeded
  random tables; one step, the same node, no Yjs update and no undo
  entry per remote change; the caret in short rows, filled cells and a
  nested table's filled cell, while another row of its table changes,
  and after undo; a remote cell edit refilling one row;
  read-only windows; the next local edit writing the fill once; pasted
  short and nested tables; two windows filling at once converging; and a
  remote keystroke over 8,000 short rows under 250 ms (5.2 s before).
- `table-fill.spec.ts`: two writable windows get a raw table of 14,000
  short rows at once, fill it without writing it and take each remote
  keystroke within 1.5 s (CI 4.5 s); at 2,000 rows they edit in turn,
  match, and Yjs holds every row with two cells, none twice.

### Tests: two notice checks read the status pill only

#### Fixed

- `palette-prefs.spec.ts` and `web-settings.spec.ts` looked for a notice
  ("Text size 18 px", "General settings reset in this browser.") anywhere
  on the page. `announce()` also fills its screen-reader region 100 ms
  later, so when the lazy pill drew after that the text matched twice
  and Playwright's strict mode failed (the merge queue run of #416). Both
  now read `[data-status-pill]`, as the document specs do.

### Fix: Home and End act on the current line on a Mac too (#401)

#### Fixed

- **Shift+Home on the last line selected back into an empty title
  (#401):** macOS browsers apply the system's text bindings, where
  Shift+Home and Shift+End select to the start or end of the whole
  document and Home and End only scroll. With an empty title the
  document starts inside the title, so the selection reached into it.
  Neither the title-first schema nor the placeholder nor
  `AdoptPendingSelection` caused it; Windows and Linux already moved by
  line. The eager `LineBoundaryKeys` extension
  (`extensions/line-boundary-keys/`) now runs Home, End, Shift+Home and
  Shift+End through the browser's own visual-line move
  (`Selection.modify(…, "lineboundary")`, soft wraps and right-to-left
  included) on macOS and hands the result to ProseMirror inside the
  keydown; Windows and Linux keep the browser's own keys, which already
  act on the line. Shift+Home then Shift+End keeps the selection's anchor
  (macOS extends from the selection's edge), and the moved caret scrolls
  into view as the native key does. A node or table-cell selection, an
  IME composition and a browser without `Selection.modify` keep the
  browser's key. ⌘↑ and ⌘↓ still go to the document's start and end. A
  head put at a soft wrap some other way (Shift+→, Shift+click) is not
  known to be on the earlier line, so Shift+Home from it stays on the
  next one. Editor chunk: +431 B gz.

#### Tests

- `line-boundary-keys.spec.ts` (Chromium and WebKit): the #401 document,
  Home and End, soft wraps, Shift-key sequences at a soft wrap, the
  anchor kept over Shift+Home then Shift+End, a scrolled-away caret
  brought back into view, a collaborator typing above the selection and
  earlier in the same line between Shift+End and Shift+Home, Shift+Home
  after End then ⌘← and Shift+↓ (macOS only), and the title; unit twin
  `tests/unit/extensions/line-boundary-keys.test.ts` (adds the anchor,
  scroll, collaborator, moved-selection and local-edit cases).
- slash-menu's closed-menu Home and End test now expects the editor to
  take both keys on macOS (it pinned them as unprevented, which still
  holds elsewhere).

### Tables: a huge colspan or rowspan no longer freezes the tab (#397)

#### Fixed

- **Table spans are bounded** (`boundTableSpans`, `lib/table-span.ts`):
  a table is at most 1,000 columns wide (a colspan takes only the columns
  left in its row) and each rowspan ends at the last row. Every table of
  one pass (a paste or import, an export, and in the editor the whole
  document) shares two budgets: 10,000 cells that `fixTables` fills into
  short rows, and 250,000 map entries that spans add beyond each cell's
  own. Each table first spends an allowance of its own (one filled cell
  per row, four map entries per cell) and draws on the shared budgets
  only past it, so an honest merged table (a Gantt chart with merged
  months, a sheet with a merged pair on every row) never touches them:
  it comes back unchanged, and every client shows it the same whatever
  arrived first. A table past its allowance that fits what is left keeps
  every span; one that doesn't is narrowed to what is left, down to what
  its allowance holds and at least its widest row's cell count. Pasting
  `<td colspan="5000000">` held Chromium's main thread for 13 s: Tiptap's
  table view drew a `<col>` per column, prosemirror-tables maps `width ×
  height` entries, and `fixTables` fills every short row out to the
  table's width, so 100 small tables of one wide cell above 9 short rows
  (23 KB) filled in 900,000 cells. Paste and the Markdown and Word import
  bound each `<table>` where its cells are parsed (`SpanSafeTableCell`,
  `SpanSafeTableHeader`, in the editor's and the headless schema);
  `TableSpanGuard` bounds a table that arrives any other way (a stored
  document, a device copy, a collaborator's raw Yjs write, `setContent`)
  before the table plugin maps it, charging the tables it leaves alone
  first so a later change can't widen one, and rebuilding the changed
  tables in one replace step (a stored table of 5,000 narrowed rows took
  3.1 s to open and 2.4 s per remote keystroke with a step per cell; it
  now opens about as fast as the same table without spans and takes
  10 to 100 ms per remote keystroke). y-tiptap hands a narrowed table
  back raw on every remote change, so the guard keeps each raw table's
  last bound and gives the same node back when the table meets the same
  budget; a new node each time made prosemirror-tables map it again,
  quadratic in rows under a rowspan (a colspan-999 cell spanning 19,500
  rows took 1.7 to 2 s per remote keystroke; now about 25 ms at 14,000
  rows). A change from Yjs is shown
  bounded without writing to Yjs, so it also works in a read-only
  window, and a writable window saves it with its next edit; a bound
  after a local change joins that change's undo step. HTML export, the
  desktop's previews (version history, daily copies, templates) and
  Markdown export read stored spans through the same bound. The parse
  reads each `<table>` once per parse (a later parse of a live document
  bounds it afresh, so a cell ProseMirror drew again keeps its spans),
  and a cell outside its table's rows (a DOM the HTML parser didn't fix
  up) spans nothing.
- **Editor chunk:** +1,984 B gz (403,597 → 405,581 B, clean builds).
  Measured together with #404's 27 B and #401's 431 B in the batch that
  merged them, the group grows 2,451 B (→ 406,048 B), and the ledger
  rises to 14,199 B.

### Forged map entries no longer split the live document from its stored state (#399)

#### Security

- **A forged attribute could read differently live and after a reload:** an
  update could write a heading's `level` (or any element attribute or map
  value) in a shape Yjs never writes: an item holding two values, or one
  carrying a right origin. Yjs orders a key's items by arrival, so with
  such an item in the chain the live document on Hocus and a fresh load of
  its stored state disagreed on the value until the document unloaded:
  seed 29703 of the overlap fuzz kept `level="forged"` live, while every
  client joining later saw no `level`. The guard now refuses an update
  writing one (`schema_rejected`, `#forged-map-entry`), including any item
  whose right origin is a map entry. An item whose key isn't known yet (its
  origin is pending) is held as before, because honest text typed before a
  sync step 2 looks the same. When an update would release it into a map
  key, Hocus takes it out before applying the update
  (`map_entry_collected`): when the update writes for the same client id
  (its sender most likely owns the id the forger took), it cuts that
  client's pending structs from the entry on, so their next clocks stay
  free; otherwise it turns the entry's own clocks into a GC. Honest pending structs below it, even
  under the same client id, still land. The releasing update is refused
  only when it re-sends a copy of the planted struct above clocks the
  server hasn't integrated yet, which only a device copy synced before
  this change can hold (below). The split repair from #398 stays, for
  documents stored before this.
- **Sync step 2 no longer hands clients the server's pending structs:**
  Yjs's `encodeStateAsUpdate` includes them, so a client used to hold a
  struct an attacker anchored on its next clock and integrate it before the
  server decided anything, then show a value nobody else saw. Hocus now
  answers sync step 1 with only what it has integrated (and its pending
  deletes); clients get pending structs in the broadcast once they
  integrate. The stored state still keeps them. A sync step 2 Hocus
  encoded just before the guard took a pending struct out is encoded
  again before it is sent. One gap remains: a device copy synced before
  this change can still hold such a struct, show the forged value until it
  reloads, and, if the struct sits above clocks of that person's that the
  server hasn't integrated (their own next clocks, or edits of theirs the
  server still holds pending), have its reconnect refused with
  `#forged-map-entry` logged under the victim's IP (see the abuse
  runbook).
- **The guard's checks stay linear:** the map entry check copied and sorted
  the update's delete set for every entry (a 533 KB frame took 6.3 s
  against 20 ms in Yjs; about a minute at the 2 MiB cap), and the overlap
  check compared every struct with every pending struct of its client
  (0.7 s for 20,000). Both now sort once and binary-search.

#### Tests

- `map-entry-shape.test.ts` replays seed 29703, a right-origin entry and
  one released from pending in plain Yjs (where live and fresh disagree)
  and through the guard, and runs honest sets, undo and redo, re-sends,
  text typed before a sync step 2 and a reconnect over a struct planted on
  the sender's next clock (both shapes) through it. It also covers the
  releasing client's race, the remaining gap for old device copies, and
  the cost of both checks (`SERIAL_FILES`).
- `sync-step2-pending.test.ts` checks the sync step 2 Hocuspocus sends
  through a real `Hocuspocus` instance.
- The overlap fuzz has a `maps` mode aimed at map keys' chains, 1,500 seeds
  in the unit suite, and now also checks two clients fed every broadcast
  (one synced at the start, one before each step) against the server.
  Outside the suite, 100,000 seeds with deletes, 50,000 with maps and
  30,000 plain ran with no failure, and after the review fixes, with the
  client checks, 35,000 with deletes, 36,500 with maps and 33,000 plain.
  The schema soaks also fail on `map_entry_collected`.

### Import: a table whose rows fit only without the repeated header imports (#405)

#### Fixed

- **One more pack without header repeats when a slice can't hold its
  rows:** `packFragments` and `sliceTable` already packed once more with
  no repeated headers when the slices passed the 2 MiB cap or the
  fragment limit, but not when a slice after the first couldn't hold one
  group of joined rows with the header repeated (a 30 KiB header over a
  110 KiB rowspan group), so the file was refused as too large. That
  case now takes the same single retry (`HEADER_MISFIT` in
  `lib/import/html-handoff.ts`); still at most one retry per file, and
  every cap keeps its value. A group too large with the header in the
  first slice is still refused.

### One shared ICU formatter for the palette, "/" menu and word count (#404)

#### Changed

- **The plural formatter loads once:** the palette, the "/" menu and the
  word count each carried their own copy of the ICU formatter (about
  1.86 KB gz each). Its engine is now `lib/i18n/message-format.ts`, one
  lazy chunk (2,054 B gz) they share, fetched with `import()` from
  `lib/i18n/format.ts` as a surface's chunk evaluates. The palette and
  "/" hosts, the phone Insert sheet and the word count wait for
  `loadFormatter()` before their first render, so a status line never
  shows a raw plural; a failed fetch is retried by the next open (the
  word count says so, with Retry). The extractor refuses imports of the
  engine outside `lib/i18n`, so no chunk takes a copy again.
- **Budgets lowered, about 1 KB of headroom each:** production builds
  measure the palette's first Alt+/ at 21,745 B gz (from 23,252 B; A7
  budget 23 → 22.25 KB) and the "/" menu's group at 8,376 B (from 9,786 B;
  10 → 9.25 KB). Both tests count the shared engine apart and check it
  ships once. The editor chunk group grows 27 B gz (the two hosts' waits;
  ledger 11,748 → 11,775 B).

### Admin socket: created with its final mode

#### Fixed

- **The Hocus admin socket is created as 0600 (`lib/security/hocus-admin.ts`).**
  The umask was 0o077, so the socket appeared as 0700 and became 0600
  only after the `chmod` that follows `Bun.serve`. It was owner-only
  throughout, but the share-admin unit test read the mode in that gap and
  failed on CI now and then (seen on #409). The umask is now 0o177, so
  the mode never changes; the `chmod` stays as a backstop.

### Import: long Word tables are sliced by rows instead of refused

#### Changed

- **A Word table of about 700 rows or more now imports (IM3):** one HTML
  fragment holds at most 128 KiB, 3,500 tags and attributes and 4,500
  parsed elements (the caps from `746d5c9`), so a two-column table of
  about 700 rows made the whole file "too large". A table past the caps
  is now sliced into consecutive tables that each fit them
  (`sliceTable` in `lib/import/html-handoff.ts`), its header row (the
  `<thead>`, else a first row of `th` cells) repeated in each while it
  is at most a quarter of each cap, with rows a `rowspan` joins kept
  together. Every slice is checked against the caps before it is handed
  over, so no fragment past them is ever built; one row past them alone,
  or text and elements the parser moves out of the table past them,
  still makes the file too large. The same path slices a long HTML table
  inside Markdown. The report says "1 long table was split into smaller
  tables." Slicing is linear, comments included: 20 ms for 5,000 rows
  and 70 ms for 20,000. The one-fragment caps and the worker's 20 s stop
  keep their values.
- **The 2 MiB HTML cap now counts the slices (review of #395):** both
  the Word and the Markdown path check the fragments they hand over,
  slices included, against `MAX_DRAFT_HTML_CHARS` and
  `MAX_HTML_FRAGMENTS`, and slicing stops as soon as it passes them. A
  header past a quarter of the caps is not repeated, and one that would
  push the slices past the cap is dropped from all but the first slice,
  so a 130 KB header over 65,000 tiny rows (501 MB of HTML from a 362 KB
  `.docx` before) imports as 1.3 MB.
- **Slicing follows the HTML table model:** `rowspan` is read as the
  parser reads it (` 3`, `+3`, `0` to the end of its row group, never a
  `rowspan=` inside another attribute's value); each `tbody` and `tfoot`
  keeps its own rows and tag, and no rowspan crosses into the next one;
  text and elements the parser moves out of a table and loose cells are
  kept, never dropped. Slices after the first are filled against their
  own size, not the first's.
- **Re-check of #395:** text between loose cells is moved out of the
  table once, no longer also kept in their row, and `<td/>` opens a cell
  as HTML reads it (both had duplicated text); a cell, row or row group
  without its end tag ends where the parser ends it. A comment ends at
  the first `-->` or `--!>` in one forward scan, as the HTML tokenizer
  ends it: each comment was a scan to the end of the input, so 60,000
  comments between rows took 7.1 s to slice (92 ms now), a table and
  100,000 `<!---->` took 31.4 s to pack, past the worker's 20 s stop
  (16 ms now), and `fragmentCost` took 7.6 s on them (3 ms now). When
  repeated headers would pass the 2 MiB cap, the whole file is packed
  once more with none repeated, rather than dropping them table by table:
  eight 227 KB tables with 30 KB headers (1.74 MB) were refused.
- **Re-check 2 of #395: no rows lost to markup that never ends.** A long
  table holding a comment, tag or CDATA section that runs past its end,
  or a raw-text element (`textarea`, `plaintext`, `title`, `script`,
  `style`, `xmp`, `iframe`, `noembed`, `noframes`, `noscript`), is too
  large again, as before slicing: it was closed at the table's end, and
  the parser read the next slices into it (a `.md` table of 3,000 rows
  and an unclosed `<!-- todo` kept 1,834). The split into top-level
  elements now reads end tags as the tokenizer does (quotes included),
  skips comments whole and lets an end tag close only an open element of
  its name, so a stray `</tr x=">">` between rows no longer ends the
  table (the review's file kept 1,834 of 3,000 rows). Each slice, and
  what the parser moves out of the table, is now a fragment of its own,
  so markup before a slice never changes how it parses. A pack past the
  fragment limit with headers repeated is tried again without them.
- **Import refuses markup that parses without a body:** a fragment that
  opens with `<frameset>` (a Markdown block, or what the parser moves out
  of a table) made DOMPurify return null in Chromium, and the import
  failed with a script error. It is now refused as a damaged file.

#### Tests

- `table-slicing.test.ts` (serial: clock budgets): generated 700-row and
  5,000-row tables slice within the caps, in order, the header in each,
  in linear time; th-row headers, no header, rowspan groups, a row or a
  group past the caps, a slice too deep, and non-tables; the same tables
  as Word files through `docxDraft`. `import-sanitizer.spec.ts` parses a
  5,000-row table's slices in Chromium: one table each, header first,
  5,000 body rows in all, each within the one-task bound.
- `table-slicing.test.ts` also: a 130 KB header over 100,000 tiny rows
  (`packFragments`), the same as raw HTML in Markdown (`handOffHtml`)
  and as a crafted Word file (`docxDraft`) import with the header once
  and the HTML within 2 MiB; a header the budget can't repeat is
  dropped; slicing stops at its budget; `rowspan` forms, row groups,
  `tfoot`, fostered text and loose cells. `import-sanitizer.spec.ts`
  parses such a table's slices in Chromium and finds every text.
- Re-check: text between loose cells and after a `<td/>` appears once;
  cells, rows and row groups without end tags; fostered content past the
  caps is refused; comment endings as the tokenizer reads them; 100,000
  comments through `fragmentCost`, `sliceTable` and `packFragments`
  within a `budget()`; eight tables whose headers fit only unrepeated.
  `import-sanitizer.spec.ts` now finds each text exactly once.
- Re-check 2: a 3,000-row `.md` table with an unclosed comment,
  `<textarea>`, `<plaintext>`, `<style>`, quoted attribute or SVG CDATA
  is refused, and one with a stray `</tr x=">">` or a closed comment
  between rows keeps all 3,000 rows (`handOffHtml`, every fragment parsed
  in happy-dom and, in `import-sanitizer.spec.ts`, through Chromium's
  sanitiser and schema parse); markup before a sliced table gets its own
  fragment; a pack past its fragment limit retries without repeats.

### Fix: clicks and keys act on the selection the browser just moved (#382, #387)

#### Fixed

- **A click could be lost when a collaborator's caret moved at the same
  moment (#382):** the browser moves the selection on a click, and ProseMirror
  reads it on the next `selectionchange`, which can come tens of
  milliseconds later on a busy page. A collaborator's caret redrawn in
  that gap (y-tiptap's awareness update), or any other redraw that
  changes neither the document nor the selection, wrote the old caret
  back over the click, so typing went where the caret had been. The
  eager `AdoptPendingSelection` extension
  (`extensions/pending-selection/`) lets ProseMirror read the pending
  selection before such a transaction and moves the transaction onto
  it. Typing and selection moves skip it; it waits while an IME is
  composing and until ProseMirror has handled focus itself. #381 fixed
  the comment highlights' redraw the same way.
- **A shortcut right after Shift+Home acted on the old caret (#387):**
  ProseMirror reads a selection the browser moved by itself (Home, End,
  Shift+arrows) on `selectionchange`, which Chromium queues behind input.
  On a busy page the next key ran first: Shift+Home then ⌘B stored bold at
  the caret instead of bolding the line, and Shift+Home then Backspace
  deleted one character instead of the selection. The same extension now
  reads that selection in a key handler ahead of every keymap (priority
  100,000). Editor chunk for both fixes: +244 B gz.

#### Tests

- share-view's schema-floor test leaves the quarantine (#387).

### Fix: Your formats Save catches up on phones (#380)

#### Fixed

- **Phones: "Save selection as format…" stayed disabled after a format
  applied (#380):** the Aa sheet's Your formats controls re-rendered from
  the context store's cached action view, and a view cached before the
  formatting engine landed (every E action reads as available then)
  compared equal to the next one, so Save never caught up once the engine
  said "nothing to save" and Note then applied italic. The controls now
  re-render when their reason itself changes.

#### Tests

- mobile-bar's "Your formats apply … Save opens the save view" leaves the
  quarantine. A new mobile-bar test holds the engine chunk until the sheet
  is open and checks Save enables after Note; the Save test waits for the
  palette's first open with `paletteFocus`, like the other first-open
  tests.

### Tests: the nightly is green again

#### Tests

- **Palette and "/" menu budgets:** the nightly's production-build
  budgets failed since 2026-12-01. The palette's first Alt+/ grew from
  17,094 B to 23,252 B gz and the "/" menu from 6,999 B to 9,786 B gz,
  all of it shipped features: the ICU formatter both need for their
  plural messages (`lib/i18n/format.ts`, about 1.86 KB each), the
  palette's page and view preferences, Print, the shortcut sheet,
  templates and "Linked from", and the keyboard-inset store the "/" menu
  follows. Budgets raised to 23 KB and 10 KB (byte budgets never block
  features, owner decision of 2026-11-22).
- **Serial unit run:** the nightly also runs every unit file in one
  process, where four tests failed because earlier files leaked state:
  `filter-url.test.ts` replaced `window.location` for good (pseudo-locale
  boot, the Settings window's `?pane=`), `heading-fold-storage-key.test.ts`
  left an Awareness interval running that delayed `setImmediate` by up to
  a second (`copyLibraryBatched` timed out), and `word-count-host.test.tsx`
  left its sheet open for a later file to break (`link-picker.test.ts`).
  Each now cleans up after itself. So do the files a local run's order
  exposed: two more that leaked an Awareness, the library index contract
  harness (it left each case's index live, which also timed out
  `copyLibraryBatched`), and `settings-window.test.tsx` and
  `web-settings.test.ts` (they left the theme-color meta and a running
  prefs runtime for `theme.test.ts`). The copy tests now yield to a timer:
  under `bun test` a `setImmediate` sometimes waits for the next pending
  timer, so timers other files leave behind could stall a copy.
- **AggregateError in every unit run:** importing `@playwright/test` under
  happy-dom made its bundled source-map-support send sync XHRs, which
  happy-dom runs in a child process that crashed on the refused
  connection. The test setup now answers sync requests with a 404 in
  process.

### Fixed: a quick release onto Trash or Pinned drops in Safari (#374)

#### Fixed

- **Library: a document dragged onto Trash or Pinned and released at
  once didn't drop in WebKit (#374):** a pointer move renders at
  React's continuous priority, in a later task, and WebKit can deliver
  the release first, so a quick release dropped on the row the pointer
  had left, or nowhere, even though the target lit up a moment later.
  The library's pointer sensor now renders the last position
  synchronously on release, and the drop reads the target from the
  collisions that render commits, not from dnd-kit's `over`, which is
  set one passive effect later at default priority and so stays a move
  behind even after a sync render. One extra render per drop, none per
  move.

#### Tests

- `library-sidebar.spec.ts` "dropping on Pinned pins, on Trash trashes"
  runs on `library-webkit` again (it was `test.fixme`). New: a flick
  onto Trash released at once, and two tests that send the last
  `pointermove` and the `pointerup` from inside the page, in the same
  task and in the next one, on all three library projects. Without the
  fix the in-page tests fail 20 of 20 runs on every project; with the
  sync render alone (reading `over`) too.

### Security: a re-send over a collected struct (#378), and a split map entry that wedged a document

#### Security

- **A split map entry could stop a document syncing for everyone:** an
  update could write an element attribute or map value as one item of
  length 2, and a delete of one half then split it, leaving the left half
  live. Deleting the parent element afterwards made Yjs throw while
  collecting it, and Yjs then never ran a transaction's cleanup again for
  that document. Hocus stopped broadcasting and storing every change, from
  anyone, until the document unloaded. Hocus now deletes the live half in
  the transaction that split it, so the broadcast carries the delete and
  every copy converges. That is what a fresh load of the stored state
  already gave. Honest clients write every entry as one item, so they never
  trigger this. Each repair logs `map_entry_split_repaired` (see the
  abuse runbook), and the schema soaks fail on it. The repair walks each
  item at most once, so one update stacking thousands of splits on one key
  costs no more than Yjs's own apply (a walk that revisited them was
  quadratic: 2.7 s at 40,000 splits, blocking Hocus for every document).
- **#378, an item re-sent over a collected struct:** it threw inside the
  live `applyUpdate` (`o.origin`). The guard's overlap rule already refuses
  it with `update_overlap` before the apply; this PR adds the deterministic
  regression test, and tests that an honest client's re-send after a
  reconnect still converges.

#### Tests

- The overlap fuzz can also send deletes (`runOverlapEpisode(seed, stats,
  { deletes: true })`), so the server collects children of deleted types
  and splits items. 1,500 seeds run in the unit suite with no live apply
  throwing. Its guarded-server helpers are shared with the new tests.
- `map-entry-split.test.ts` times 40,000 splits on one key against
  `budget(1000)` (3.8 s with the quadratic walk, about 0.4 s now), and runs
  serially.

### A stopped daily copy leaves no journal behind (#223)

#### Fixed

- **Desktop:** a daily copy stopped mid-transaction (a quit that has to
  terminate the copy thread, a crash, a kill) left SQLite's rollback
  journal, `library-<date>.sqlite.partial-journal`, next to the partial
  copy, and nothing ever deleted it: the quit's cleanup, a failed copy and
  the next open's sweep looked only for `.partial`. Each now deletes the
  partial and then its journal (retrying while Windows reports them busy),
  and a copy no longer starts while today's partial or its journal is
  still held: it waits for the next idle pass instead of writing into a
  leftover file. While a held leftover blocks today's copy, Settings shows
  the copy as failing (`daily_copy_blocked`), traced once as
  `COPY_BLOCKED`, instead of a quietly ageing last copy. Soak `T4-copy` and
  the stuck-copy quit test now fail on a leftover journal too.

### The Windows segment-prefetch flatten, tested on Windows paths (#103)

#### Fixed

- **Desktop build:** `bun run build:desktop` on Windows no longer fails
  when Defender or the indexer still holds a freshly exported segment
  payload: the move into the flat `__next.<segment>.__PAGE__.txt` name,
  and removing a duplicate payload or the emptied segment folder, retries
  `EPERM`, `EBUSY` and `EACCES` (and `ENOTEMPTY` for the folder, while a
  deleted file is still held) for about 1.5 s before it reports the file
  and fails the build.

#### Tests

- `desktop-export-win32.test.ts` replays Next 16.4.6's own segment naming
  (`convertSegmentPathToStaticExportFilename` over a `path.relative`
  segment path) with `path.win32`, which reproduces the nested
  `__next.about\__PAGE__.txt` layout on any OS, then flattens that
  simulated Windows `out\` and checks it equals the macOS and Linux
  layout and that the protocol handler's rule serves the dotted name.
  `flattenSegmentLayout` takes its filesystem and path module as an
  optional host for this; the build passes none.

### Tests: the schema guard's linear-time test uses the CI time budget

#### Tests

- `hocus-document-guard.test.ts` "resolves a long chain of blocks in
  linear time" compared one raw timing with 250 ms and failed `main`'s CI
  at 253.8 ms. It now times the best of three against `budget(150)`
  (450 ms on CI), still far below the ~1.6 s a quadratic walk takes
  there.

### Tests: wave 4's flaky tests, and the app races behind four of them

#### Fixed

- **Phones: the selection cells never came back after an Aa sheet
  action (#365):** focus inside the Aa or Insert sheet (a portal) reached
  the bar's `onFocus` through React, and a sheet that unmounted with
  focus inside sent no blur React could deliver, so the bar kept
  thinking it held focus. After Paint format in the Aa sheet, selecting
  text never showed the brush cell. Once a sheet has closed and handed
  focus on, the bar now reads where focus really is; focus in its
  portalled menus still counts as the bar's, so List never swaps the
  cells out from under itself.
- **Desktop: joining a share could seed an empty title beside the
  shared one:** the session stored its schema stamp before asking main
  whether the document was still waiting for its first sync, and main
  tells a join by its empty storage. With a slow answer (Windows CI) the
  stamp landed first, the editor seeded an empty document, and the
  shared content arrived beside it, so the window stayed "Untitled". The
  session now asks before it stores anything.
- **Keys typed while a toolbar menu's chunk loads are no longer lost:**
  they were replayed two frames after the open, which on a busy page
  could be before the menu took focus. The replay now waits for focus in
  the open menu (at most a second) and goes only into that menu: keys
  are dropped if it never takes focus or focus leaves it, never typed
  into the document, nor into another menu opened meanwhile. Editor
  chunk +87 B gz, recorded in the ledger (11,504 B).
- **Safari: Enter on a focused link card split the paragraph under it:**
  WebKit sends a key aimed at the bare card to the editor that still
  holds the selection. The card now cancels Enter, deletion and
  character keys aimed at itself.

#### Tests

- `comments.spec.ts` #365 selects once the Aa sheet has closed (0/10
  before the fix, 10/10 after); a new `mobile-bar.spec.ts` test opens
  List under the bar's focus guard and keeps the menu open.
- `document-surfaces.spec.ts` Markdown hint: each paste waits until it
  has landed before the next (8/20 → 20/20 at 12 workers).
- `palette.spec.ts`: the first Alt+/ waits up to 15 s for the palette's
  lazy chunks (12/24 → 24/24 at 12 workers). The wait is shared
  (`tests/e2e/helpers/palette.ts`) by the seven other specs that open the
  palette, after `shortcut-sheet.spec.ts` failed the same way in the
  merge queue.
- `markdown-paste-size.spec.ts`: each pathological paste is timed as the
  best of three, as `fastestOf` does.
- `lazy-surfaces.spec.ts`: every chunk interception ends with no fetch
  in flight, so one test's leftover fetch can't fail the next.
- `library-sidebar.spec.ts` axe: scans dialogs only at full opacity.
- The `library-webkit` and `library-firefox` projects skip
  `library-links-sheet.spec.ts` (CDP touch, Chromium only).
- `find-painter.test.ts`: the paint wait counts only ranges over text.
  A range whose text node a redraw replaced collapses until the painter
  rebuilds it, and counting it let the assertion run early on CI.

### Dependencies: tar 8 for desktop packaging

- **`tar` 8.0.2** in `desktop/build` (was pinned to 7.5.21, through
  electron-builder and node-gyp, packaging only): six new high advisories
  (GHSA-mhqm-9wj8-w7r4, GHSA-jmj2-9c5q-vw73, GHSA-hqgx-p3r3-2cfg,
  GHSA-gvrf-jx37-rjv5, GHSA-4pf9-5fpx-xmr6, GHSA-3wwj-8j6r-q339: symlinks
  escaping the extraction directory) cover every release below 8.0.0, so
  the 7.5.21 pin no longer passes the packaging audit. `resolutions` now
  holds 8.0.2, the newest 8.x past bunfig's three-day release-age floor.
  electron-builder 26 asks for `^7.5.7` but only calls `tar.extract` and
  `tar.create`, which 8.x keeps; the packaging jobs on all three systems
  build, install and test the app with it. Drop the pin when
  electron-builder takes `tar` 8.

### Tests: steadier load-sensitive tests

- `fixtures.test.ts` (library-s and library-1k sizes, 6.9 s on CI) and
  `purge-retention.test.ts` (dated backups after 14 days, 5.3 s) took
  over the 5 s default on loaded CI runners; each gets 30 s.
- `comments.spec.ts` "Esc on a draft with text asks first" waits for the
  draft's field to take focus before typing (it lost the first key in
  about one run in five under `next dev`).

### Comments: a click survives a highlight redraw (P4.10)

#### Fixed

- **A click could be lost on a page with comments (dark):** the browser
  moves the selection at mouseup, but ProseMirror reads it only on the
  next `selectionchange`, which can come tens of milliseconds later on
  a busy page. A highlight redraw in between (the click had scrolled
  new threads into the drawn window) wrote the editor's old selection
  back, so the caret stayed where it was. The comments controller now
  lets ProseMirror read a pending selection before each redraw.
- **The comments typing gate's regression was this race, not per-key
  cost:** in the threads arm the test's click was sometimes lost and the
  keys were typed at the end of a 750,000-position document, where
  y-tiptap's per-keystroke selection walks cross every top-level block
  (2.9 against 1.4 ms of dispatch per key). With the fix the caret lands
  where clicked in every run, and the gate measures 0.946, 1.007,
  0.928, 1.038 and 1.000 locally (median 1.000; batch E without it:
  1.326, 1.149, 1.148; #330's head: 1.091 to 1.303, the same race).

#### Changed

- **The comments typing gate stays opt-in** (`PERF_COMMENTS=1` runs
  `tests/e2e/comments-perf.spec.ts`; it doesn't run by default in the
  `perf` project or CI's "features" perf leg). Turned on in CI in batch F
  part 1, it failed the perf runner at 1.052 and 1.109 (limit 1.05) from
  runner variance, while the same case's local median is 1.000.

**Deploy:** none (comments stay off: `NEXT_PUBLIC_COMMENTS` is unset).

### Comments on the web share view (P4.11)

#### Added

- **Comments on `/s/` (dark):** in a build with `NEXT_PUBLIC_COMMENTS=on`,
  where the server has them (`/api/info.features.comments`, P4.2f-2's
  `HOCUS_COMMENTS`), the share view mounts comments once the share has
  gone live: an edit link comments, a view link (or an edit link on a
  share made view-only for everyone) reads them with "You can read this
  document and its comments. Ask for an edit link to comment.", and with
  `HOCUS_COMMENTS=readonly` everyone reads them with "Comments are
  read-only on the server right now." Reading mode still allows comments.
  The author id is keyed by the share id. The web keeps no New dot.
- **Refusals:** the new `comment_rate` and `comments_unresolved` closes
  use the share session's bounded retry and pause from P4.2f-2 (no
  second retry path).

#### Fixed

- **A draft opened by the first Comment could be dropped:** the comments
  layer cleared the draft whenever its teardown ran, including React's
  development double mount right after the first Comment mounted it, so
  posting said "Select text to comment on." It now clears only when the
  layer is really gone, and a destroyed controller draws nothing.

**Deploy:** none (comments stay off: `NEXT_PUBLIC_COMMENTS` is unset; the
server needs `HOCUS_COMMENTS=on` for them anyway).

### Sharing: `share-admin delete-comment` through an operator socket (dark)

#### Added

- **`share-admin delete-comment <share-id> <thread-id>`** removes one
  comment thread (head, anchors, status, messages) and keeps the share.
  The running Hocus deletes it as a server write on the share's document,
  so every open client receives the deletion and the stored state loses
  it at once. The takedown runbook uses it instead of ending the share.
- **Operator socket** (`HOCUS_ADMIN_SOCKET`, `HOCUS_ADMIN_TOKEN_FILE`): a
  Unix socket created owner-only (0600) in an owner-only directory, never
  a TCP port, opened only when shares are on and the token file exists.
  - **The token file** is the only source of the token: a 0600 regular file
    in a private directory, at least 32 characters, opened without
    following symlinks and checked through the open descriptor.
  - **A missing token file means off**: delete it and restart to turn the
    socket off.
  - **The token** is compared in constant time. Every request is logged as
    `hocus_admin_request`, never with the token.
  - **Any other setup problem** (a missing directory, a loose one, a file,
    symlink or live socket at the path, a long or relative path) is logged
    and refused; Hocus keeps serving.
- **`share-admin ping`**: the post-deploy check that Hocus answers on the
  socket. The CLI checks the socket is its own, in a private directory,
  before sending the token.
- `ecosystem.config.cjs` turns the socket on when
  `/opt/projects/editor.docs.plus/secrets/hocus-admin-token` exists,
  passing the file's path (never the token), so every deploy keeps it. It
  stays Node 14 compatible (PM2's CLI runs it there).
- **`scripts/deploy.sh` pings the socket** after restarting Hocus when the
  token file exists; the result shows in the deploy log and never fails
  the deploy.

#### Deploy

- Nothing changes on deploy: without the token file Hocus opens no
  socket. Before shares launch, follow the share takedown runbook §3a
  once, as the PM2 user: `install -d -m 700 secrets run`, write the token
  with `( umask 077; openssl rand -base64 32 > secrets/hocus-admin-token )`,
  restart `editor-hocus` with `--update-env`, then
  `bun scripts/share-admin.ts ping`.

### Comments P4.2f-2: server comments validator (dark)

**Deploy:** none (`HOCUS_COMMENTS` defaults to `off`).

#### Added

- **Comments validator** (comments design §7.3, `lib/comments/validate.ts`,
  shared with the agreement tests): every struct a share's update adds to
  the `comments` root must be one plain value under a model key (read
  from the origin chain for an overwrite) that passes the per-entry
  check, as a plain record with its own fields only (a `__proto__`
  value is refused); heads are immutable and a message overwrite keeps its
  author and time. Refusals close with `schema_rejected` (4422), never
  repair, and log `ws_comment_rejected` without content.
- **Pending values fail closed:** in a share, an update is refused with
  `comments_unresolved` (4425), in every mode, when it holds an overwrite
  (it encodes only an origin) whose origin is in neither the update nor
  the server's document, unless its content is the editor's own (text,
  marks, elements, deletions). Yjs would hold such an item pending and
  integrate it over the origin's key unchecked once the origin arrived.
  Anything inside a type passes: element attributes, set on a new element
  or on one the server lacks. Hops follow only what Yjs integrates:
  - An id the server already has resolves from the server: a forged
    duplicate changes nothing and is never a write.
  - A struct whose start the server has is placed by its own parent and
    key, as Yjs integrates the rest. It is refused (`#overlap`,
    `forged_overlap`) when that differs from the server's struct it
    continues; an honest re-send is identical.
  - An origin hop through a struct Yjs won't integrate yet counts as
    unknown: one after a clock gap or Skip, or after the first struct of
    its client (a duplicate included) that needs another client's id
    neither the server nor the update provides. This mirrors
    `integrateStructs` and `getMissing`.
  - A struct pointing at its own client's future clock is refused
    (`#forward-reference`, from the production hotfix), and so is one
    rewriting clocks the server holds, integrated or pending, elsewhere
    (`#overlap`, from the second hotfix); the validator counts it as
    forged.
  - Writing back the same value is no overwrite and no change in any mode,
    so an offline delete followed by Undo goes through.
  - An update with more than one struct block for a client (Yjs keeps
    only the last, while a decoder sees them all) is refused as
    undecodable before anything is checked; real encoders write one block
    per client.
  - **When an honest client hits it:** only when it overwrites a value the
    server hasn't received yet, before the update carrying that value
    lands. That means editing a comment made offline, or changing an
    attribute (heading level, alignment, `dir`, a task's check) of an
    element the server doesn't have yet, typically just after a resume or
    a dropped update. A real-Hocus test measures one refusal per such
    edit, and one more for an edit made while it waits; the next sync
    step 2 carries both, so it recovers.
  - **Post-apply backstop**, independent of the resolver's predictions:
    - **What it checks:** after every transaction that changes the
      comments map, each changed value is checked as stored. It must pass
      the full entry check and the overwrite rules: heads are immutable,
      and a message keeps its author and time.
    - **It also enforces:**
      - `HOCUS_COMMENTS` as stored;
      - the caps, as the validator counts them: when a transaction's net
        change grows a count that is now past its cap, the heads and
        messages it added or grew there are reverted (never anchors or
        status, so a resolve at the bytes cap stays, and a head swap past
        the cap is no growth). Writes count as live whatever the update's own
        delete set says, since a throwing apply never reaches it.
    - **What it does:** a failing value goes back to the last value the
      server accepted for that key, else it is deleted. The same check
      runs at load. An unchanged value (a losing concurrent write) is left
      alone.
    - **Counts:** kept per changed key from the value counted before, never
      from Yjs's event (a forged struct can misreport an overwrite as an
      add), so they can't drift and a repair costs no recount.
    - **Logging:** `comments_post_apply_repair`, once per document per minute.
    - **Cost:** it runs only when the comments map changes, so a keystroke
      still costs about 6 µs through the guard.
- **Clients treat `comments_unresolved` and `comment_rate` as transient,**
  like the overlap hotfix's `update_overlap` (`lib/sync/retryable-refusals.ts`):
  desktop pauses as `transient` and the web `/s/` view as `retrying`,
  retrying 2 s doubling to 30 s at most five times (counted across syncs,
  cleared after a stable stretch: desktop's sync driver now sends
  `SYNC_STABLE` after 30 s synced), then wait for Retry. Desktop's redial
  floor after socket drops still applies, so a retry right after drops
  can wait longer than 30 s. A sandbox document whose offline budget runs
  out during the wait still rejoins, instead of staying read-only. An update that
  overlaps held clocks and also writes a disallowed root closes with
  `schema_rejected` under `HOCUS_ROOT_ALLOWLIST=on` (roots are checked
  first).
- **Cost** (unit benchmark, each frame checked then applied, as Hocus
  does): in a share with 300 threads, about 4–5 µs per keystroke and
  7–9 µs per reply through the whole guard.
- **Caps** on net live keys after the update (320 threads, 120 messages
  per thread, 3,200 messages, 384 KiB), from per-document counters kept
  by the map's own change events; over a cap closes with
  `comments_full` (4409). Deletes, re-anchors and resolves never hit a cap.
- **Rates** per connection on live updates: `HOCUS_COMMENT_THREADS_PER_MINUTE`
  (10) and `HOCUS_COMMENT_MESSAGES_PER_MINUTE` (40), closing with
  `comment_rate` (4429) and logging `ws_comment_rate`. A connection's first
  sync step 2 (its offline work) is exempt. A message counts once any write
  of the update gives its key a new value that isn't a delete marker, so a
  bigger marker written first can't hide it.
- **Load-time orphan cleanup:** anchors, status and messages whose head
  is gone are deleted when Hocus loads a share (`comments_orphans_removed`).
- **`HOCUS_COMMENTS`** (`on`, `readonly`, `off`; default `off`), reported
  in `/api/info.features.comments`.
- **`share-admin comments <share-id> [--json]`**: threads with authors,
  times and the first 80 characters of each message, terminal-safe and
  one line per field (a newline in an author's name can't fake the
  output); stored values are read as unchecked, so malformed entries never
  crash it.

### Tests: visual baselines committed; the visual spec now runs (Q9, part 2)

#### Added

- The 20 Linux Chromium baselines in
  `tests/e2e/visual-baselines.spec.ts-snapshots/`, made by the Update
  visual baselines workflow (ubuntu-24.04, run 46735297129 on the batch
  branch). The workflow now builds with the Playwright shards' flags
  (`NEXT_PUBLIC_LIBRARY=1`, `NEXT_PUBLIC_SHARES=1`); without them the
  desktop images lacked the library build's Public chip and My documents
  link, and every desktop comparison failed.
  `tests/e2e/visual-baselines.spec.ts` stops skipping and runs in the
  `chromium` shards, and the exact-names check in
  `tests/unit/ci/update-snapshots-workflow.test.ts` runs too.

#### Changed

- **Quarantined** (`tests/quarantine.ts`, until 2026-12-16, #387): the
  share view's schema-floor test (`share-view.spec.ts`, P4.6), which lost
  ⌘B after Shift+Home on loaded runners twice, failing `main` and the
  merge queue. It still runs in the non-gating `quarantine` job.
- `tests/TESTING.md`: baselines come only from the runner image. A set
  made in the Playwright Docker image differed in every image (inline
  code's system monospace font), so containers can't refresh them.

### Web library IM4: Import on the import engine (dark)

#### Changed

- **The web library's Import uses the import engine** (onboarding design
  §4.6, PR IM4), so it does what desktop's does: preflight, duplicate
  skip by file hash ("Import them again"), and one new folder per folder
  or zip with its structure. It also gets footnotes, highlights,
  callouts, links between notes kept as text, inline tags, sanitised raw
  HTML, images found inside the import, Word `.docx` and the report.
  - Web limits: 500 MB per import and per zip; more than 10,000 files
    is reported as too many. A cancel's error carries what was imported.
  - A backup with `library.json` still restores through W7's path, with
    its folders, tags, pins and views. `.tinydoc` lineage matches and a
    loose `.tinydoc`'s images from `assets/` work as before.
- **Dropped folders**: `collectDroppedFiles` reads `FileSystemEntry`
  trees with paths like `webkitdirectory`'s. Files and folders count as
  soon as a folder lists them; past 10,000 files, 20,000 folders or
  200,000 entries the walk stops without reading a file, and the whole
  drop (zips included) is refused as too many files, as on desktop. It
  never reads dot folders.
- The library is still dark (W4/W5 add its route and UI). This changes
  no code the public site loads.

### Desktop IM2: folders, zips and Obsidian vaults

#### Added

- **Import a folder, a zip or an Obsidian vault on desktop** (onboarding
  design §4.3–§4.7, PR IM2). macOS's Import… takes folders too; Windows
  and Linux get File › Import folder….
  - Everything lands in a new folder named after the source, with its
    structure. Folders deeper than the library allows merge into their
    parent, and the report says so. `![[attachments]]` are found by name
    inside the import only.
  - **Folders** are walked in main with `lstat`: links are never
    followed, and dot folders (`.obsidian/`, `.trash/`, `.git/`) and
    system litter are skipped. Walk depth is at most 32 levels, and over
    10,000 files the import is refused with the count. The walk itself
    is bounded (20,000 folders, 200,000 entries read, 10 s) and stops if
    the window closes; a walk that stops early is refused as more than
    10,000 files.
  - **Zips** cross to the renderer as one buffer (200 MiB at most:
    Chromium caps one IPC message near 256 MiB; main never unzips) and are read with the shared hostile zip reader
    (`lib/archive/`, W7). All limits are checked before anything
    inflates: entries, declared sizes, the ratio (an entry over 1 MiB
    above 200× is refused), overlaps and unsafe names. Each document
    inflates only when it is imported. A zip inside the zip is skipped.
  - An export pair (`a.md` beside `a.tinydoc`) imports once. A vault's
    documents are recorded as `obsidian` in `import_sources`.

### Desktop IM3: Word `.docx` import

#### Added

- **Word `.docx` import on desktop** (onboarding design §4.4, PR IM3),
  through the import engine. The title, headings, lists, tables, links,
  images and footnotes come through; Word comments don't, and the report
  counts them.
  - The file is read by the hostile zip reader (2,000 entries, 256 MiB
    inflated, ratio 200× over 1 MiB). mammoth 1.13 then converts a
    stored zip rebuilt from the checked entries, never the file itself,
    in the killable import worker (20 s, 50 MiB per file) with external
    file access off.
  - mammoth's HTML (at most 2 M characters) goes through the import
    sanitiser on the renderer, split between its top-level elements into
    fragments the window parses in one short task each; one element too
    large for that (a table of about 700 rows) makes the file too large.
    Word's images travel beside it as bytes and go through the image
    pipeline: each distinct image once and every repeat of it resolved, at
    most 32 MB of distinct image bytes and 128 MB read per document.
  - The zip reader now refuses a second end record inside the archive
    comment and a central directory with bytes past its entries.
  - mammoth is a lazy chunk the worker loads only for a `.docx`: 378 KB,
    113 KB gzipped. It is not in the editor, main or first-load bundles.
- HTML in imports keeps its images: raster `data:` sources and relative
  paths cross the schema parse and are resolved like Markdown images.

### Desktop IM1: the import engine

#### Added

- **Multi-file import on desktop** (onboarding design §4–§5, PR IM1).
  File › Import… now runs one engine in `lib/import/` that the web
  library can share:
  - **Preflight** for more than ten files: what will be imported, the
    images the notes use, what will be skipped, and the files imported
    before (found by the SHA-256 of their bytes, skipped unless "Import
    them again" is checked).
  - **Conversion** stays in the killable import worker (20 s per file,
    the same size caps). New: footnotes become a superscript number and
    a Notes section, `==highlights==` the highlight mark, Obsidian
    callouts a quote with a bold title, inline `#tags` library tags.
    `[[wikilinks]]` and links to other notes stay as text and are
    counted for LK5. Raw HTML inside Markdown is sanitised (DOMPurify
    allowlist) and parsed on the renderer instead of staying as text.
  - **Images** a note references are found inside the import only,
    through the image pipeline; a missing one becomes "Image not found".
    A document holds at most 32 MB of inline images; past it an image is
    left out with a line saying so.
  - **Bounded:** the worker refuses a file whose HTML (2 MB), draft (8 MB)
    or reference-link expansion would pass its cap, or one of whose HTML
    elements would take the window more than one short task (128 KB,
    3,500 tags and attributes, 64 levels; a larger block is split between
    its top-level elements, and the window measures each parsed fragment
    again before the schema parse), and builds the document state itself.
    The window yields between fragments (longest task at the caps: 20 ms
    on a laptop, about 140 ms on a CI runner). The preflight's image scan and the Markdown pre-pass are
    linear, and three files that take too long stop the import.
    Imported documents don't fill Recent, and a long import's job doesn't
    expire while it is read.
  - **Progress and Cancel**: a sticky pill with a progress bar. Cancel
    keeps what was imported and offers Move Them to Trash (with Undo).
  - **The report sheet** lists what changed and what wasn't imported,
    with Copy Report. A single file imported before asks Open It or
    Import Again.
- `import.findSources` (desktop IPC), and `import.commit` records the
  file's path and hash in `import_sources`.

### Security: refuse updates that overlap pending structs

#### Fixed

- **Two updates could put content where neither was checked, for fresh
  clients only.**
  - Update A wrote a new client's clocks 0–1 under a parent nobody sends,
    so Yjs held it pending forever.
  - Update B wrote that client's clock 0 somewhere else: the editor
    fragment, or another person's map key.
  - The live document stayed clean, but `encodeStateAsUpdate` (every
    fresh client's sync step 2, and every store) merges the pending
    structs. That merge cut A after B's clock and dropped A's parent, so
    the rest of A landed where B was.
  - In the editor fragment that is loose text, which y-tiptap can't
    convert, so new visitors couldn't open the document. The same works
    the other way round (B first, then A).
- **The guard** now refuses a struct that rewrites clocks the server
  already holds for its client, integrated or pending, with another
  placement or (pending) other content. Over a collected (GC) clock, only
  a full repeat whose every referenced id is held passes (Yjs skips it).
  - **A new close, `update_overlap` (4423), retryable** (unlike
    `schema_rejected`, which stops sync): every client rejoins after 2 s
    doubling to 30 s, at most five times in a row (counted across syncs
    until 30 s synced without one), then pauses. The sandbox and library
    show a notice with Reload; the `/s/` view shows Paused with Retry;
    desktop pauses as `transient` with Try now, then Retry.
  - Honest clients hit it only when their sync step 2, diffed against an
    older state vector, races a change to the same clocks (a
    collaborator's delete collected what they typed). The retry diffs
    against the server's new state, so they recover in one reconnect; a
    client that keeps sending an overlap runs out of tries. A schema
    violation in the same update still closes with `schema_rejected`.
  - Re-sends that repeat the same item chain pass outright: a reconnect
    while the server holds the update pending, a live update racing sync
    step 2, merged offline updates, clients resyncing after a restart
    that lost updates, content deleted since included.
  - **Cost:** one state lookup per struct. The pending structs are
    decoded only while some are held, once per change.
- **`scripts/audit-document-loads.ts`** also converts every editor
  document to ProseMirror, as the editor would, and lists those that
  throw (`unopenable`) with their loose top-level items. Hocus's load
  sweep already deletes those when the document next loads; restore
  anything else it lists from an older backup.
- **Tests:** both orders, the map key, the collected clock, honest
  re-sends with real `Y.Doc` clients (a restart that lost an update, a
  sync race, sync step 2 racing a delete in both orders, two clients
  resyncing after a restart, a re-send past collected clocks that
  recovers on its retry), the clients' retries and their cap (sandbox,
  share view, desktop reducer), and a fuzz in which a fresh client loading
  `encodeStateAsUpdate(live)` must match the live document over 1,500
  random update sequences.

#### Deploy

- Security fix, no configuration. After the deploy, run
  `bun scripts/audit-document-loads.ts` against a copy of the production
  database (`sqlite3 db.sqlite ".backup /tmp/audit.sqlite"`) and against
  the latest backup in `backups/`.
  - Documents listed as `doesn't open` with only loose top-level items
    repair themselves at their next load.
  - Restore any other listed document from an older backup (the daily
    `VACUUM INTO` copies).

### Dependencies: ws and tar security updates

- **`ws` 8.23.0** (was 8.22.2, through `happy-dom` in unit tests only):
  GHSA-37g9-w4hg-h9qr, memory exhaustion from unbounded automatic pong
  replies. It failed `bun audit --audit-level=high` in CI. Hocuspocus's
  server runs on `Bun.serve`, so production never loaded this copy.
- **`tar` pinned to 7.5.21** in `desktop/build` (was 7.5.23, through
  electron-builder and node-gyp, packaging only): GHSA-25mm-r35j-6hgm,
  `UnpackSync` never finishing after a failing entry, affects 7.5.22 to
  8.0.0 and failed the desktop packaging audit. The fix is only in 8.x,
  which electron-builder 26 doesn't accept and which is newer than the
  install's three-day release-age floor, so `resolutions` holds 7.5.21,
  just below the affected range. Drop the pin when electron-builder takes
  a fixed `tar`.

### Desktop: File › Send a Copy and Print

#### Added

- **File › Send a Copy ▸** (details spec §8.1, UX §2.4): Markdown…, Web
  Page…, TinyDocy Document…, Copy as Markdown and, on macOS, Share…, the
  same actions as the document's ⋯ › Send a Copy ▸, for the document on
  screen. **File › Print…** on ⌘P / Ctrl+P (the HIG's key; UX §4.6 kept
  it free) prints once every image has loaded. Both are disabled while
  the window shows a list instead of a document; Send a Copy also needs
  the window's file actions. ⋯ › Print… now shows ⌘P on desktop too.
- **Tests:** the menu per OS (labels, order, accelerator, enablement),
  the intents in the window, and the `electron` spec
  `file-send-copy.spec.ts`.

### Menus follow the page's direction

#### Fixed

- **Right-to-left menus:** in a right-to-left page (or inside a
  right-to-left block), menu submenus open to the left, ← opens them and
  → closes them, and the menu itself reads right to left. Every menu built
  on the shared dropdown gets it (⋯ › Appearance, Page width, Download;
  Insert › Diagram; Remove a format; the bubble's Turn into).

### Restore with deleted comments (P4.11, C8)

#### Added

- **"Also bring back deleted comments (4)"** in Version History (dark,
  with comments): shown only when the chosen version has comments the
  document lacks now, off by default. Ticked, Restore This Version also
  sets those comment keys again. It only adds: a key that exists now (an
  edit, a "Reply deleted" marker, a newer resolve) is never overwritten,
  only entries that pass the validator's per-entry check come back, no
  reply comes back without its thread, and nothing comes back past the
  comment caps (the pill says so). Only where the person may comment.
- **Who and how many:** a thread someone else wrote comes back only for
  the sharer or a Local document's owner (as for delete), so a restore
  can't undo a moderation delete or a takedown; the dialog says how many
  of those stay deleted. On a live share at most the server's
  per-minute numbers come back (10 threads, 40 comments, newest first;
  a longer thread comes back with its newest comments), so a restore
  alone stays within them; comments posted in the same minute still
  count, so the share may pause briefly on `comment_rate` and recover.
- **One undoable step:** the comments come back in the restore's own
  undo step, so ⌘Z and the pill's Undo take back the text and the
  comments together.

**Deploy:** none (comments stay off: `NEXT_PUBLIC_COMMENTS` is unset).

### Presence on phones (M26)

#### Added

- **Phones (dark, with presence):** below 768 px the avatar row collapses
  to one avatar and a count ("+2"), a 44 px target that opens the People
  list as a bottom sheet: "Names aren't verified.", you first, and 44 px
  Go to buttons; Go to closes the sheet and scrolls to that person's
  caret. Wider windows keep the row and popover. The toolbar still never
  subscribes to presence.

**Deploy:** none (presence stays off: `NEXT_PUBLIC_PRESENCE` is unset).

### Tests: the web library on WebKit and Firefox in every pull request (Q7)

#### Added

- `library-webkit` and `library-firefox` Playwright projects (the library
  specs on the library harness) and a CI job on pull requests only,
  "Browsers (webkit)" and "Browsers (firefox)". Not required checks; the
  required check names are unchanged.
- Off a Mac, `library-webkit` sends a Linux WebKit user agent (Playwright's
  WebKit claims to be a Mac everywhere, so the app took ⌘ shortcuts while
  the specs pressed Ctrl).
- "dropping on Pinned pins, on Trash trashes" is `fixme` on WebKit: the
  drop on Trash never lands there (#374).

### P4.4d-3 images in the web share view

#### Added

- **Images in the `/s/` share view retry like the desktop joiner's**
  (image store design §5.3), dark behind `NEXT_PUBLIC_SHARES` and the
  server's `HOCUS_ASSETS`: an image nobody has uploaded yet shows a quiet
  "This image hasn't been shared yet" label and appears by itself once
  its bytes arrive (the server's `asset_available`, a reconnect, or the
  retry: 2 s up to 5 min, all waiting images together, never after
  24 h). Images stay fetched with the share's token in `Authorization`
  only, verified by their hash and cached in IndexedDB with a cap, as
  P4.3+ built them. No CSP change: `img-src` already allows `blob:`.
  When the share ends the retries stop, and cached images still show. An
  image whose bytes fail the hash check now says "This image couldn't be
  verified, so it isn't shown." (desktop too) instead of "not found".

#### Fixed

- A view-only share no longer shows "New changes to this document can't
  be saved." in the editor: its bar already says View only.

### Phones M24: export, import and the share sheet on phones (dark)

#### Added

- **Send a copy on a phone** (phones and tablets design §3.5, PT-D7, PR
  M24), inside `NEXT_PUBLIC_LIBRARY` (off in production): a document's
  Share button and ⋯ › Send a copy… offer a web page (HTML), Markdown, a
  TinyDocy document and Print…. The files are the exports with images
  that Download makes (P2.8+ and P2.10+): the web page inlines its
  images, Markdown with images is a `.zip` with an images folder, the
  TinyDocy document carries them. HTML is prepared first, then shared
  through the phone's share sheet where the browser can share the file
  (else downloaded); Markdown also shares as text or copies.
- **Print a library document** prints the document only, across pages,
  without the library's header, sidebar or pills, and waits for its
  images first.
- **Export all on a phone** says "Backup downloaded." and, on iPhone and
  iPad, where to find it; the pill sits above the New button.
- **Import on phones and tablets** hides Choose a folder… (no folder
  picker there) and says how to bring a folder in.

### Comments on phones and tablets (M26)

#### Added

- **💬 Comment on phones (dark):** where the document takes comments
  (`canComment()`), the selection cells' 🖌 Paint format cell becomes
  💬 Comment, which opens the draft in the bottom sheet. Paint format
  moves to the Aa sheet's new Selection section. The sandbox keeps 🖌.
  While Paint format is armed the brush keeps its cell, so arm, select
  and apply stay three taps; and the cell goes back to 🖌 as soon as a
  share turns view-only.
- **Touch tablets:** with a selection, the row's comment count button
  becomes "💬 Comment" and opens a draft for that range; with none it
  is the count, as on desktop. On touch both are 44 px targets.
- **The comment sheet rides the keyboard:** on phones the sheet sits
  on `--keyboard-inset` and fits the visual viewport, so the reply
  field stays above the keyboard.

#### Fixed

- **The comment count stays off the phone bar:** it went into whichever
  toolbar the page had, so on phones with threads it sat in the docked
  bar. It is the row's only; phones open comments from a highlight, the
  💬 cell or ⋯.

**Deploy:** none (comments stay off: `NEXT_PUBLIC_COMMENTS` is unset).

### Tests: performance trend reports (Q15)

#### Added

- Green pushes to `main` upload the perf specs' JSON reports
  (`perf-reports-*`, kept 90 days); the page-engine and image-encoder perf
  specs now write one too.
- `.github/workflows/perf-trend.yml` (weekly, or by hand) and
  `scripts/perf-trend.ts`: each perf metric's history in the job summary,
  with drift flagged when the recent median is more than 15% above the
  baseline, and one `perf-drift` issue opened or updated. Non-blocking:
  nothing waits on it, and the report job holds a read-only token.

### P2.10+: web Download includes images

#### Added

- **A web library document's Download carries its images** (image store
  spec §5.4). The `.tinydoc` holds each stored image as a `TINYDOC2`
  asset, read from the browser's image store and checked (type and
  digest), so it imports into the desktop app with the same bytes.
  Markdown with images downloads as a `.zip` holding `<name>.md` and
  `<name>-images/<n>-<hex8>.<ext>`, the desktop export's layout; without
  images it is still a plain `.md`. A Download is at most 64 MiB with its
  images (the import cap, the `.tinydoc` counted whole): each image is
  read once, a running total kept, and the Download stops and keeps
  nothing as soon as it passes the cap, with a pill that says so. Images
  the store no longer has are named in the pill. The public sandbox has
  no image store: its Download is unchanged and still saved inside the
  click. The pills, and the item menu's new entries, are translatable.
- **Tests:** the Download of a library document with a stored image
  imports into an empty desktop library with identical bytes (unit), and
  `library-download-images.spec.ts` downloads both formats from
  `/library` with a pasted image, on Chromium and WebKit.

### Languages L1a: `lazyWithMessages` and `bun run i18n:draft`

The last two L1a pieces (languages design §3.7, §3.11). English is
unchanged, and nothing visible changes on the site.

#### Added

- **`lazyWithMessages(ns, importer)`** (`lib/i18n/lazy-messages.ts`): a
  lazy surface and its namespaces' messages load together, with no
  waterfall. In English it is the importer alone. The "/" menu, palette,
  colour panel, Insert steps, menu bodies, selection bubble and find bar
  load through it.
- **`bun run i18n:draft <locale>`** (`scripts/i18n/draft.ts`): writes a
  work list of the language's missing and stale messages
  (`.i18n-drafts/<locale>.json`, with notes, placeholders and the
  glossary rules) for an agent to fill. `--apply` checks each text with
  `i18n:check`'s rules and writes the good ones to `locales/<locale>`
  for native review in a PR. `check.ts` now exports those rules
  (`messageProblems`, `placeholderProblem`).

### Phones M23: storage and install on phones (dark)

#### Added

- **Install without nagging** (phones and tablets design §3.2, §3.3, §7,
  PR M23), inside `NEXT_PUBLIC_LIBRARY` (off in production):
  - **iPhone and iPad in Safari:** an empty library's first run offers
    "Keep your documents safe on this iPhone" with [How to add to Home
    Screen] (three steps with Safari's Share icon) and [Use in Safari for
    now], which closes it for good. With documents, the steps say to
    export first.
  - **Android Chrome:** once the install prompt is available and the
    library holds a document, the storage card has an Install row (and a
    document's ⋯ has Install app). After installing, the library asks to
    keep its storage again and says so when the browser agrees.
  - **Another app's browser** (Instagram, Facebook, the Google app, …): a
    banner says documents may not stay, with Copy link.
- **My documents installs as its own app:** the library links its own
  manifest (`/library.webmanifest`: "My documents", id `/library`, started
  and scoped where the library is served), so Install and Add to Home
  Screen never name or open the sandbox, whose id stays `/`.
- **Chrome, Firefox and Edge on iOS** see their own name in the install
  and storage copy instead of Safari's.
- **Phone storage copy:** the storage card names Safari and the iPhone or
  iPad, or "this app" in the Home Screen app (without the deletion
  sentence until the M18 device check confirms it). Can't save adds "Stay
  in this tab until it says Saved." on phones.

### Tests: golden desktop libraries for every format (Q11)

#### Added

- `scripts/fixtures/make-golden-library.ts --format <n> [--release <tag>]`
  writes a small desktop library as a release at format `n` holds one (20
  documents, folders, tags, one comment thread, 3 images, a `.tinydoc`
  export and a manifest); `--manifest-only` writes the manifest for a
  golden an older release made. Committed in `tests/fixtures/libraries/`:
  `1-unreleased`, `2-v0.3.0` (written by v0.3.0's own engine),
  `3-unreleased` and `4-unreleased` (P4.4d-2's format 4, added when wave 4
  batch E was integrated).
- `tests/unit/desktop/storage/golden-libraries.test.ts` opens each with
  the current engine on every pull request: it upgrades to the current
  format with every document, folder, tag, image and thread the manifest
  records, no `docs` row lacks a `link_key`, and the `.tinydoc` reads back
  unchanged. Released goldens are pinned by sha256. A format without a
  golden fails it.

### Sharing S-A2: image abuse tooling (dark)

#### Added

- **`share-admin assets <id> [--out DIR]`**: a share's images (full hash,
  type, size, dimensions, upload time, blocked); `--out` writes the files
  for review into a private folder.
- **`share-admin block-asset <hex> --reason …`**: blocks an image's bytes
  on every share (readers get 410 "removed", uploads get 451) and deletes
  its file; evidence copies are kept. Logs carry an 8-character prefix.
- **Images in takedowns:** `export` and `end --preserve` include the
  share's images; `end` deletes the files no other share links (in one
  transaction with the link check); `restore` brings back preserved
  images whose bytes match their hash, and a blocked one as removed (410).
- **Blocks hold against uploads in flight:** linking an upload re-checks
  the blocklist under the same lock, so a block that lands mid-upload
  answers 451 and the file never comes back. `block-asset` commits the
  block before it copies and deletes the file, so a failed copy or a crash
  leaves the hash blocked (a re-run finishes, and `end` never deletes a
  blocked file meanwhile; a re-run that finds no file and no copy warns); it keeps an evidence copy in
  `quarantine/blocked/`, and blocked bytes no longer count toward
  `MAX_ASSET_STORE_BYTES`. `restore` rebuilds a blocked image's swept row
  from that copy (still 410) and gives relinked rows a fresh sweep grace.
- These alerts replace P4.4d-1b's separate asset alert counts (#338): the
  same three counts, through the share alerts and their webhook.
- **Alerts** for image bytes uploaded (`SHARE_ALERT_ASSET_BYTES`, 1 GiB/h),
  uploads refused for quota (`SHARE_ALERT_QUOTA_REFUSALS`, 50/h) and
  blocked uploads (`SHARE_ALERT_BLOCKED_HITS`, 1/h).

#### Deploy

None while `HOCUS_SHARES` and `HOCUS_ASSETS` are off (production).

### Web library backup folder (W8), dark

#### Added

- **Back up to a folder…** (web library §6.3), Chromium only, behind
  `NEXT_PUBLIC_LIBRARY` (off): the storage card picks a folder with
  `showDirectoryPicker()`, and the library mirrors itself there in the
  Export all layout on open, every 5 minutes and when the tab is hidden,
  as the maintenance tab. A document is written when it changed or its
  path moved (move, Trash, restore, folder rename), and its old files are
  removed once `library.json` no longer lists them (a rename that only
  changes capitals removes the old name first, as macOS and Windows match
  names); images are written once; a run with nothing new writes nothing.
  Import matches `library.json`'s files by exact path, then by `nameKey`
  (case-insensitive) when only one listed file has that key, since a
  folder there keeps the case it was made with. The handle lives in the library's `meta`; a
  lost grant shows **Reconnect** (and "Reconnect backups" on the This
  browser chip); a folder holding another library's backups, or files
  that aren't ours, is refused. A healthy folder turns the backup
  reminders off.

### Comments in shares and copies (P4.11)

#### Added

- **Comments on desktop documents (dark):** the desktop window mounts
  comments on a Local document (the owner's) and on a live one by its
  share: the sharer manages every thread, an edit link comments, and a
  view link reads them only ("You can read this document and its
  comments. Ask for an edit link to comment."). A share turned
  view-only is read-only for its sharer too, and so is a shared
  document while sharing is off. Comments mount only once the share's
  state is known (never as Local while it loads) and follow it while
  the document is open. The author id is keyed by the document's
  lineage, which the new `doc.lineage` channel answers (with the stored
  share) only to the window holding the document, retried with backoff.
- **The New dot (desktop only, comments §11.9):** a thread with a
  message by someone else that this device hasn't seen gets a dot (and
  "New:" in its name) until its card has been on screen for a second or
  the thread is opened; a later reply makes it New again. The record (the
  state vector when the document was left, and the threads still New)
  stays on this device (`tinydocy-seen`, the latest 30 documents for 14 days, as Continue
  keeps them; one key per document), never
  in the document. The web has no dot.
- **Send a copy › TinyDocy document** asks "Include comments (12)" when
  the document has threads; unticked (the default) the copy has no
  `comments` root and none of their text.
- **Going live:** the consent window says "Everyone with the link will
  see this document and its 12 comments." when it has any.
- **Paused (comments full):** the chip's Show Comments opens the
  Comments panel; Retry was already there.

#### Changed

- **Duplicate leaves comments out** (comments C7): the copy is the
  document's text alone, cloned into a fresh state, so its bytes hold
  no comment. A view-only share's fork of its offline edits keeps them,
  so the edits keep their discussion. The fork has a new lineage, so
  this device's author id there is new: as the fork's owner you can
  still resolve or delete any thread, but can't edit your earlier
  messages in it.
- **Web Download (`.tinydoc`) leaves comments out**, as a copy does.
- **Version restore** is pinned by a test to leave comments alone: it
  writes no comment key, and a thread on text the version still has
  stays attached.

**Deploy:** none (comments stay off: `NEXT_PUBLIC_COMMENTS` is unset).

### Submenu chevrons point where the submenu opens

#### Fixed

- **Menu submenus** (⋯ › Appearance, Page width, Download; Insert ›
  Diagram; Remove a format): the chevron follows the side the submenu
  actually opened on, so a submenu flipped near the window edge, or
  opened rightwards in a right-to-left page, no longer points away from
  itself (bubble design §17, decision 7).

### P2.9b+: printing waits for images (web and desktop)

#### Changed

- **Print loads every image first** (image store spec §5.4, details spec
  E6). Print…, Send a Copy › Print or Save as PDF and, on a document
  page on the web, ⌘P / Ctrl+P turn lazy images eager, wait for image
  views still resolving (`asset:` images whose bytes are on their way),
  and decode every image before the print dialog opens, for at most 10 s.
  A pill says "Loading images to print…" when the wait is noticeable;
  an image that never arrives prints as its placeholder. One print runs
  at a time: a second ⌘P (or a held key) during the wait joins it. The browser's
  own File › Print starts the loads it can't wait for. The listener is in
  the page shell (`lib/print-key.ts`), not the editor chunk.
- **Tests:** `print-images.spec.ts` prints a document whose last image is
  far down and served slowly, from ⌘P and from Print…; the `electron`
  export spec prints from Send a Copy.

### Tests: Linux visual baselines and the update-snapshots workflow (Q9)

#### Added

- `tests/e2e/visual-baselines.spec.ts`: stored screenshots, Linux
  Chromium only. The classic page (light and dark, desktop and phone,
  pixel-identical) and every page style at every width (threshold 0.2,
  50 pixels), 20 images in all. No images are committed yet, so it skips;
  the first set follows from the workflow below, run on `main`. Once the
  folder exists, a missing image fails. The Playwright shards and the
  update workflow run on `ubuntu-24.04`, pinned.
- `.github/workflows/update-snapshots.yml` (Actions → Update visual
  baselines): run by hand on a branch, it writes the baselines on
  ubuntu-24.04 and uploads them as the `visual-baselines` artifact for
  the author to commit. Read-only token, no secrets, never pushes.
- `tests/unit/ci/update-snapshots-workflow.test.ts` pins that, the exact
  image names once the folder exists, and the 40-image cap;
  `tests/TESTING.md` says how to make and update baselines.

### Phones M21: the web library on phones and tablets (dark)

#### Added

- **My documents on a phone** (phones and tablets design §4.2, §4.5,
  §5.2, PR M21), inside `NEXT_PUBLIC_LIBRARY` (off in production): below
  768 px the library is one thing at a time. The home is a list (Recent,
  Pinned, then the Library's folders and documents) of 48 px rows, each
  with a ⋯ that opens its menu as a sheet; ☰ opens the sidebar as a
  drawer with a close button and a Storage row; 🔍 opens Quick Open full
  screen; ⛁ opens the storage card as a sheet. A document gets ‹ Back,
  its title (tap to rename) and ⋯. A floating **+ New** sits on the home
  above the safe area. Move to… is a bottom sheet. Every control is at
  least 44 px.
- **Right to left:** the phone's Back, folder and All recent arrows point
  the reading way. **Back gestures** close a document's Rename sheet for
  good instead of leaving it over the next document.
- **The sandbox's Public place on phones:** the tab strip is 38 px tall,
  too short for a 44 px target, so on a phone the Public chip leaves the
  strip and the Aa sheet opens with a **Public** row (what Public means,
  Open My documents, Copy to My documents). Touch tablets keep the chip
  with a 44 px hit area. Library builds only.
- **Tablets dock the sidebar only beside a whole page card** (§4.3): the
  window must fit the 260 px sidebar plus the card for the current text
  size and width (884 px at Standard and 16 px), so iPad portrait gets
  the drawer and landscape docks. The sidebar and header keep 44 px
  targets on touch.

#### Changed

- The shared library dialogs (Quick Open, Move to…, the row menu) open
  as sheets when the host says it is on a phone; desktop never does.
  Editor chunk +0 B.

### P2.8+: images in exports, and Send a Copy (desktop)

#### Added

- **Exports carry their images** (image store spec §5.4). Markdown writes
  `<name>.md` plus `<name>-images/<n>-<hex8>.<ext>` with relative links;
  the new **Web Page (.html)** export is one file with each image as a
  data URL, inert and making no request when opened (a CSP `<meta>` with
  no script, no frames, no fetch and `data:` images only; a remote image
  becomes a link; only web and mail links); `.tinydoc` files are
  `TINYDOC2` with their assets. Main reads the bytes from the library and
  checks every digest; images the library no longer has are named in the
  pill. Inline `data:` images are written to the image folder too. File
  names are fixed by the image's place and digest, so the same document
  exports the same files. The image folder is always a new one
  (`<name>-images-2` when the name is taken), the `.md` is written last,
  and a failed export removes the folder it made.
- **A size cap for single-file copies:** a `.tinydoc` (its whole file,
  header and length fields included, as the import counts it), web page
  or Share… whose document and images come to more than 64 MiB (the
  import cap) is refused before any image is read, with a pill that says
  how large it is and how far over. Markdown has no total cap: it writes
  images one at a time, and a failed export removes the image folder it
  made, whether an image or the `.md` failed.
- **Importing a `.tinydoc` keeps its images:** main verifies each asset
  (SHA-256, type, size) and the storage worker stores the good ones
  before the document row, in the import; a damaged one is dropped and
  shows as missing. `asset:` image refs now survive import.
- **Send a Copy** (details spec §8.1): ⋯ › Send a Copy ▸ (and the phone
  bar's Text format sheet in a narrow window) with Markdown, Web Page,
  TinyDocy Document, Copy as Markdown, Print or Save as PDF, and on a Mac
  **Share…** (the macOS Share menu with the document as a web page), and
  the note "A copy won't get your later changes." The library's item menu
  gains Export as Web Page…, Copy as Markdown and Share….
- **Tests:** an export → import round trip into an empty library (same
  refs, same bytes, one damaged asset dropped), the Markdown folder's
  hashes and links, and the `electron` spec `export-images.spec.ts`.

### Sharing: Gate 4 hardening (dark)

#### Changed

- **Soft per-IP cap on share connections:** an attach holds a slot of
  `SHARE_WS_CONNECTIONS_PER_IP` from its first check, so concurrent
  attaches can no longer overshoot it; a slot whose attempt never finishes
  is freed after `SHARE_WS_PENDING_SECONDS` (15).
- **One abuse line per refusal episode:** refused share HTTP requests
  (429, refused origins, errors) log once per address and event per
  `SHARE_ABUSE_LOG_WINDOW_SECONDS` (60), with a count of the rest.
- **Disk watch:** below `SHARE_DISK_MIN_FREE_BYTES` (1 GiB) free on the
  database volume, new shares answer `503 shares_full`; below
  `SHARE_DISK_WARN_FREE_PERCENT` (10%) the hourly alert fires
  (`SHARE_ALERT_DISK_LOW`). Checked every `SHARE_DISK_CHECK_SECONDS` (60).
- **Throttle allowance for shares:** with sharing on, share documents get
  their own Throttle (`SHARE_THROTTLE_MAX_ATTEMPTS` 120 per
  `SHARE_THROTTLE_WINDOW_SECONDS` 60, `SHARE_THROTTLE_BAN_MINUTES` 5), so
  20 readers behind one address reconnecting after a restart aren't
  banned, and a share ban never reaches the sandbox. Ban log lines now
  carry `scope` (`sandbox` or `shares`).

- **Abuse lines are bounded:** a key quiet for a whole window is
  forgotten after one summary line (`summary: true`, `suppressed`; for a
  shared key such as `global` or `overflow`, only `key`, never a caller's
  address), so
  addresses that stop never fill the table and push new ones into
  `overflow`.
- **Share connection slots** count per IPv4 address and per IPv6 /64.
- **Numeric env values must be plain digits** (every `parseEnvInt` limit,
  sandbox ones too): `1G` used to read as 1; now it logs
  `env_int_invalid` and keeps the default, as does a value too large to
  hold exactly. A failing disk check logs once
  per window and counts in `SHARE_ALERT_DISK_CHECK_FAILED`.

#### Deploy

None while `HOCUS_SHARES` is off (production); nothing changes for the
sandbox Throttle then. The production env (`ecosystem.config.cjs`) uses
plain digits, so the stricter number parsing changes nothing there. **After
the first deploy, search the PM2 logs for `env_int_invalid`**
(`bunx pm2@6.0.14 logs --nostream --lines 2000 | grep env_int_invalid`): a
`.env*` file on the host that the repo can't see may hold a value such as
`1G`, which now falls back to its default instead of being cut to 1.

### W13: the web Settings dialog (dark)

#### Added

- **`NEXT_PUBLIC_WEB_SETTINGS`** (build time, off by default): `1` turns
  on the dialog below. Off, there is no ⋯ › Settings…, no palette entry
  and no "Page settings…" on the web, and the build leaves the dialog's
  chunk out. In `next dev`, a test turns it on with
  `window.__TINYDOCY_WEB_SETTINGS`.
- **Settings on the web** (preferences design §4.2): ⋯ › View ›
  Settings…, the palette ("Settings: General / Page / Writing / Privacy")
  and the Page popover's "Page settings…" open one dialog, a lazy chunk
  fetched on first open (on ⋯ open for the menu), nothing in the editor
  chunk. From 640 px it is a 640 × 560 px dialog with the panes on the
  left (↑ ↓ Home End); below, a full-height sheet that opens on the pane
  list and drills in, with Back and Done.
  - **General:** Appearance (System, Light, Dark), Increase contrast and
    Reduce motion (System or Always), Your name and colour (the status
    card and collaborators' carets follow at once), Reset to defaults
    with Undo (the name stays).
  - **Page** and **Writing:** the desktop Settings panes, saying "in this
    browser".
  - **Privacy:** Share anonymous usage statistics (the same consent as
    the banner and /privacy; off and locked under Global Privacy Control
    or Do Not Track; a plain line where analytics isn't configured),
    Delete offline copies… (asks first, and says what happens: documents
    open in this tab keep their copy, other open tabs save theirs again,
    and edits made offline in documents that aren't open are lost), and
    the privacy policy.
  - About, Privacy and Licences in the footer; the last pane used is
    remembered in `tinydocy-ui` (`settingsPane`, kept by Forget); under
    `NEXT_PUBLIC_REMEMBER_CHOICES=0` every pane says settings reset on
    reload. Opening Settings changes nothing: a returning browser keeps
    the classic look until it picks something.

#### Fixed

- **Delete offline copies** (/privacy and Settings › Privacy) no longer
  deletes the copy of a document this tab has open or holds unsynced
  edits for (`LocalDocStore.clearExcept`, the same rule as `prune`'s
  `keep` argument; /privacy has none open). Afterwards it tells every
  other tab on a `BroadcastChannel`, and each writes its open documents'
  copies again at once (`flushAllLocalCopies(true)`), pending or not.
  Edits made offline in documents open in no tab are still deleted.
- **Guards for the dark dialog:** `check-editor-chunk-size.ts` fails a
  build with `NEXT_PUBLIC_WEB_SETTINGS` off that contains a dialog-only
  string, and `tests/unit/ci/web-settings-gate.test.ts` pins every inline
  copy of the gate and of the load-failed line, and where the dialog may
  be imported.
- The Settings window's caret swatches use their own class
  (`st-caret-swatch`), so the colour panel's `.st-swatch` styles no longer
  reach them when both are loaded.

#### Deploy

- Nothing to do now: the dialog ships dark. Set `NEXT_PUBLIC_WEB_SETTINGS=1`
  in `.env.production` (a build-time value, so rebuild and deploy) after
  the W13 design review.

### Search SR1: operators, chips and search states

#### Added

- **Search operators** (search-linking §3.3, `lib/search/query.ts`):
  `tag:finance`, `tag:"two words"`, `in:Drafts`, `in:"Work/Q4"` and
  `in:trash` in Quick Open and the list filter. Unknown operators are
  plain words, and the parser never throws (a 50,000-string property
  test).
- **Quick Open:** operators become removable chips; `tag:` and `in:`
  autocomplete tag names, folder paths and Trash; Backspace at the start
  removes the last chip. Words now match tag names too, and the row says
  "tagged finance". Operators alone list documents newest-modified first.
  A trashed document shows ("In Trash") when nothing else matches or
  with `in:trash`. With an operator, a miss offers no Create row.
- **List filter:** the same operators narrow the list (the Trash too). No
  results reads "No documents match “…”." with a Clear Filter button.

### Tests: flake quarantine (Q6) and the testing guide's new layers (Q17)

#### Added

- **`@quarantine`** (test strategy §1.7): a test tagged
  `{ tag: "@quarantine" }` with an entry in `tests/quarantine.ts` (issue,
  since, until) leaves every gating Playwright project (`grepInvert` on
  each, and the Electron config) and runs only in the new `quarantine`
  project. CI runs it in "Playwright quarantine (non-gating)", which never
  fails and lists each test with its issue, its expiry and this run's
  outcome in the job summary; with nothing quarantined it stops after
  counting. Not a required check; the required check names are unchanged.
- `tests/unit/ci/quarantine.test.ts` enforces the policy: every tag has an
  entry and every entry its tag, at most 5 tests for at most 14 days, and
  nothing on the never-quarantine list (unit, property and refusal tests,
  the durability soaks T1–T24, the e2e soaks, the Electron quit, offline
  and hardening specs).
- `tests/TESTING.md`: Playwright projects, rings and the flake policy.

#### Changed

- **First quarantine** (added when wave 4 batch E was integrated):
  `mobile-bar.spec.ts` "the Aa sheet's Your formats apply with a preview,
  and Save opens the save view" (#380, until 2026-12-15). Save stays
  disabled after the Note tap under load.
- `find-painter.test.ts` waits for chunked painting to settle before it
  counts ranges (it saw 21 of 50 after one frame on a loaded runner).

### P4.4d-2 images in live shared documents (desktop)

#### Added

- **Images in live documents on the desktop** (image store design §5),
  behind the existing sharing flag (`TINYDOCY_SHARING=1`) and the
  server's `HOCUS_ASSETS`:
  - **Pre-check** in the share consent sheet: how many images go up and
    their size; images over the server's limits (one image, the share's
    count or bytes, or a server not taking images) disable Share with the
    reason, and images missing on this computer go without ("Share
    anyway"). Main enforces the same rule on Share.
  - **Upload first**: a share uploads the images the server lacks before
    the document, two at a time, with "Uploading images: 4 of 12" on the
    share chip. Any refusal cancels the share and publishes nothing.
  - **Reconciliation while live**: on every reconnect main asks the
    server about every image the document references, so one its sweep
    dropped goes up again; 2 s after a local edit that adds an image it
    asks about the unconfirmed ones. Only the missing ones upload, two at
    a time across all documents, retried after the server's `retryAfter`
    on a 429. A refusal leaves a notice on the chip ("Some images are only
    on this computer…"), cleared once a later reconcile succeeds. Cancel
    during the upload stops the share at once.
  - **Joiners** fetch missing images through main with the share's token
    (never in the renderer), verified and stored like any image, in
    document order after each sync. A 404 retries at 2 s, 4 s … up to
    5 min (one call per document for every image due), at once on the
    server's `asset_available` or a reconnect, and stops after 24 h.
    Placeholders say why an image isn't there yet: not shared yet and not
    downloaded yet as a quiet label, removed by the operator and sharing
    ended as an error.
- **Library format 4**: the `share_blobs` table (what the server has for
  each share), one plain migration step after format 3, with rows going
  with their share. The storage soak's synthetic steps move with it.

### Brand B2: desktop app and document icons

#### Added

- **App icons** (brand design §2.4, PR B2): the desktop app shows the
  TinyDocy mark instead of Electron's default icon. `bun
  scripts/brand-assets.ts` now also writes `desktop/build/resources/`:
  `icon.icns` (macOS, Apple's 824 px template, 32–1024 px), `icon.ico`
  (Windows, 14 frames from 16 to 256 px, hand-tuned at 16, 20 and 24) and
  `icons/NxN.png` (Linux, 16–512 px, plus a scalable `tinydocy.svg`
  that the `.deb` installs), all from `lib/brand/mark.ts`. `--check`
  covers them and also fails on a file in `brand/masters/` or
  `desktop/build/resources/` that the script no longer writes (a write
  run removes it).
- **`.tinydoc` document icons:** a white page with a folded corner and the
  app mark (`lib/brand/document-icon.ts`), as `tinydoc.icns`,
  `tinydoc.ico` and hicolor mimetype icons. The `.deb` installs its own
  shared-mime-info entry for `application/x-tinydoc`, so Linux file
  managers show it instead of the generic document icon.
- **Icon Composer layers** in `brand/masters/layer-*.svg`, for the
  macOS 26 `.icon` bundle that is built by hand.

#### Changed

- `electron-builder.yml`: `directories.buildResources` is
  `desktop/build/resources`; the `.tinydoc` association names its icon;
  the MIME type moves from the association to `linux.mimeTypes` and the
  deb's `fpm` inputs.

### Sharing P4.2e: abuse reports, `share-admin`, alerts (dark)

#### Added

- **Report endpoint** `POST /api/shares/:id/report` on the Hocus server
  (only with `HOCUS_SHARES` on): JSON `{reason, contact?, thread_id?}`,
  reasons `illegal`, `spam`, `image`, `other`. Stores no IP address,
  token or free text; the optional contact is cleared after
  `SHARE_REPORT_CONTACT_DAYS` (90). Limited per address
  (`SHARE_REPORT_RATE_LIMIT`, 5/h), across the server
  (`SHARE_REPORT_GLOBAL_LIMIT`, 100/h) and per share
  (`SHARE_REPORTS_PER_SHARE`, 20 open). Every well-formed report answers
  the same `202`, so it reveals nothing about a share.
- **The `/s/` Report button** opens a small form (reason, optional email)
  that posts to the endpoint, loaded only when clicked; if the server
  can't take it, it offers the old email link.
- **`bun scripts/share-admin.ts`**: `list-reports`, `inspect`, `export`,
  `end --reason removed [--preserve]`, `restore` (only the latest
  takedown made with `--preserve`, once) and `dismiss`. Hocus closes the connections of a share ended
  from the tool within `SHARE_ENDED_POLL_SECONDS` (10).
- **Hourly alerts** for shares created, failed share tokens, Throttle bans
  and reports, with `SHARE_ALERT_*` thresholds, as one log line and
  optionally a JSON POST to `SHARE_ALERT_WEBHOOK_URL`.
- [Share takedown runbook](docs/operations/share-takedown-runbook.md).

#### Deploy

None while `HOCUS_SHARES` is off (production). The `share_reports` table
is created only when sharing is on.

### Comments P4.2f-1: root allowlist per document kind (log only)

#### Added

- **Root allowlist** (comments design §7.1–§7.2): Hocus checks every update
  against the roots its document kind writes (tab lists `tabs` and `meta`;
  sandbox documents and the Playground `default`; shares `default` and
  `comments`), for inserted items (nested ones too, through the update or
  the server's copy) and for items its delete set newly deletes. It runs in
  the same decode as the schema-name check; a unit benchmark measures about
  1–2 µs per keystroke update on a 2,000-block document.
- **`HOCUS_ROOT_ALLOWLIST`** (`log` by default): `log` applies such updates
  and logs `ws_root_rejected` (`enforced: false`) once per document per
  minute; `on` refuses them with `schema_rejected` (4422); `off` skips the
  check. Stored documents keep stray roots; only new writes are refused.
- **`scripts/audit-doc-roots.ts`**: a read-only audit of the roots stored
  documents hold, per kind, listing the documents outside the allowlist
  (exit 2) or confirming none are (exit 0). It takes the path of a copy
  (required: it never falls back to `DB_PATH`), opens it read-only and
  `immutable`, never writes, and refuses a file whose `-wal` holds
  unmerged pages.

#### Deploy

- Nothing changes on deploy: the allowlist only logs. Operator: run
  `bun scripts/audit-doc-roots.ts` against a copy of the production DB
  before enabling (`sqlite3 db.sqlite ".backup /tmp/audit.sqlite"`, then
  `bun scripts/audit-doc-roots.ts /tmp/audit.sqlite`). If it exits 0 and
  no `ws_root_rejected` line from an ordinary client shows up in the logs,
  set `HOCUS_ROOT_ALLOWLIST: "on"` for `editor-hocus` in
  `ecosystem.config.cjs` and restart with `--update-env`.

### P4.4d-1b share asset sweep

#### Added

- **Asset sweep** in the daily `editor-purge` run (image store design
  §4.6), after the document purge, only where shares have run:
  - Each share's stored document is walked for image refs; referenced
    links are marked, and links unreferenced for longer than
    `ASSET_UNREFERENCED_GRACE_HOURS` (24) are dropped. A share whose
    document can't be read, or a live share whose document isn't stored
    yet (pending, or just reset), keeps all its links; once an unstored
    share is past its expiry (a pending one after an hour), even if
    nobody ended it, its links age out; ending a share drops them.
  - An asset with no link gets `unlinked_at` the first time the sweep
    sees it so (never once a link exists; a new link clears it) and is
    deleted, row and file, only
    a grace after that: an image whose link went this run (a share
    stopped at 03:16, a save still in its debounce) keeps its file. It
    also walks the disk: files in `assets/` with no row and leftover
    uploads in `assets/tmp/`, past the grace.
  - Only real folders and regular files: symlinks, a prefix that is a
    file or a 64-hex folder are skipped and counted, never followed, so
    nothing outside the store is deleted. An `assets/` that is itself a
    symlink is never walked; it is counted and logged as
    `share_asset_sweep_assets_symlink`. `assets/quarantine/` (the
    blocked images `share-admin` keeps as evidence) is never entered, and
    a blocked hash's row and files are never swept, so a restore can still
    answer 410 "removed".
  - Race-safe: each delete re-checks for a link inside an immediate
    transaction, the same lock an upload's link step takes, which puts
    its file back if it is gone. A write (delete, drop or mark) that
    stays busy or fails is skipped and counted; the run goes on.
  - `PURGE_MODE=dry-run` counts the same set a real run acts on (in
    `retention_purge_dry_run`'s `assetSweep`) and changes nothing; `on`
    logs `share_asset_sweep_completed`.
- **Tests:** the sweep on real stored share states (touch, drop, keep
  within the grace, unreadable and unstored states, a reset, stray and
  leftover files, a symlinked store, a dry run that changes nothing, and
  the race with an upload of the same bytes, across two connections),
  and the purge CLI in dry-run and on.

**Deploy:** none while `HOCUS_ASSETS` is unset; `editor-purge` does
nothing new without the asset tables. With this merged, #335's
condition for turning `HOCUS_ASSETS=on` is met.

### Brand B1: the mark drawn from one SVG geometry

#### Changed

- **New mark** (brand design §2, D34, PR B1): concept A, "Title page", an
  amber page with a heavy title bar and two body lines, replaces the
  font-rendered "T" in the favicon, the browser-tab icon, the Apple touch
  icon, the PWA install icons and the share images. It is drawn from one
  geometry module, `lib/brand/mark.ts`; `BrandMark` (Satori) and the new
  `TinyDocyMark` (`lib/icons.tsx`) render its rectangles, so no icon
  depends on a font any more.
- **Browser-tab icon:** `app/icon.svg` (with a dark-mode palette) replaces
  the 512 px PNG route `app/icon.tsx`; `/icon` is now `/icon.svg`.
  `app/favicon.ico` carries a hand-tuned 16 px frame and a 32 px frame.
- **In-app mark:** the site pages' header (`/about`, `/privacy`,
  `/licenses`) and the desktop app's Settings › About show the mark.

#### Added

- **`bun scripts/brand-assets.ts`** writes `app/icon.svg`,
  `app/favicon.ico`, every master in `brand/masters/` (amber, macOS dark
  and the sandbox grey for Gate 5; square, rounded and maskable; the
  unplated 48 grid and the 16, 20 and 24 px frames) and the press kit's
  mark files; `--check` regenerates them in memory and fails on drift,
  run by `tests/unit/brand/brand-assets.test.ts`. It replaces
  `scripts/generate-favicon.tsx`.
- Installed iOS Home Screen icons keep the old "T" until the app is
  removed and added again; Android updates its installed icon itself.

### Heading filter: ⌘⇧F on every keyboard layout

#### Fixed

- **⌘⇧F / Ctrl+Shift+F** (the heading filter) works on Persian, Arabic
  and other non-Latin layouts: it matches the physical F key
  (`event.code`) when the layout's letter is not Latin, as Find does. Like
  Find's keys, it leaves other text fields, editable areas and dialogs
  alone, works in read-only documents (reading mode, Trash, a share view),
  and closes the bar again when pressed in the filter's own field.

### P4.4d-1 share asset endpoints in Hocus

#### Fixed

- **Uploads on Windows:** Hocus no longer fsyncs an asset's folder there
  (Windows can't open a directory; every PUT answered 500 and the desktop
  cancelled the share), as the desktop storage engine already does. Found
  when wave 4 batch E's Windows Electron run shared images.

#### Added

- **Share assets on the server** (image store design §4), dark behind
  `HOCUS_SHARES` and the new `HOCUS_ASSETS` (default `off`; `on`,
  `readonly` for downloads only):
  - `POST /api/shares/:id/assets/missing` (edit token): which hashes this
    share doesn't have yet.
  - `PUT /api/shares/:id/assets/:hex` (edit token), with the checks in
    order: share state, the switch, `Content-Length`, the quotas, the
    blocklist, streaming to `tmp/` while hashing (cut off at the cap),
    the hash, magic bytes (PNG, JPEG, WebP, GIF only), header-only
    dimensions (≤ 40 MP, ≤ 16,384 a side), no JPEG Exif, then into
    `assets/ab/<hex>` and linked with the quotas checked again in one
    transaction. Then an `asset_available` stateless message goes to the
    share's connections; clients can't send it.
  - `GET /api/shares/:id/assets/:hex` (either token): the bytes with the
    sniffed type, `nosniff`, `attachment`, a `sandbox` CSP, `immutable`
    private caching and an ETag.
  - No existence oracle: bytes are deduplicated on disk only; a wrong
    token, an unknown share and an unlinked hash answer the same 404;
    every upload sends its full body and is charged in full.
  - Limits: 2 MiB per asset, 25 MiB and 300 assets per share, a 10 GiB
    store; per address 200 MiB of uploads an hour, 4 uploads at once,
    600 downloads a minute and 1 GiB of downloads an hour, apart from the
    WebSocket limits.
  - An upload is linked in one immediate transaction that re-checks the
    share (stopped, reset or view-only meanwhile: 410 or 403) and the
    quotas, and only then puts the file in place, so every file on disk
    has its row. Writes are async; the folder is fsynced after the
    rename; `tmp/` is cleared at start.
  - Links end with their share; a reset link keeps them.
  - `/api/info` reports `features.assets` and the limits while on.
- **Wire contract** `lib/sharing/share-assets-contract.ts` for the
  desktop uploader (P4.4d-2).
- **Tests:** the endpoints against the real handler (every check, quotas
  and a commit-time race, anti-probing, headers, retention, logs), the
  image sniffer, the config, and a real Hocus process delivering
  `asset_available` to a provider and not relaying a client's own.

**Deploy:** none while `HOCUS_ASSETS` is unset. **Do not turn
`HOCUS_ASSETS=on` until the asset sweep (`feat/p4-4d-1b-asset-sweep`)
lands:** without it the store total only grows. Before turning it on:
route `ws.tiny.docs.plus/api/shares/*` (PUT included) to Hocus in
Traefik, make sure `dirname(DB_PATH)/assets` is on a disk with room for
`MAX_ASSET_STORE_BYTES`, and back the folder up with `db.sqlite`
(`rsync --ignore-existing` plus `VACUUM INTO`).

### Security: refuse updates that reference their own client's future clocks

#### Fixed

- **One 24-byte update could brick any document** (the Playground, tab
  lists, regular documents and shares). It re-sent a client's last struct
  with an unknown right origin, then added a struct whose origin was the
  same client's future clock. Yjs held both pending and stored them, and
  every reload and every fresh client's first sync then threw.
- **The guard** now refuses, with `schema_rejected`, any item whose
  origin, right origin or parent points at its own client's clock at or
  after its own. No honest client writes one.
- **Persistence** (defence in depth) never stores a state that wouldn't
  load:
  - It stores the state without Yjs's pending structs instead, if that
    loads. The poison lives only there, so honest edits made after it are
    kept. It also drops them from the live document and logs
    `document_store_dropped_pending`.
  - Otherwise it keeps the previously stored state and logs
    `document_store_refused_unloadable`.
  - Each is logged at most once per document per hour.
  - **Cost, measured:** about 40–60 ms per store at the 2 MiB cap for the
    worst shape (alternating single-character edits by two clients),
    about 20 ms for a typical struct-heavy document, under 1 ms for bulk
    text. Stores are debounced.
- **`scripts/audit-document-loads.ts`** (read-only, takes a database
  path): lists stored documents whose state no longer loads.
- **The nightly soaks** now fail on either new log event.

#### Deploy

- Security fix, no configuration. After the deploy, run
  `bun scripts/audit-document-loads.ts` against a copy of the production
  database (`sqlite3 db.sqlite ".backup /tmp/audit.sqlite"`) and against
  the latest backup in `backups/`. Restore any document it lists from an
  older backup (the daily `VACUUM INTO` copies).
### Dependencies: cross-spawn and fflate security updates

- **`cross-spawn` 7.1.2** (was 7.0.6, through ESLint, the shadcn CLI and
  electron-builder): fixes GHSA-ghv9-86vm-4v8m (critical, command
  injection on Windows when spawning batch files). Development and
  packaging tools only; nothing the app ships runs it.
- **`fflate` 0.8.3** (was 0.8.2, the zip module for web library backups):
  the patch release `bun audit fix` moved to. The archive tests pass on it.
- **Tests:** the phone tap-target audit lists W5's Public place chip
  (28 px in the 38 px tab strip, library builds only) until M21 moves it
  out of the strip on phones.

### P4.5 join a shared document on desktop

#### Added

- **Desktop sharing** (still off unless main runs with `TINYDOCY_SHARING=1`).
  - **Join** (plan §5.4): a `tinydocy://open?…` link from the OS, or a
    share link (`https://tiny.docs.plus/s/<id>#e=…`) or deep link pasted
    into **File › Open Link…**. Main parses it (only this build's server,
    a whole link, a known fragment), asks "Join this live document?" in
    a native dialog, checks the share with the server using a token
    derived from the link's secret, seals the secret, and opens a new
    document that syncs. A view link, or a share made view-only, joins
    view-only. A link to a share this library already holds opens that
    document without asking, offline too, and out of Trash; its secret
    must match the stored one. The same share asked twice at once asks
    once and opens one document. Refused links and failed joins are
    explained in the same dialog; nothing is created.
  - **One server and link host** (`desktop/main/share-endpoint.ts`):
    sharing and joining use a known pair (`wss://ws.tiny.docs.plus` with
    `tiny.docs.plus`); with any other sync server they stay off, so a
    link's token never goes elsewhere. Test builds may pair a local `ws:`
    server through `TINYDOCY_SHARE_LINK_HOST`.
  - A joined document starts as **Joining** and is never seeded with a
    title of its own before its first sync; once it stops joining for any
    reason (synced, cancelled, kept as Local, stopped) it may be.
- **Tests:** the link parser, the service join against the real share
  API (secrets sealed, never logged or sent), the handler flow
  (confirm, Cancel, already here, refusals, rate limit), the first-sync
  gate in `local-session`, the File menu item, and an Electron spec
  joining from Open Link… and from `tinydocy://`.

**Deploy:** none (desktop only, off by default).

### Web library Import UI (W7), dark

#### Added

- **Import…** in the first run, in the storage card and, as "Import a
  backup…", in Library removed. You can choose files (`.tinydoc`, `.md`,
  `.txt`, a backup zip) or a folder, or drop files on My documents. A
  dialog shows the import with [Cancel], then the summary ("Imported 118
  documents. 2 files couldn't be read." [Show details], with each file's
  reason).
- **Lineage dialog:** each backup of a document already here gets "This
  is a backup of "Q4 plan" from 12 Nov." with [Open current], [Restore
  this version…] (confirmed, then one forward edit in the open document
  that a single undo takes back) and [Keep as separate copy].
- The import, the converter worker, the zip reader and Restore this
  version load when the dialog opens. Library chunk +419 B gz (ledger
  line).

**Deploy:** none.

### Web library backups UI: Export all and reminders (W7), dark

#### Added

- **Export all…** in the storage card, the Can't save and Storage almost
  full banners, the Delete my library dialog and the reminder card. It
  saves `TinyDocy backup <date>.zip` through the browser's save picker
  where there is one, else a download, with a progress pill ("Exporting
  34 of 120…" [Cancel], a `progressbar` with text) and the done message.
  A library too big for one file says so before anything is written.
- **"Back up your documents"** in the sidebar footer when a backup is
  due (§6.2). It opens the storage card, led by "You changed 4 documents
  since your last backup on 2 Nov." with [Export all…], [Remind me in a
  week] and, when offered, [Don't remind me again]. It is announced
  politely once per session.
- **First-run nudge:** the storage card opens once by itself when the
  library first holds 3 documents, on the next list view, never while
  a document is being written; one tab claims it.
- The export, the zip writer, `fflate` and the reminder rules load when
  used. Library chunk +2,174 B gz, plus 36 B from the merged W7 modules
  (ledger lines); the sandbox doesn't load any of it.

**Deploy:** none.

### Comments: highlights only near the viewport (P4.10 typing gate)

#### Changed

- **Typing with many comments costs less (dark):** the comments layer
  draws highlights only for the threads near the viewport (visible plus
  two on each side), the active thread and the draft, and moves that
  window on scroll. ProseMirror's `DecorationSet.forChild` scans the
  decorated top-level blocks once per top-level block on every view
  update, so 300 highlights added about 10% to a keystroke's dispatch in
  a 500-heading document; with the window the dispatch costs the same
  as with none (in-page A/B, CPU ×4: 5.6 → 5.5 ms median against 5.5 ms
  without threads).
- **Typing after a comment skips its Yjs check:** after a keystroke at
  or after a thread's range in the same paragraph, the thread is no
  longer resolved from Yjs (the sync plugin's common-prefix diff puts a
  plain insertion no earlier than ProseMirror does, and deletes
  nothing), while the range's end anchor sits on a live character: a
  deleted end (a tombstone behind a format item) keeps the check, which
  repairs it. Insertions before or inside a range are checked as before;
  the review's repro, a seeded A/B property (the skip changes no range or
  resolution across typing, deletes and bold), the anchor fuzz and the
  50,000-case stress fuzz (unchanged residuals) hold the rule.
- **The comments typing case** gets a second look (extra rounds) when
  its first rounds are close, as `performance.spec.ts` does. It stays
  opt-in (`PERF_COMMENTS=1`): with the heading-size fix (#324) merged
  locally it measured 1.007, 1.034, 1.082, 1.065 and 0.957 in five runs,
  not yet within 5% in every run (see the PR).

**Deploy:** none (comments stay off: `NEXT_PUBLIC_COMMENTS` is unset).

### Document links: LK2 meets LK4 in the desktop window

#### Added

- **The desktop link host gets LK4's card wiring:** `peek`
  (`index.linkPeek`, a closed document's snippet and heading), the card's
  Restore and `openSheet` (the phone sheet on a long-press), next to LK2's
  picker, `[[`, chips and Back.
- **Turn into Chip / Turn into Link** sit in the link card's ⋯ menu (the
  dialog and the hover card) and the phone sheet's edits group, before Use
  Current Title (search-linking §4.2a, §4.5a). A chip's card has no Use
  Current Title (it shows the live title), is named by the chip's label
  when it has no title of its own, and its Remove Link leaves the label as
  text and says so ("Removed link to X", or "Removed link. The text is now
  “label”." when the chip showed another title).
- **The card's Restore announces** like the Trash list's ("Restored “X” to
  Work.", or why it couldn't), through one shared helper
  (`lib/library/restore-trashed.ts`).

#### Fixed

- **Typing right after a ⌘K pick lands after the link.** Picking a
  document, linking a web address or pressing Esc now puts the caret back
  in the text at once. Before, focus came back a frame later: until then,
  keys went to the closing picker and were lost with it when it left. On
  macOS, where the window's frames could come late, a second ⌘K never
  opened. A query typed right after ⌘K also reaches the picker's field
  now, not the text. A closing picker leaves the focus order and the
  accessibility tree at once. The first-time notice is still announced and
  never takes focus.

**Deploy:** none.

### Web library storage honesty UI (W6), dark

#### Added

- **Storage card:** the This browser chip now opens the §9 storage card:
  what this browser promises (persistent, not persistent, refused after
  Keep my documents, or a Safari tab), how much is used, the
  private-window line, **Keep my documents** (`persist()` from a click),
  and **Delete my library from this browser…**.
- **Delete my library** (§6.5): a dialog that names how many documents
  go, keeps [Delete everything] disabled for 2 seconds (announced), and
  says when another tab holds the library open. It closes this tab's
  library, deletes it with its eviction marker, and reloads empty.
- **Deleted in another tab:** the other tabs close their connection
  without saving into the deleted library, drop their queued edits,
  disarm `beforeunload`, and show an alert with [Reload] (proposed copy).
- **Banners:** Can't save (`role="alert"`, with Empty Trash and Try
  again) while a document's saves fail, and Storage almost full (with
  Open Trash). A library the browser cleared (the eviction marker, now
  recorded at open) shows "Your browser removed the documents stored
  here." with [Start empty].
- The card, banners and dialog load only when shown. Library chunk
  +1,349 B gz (ledger line); editor chunk unchanged.

Export all… and Import a backup… join these surfaces with W7. Dark:
`NEXT_PUBLIC_LIBRARY=0`.

**Deploy:** none.

### Web library: nightly soak and Firefox run (W12)

#### Added

- **Nightly:** a 30-minute web library soak, with three tabs on one
  document, random typing, Edit here, reloads and abrupt tab kills,
  checking after every step that no tab and, at the end, no stored row
  lost a word (seeded; a failure prints the seed). The library harness
  specs also run on Firefox once a night, informational until they have
  a green week.

**Deploy:** none.

### Web library: Copy to My documents (W9)

#### Added

- **Web library (dark):** with the library on, the sandbox's Public chip
  offers **Copy to My documents**. The document is made into a
  `.tinydoc` in the page and sent to the library window that the click
  opens, only to the library's origin; the library accepts one copy,
  only from the sandbox's origin and its own opener, asks before
  storing it, and imports it through the `.tinydoc` import path as a new
  private document with a new lineage. Later sandbox changes never reach
  it. No server request; a blocked window points to Download and Import.

**Deploy:** none. With the library's own origin, `LIBRARY_HOST` at build
sets the origin the sandbox sends to (`NEXT_PUBLIC_LIBRARY_ORIGIN`).

### Floated images: an end-to-end wrap check

#### Added

- **Tests:** `tests/e2e/float-wrap.spec.ts` checks that text wraps
  around a floated image with the off-screen block rules on (in the
  document, after the float is unset and set again, and when a
  collaborator floats it), and that the editor root carries
  `has-floats` only while a block floats. The spec records the known
  limit: a long document with a floated image still pays the restyle
  when a block is inserted near the top.

**Deploy:** none.

### Heading sizes stay right after deleting a whole heading

#### Fixed

- **Editor:** deleting a whole heading (a selected H1, for example) now
  re-sizes the headings of the sections it merges; before, they kept
  their old sizes until the next structural edit. The fast path that
  maps heading sizes took a step that removes whole top-level blocks for
  a plain text edit. Editor chunk +3 B gz (ledger line recorded).

**Deploy:** none.

### P4.4c Trash prompts and forks for live documents

#### Added

- **Desktop sharing** (still off unless main runs with `TINYDOCY_SHARING=1`).
  - **Trash prompts** (plan §5.3), as native dialogs from main before
    the library call:
    - Trashing a document you shared asks "Also stop sharing “Q4 plan”
      for everyone?" (Stop sharing, Keep link running).
    - Deleting it for good while the link runs warns that no one could
      stop it (Stop sharing and delete, Delete and keep the link
      running, Cancel).
    - Trashing a document you joined only stops syncing.
    - A stop that can't reach the server keeps the document out of
      Trash and says "Connect to stop sharing."; refusals are never
      retried, and each request is asked once.
    - Trashing a folder asks once for the shared documents inside;
      deleting a folder that holds a link only this device can stop is
      refused; the automatic 30-day purge keeps such documents in Trash.
    - A stopped or left share tells the window holding it, which stops
      syncing.
  - **Fork on downgrade** (architecture §6.1): when a live document
    turns view-only while it holds edits made offline, the window saves
    them, main copies the document to a Local one (`share.fork`), and
    the chip says "Changes you made offline are in a Local copy" with
    Open it. A view-only document is read-only in the editor.
- **Tests:** the prompts (shared, joined, pending, ended, an offline
  stop, Cancel), the fork channel's holder check, the fork rule and the
  offline-edit tracker.

#### Fixed

- **Desktop:** a live document now stores the updates it receives from
  the server (the IPC guard refused the `remote` origin, so a reopened
  document lost them). `remote` is an advisory label that authorises
  nothing: once the share is gone, main stores such a batch as `local`,
  so edits are never stuck behind it. Stop sharing and Keep as Local stop
  syncing and save before the share is removed.
- **Desktop:** only Trash and Delete wait for the sharing prompts; other
  library calls queue in the order they arrive again, so a reloaded
  page's `doc.open` never overtakes an earlier call.
- **Tests:** the live-share attachment tests use the real Hocus
  provider in a single-process run, the consent page is in the desktop
  route allowlist, and no test writes an HKDF label inline.

**Deploy:** none (desktop only, off by default).

### Smart chips: chip colour (LK2 part 2, chips 3 of 3)

#### Added

- **Chip colour** (search-linking §4.2a C10): one setting per device,
  Neutral, **Blue** (the default), Green, Amber, Rose or Teal, in desktop
  Settings › Page as a radio group of mini-chip swatches (one Tab stop;
  the arrows move and apply it). It lives in the `tinydocy-ui` slot
  `chipColor`, never in Yjs or an export. The boot script sets
  `data-chip-color` on `<html>` before the first paint (none for Blue), so
  chips never flash, and every window repaints through CSS alone. Broken
  chips stay Neutral and dashed in every colour; increased contrast gives
  the border and icon the text colour; forced colours ignore it all.
- Each colour's nine contrast pairs (text on its fills, the border on the
  page, the chip and every highlight, the icon, the focus ring, the open
  state, increased contrast, the selection) are pinned in both themes.

The boot script grows by about 130 characters in every HTML response
(2,994 now); on the web nothing sets the slot, since only libraries have
chips. Editor chunk group: +8 B (the `chipColor` choice slot; ledger
raised by 8 B).

**Deploy:** none.

### Smart chips: inserting them (LK2 part 2, chips 2 of 3)

#### Added

- **Insert as** (search-linking §4.2a, C4): with `NEXT_PUBLIC_DOC_CHIPS=1`,
  the ⌘K picker's footer offers "Insert as: Chip | Link text" (Chip with
  no selection, Link text over one; ⇧↵ inserts the other). Chip is
  refused, with its reason shown, in the title, for a web address and for
  a heading in another document. A chip is followed by a space in the same
  undo step.
- **Paste** (C5): a lone document link pasted with a collapsed selection
  becomes a chip in two undo steps, so the first ⌘Z leaves a plain link.
  While the library is still loading, the paste waits up to 1 s for it, so
  the chip's stored label is the title rather than "Document". The first
  time only, a pill says "Pasted as a chip. ⌘Z keeps it as a link." and
  offers [Keep as Link], which undoes only the chip step, and does nothing
  once the writer has typed or the chip is gone. Pasting over a selection
  keeps a link.
- **Turn into Chip / Turn into Link** on a document link's or a chip's
  card (Turn into Chip is not offered in the title), and **Backspace or
  Delete** beside a chip removes it in one press; each is announced
  ("Changed to chip: …", "Deleted link to …"). Converting in place adds no
  space, so "see Plans, ok" round-trips unchanged.
- **Document schema 1** (C8): a no-op migration step marks documents that
  may hold chips, so an older build opens them read-only (`doc_too_new`)
  instead of losing chips it can't read.

#### Fixed

- The ⌘K picker's ⇥ no longer also moves focus to the popover's next
  control.

`NEXT_PUBLIC_DOC_CHIPS` defaults to off: nothing inserts a chip until it is
`1` (desktop and the web library only; the sandbox has no chips).
Editor chunk group: +0 B (measured over the reviewed stack).

**Deploy:** no operator step, but two compatibility effects of schema 1:

- `.tinydoc` files downloaded from the web sandbox are now stamped schema
  1, and desktop builds from before this PR refuse them as too new.
- Rolling the desktop app back to a build from before this PR opens every
  document this build has opened read-only (`doc_too_new`). Nothing is
  lost: a current build opens them again.

The live sandbox itself is unaffected (it neither reads nor writes chips).

### Desktop: the reinstall restore sheet

#### Added

- **Reinstall restore (desktop, UX §5.1):** when a new or emptied
  library finds another library's backups in the backup folder, a sheet
  asks "Restore your documents from the 12 Nov backup?" [Restore]
  [Start Empty]; a library with documents is asked whether to add the
  other library's documents [Restore] [Not Now]. Restore uses Restore
  from backup's pipeline, adopts the restored files and those whose
  document the library already has with the same content (old copies
  move to `Deleted/`; a different copy, such as a newer one from another
  computer, stays) and says "Restored 214 documents from the 12 Nov backup."
  in a pill, or which files couldn't be read in a sheet with Show Files.
  The answer is remembered for that other library.

#### Fixed

- A desktop window whose remembered document is gone (deleted, or an
  old id after a reinstall) now falls back to Recent quietly instead of
  saying "Couldn't open that document."

**Deploy:** none (desktop only; ships in the next desktop build).

### Languages L2c: the tab strip, outline and shell notices in `t()`

The fourth L2 step (languages design §9, L2c): the tab strip and Recently
closed, the outline, the offline banner and notices, install and retry,
the analytics consent and the shared dialog's Close now go through `t()`
(`components/tab-bar`, `toc-sidebar`, `pwa`, `analytics`, `editor-app`,
`ui`, and the tab messages in `hooks/use-synced-tabs.ts`,
`lib/closed-tabs-api.ts` and `lib/tab-restore.ts`). Tab titles in the strip
and in Recently closed are isolated in `<bdi>` (§4.6), as outline titles
already were. English is unchanged (the English snapshot matches), and
nothing visible changes on the site.

#### Changed

- **i18n:** new catalogs `tabs` (34), `pwa` (15) and `consent` (9); the
  outline's text is in `core` (it renders from the editor chunk). dnd-kit's
  drag instructions and "sortable" role description are one key family
  (`core.dnd.*`) passed to dnd-kit only when a catalog translates them, so
  English keeps dnd-kit's own text and whitespace. The tab strip and the
  outline join the en-XA detector.
- **Editor chunk:** −310 B gz on clean builds (+21,590 → +21,280 B); the
  ledger is unchanged. The whole L2 sweep is +797 B gz on the editor chunk
  group against `main`.
- **First-load JS:** +920 B gz (324,226 → 325,146 B, the scripts the
  prerendered `/` references): `t-core` joins the page shell, with the tab
  strip, offline and install notices and consent messages. The whole L2
  sweep is +1,224 B gz of first-load JS against `main` (323,922 B), of
  which 304 B is #257's re-chunking (one more first-load file; no
  pseudo-locale code or catalog ships).

#### Still in English after L2

Areas other tracks are changing now keep their text until their work
lands: `components/library`, `settings`, `desktop` and `prefs` (Page width
and the Page popover), the phone bar and `mobile-toolbar-content.tsx`, the
comments UI, onboarding, `components/site-intro` and `site-page`, and
public SEO copy (English by design, §11). Rich text that needs tags is
marked `i18n-ignore` for L1b; `bun run i18n:hardcoded <path>` lists what
is left in any folder.

### Long documents: the outline re-renders only the rows that changed (LD1)

#### Changed

- **Performance:** typing in a heading no longer re-renders every row of
  the outline. dnd-kit hands each draggable a new context value whenever
  the outline renders, so every row re-rendered on each outline change
  (5,373 rows at 8 MiB). Rows now read what they show from a per-heading
  store and re-render only when it changes, and the drag-and-drop tree
  re-renders only when the list of headings or a drag changes. Drag and
  drop, section moves, folding and filtering work as before. In the
  desktop app at 8 MiB, typing p95 in the title drops from 1,230 to
  836 ms, and to 164 ms with the other LD1 changes (interleaved runs against `main`:
  `docs/research/spike-evidence/b0/ld1-interleaved/`, #269). Editor chunk +658 B gz (ledger line
  recorded; +1,153 B for the four LD1 changes together).

**Deploy:** none.

### Languages L2b: the editor's strings in `t()`

The third L2 step (languages design §9, L2b): every interface string in
`components/document-editor` (except `mobile-toolbar-content.tsx`, which
the phones work owns), `components/tiptap-ui`, `components/tiptap-node`,
`extensions`, `components/find` and `components/word-count` now goes
through `t()`. English is unchanged (the English snapshot matches), and
nothing visible changes on the site.

#### Changed

- **i18n:** the editor shell, continue chip, status strip, image and media
  states, list menu, identity dialog, word count and find bar read their
  text from `t()`: `core` grows to 158 messages, with `find` 17 and more in
  `menus`, `colour` and `insert`. The main editor's `aria-label` is a
  getter, so it reads the locale when Tiptap creates the view (its English
  stays the editor-chunk check's marker). The alt-text Save button is
  built with `textContent` rather than `innerHTML`, so no catalog can
  inject markup.
- **Tests:** the find bar and the list menu join the en-XA detector, and
  the swept folders join `MIGRATED_PATHS`.
- **Editor chunk:** −931 B gz (clean builds +22,521 → +21,590 B): a shared
  chunk that joined the group with L2a leaves it again; no ledger line.
  First-load JS is unchanged (+3 B).

### Languages L2a: the toolbar's strings in `t()`

The second L2 step (languages design §9, L2a): every interface string in
`components/smart-toolbar` (the row, its menus and popovers, the colour
panel, Insert, the palette, the "/" menu and the selection bubble, apart
from the phone bar's files, which the phones work owns) and `lib/slash-menu`
now goes through `t()`, and the registry's labels and disabled reasons are
translated where they render. English is unchanged: the English snapshot
of every editor surface matches the one taken before the sweep. Nothing
visible changes on the site.

#### Added

- **i18n:** the registry render boundary is wired: the row, menus,
  palette, tooltips, bubble and "/" menu show `actionLabel()` and
  `reasonText()`, the palette also matches translated keywords
  (`actionKeywords()`) besides the English ones, and `optionLabel()`
  translates fixed action options (sizes, colours, diagram templates) as
  `action.<id>.option.<value>`.
- **i18n:** `i18n:extract` collects the registry's `Enabled` reasons
  (`reason:` fields and `*_REASON` constants in `lib/editor-actions`) into
  `locales/en/reasons.json`, and each action's fixed options into
  `actions.json`. New catalogs: `core` 62, `menus` 51, `palette` 30,
  `colour` 15, `slash` 16, `insert` 8, `reasons` 51 messages.
- **i18n:** where the English already ships as registry data, the toolbar
  reads it through the boundary instead of adding a second copy: colour
  names (`core.colour.<token>`, falling back to `colorLabel`), swatch
  names, Undo, Font size, the language tooltips and the colour panel's
  headings, through `optionLabel`, `actionLabel` and the new
  `registeredLabel(id)`.
- **Tests:** the swept toolbar surfaces join the en-XA detector
  (`i18n-pseudo.spec.ts`), and `components/smart-toolbar` (without the
  phone files) and `lib/slash-menu` join `MIGRATED_PATHS`.

#### Changed

- **Editor chunk:** +2,038 B gz (clean builds +20,483 → +22,521 B): L1a's
  400 B line pays for `t-core`, the registry lookups and their render
  sites; the other 1,638 B (62 `core` messages, each call carrying its key
  and English) are added to the ledger, now 7,360 B. About 650 B is a
  Turbopack chunk boundary that moves back out with L2b. First-load JS is
  unchanged (−3 B).

### Long documents: the outline finds its headings in one pass (LD1)

#### Changed

- **Performance:** the outline's rebuild no longer costs headings ×
  blocks. It looked up each heading's element with ProseMirror's
  `nodeDOM`, which scans the document's top-level blocks from the start;
  it now maps every heading to its element in one pass (nested headings
  and a repeated id still use `nodeDOM`). In the desktop app at 8 MiB,
  typing p95 at the end of the document drops from 829 to 262 ms (interleaved runs against `main`: `docs/research/spike-evidence/b0/ld1-interleaved/`, #269). Editor chunk +85 B gz (ledger
  line recorded; +1,153 B for the four LD1 changes together).

**Deploy:** none.

### Web library: images stored in this browser (W11 wiring)

#### Added

- **Web library (dark):** images in My documents are stored in this
  browser's library (`IdbBlobStore`): pasted and uploaded images become
  `asset:` references, render from the stored bytes after a reload, and
  each document's references are recounted whenever its state is
  stored. Unused images are collected once a day by one tab (the
  maintenance lock), and purging a document from Trash drops its
  references. Library chunk +4,377 B gz (ledger line); the sandbox and
  the editor chunk are unchanged.

**Deploy:** none.

### Long documents: inserting a block no longer re-styles the rest (LD1)

#### Fixed

- **Performance:** in a long document, inserting a top-level block near
  the top (the first key typed in the title, Enter, a paste) no longer
  re-styles every block after it. The rule that keeps the blocks after a
  floated image rendered used a general-sibling combinator, which makes
  Chromium re-style all later siblings on every insertion. It now applies
  only while the document has a floated block (`has-floats` on the
  editor root, set by CaretBlockVisible), and nothing changes for
  documents with one. In the desktop app at 8 MiB, the first key in the
  title drops from 3.7 to 1.2 s and opening from 3.56 to 0.75 s (interleaved runs against `main`:
  `docs/research/spike-evidence/b0/ld1-interleaved/`, #269). Editor chunk +135 B gz (ledger line
  recorded; +1,153 B for the four LD1 changes together).

**Deploy:** none.

### Templates TM1 (desktop)

#### Added

- **Desktop:** File › New from Template… opens a picker of your
  templates and four starters (Meeting notes, Project plan, Journal
  entry, Weekly plan), with a filter and a read-only preview filled for
  today (onboarding design §3). Create makes a new document in the
  folder on screen, else the Library root, with `{{date}}`,
  `{{date:iso}}` and `{{time}}` filled once (never in code), its own
  heading ids and the template's tags, and puts the caret at the end of
  its title. Edit a Copy makes a template of yours from a starter.
- **Desktop:** Document › Save as Template… names a template after the
  document (it copies the content and tags; comments stay behind) and
  says "Saved “Client call” as a template." with Show; the first time,
  a tip explains `{{date}}`. File › Manage Templates… lists yours, to
  open or move to the Trash; an open template says "A template.
  Documents made from it don't change when you edit it."
- **Desktop:** templates are library rows with `kind = 'template'`:
  never in Library, Recent, Pinned, Tags or Quick Open. The palette has
  "New from template…" and "Save as template…". The recently used
  templates live in the `tinydocy-ui` slot `recentTemplates`.
- **Desktop:** the Playground's Your documents section names New from
  Template again.

Editor chunk group +9 B gz (the `recentTemplates` slot's name; ledger
line recorded).

**Deploy:** none.

### Long documents: heading sizes no longer cost blocks × headings (LD1)

#### Changed

- **Performance:** heading sizes no longer slow typing in long
  documents. HeadingScale put one node decoration on every heading, and
  ProseMirror scans all of them for every top-level block on every
  keystroke. It now puts the common level sizes on the editor root
  (`--hd-l1`…`--hd-l6`) and decorates only headings a section sizes
  differently, so a document with one title section has none. Sizes are
  unchanged. In the desktop app at 8 MiB (5,373 headings), typing p95 at
  the end of the document drops from 829 to 250 ms and open from 3.56 to
  2.75 s (interleaved runs against `main`: `docs/research/spike-evidence/b0/ld1-interleaved/`, #269). Editor chunk
  +275 B gz (ledger line recorded; +1,153 B for the four LD1 changes together).

**Deploy:** none.

### P4.4b desktop sync driver and the titlebar share controls

#### Added

- **Desktop sharing, the renderer's half** (still off unless main runs
  with `TINYDOCY_SHARING=1`).
  - The sync driver runs over the reducer: at least 1 s between dials,
    a 10 s grace before Offline, and jittered retries only when Offline
    or the server is busy. It persists through a holder-checked
    `share.setStatus`.
  - A Hocus attachment: one provider per live document that never
    reconnects by itself and sends `?schema=`. Remote edits are stored
    with origin `remote`.
  - The live share flow: consent, upload, then commit. Any failure,
    abort or timeout cancels the share, and a window that closes or
    reloads mid-upload cancels it too. Reset link uploads and commits
    the same way.
  - The titlebar's status chip, with its popover from plan §5.5, the
    Share button (disabled with the reason when the server has sharing
    off), Copy link shown cut short, and Manage sharing (Reset,
    view-only, Stop). The provider is imported only when a document
    goes live.
- **Tests:** the driver and the flow with a fake clock, and an
  `electron` spec that shares a document from the titlebar against
  Hocus with `HOCUS_SHARES=on`, sees the server commit it, reads Live
  and copies the link.

**Deploy:** none (desktop only, off by default).

### Comments UI, part 3: keyboard, palette and copy rows (P4.10)

#### Added

- **Keyboard (dark, comments design §11.5):** on a focused card, ↑ / ↓
  or J / K move between threads, R replies in the thread's own field, E
  resolves or reopens, Enter puts the caret at the range's start with
  its line at the top, and Delete asks before deleting the thread. Keys
  never act while focus is in a field or on a button. After E or a
  Delete the card can leave its list; focus moves to the next card (else
  the previous one, the panel or the editor), so J and K keep working.
- **Palette:** "Comments" (the panel), "Next comment" and "Previous
  comment" (the caret to the next or previous thread's start, wrapping,
  no default key) and "Hide Comments" or, while hidden, "Show Comments",
  offered wherever comments are
  mounted, view links included (they read comments). Registry stubs in
  the editor chunk: +192 B gz (ledger line recorded).
- **Copy rows:** e2e cases for the length count and limit, the client
  rate limit, "(edited)" and "Reply deleted", Detached with Re-attach to
  selection (disabled with "Select text, then re-attach." until there is
  one), a view link's read-only panel ("You can read this document and
  its comments. Ask for an edit link to comment."), and the 300-thread
  cap.

#### Changed

- **Typing with comments costs less:** after a keystroke in a commented
  paragraph, a thread the re-anchor check finds unchanged is no longer
  resolved from Yjs a second time in the next frame, local typing
  schedules no frame, ranges outside a change keep their objects, and
  rail cards and markers are layout-contained.
- **The comments typing case moves** from `performance.spec.ts` to its
  own `tests/e2e/comments-perf.spec.ts` (still opt-in with
  `PERF_COMMENTS=1`), typing with the whole comments UI mounted, on 500
  headings rather than §8's 1,000, which is over the 2 MiB document cap
  every Hocus runs with. The typing trial is shared from
  `tests/e2e/helpers/typing-trial.ts`.

**Deploy:** none (comments stay off: `NEXT_PUBLIC_COMMENTS` is unset).

### Phones M28: the mobile test ring

#### Added

- **Playwright projects** (phones and tablets design §9.2, PR M28):
  - `mobile` (Pixel 7) runs on every PR, in the chromium shards.
  - `mobile-webkit` (iPhone 15) runs nightly, informational until it has
    a green week.
  - `mobile-perf` (Pixel 7 at 4× CPU and Fast 4G, its own nightly job on
    a production build, informational until it has a green week) checks
    the §6.2 cold-load and Aa sheet budgets with 1.5× slack.
- **Phone target-size audit:** every visible control on the editor page,
  the Aa sheet and the Insert sheet is at least 44 px. The sandbox's tab
  strip and status strip controls are listed as known follow-ups.
- **`tests/e2e/helpers/touch.ts`:** `waitForScrollRest` and
  `smallTargets`, for every touch spec.
- **`docs/operations/phone-release-checklist.md`:** the real-device pass
  for Gate 5 and stable promotions.

### Markdown paste: stop the block pass at the caps

#### Changed

- **Markdown paste:** while the block pass runs, the runs and cost caps
  are checked against the inline runs marked has queued so far, a lower
  bound, so text past either cap stops being read there instead of at its
  end; the exact check still follows the pass, and the decisions are the
  same (tested on every Markdown file in the repository). 64 KiB of
  headings is declined in 2.7 ms instead of 7.9 ms. A list, a
  table or one long paragraph is still read whole first (15–30 ms at
  64 KiB on a loaded machine): their tokenizers read every line before
  the first run.

### P4.4a desktop share service and consent window

#### Added

- **Desktop sharing, main's half** (off unless main runs with
  `TINYDOCY_SHARING=1`, until the upload in P4.4b and P4.4d completes the
  flow).
  - `desktop/main/share-crypto.ts`: `e` and the owner secret from
    `randomBytes`, made independently. Tokens are derived through the
    HKDF label registry, and the server gets only their SHA-256 hashes.
  - `desktop/main/secret-sealer.ts` seals secrets with `safeStorage`
    before the storage worker sees them. On Linux without a keyring it
    reports plain text, and the consent window says so. With no
    encryption at all, nothing is shared.
  - `desktop/main/share-service.ts` runs through `net.fetch`:
    - A share is recorded `pending`, secrets sealed, as soon as the
      server mints it, before anything uploads.
    - It goes live only once the server reports it committed.
    - Cancel, and the next start after a quit or crash, stop a pending
      share on the server, so nothing is published. The row (and its
      owner secret) goes only once the server confirms; a commit or
      cancel that can't reach the server leaves it pending for the next
      try.
    - One begin or reset at a time per document; a second start from the
      same window is refused while the first asks.
    - Reset link (sealed first, recorded pending, live through the
      upload and commit like a first share), Make view-only, Stop
      sharing (refused offline) and Stop syncing here. Links only once
      live; a view-only share hands out the view link alone.
    - An HTML answer or a TLS error is `captive`, never a refusal.
  - `share.*` IPC channels: document windows only, holder-checked,
    30 calls per 10 s per window, and never an owner secret.
  - **The consent window**, a small modal window main owns (`/consent`,
    sender kind `consent`, which may call only `consent.info`,
    `consent.answer`, `prefs.get`, `app.hello` and `shell.openLink`).
    - It shows the plan §5.4 copy, the size against the server's cap,
      and the terms link.
    - It asks for a name when none is set. Cancel or Esc publishes
      nothing.
    - On Share, the identity moves into `meta('identity')` through the
      F2 rules.
- **Tests:**
  - `share-service.test.ts` against the real share HTTP API and
    library: pending, commit, cancel, recovery, reset, view-only, stop,
    the captive and offline mapping, and no raw secret on the server or
    in the logs;
  - `share-handlers.test.ts`: the gates, holder checks, rate limit,
    consent flow, identity move and the contract;
  - an `electron` spec against Hocus with `HOCUS_SHARES=on`. A
    test-flavor-only `TINYDOCY_TEST_SECRETS` sealer avoids the macOS
    Keychain prompt, and the release bundle check forbids it.

**Deploy:** none (desktop only, and off by default).

### Desktop: File › Export All…

#### Added

- **File › Export All… (desktop, UX §2.4, §5.4):** the native menu item
  opens the export folder picker over the focused window, then shows
  the progress in that window's pill: "Exporting 37 of 214…", a
  determinate bar and Cancel (one pill, spoken once), then the summary
  with Show in Finder. Settings › Export all… keeps its own progress
  row. New IPC: the `app.exportProgress` event and `app.exportCancel` /
  `app.showExport` for document windows; the picker and its checks are
  shared with Settings (`startExportAll`).

**Deploy:** none (desktop only; ships in the next desktop build).

### Smart chips: the node, its view and its card (LK2 part 2, chips 1 of 3)

#### Added

- **`docChip`** (search-linking §4.2a): an inline atom `{ href, label }`
  that shows a document's **current** title in library documents, resolved
  only when it renders (a rename repaints the chip's DOM, never a
  transaction; no title is ever written to Yjs). Every §4.2a state has its
  icon and its name ("Q4 budget, document", "…, in Trash", "…, not in your
  library", "…, section", "…, needs a newer version of TinyDocy"); there is
  no `href` in the editor DOM. A click while editing opens the card (focus
  on its first action, never Remove Link), ⌘-click, ⌥↵ and Enter in read-only
  follow, ⌘K next to a chip opens the card, and Remove Link leaves the label
  as text. Chips are never in the title. Blue chip tokens (C10's default),
  broken states Neutral and dashed, forced colours and print rules.
- **Data paths:** the headless schema (export, derive, IM1) reads chips;
  Markdown writes the label; the links pass and share consent count chips,
  and a private chip becomes its label when stripped; local imports accept
  `docChip`. The sandbox's Hocus still refuses it (`SCHEMA_NODE_NAMES`
  unchanged). A host schema snapshot (`schema-snapshot-host.json`) sits
  beside the sandbox's.

Nothing can insert a chip yet: pasting chip HTML makes one only with
`NEXT_PUBLIC_DOC_CHIPS=1` (off), and the picker's Insert as comes with the
next PR. Editor chunk group: +17 B (the `linkHost.extensions` spread,
inside LK1's 60 B ledger line).

**Deploy:** none.

### Markdown paste: closing parentheses after a URL

#### Fixed

- **Markdown paste:** marked trims closing parentheses after a URL one
  per pass over the whole URL, so a URL followed by 15,000 `)` took
  55 ms to parse in Chromium, on the main thread when the paste also had
  inline HTML. The linear URL trim (`extensions/markdown-linear`) now
  treats `)` like the other trailing punctuation and keeps a `(…)` group
  whole, as marked does: 0.3 ms. Editor chunk +50 B gz (ledger line
  recorded).

### Desktop: backup images cleaned up

#### Added

- **Backup `assets/` cleanup (desktop, image store §5.4):** once a week
  the readable backup folder's pass removes image files this library
  wrote that no current, held or `Deleted/` copy links to any more. The
  folder's manifest records which images this library wrote and what
  each copy links to; files written by another library, an older build
  or by hand are never removed.

**Deploy:** none (desktop only; ships in the next desktop build).

### Desktop: Show in Finder for a document

#### Added

- **Show in Finder (desktop, UX §5.6):** a library row's menu reveals
  the document's readable backup file (`.md`) in the backup folder, with
  the OS's own label. A document with no file yet is mirrored on its own
  first ("Preparing the backup file…" after 400 ms); with backups
  failing, a sheet says "“Q4 plan” has no backup file yet." with Open
  Settings. New IPC: `backup.revealDoc` (document id only; main finds
  the path).

**Deploy:** none (desktop only; ships in the next desktop build).

### Web library: the My documents UI (W5)

#### Added

- **Web library (dark):** My documents now uses the same library UI as
  desktop, stored in this browser: the files sidebar with search,
  Recent, Pinned, folders, tags and Trash, list views with sort, group
  and filter, Move to…, tag rename and merge, and Quick Open (⌘O /
  Ctrl+O). The sidebar is headed "My documents · Stored in this
  browser" and links to the public sandbox; the header has the **This
  browser** chip, which says what this browser promises about the
  documents (Safari tabs always get the 7-day warning). Renaming in the
  sidebar edits the document's title heading, in this tab, through the
  tab that edits it, or headless. The index is `IdbDocumentIndex`, on
  the same contract suite as desktop's.
- **Sandbox (with `NEXT_PUBLIC_LIBRARY=1` only):** the tab bar ends with
  a **Public** chip ("Everyone who visits tiny.docs.plus can see, edit
  and delete the documents here…") and a My documents link. A build
  without the flag leaves both out.

#### Changed

- **Library chunk** (builds with the library on): +75,599 B gz, the
  shared library UI (ledger line). The editor chunk group is unchanged,
  and a build with the library off ships none of it.

**Deploy:** none.

### Comments: suggested replacements (P4.12)

#### Added

- **Suggest a change** on the draft card (comments design §9.2): a
  one-line field pre-filled with the selected text. It is off, with "Select
  text inside one paragraph to suggest a change.", for a range over two
  blocks, and with "Select less text to suggest a change." for one longer
  than a quote (280), whose quote would be cut.
- **Apply** on a thread with a suggestion: one transaction replaces the
  anchored text with the suggestion as plain text, inside the editor's
  undo and through `WriteGate`, carries `commentApply` so the thread
  re-anchors to the new text, and resolves the thread as applied
  ("Applied by Ana"). ⌘Z reverts only the text; the pill's Undo
  ("Suggestion applied. [Undo]") reverts it while the Apply is still the
  top undo step, then reopens the thread. Apply is disabled, with "The
  text has changed since this suggestion. Edit it by hand.", once the
  text changed, and the card warns "Replaces formatting in this range."
  over marked text. Screen readers hear "Replace “old” with “new”."
- Comments stay dark on the web, as the rest of the comments UI.

**Deploy:** none.

### Onboarding OB4: the /download page and the private options (dark)

#### Added

- **Web, behind `NEXT_PUBLIC_PRODUCT_PAGES` (off):** `/download`, the
  desktop app's page (brand design §4.2, = Q16): the hero with the
  detected OS's download (Apple Silicon by default on a Mac, Intel
  offered; phones are sent to My documents), the three proof points,
  what stays on your computer, every build with its size and SHA-256
  (each with a Copy button), how to verify a download and the official
  sources, first-launch notes per OS, system requirements and the FAQ.
  Server-rendered from `lib/desktop-release.json` (B3) at build time; the
  hero works without JavaScript and swaps to one button after mount.
  Before the first release it says the app isn't out yet. Its share
  image is B7's. Off, `/download` is a 404 and nothing below appears.
- **Web, same flag:** `PRIVATE_OPTIONS` in `site-config.ts` ("For private
  documents, use My documents in your browser, or the TinyDocy desktop
  app, which keeps everything on your computer."), shown after the
  sandbox notice in the SEO intro (with both as links), in the /about
  FAQ, `llms.txt` and the JSON-LD description.

No change on tiny.docs.plus while the flag is off; editor chunk group
unchanged.

- **Release record:** `lib/desktop-release.json` gains an optional
  `signing` (`{ mac, windows }`: the Developer ID and the Windows
  publisher, null while unsigned), kept from the current record by
  `scripts/desktop-web-release.ts` like `notice`. The page's identity
  lines and first-launch notes follow it; a record without it reads as
  unsigned. The page refuses a record whose files aren't https on one
  feed host.

**Deploy:** none. Turning it on is the Gate 5 switch:
`NEXT_PUBLIC_PRODUCT_PAGES=1` in `.env.production` (a build-time value),
with `lib/desktop-release.json` from the first release (and its
`signing` filled in once builds are signed). My documents links point to
`NEXT_PUBLIC_LIBRARY_SITE_URL` (default `https://my.tiny.docs.plus`),
which needs the web library (W5) live before the flag turns on.

### Bubble P5: Comment in the selection bubble

#### Added

- **Bubble (bubble design §7.2, §7.6):** where a document takes comments,
  the selection bubble's Comment has its icon (💬), last after a
  separator; in reading mode with comments, selecting text shows a
  comment-only bubble with 💬 alone, which opens the draft card while the
  document stays read-only. Lands dark with the comments UI
  (`NEXT_PUBLIC_COMMENTS`): the web sandbox never offers Comment and
  carries no icon. Editor chunk group +13 B in the dark build, +141 B with
  comments on (ledger line recorded).

**Deploy:** none.

### Desktop: failing backups in every window

#### Added

- **Backups failing (desktop, plan §5.5, UX §5.1):** while the readable
  backup folder can't be written, every document window's sidebar
  footer shows a ⚠ beside Trash. Its popover says where, since when and
  why, with Open Settings (on Storage). Once a day main shows the pill
  "Backups aren't being written. Your documents are safe." [Open
  Settings] in one window; the day is kept in main's prefs, so a restart
  doesn't repeat it. New IPC: `app.backupHealth` and the
  `app.backupHealthChanged` / `app.backupsPill` events. The chip's ⚠ dot
  waits for the desktop Local chip.

#### Fixed

- At phone widths the desktop sidebar overlay sits above the format bar,
  so its footer (Trash, the ⚠) is no longer hidden behind it.

**Deploy:** none (desktop only; ships in the next desktop build).

### Onboarding OB3: the What's New pill (desktop)

#### Added

- **Desktop:** after an update to a new minor or major release, the
  first document's window shows one pill, 10 s after the document is on
  screen: "TinyDocy is updated to 1.4." with [What's New], which opens
  Help › What's New (onboarding design §1.5), when the release bundles
  notes. One pill per launch, in one window. Never at the first run,
  never for a patch or a prerelease step, never after a downgrade, never
  over a dialog or another pill (it waits for a quiet moment, then gives
  up until the next launch), and it never takes focus. The library keeps
  `meta('last_seen_version')`; it is recorded once the pill has shown.
- **Desktop IPC:** `onboarding.whatsNewShown` and
  `onboarding.openWhatsNew`; `onboarding.state` also names the release.

**Deploy:** none.

### The link card names a closed document's heading (LK4, part 5)

#### Added

- **Desktop IPC:** `index.linkPeek` (`{ id, tocId }`) answers a closed
  document's snippet and the text of heading `tocId` from the derived
  `doc_headings` (search-linking Q10 as decided), with no document load.
  `RpcLibraryIndex.linkPeek` is the link host's `peek`, so a heading
  link's card reads "Q4 budget › Travel" for a document no window has
  open. Used once LK2 wires the production link host.

**Deploy:** none.

### Markdown import keeps relative links as written

#### Fixed

- **Import:** a relative Markdown link (`[t](Other.md)`, `[t](./Other.md)`,
  `[t](../Home.md)`, `[t](#section)`) no longer becomes a web link to
  `https://Other.md` or loses its target: the importer keeps such a link
  as the text it was written as, as search-linking §4.9 asks, so Link
  Imported Notes (LK5) can resolve it. A reference link (`[t][ref]` with
  `[ref]: Other.md`) is written inline, keeping its target. Links with a
  scheme (`https:`, `mailto:`) import as before, unsafe schemes are still
  blanked, and pasting Markdown is unchanged (import has its own parser
  configuration).

**Deploy:** none (desktop import only).

### Markdown paste: decline on blank lines first

#### Changed

- **Markdown paste:** text with more than 4,000 blank lines
  (`MARKDOWN_PASTE_MAX_RUNS`, which counts them with the inline runs) is
  now declined before the block pass instead of after it. The decision
  is unchanged; 64 KiB of short paragraphs, quotes or loose list items
  is declined in under 1 ms instead of 30–90 ms, which used most of the
  paste's 100 ms test budget.

### Links to This Document (LK4, part 4)

#### Added

- **Links to This Document** (desktop): in ⋯ › Document, the palette and
  the phone Aa sheet, it expands the Linked from section, scrolls it to
  the top (below the toolbar) and focuses its first row. Unavailable,
  with "No other document links here.", while nothing links to the
  document; never offered in the web sandbox, which has no backlinks.
- **Word count:** in the desktop app the popover gains "Linked from N
  documents", a link to the same section.
- Editor chunk group +14 B gz with no editor code: the action is
  desktop-only, so the web build drops it; the loader list names lazy
  chunks whose hashes changed (ledger line recorded,
  `EDITOR_CHUNK_LEDGER_BYTES` 5,736).

#### Changed

- Toolbar menu items wrap a long label beside its icon instead of moving
  it below the icon.

**Deploy:** none.

### Web library: Import (W7), dark

#### Added

- **Import** (`lib/platform/web/library/import-library.ts`): what the
  person picks or drops into the web library, whether `.tinydoc`, `.md`,
  `.txt`, a backup zip or a folder. A backup's `library.json` restores its
  folders, tags, pins and views. Into an empty library every id and
  lineage is kept; into a non-empty one lineage is kept, and an id or
  `link_key` is minted only when it is taken. A folder whose name is
  taken gets " (2)", and tags merge by name. Loose files become new
  documents. An `.md` beside a `.tinydoc` of the same name (an export
  pair) is skipped. Images come from the backup's `assets/` through the
  image store, which re-checks each one, so a swapped file is dropped.
  Everything is untrusted: zips go through the capped reader, every
  path must be a safe relative path, every document goes through the
  import converter, and an image file is stored only when its bytes
  hash to its name. A zip is read whole before anything is written, so
  a damaged entry anywhere refuses it instead of leaving a half-restored
  library. A backup from a newer TinyDocy is reported and skipped. A
  view from another library's backup never turns remote images on.
  Each document is written with its content, tags, view and import
  source in one transaction, and after a cancel the documents already
  imported still get their images. Summary copy: "Imported 118 documents. 2 files couldn't be
  read."
- **Lineage dialog logic:** a `.tinydoc` of a document already here is
  not imported but returned for the dialog ("This is a backup of "Q4
  plan" from 12 Nov." [Open current] [Restore this version…] [Keep as
  separate copy]). `keepAsSeparateCopy` imports it with a new lineage.
  `restoreVersion` (`lib/import/restore-version.ts`) makes the open
  document the backup's content as one forward edit that one undo takes
  back.

#### Changed

- **Import converter:** an image whose source is an image store ref
  (`asset:sha256-<hex>`) is kept instead of dropped, so restored backups
  keep their images on the web and on desktop. The ref only resolves to
  bytes stored in the library.

Nothing shows it yet: the library stays off (`NEXT_PUBLIC_LIBRARY=0`), and
the Import… entry, drop target and dialogs are W5/W6's. Editor chunk +0 B.

**Deploy:** none.

### Document links in exports and imported notes (LK5)

#### Added

- **Single-document exports drop document links** (search-linking §4.7):
  Markdown export (desktop Export as Markdown, backups' renderer and web
  Download, which share `prepareForMarkdown`) makes a `here#` link
  `#slug` of its heading and keeps any other `tinydocy:` link's text,
  dropping the link; web links are unchanged.
- **Export all's link rewrite** (`lib/links/export-links.ts`, for P2.9b's
  Export all and W7): document links become relative paths to the exported
  files with GitHub-style heading slugs (`-1`, `-2` for duplicates),
  `here#` links become `#slug`, and links to documents outside the export
  become plain text. Not wired yet: Export all (T5) calls it.
- **Link Imported Notes** (§4.9): `lib/links/import-links.ts` rewrites
  `[[Note]]`, `[[Folder/Note]]`, `[[Note|Alias]]`, `[[Note#Heading]]`,
  `[[#Heading]]`, `[[Note#^block]]`, `![[Note]]` and relative `.md` links
  into document links (shortest path for an ambiguous basename, headings
  by text, accent- and case-insensitive, never inside code), keeping
  targets that weren't imported as text, and counts them for the §8 result
  sheet. `lib/links/link-imported-notes.ts` applies it to each note's
  Y.Doc as a forward edit outside undo. Lands dark: IM1's import report,
  which offers the action, doesn't exist yet.

Editor chunk group: −1 B (the Download chunk's hash changed; no editor
code).

**Deploy:** none.

### Markdown paste: charge email local parts and inline HTML

#### Fixed

- **Markdown paste:** a long run of email local-part characters ending in
  `@` (`"a."` repeated, then `@`) stayed under the paste cost cap at
  15 KB yet took 195 ms to parse in Chromium, and with inline HTML in the
  paste the main thread parses it. marked stops after each of its
  characters and reads on to the `@` and the run's end from every one, so
  it is now charged its length times the rest of the run: admitted only
  up to about 3 KB, which parses in 10 ms. A paragraph listing
  addresses (`first.last@example.com, ` repeated) still converts up to
  4.6 KB, as on `main`; no spec's headroom changes.
- **Markdown paste:** inline HTML tags had no cost of their own, yet
  `@tiptap/markdown` parses each one with a `DOMParser`, and any inline
  HTML moves the parse to the main thread: 3,900 list items of
  `<b><b><b><b>` (58.5 KB) froze the tab for 145 ms in Chromium. Each tag
  now costs `MARKDOWN_PASTE_TAG_COST` (700), comments (`<!-->`),
  declarations and processing instructions included, and the paste worker
  answers plain text past 1,000 exact HTML tokens
  (`MARKDOWN_PASTE_MAX_HTML_TOKENS`). The specs still convert (at most
  69% of the cap).
- **Markdown paste:** inline HTML in a table cell pasted as literal text:
  the worker's HTML check never looked inside cells. It does now.

### Onboarding OB2: the keyboard shortcut sheet and one-time hints

#### Added

- **Keyboard shortcuts sheet** (onboarding design §2.2), on the sandbox
  and the desktop app: ⌘/ (Ctrl+/ off macOS, by the physical key), the
  palette's "Keyboard shortcuts" and, on desktop, Help › Keyboard
  Shortcuts. Every row is generated: editor keys from the action
  registry, app keys from the new `lib/app-keymap.ts` (the table the
  desktop menus now read their accelerators from), and "Markdown you can
  type" from the registry's Markdown hints. A filter folds case and
  accents and announces the count; keys carry spoken labels ("Command
  Shift 7"). A lazy chunk in plain CSS (`components/shortcut-sheet/`).
- **One-time hints** (`lib/hints.ts`, §2.1): once per id, ever (the
  `tinydocy-ui` slot `hints`, which Forget my choices keeps), at most one
  per window per 10 minutes, never over a dialog or menu, and never in
  the first minute after the welcome sheet. Desktop ⌘S now says
  "TinyDocy saves as you type." once and does nothing else.

Editor chunk group +6 B gz (the `hints` slot's name), inside OB2's 10 B
ledger line; the sheet, its key listener and the hints load outside it.

**Deploy:** none.

### Web library: Export all (W7), dark

#### Added

- **Export all** (`lib/platform/web/library/export-all.ts`): the whole
  web library as one zip, `TinyDocy backup <date>.zip`. It holds
  `library.json` first (LJ1); each document, Trash included, as a
  `.tinydoc` (images `"external"`) and a `.md` with front matter; and
  each image once in `assets/`. Documents are read straight from
  storage, so no editor mounts and no tab's lease is taken. The Markdown
  body comes from the new `md` cache when it is fresh, else from the
  headless serializer, and the front matter (tags, dates) always comes
  from the library at export time, so a tag change without an edit is
  never missed. A document whose Markdown fails still gets its
  `.tinydoc`; one deleted for good while the export runs is left out
  and counted. A library too big for one archive the import could read
  back is refused before anything is written. Files stream to the sink one at a time: a picked file
  where the browser has a save picker (Chromium), else a download.
  Cancel aborts the file and records nothing. Success records
  `last_full_export_at` (the reminder clock) and each document's
  `exported_at`. Copy: "Exporting 34 of 120…" and "Exported 120
  documents." (with the "exported from their last save" sentence only
  when it applies).
- **`md` cache** (`md-cache.ts`): each document's title and Markdown
  body with the `modified_at` they reflect, for the editing tab to write
  on idle and on release. The headless renderer now exposes the body
  and the front matter separately (`markdownBody`, `withFrontMatter`).

#### Changed

- **`library.json` web reader:** image rows are read one at a time and
  only their metadata is kept, now that a `blobs` row also holds the
  image's bytes (W11).

Nothing shows it yet: the library stays off (`NEXT_PUBLIC_LIBRARY=0`), and
the menu items, the storage card and the progress pill are W5/W6's.
Editor chunk +0 B.

**Deploy:** none.

### Spike B0: long documents measured, T20's marks set

#### Added

- **Research:** spike B0 (offline data-model revision §5.3) measures
  1, 2, 4, 8 and 32 MiB documents at T20's density (625 headings, 250
  links and 37.5 comment threads per MiB) in the desktop app (Electron,
  production renderer, real storage worker), in plain Chromium (the web
  build) and in the storage engine. The note,
  `docs/research/2026-11-30-spike-b0-long-docs.md`, records the numbers,
  where a keystroke's time goes in a long document, and T20's marks.
  The scripts are in `scripts/spike-b0/` (`electron.ts`, `web.ts`,
  `storage.ts`, `profile.ts`); nothing ships to users.

### Document links: `[[` (LK3)

#### Added

- **Typing `[[` links from the text** (search-linking §4.2): in a
  paragraph of a library document, `[[` opens the ⌘K picker's list under
  the caret while the query stays ordinary text. `[[q4` lists documents
  and this document's headings, `[[#risk` this document's headings,
  `[[q4#trav` the top document's headings. ↑ ↓ move, Enter replaces
  `[[query` with the link as one undo step, Esc and `]` (so `[[x]]` stays
  text) leave what was typed. It never opens in the title, a heading, a
  code block or inline code, and the combobox attributes sit on the
  editor, which keeps focus.

Editor chunk group: +140 B gz, the second trigger string in
`slash-trigger.ts` and its review fixes, 20 B over LK3's 120 B ledger line
(recorded and added to the ledger; the menu is the desktop link host's
lazy chunk). `slash-trigger` with `SlashMenuHost` measures 1,346 B gz
(1,251 B on `main`, already over the 1,000 B rule). The web sandbox has no
menu for it, so `[[` stays text there.

**Deploy:** none.

### Link card on phones: the long-press sheet (LK4, part 3)

#### Added

- **Link sheet:** a long-press on a document link on a touch screen opens
  the link card as a bottom sheet (search-linking §4.5a, Phone): the same
  body one type size up, and every action as a 44px row (Open or Go to
  Section, Copy Link, Open in New Tab, Restore | Use Current Title |
  Remove Link). The trigger is the platform's long-press (`contextmenu`;
  a 500 ms hold on iOS, which sends none), and the hold's own events never
  reach the link however long it lasts, so no preview opens beside the
  sheet. The page behind it is inert; a Not available sheet takes focus
  itself, never Remove Link; focus returns to the link while reading and
  nowhere while editing, so the keyboard stays down. A plain tap still
  shows the preview, and a mouse hold opens nothing. The host passes
  `openLinkSheet` (`components/links/link-sheet.tsx`) as the link host's
  `openSheet`; until LK2 wires the production host, nothing changes in
  the app.

#### Fixed

- The link card's and Linked from's right-to-left rules use an ancestor's
  `dir` instead of `:dir()`, which CSS builds lower to a list of
  languages.

### Web library: the My documents route (W4)

#### Added

- **Web library (dark):** `/library`, My documents, behind
  `NEXT_PUBLIC_LIBRARY` (off in production, so the page only says the
  library is turned off). With the flag on it opens the library stored
  in this browser with a basic document list, the editor, and the
  writer lease across tabs; the open document lives in `history.state`,
  never in the URL. It opens no socket, loads no analytics, is never
  indexed, opens offline after one visit, and has its own strict CSP:
  inline scripts by hash (computed after `next build`), no third-party
  script host, `connect-src 'self'` and no referrer. `LIBRARY_HOST`
  gives the library its own origin once DNS exists.
- **CI:** the e2e dev server runs with the library on. The library's
  size fence (`scripts/check-library-chunk-size.ts`) measures a build
  with the library on, so it runs by hand for now; CI's production build
  has the library off, and the step there only reports that. A
  production build with the library on and no `LIBRARY_HOST` fails: the
  library never ships on the sandbox's origin.

#### Changed

- **Editor:** the heading filter keeps `history.state` when it updates
  the URL, and the read-only notice leaves "open in another tab" to the
  library's banner. Editor chunk group +24 B gz (ledger line recorded);
  a build with the library off ships none of it.

**Deploy:** none. `bun run build` now also writes `.next/library-csp.json`;
`scripts/deploy.sh` already moves it with `.next`. Later, for the
library's own origin: DNS and a certificate for `my.tiny.docs.plus`, a
Traefik route to Next, and `LIBRARY_HOST=my.tiny.docs.plus` both in
`.env.production` (the build refuses the flag without it) and in
`ecosystem.config.cjs` (the server routes by it).

### Comments UI, part 2: filters, count, Hide Comments, reading mode (P4.10)

#### Added

- **Comments panel filters (dark):** Open (n) and Resolved (n) tabs
  (arrow keys move between them) and a sort, Document order or Newest
  (latest activity first), comments design §11.6. Resolved cards read
  "Resolved by Ana · 14:10" and offer Reopen; the empty tabs say "No
  comments yet. Select text and choose Comment." (⌥⌘M on macOS) and "No
  resolved comments.".
- **Comment count:** with open threads, the toolbar row shows
  `MessageSquare` and their number ("Comments (5)"), which opens and
  closes the panel; hidden with none unless the panel is open (§11.7).
  The lazy layer adds it before the Theme group, so the editor chunk
  carries none of it.
- **Hide Comments:** the panel's Hide Comments hides the rail, markers
  and highlights for this window (the `comments.hide` intent toggles it),
  remembered across reloads in the tab's `sessionStorage` slot
  `tinydocy-window` (`{ v: 1, hideComments }`, preferences design C14);
  another window still shows them, and the panel and count stay.
- **Reading mode allows comments:** reading mode blocks text edits but
  comments still post, reply and resolve (§6.2); an e2e case checks the
  text stays untouched.
- **Fixes:** with Hide Comments on, Comment opens the draft in the
  panel (there is no rail to hold it); the count button comes back when
  the row is re-created (crossing the phone width and back); the
  Resolved count counts resolved threads directly; Hide Comments applies
  as the controller attaches, so highlights never flash.
- **Fix:** clicking a button on an inactive card no longer misses when
  activating it would collapse the previous card's reply field under
  the pointer.

**Deploy:** none (comments stay off: `NEXT_PUBLIC_COMMENTS` is unset).

### Onboarding OB1: the teaching Playground and the welcome sheet (desktop)

#### Added

- **Desktop:** the Playground is a fixed teaching document
  (`components/document-editor/playground-teaching.ts`, onboarding
  design §1.3): a title and nine short sections (Write, the outline,
  sections, lists and tables, a diagram, an image, the page, your
  documents, shortcuts), each with one "Try it" line, key glyphs for the
  OS (⌘ on macOS, Ctrl elsewhere), the same every time. Its one image is
  bundled (`public/playground/welcome.png`) and enters the library's
  image store when the Playground is first filled, so it makes no
  network request. The sandbox keeps its random Playground and
  Regenerate.
- **Desktop:** the Playground has its own sidebar row and is never in the
  library's lists (`meta('playground_id')`, left out of the sidebar
  snapshot). An empty library opens it instead of making an "Untitled".
- **Desktop:** the first run opens the Playground behind the welcome
  sheet (§1.1): where documents live, the backups folder with Change…
  (Settings › Storage), and "Nothing you write leaves this computer…".
  Start Writing (the default) makes "Untitled" with the caret in its
  title; Explore the Playground (or Esc) puts the caret at its first
  section. Either sets `meta('first_run_done')`; a library that already
  has documents never shows the sheet.
- **Desktop:** Document › Reset Playground… (a new Document menu, before
  Window) asks "Reset the Playground?" and puts the original back as one
  edit, so ⌘Z undoes it.
- **Desktop IPC:** `onboarding.state` and `onboarding.done`, document
  windows only; the `TINYDOCY_ONBOARDING=off` test hook (test builds
  only) keeps the other Electron specs in an empty library.

Editor chunk group unchanged (everything here loads with the desktop
shell or on demand). The web sandbox is unchanged.

### Languages L2: the string sweep's tooling (hard-coded string guard, pseudo-locales in dev, English snapshot)

The first step of L2 (languages design §8.2, §9), which moves the web
editor's interface text into `t()` folder by folder. This step moves no
string yet: it adds the checks every later step is held to. Nothing
changes for people using the site: the production build is unchanged
apart from one dev-only branch in the shell, and the editor chunk is
unchanged.

#### Added

- **i18n:** `bun run i18n:hardcoded [paths…]` lists interface text written
  outside `t()` (JSX text, interface attributes such as `aria-label`,
  `title` and `placeholder`, fields such as `label:` and `reason:`, and
  `announce()` / `toast()` messages), read from the TypeScript syntax
  tree. `bun run i18n:check`, and so CI, fails when a folder already
  swept (`MIGRATED_PATHS`) gains such text again; folders not yet swept
  are not checked. A line marked `// i18n-ignore: <why>` is skipped.
- **i18n:** `bun run i18n:extract` also writes `locales/loaders.ts`, one
  lazy `import()` per locale and catalog (§3.2), and the check fails when
  it is stale.
- **i18n:** with `NEXT_PUBLIC_PSEUDO_LOCALES=1` (which `make dev` now
  sets; never in a production build), `?lang=en-XA` or `?lang=ar-XB`
  shows the web editor in a pseudo-locale built from the English
  catalogs in the browser, sets `<html lang dir>` and remembers the
  choice for the tab's session; `?lang=en` goes back.
- **Tests:** `i18n-english.spec.ts` pins the text and accessible names of
  every editor surface (the page, each row menu, popover and submenu at
  two widths, the palette, the "/" menu, the selection bubble and the find
  bar) to a snapshot taken before the sweep, so moving strings into
  `t()` can't change a byte of English; `i18n-pseudo.spec.ts` checks the
  pseudo-locales and is the en-XA hard-coded string detector for swept
  surfaces.

### Document links: ⌘K picker and the desktop link host (LK2, part 1)

#### Added

- **⌘K Link lists documents** (search-linking §4.2): with a library host,
  ⌘K's popover searches document titles and folder names through the
  Quick Open matcher (Documents) and this document's headings (In this
  document). ⇥ (→, ← in a right-to-left field) on a document lists its
  headings, Whole document first; ⇧⇥ goes back with the query. Enter links
  the pick as one undo step: the selection becomes the link text, or the
  title, "Title › Heading" or the heading is inserted. Typing a web address
  links to it as before. The field is a combobox over a grouped listbox,
  the result count is said once typing settles, and the first document
  link a device inserts announces the one-time hint ("Link text is part of
  the document…"). Templates and the open document are never listed.
- **Closed documents' headings** come from format 2's derived
  `doc_headings` table through a new `index.docHeadings` call (storage,
  guarded IPC channel, `RpcLibraryIndex.docHeadings`), with no document
  load (Q10 as superseded by format 2).
- **The desktop window wires the production link host** (Q8): one lazy
  chunk (`components/desktop/desktop-links.ts`) gives every library
  document `isAllowedUri`, `navigate`, state icons (redrawn on key and
  Trash changes), the document preview and the picker. ⌘-click follows a
  link (a heading link lands on its heading and announces it once), and
  **Back** (⌘[ on macOS, Alt+← elsewhere) returns to the link a follow
  left from, caret in the link (focus on it when read-only).
- **Copy Link to Document** in the files sidebar's row menu copies the
  link as HTML (and the href as text), so pasting it into another document
  makes a link. A `here#` heading link copied out of its document becomes
  `doc/<key>#…`, so it still finds its heading elsewhere.

Editor chunk group: +0 B (everything is in the desktop shell's lazy
chunk; the web sandbox has no link host).

**Deploy:** none (desktop only; the web sandbox is unchanged).

### Comments UI, part 1: draft card, rail, markers and panel (P4.10)

#### Added

- **Comments UI (dark):** the comments core (P4.9) gets its interface,
  comments design §11. **Comment** (the selection bubble, menu and
  palette's `comment.add`, and ⌥⌘M on macOS) opens a draft card beside
  the range with a "draft" tint and "Commenting as … · Change" on first
  use; ⌘Enter posts, Esc cancels (asking "Discard this comment?" when
  there is text), and focus returns to the editor at the range's end.
  Open threads draw an underline plus a tint (forced-colours `Mark`),
  the active one stronger; a click activates the innermost thread
  (⌥-click cycles) and the caret entering a range activates its thread.
  The right margin holds the **rail** (cards beside their lines, the
  active card pinned and the cards above walked up, only threads near
  the viewport placed) from 280 px, else one 20 px **marker** per
  commented line, else highlights only (phones). The **Comments panel**
  is a 360 px sheet over the right side (a bottom sheet on phones),
  opened by a marker, a tap on phones or ⌥⌘⇧M, with reply, edit and
  delete of your own messages, resolve with an Undo pill, delete with a
  confirm and Undo, Detached threads with Re-attach to selection, and
  "Names aren't verified.". Everything renders as plain text.
- **Lazy, and dark on the web:** the UI is one lazy chunk (11.6 KB gz,
  plus 1.7 KB gz CSS) loaded once the controller attaches; it imports
  no editor-chunk module and never calls `registerPlugin` (the draft,
  active and hidden tints are the controller's `comments` decoration
  layer, which maps through edits). Hosts pass `comments` to
  `DocumentEditor`; nothing does yet (the desktop and web library need
  the document's lineage in the renderer), and a build without
  `NEXT_PUBLIC_COMMENTS=on` drops the mount: editor chunk group +18 B gz
  (ledger line recorded). With the flag on the mount measures +1,159 B
  gz (the D23 line was 420 B for `mountComments` alone).
- **Safety:** the draft keeps a Yjs anchor pair, so a collaborator
  typing in its paragraph never collapses it; the UI renders only
  entries that pass a shape check (a malformed peer or import value is
  left out, never thrown on); `DocumentEditor` takes `readOnlyReason`,
  and only `"reading"` lets a read-only document take comments (a
  trashed one doesn't).
- **Tests:** `tests/e2e/comments.spec.ts` (rail, markers, panel, phone
  sheet, Esc and discard, reply, resolve and delete with Undo, a
  collaborator in a second context) on the sandbox's editor through the
  dev hook `window.__COMMENTS_TEST` (renamed from `__COMMENTS_PERF`);
  unit tests for the layout rules, the copy and the controller's tints.

**Deploy:** none (comments stay off: `NEXT_PUBLIC_COMMENTS` is unset).

### Desktop: Export all…

#### Added

- **Settings › Storage › Export all… (desktop):** every document (not
  the Trash) as `<title>.md` and `.tinydoc`, with images once in
  `assets/`, into a new "TinyDocy Export 15 Nov" folder inside a folder
  picked in main's own dialog (UX §5.4; plan §5.2 "Moving to a new
  computer"). It runs in main with its own Markdown thread, never on the
  window's thread; the row shows a determinate progress bar,
  "Exporting 37 of 214…" and Cancel (stops between documents, keeps what
  was written), then "Exported 214 documents to …" with Show in Finder.
  A new folder every time (created on its own, so an existing one is
  never written into), so nothing is overwritten; the library's folder
  is refused. Long and CJK titles fit the name limit; a document whose
  files can't be written, or that was deleted meanwhile, is counted in
  the summary and the export goes on. Cancel stops before the next
  document is rendered or written, and before the first leaves no
  folder. Quitting cancels a running export; it can leave a hidden
  `.tdy-<uuid>.tmp` file in the export folder, safe to delete.

#### Fixed

- Settings status lines wrap a long path instead of scrolling the pane
  sideways in a narrow window.

**Deploy:** none (desktop only; ships in the next desktop build).

### Web library: one writer tab per document (W3)

#### Added

- **Web library (dark):** the writer lease across tabs (web library §4).
  A Web Lock per document picks the tab that edits; other tabs on the
  same document are live, read-only mirrors over BroadcastChannel, with
  **Edit here** (the writer saves and hands over), **Edit here anyway**
  after 3 s without an answer (steals the lock; the old tab's queued
  edits are still saved), automatic promotion of a visible mirror when
  the writer closes or crashes (its unsaved last second is rescued from
  the mirror's copy), lock release on `pagehide` so pages stay
  bfcache-eligible, and a fallback without Web Locks where every tab
  writes. The maintenance lock runs Trash purge and backup-folder work
  in one tab only. Nothing in the web app imports it yet
  (`NEXT_PUBLIC_LIBRARY` stays off); the web build is unchanged.

### Desktop: Restore from backup…

#### Added

- **Settings › Storage › Restore from backup… (desktop):** brings
  documents back from readable backup files (UX §5.1, §5.5 "Two meanings
  of restore"). Main's own file picker opens at the backup folder; each
  picked `.tinydoc` is read in main (a regular file, no link, under the
  cap) and converted in the backup thread exactly as an import is: the
  import guard, migrations (a newer document schema is refused), links
  other than web and mail addresses kept as text, heading ids, and a fresh
  document with no edit history, at the current schema. A document the
  library already has (same lineage), or has in the Trash, is left as it
  is, so restoring twice never adds a copy; the rest come back with their
  title, lineage and images (from `assets/` beside the file, verified by
  hash, and for a file in `Deleted/` from the backup folder's own
  `assets/`; a file referencing more than 10,000 images is refused). An
  image that can't be restored is a broken image, never a failed file,
  and the result line names the documents that lost images. Files
  restored from the backup folder itself are adopted by it: their old
  copies move to `Deleted/`. Any
  number of files can be picked; one restore runs at a time. One result line, also announced:
  restored, already there, and each file that couldn't be restored with
  its reason. Spinner after 400 ms.

#### Changed

- `nodeFileOpsFs` moved from `file-ops-electron.ts` to the
  Electron-free `node-file-ops-fs.ts`, so Restore from backup and its
  unit tests share the no-symlink, no-FIFO read.
- `convertImportFile` and `filterAddresses` (`lib/import/single-file.ts`)
  take `{ allowAssetRefs }`, which keeps `asset:sha256-<64 hex>` image
  sources for a backup restore; ordinary imports are unchanged.

**Deploy:** none (desktop only; ships in the next desktop build).

### Desktop: the readable backup folder

#### Added

- **Backups (desktop):** TinyDocy now keeps a readable copy of every
  document in `~/TinyDocy Backups` (plan §3.2, architecture D-A7): a
  `<title>-<short id>.md` with front matter and a `.tinydoc`
  (`TINYDOC2`, images `"external"`) per document, and each image once
  in `assets/`, which the Markdown links to. A pass runs a minute after
  launch and then every 5 minutes, writes only documents changed since
  their last copy (a document being edited waits 30 s; a pass is skipped
  when nothing changed), renames files with the title, and moves the
  copies of a document deleted forever to `Deleted/` for 30 days. Every
  file is written to a short temp file (`.tdy-<uuid>.tmp`), synced and
  renamed; one that can't be written (a locked or read-only file) is
  retried next pass without stopping the others, and only a folder that
  refuses the manifest itself reads as failing. A `.md` that couldn't be
  made is retried too.
  Images are copied even when the Markdown fails. The Markdown is made in its own thread
  (`backup-worker.cjs`, the headless serializer, 20 s per document), so
  main never decodes Yjs.
- **Settings › Storage › Backups:** the folder with Show and Change…
  (main's own folder picker; the library's folder, a folder around it
  and a disk's root are refused), "Last backup: today, 09:12", the
  "Backups aren't being written" copy with the reason, Try Again and
  Change Folder…, and the iCloud/OneDrive/Dropbox note. Back up now
  brings the folder up to date and takes today's snapshot.

#### Security

- No path crosses IPC: `backup.chooseFolder` and `backup.showFolder`
  take `{}` and only the Settings window may call them (rate-limited).
  The folder is a main-only preference in `meta('prefs')`, never sent to
  a window and never settable through `prefs.set`. Every backup file
  name is one checked path component, and a `Deleted/` or `assets/`
  that is a link or junction is refused. The folder's manifest
  (`.tinydocy-backup.json`) is re-validated on every read and each entry
  must name a file ending in its own document's id, so a hand-edited one
  can't reach a person's own files or anything outside the folder.
- **Safe with a new or damaged library:** the manifest records which
  library wrote it. A reinstalled (empty) library never moves the old
  library's backups. A pass that finds many documents newly gone at once
  (more than 10 and over 20%, or an empty library) holds their files in
  place and says so in Settings; they move to `Deleted/` after three
  passes and a day with nothing more missing (never while the library
  is empty),
  or at once with **Move to Deleted**. A document that comes back is
  current again. Files a restore brings back from the folder are adopted:
  their old copies move to `Deleted/`, so the folder never holds two
  current copies of one document (also when two computers share it).
  A `.md` moved to `Deleted/` links its images as `../assets/`. A chosen folder whose manifest has
  disappeared (an unplugged drive's empty mount point) reads as missing
  instead of being filled again.

**Deploy:** none (desktop only; ships in the next desktop build).

### `library.json` v1, the shared library archive index (LJ1)

#### Added

- **Library format:** `lib/library-format/` defines `library.json`
  version 1, the index that Export all, Restore from backup and the
  backup mirror (desktop) and the web library's Export all and Import
  will read and write. It carries every user-intent column: folders with
  their list choices and Trash, documents with pins (`pin_key`), Trash,
  templates, views and import sources, tags by name with their colours,
  and the image rows. A pure, canonical writer gives the same bytes on
  both platforms. A strict reader treats the file as untrusted (32 MiB
  and per-list caps, every value and reference checked, archive paths
  that can't leave the archive), ignores keys it doesn't know, never
  takes derived or platform-only columns, and refuses a newer `format`
  as "made with a newer TinyDocy". A file from another library comes in
  with remote images off (loading them would reveal your IP address to
  their hosts). Each platform reads its rows with one
  call (`readLibraryTables` on desktop, `readWebLibraryStores` on the
  web). Nothing calls it yet; no user-visible change.
- **Tests:** a desktop → web → desktop identity round trip through
  real SQLite and IndexedDB is byte-equal, and a coverage test fails
  when a new column is in no `library.json` list.

### Phones M27: tablets with a trackpad or hardware keyboard (dark)

#### Added

- **`NEXT_PUBLIC_TABLET_INPUT`** (build time, off by default; phones and
  tablets design §5.10, PR M27): on a touch-first device, a trackpad
  hover shows tooltips (a finger never does), and shortcut glyphs appear
  in menus after the first ⌘, Ctrl or Alt key press. The listener is in
  the app shell, not the editor chunk.
- **Tests:** the toolbar ladder spec sweeps real iPad sizes in both
  orientations (simplified toolbar off and on) and checks iPad mini
  portrait gets the phone bar; `text-scale-measure.spec.ts` records the
  OS text scale and 200% zoom measurements. Android's `text-scale` meta
  stays out of v1: the touch row overflows at 130% (768 px) and at 200%.

### Phones M22: touch organise (dark)

#### Added

- **`NEXT_PUBLIC_TOUCH_ORGANISE`** (build time, off by default; phones and
  tablets design §5.2–§5.4, PR M22). With `1`:
  - Phones get the outline: Aa sheet › Document › Toggle outline opens
    it as a left sheet with a close button.
  - Every outline row gets a ⋯ menu with Fold, Move up and Move down.
    Moves are one undo step, announced, and focus stays on the ⋯.
  - A finger reorders outline rows and tabs only after a 250 ms press,
    so a swipe scrolls the tab strip. It uses one pointer sensor that
    picks its activation per gesture: no non-passive touch listener.
  - Outline targets grow to 44 px on touch; touch tablets show the
    outline's drag handle; the editor's section handle no longer
    appears after a tap.

  Editor chunk group +51 B gz with the flag off, +922 B with it on
  (ledger raised by 922 B, so turning it on never trips the fence).

### Desktop signing: Windows in two passes (P3.2)

#### Changed

- **Release:** Windows releases now sign everything they install, not
  only the installer. electron-builder still never runs in a job with
  signing credentials.
  1. `package` builds the unpacked app, and a throwaway NSIS build
     harvests the two binaries NSIS adds (`elevate.exe` and the
     uninstaller) through electron-builder's sign hook
     (`desktop/build/windows-sign-hook.mjs`).
  2. `sign-windows-app` signs every unsigned `.exe` and `.dll` of the app,
     plus those two.
  3. `installer-windows`, with no secrets, builds the installer from the
     signed folder. The hook swaps in the signed copies and refuses any
     file that differs from the harvest. The job then installs the
     installer and checks that every installed binary, the uninstaller
     included, is validly signed.
  4. `sign-installer` signs the installer.
- **Release:** the signing jobs are now `sign-mac` (read-only token),
  `sign-windows-app` and `sign-installer`. Only the two Windows jobs hold
  an OIDC token.
- **Release:** a signing job signs only what it was handed. Windows
  packaging is its own job (`package-windows`). Each Windows job reports
  the SHA-256 of what it hands on as a job output, and the next one checks
  it before doing anything. The app signer also requires the harvest to be
  exactly `elevate.exe` and one uninstaller, as recorded; the installer
  signer requires exactly one `*-<version>-setup.exe`. Unsigned runs
  rebuild from a changed app copy to prove NSIS output ignores the
  payload. The runbook states the trust boundary: build jobs are trusted,
  and signing jobs catch swapped artifacts, not compromised builds.
- **CI:** a job with secrets may fetch a file in one step only, checked
  against a pinned SHA-256.
- **Release:** the update manifests are refreshed in `release`, and only
  for files whose bytes changed. Unchanged files and their block maps
  (Linux, every dry run) stay exactly as built.

**Deploy:** none for the web app. A signed Windows release asks for one
more approval (`sign-installer`), after the installer builds.

### Web library backups: the zip archive module (W7), dark

#### Added

- **Archive module** (`lib/archive/`): zip writing and reading for the web
  library's Export all and Import, on `fflate` (new dependency, loaded
  only when an export or import starts).
  - **Writing:** each file is handed to the sink before the next one, so
    memory stays near the largest document. The writer refuses anything
    the reader would refuse: unsafe or colliding names, more entries or
    bytes than the import limits, and archives past 4 GiB (no ZIP64).
  - **Reading** treats a zip as hostile and parses its structure from the
    central directory itself; fflate only inflates raw DEFLATE (its
    streaming reader could loop forever on a forged ZIP64 header).
    - Before anything is inflated: entry count, sizes, the inflation
      ratio, overlapping entries, ZIP64, encryption and compression
      methods are checked. Names must be safe relative paths (no `..`,
      absolute or drive paths, backslashes, C0/C1 controls or bidi
      overrides) and may not collide by case or Unicode normalisation.
    - Each entry inflates 1 KiB at a time (at most about 1 MiB out per
      step), with its CRC-32 computed as the bytes arrive. The directory
      is read 1,000 entries at a time, and the page gets its thread back
      every 8 ms throughout. Each entry must match its declared size and
      CRC-32 exactly: one byte more stops it, so memory is bounded by one
      entry.
    - Names without the UTF-8 flag are read as UTF-8 when they are valid
      UTF-8 (as macOS writes them), else as CP437.
    - Local headers must agree with the directory, so a smuggled header
      is never read. Directories and macOS litter are skipped without
      being inflated.
  - `backup-layout.ts` names the files: `library.json`,
    `Documents/<folders>/<title>-<id>` `.tinydoc` and `.md`, `Trash/`, and
    `assets/<hex>.<ext>`.

Nothing imports it yet: the library stays off (`NEXT_PUBLIC_LIBRARY=0`).
Editor chunk +0 B.

**Deploy:** none (one new dependency, installed from the lockfile).

### Presence for shared documents (P4.7), landing dark

#### Added

- **Presence** for shared documents: an avatar row (up to 4, then "+N")
  and a People list that says "Names aren't verified.", lists you first,
  numbers repeated names ("Sam (2)") so someone using your name is the one
  numbered, marks the viewers the server marks, and has **Go to** to
  scroll to a collaborator's caret. A view link shows **View only**.
  Names are cleaned with the F2 rules (controls and bidi overrides
  stripped, at most 32 graphemes) and shown only as text. A coarse store
  updates the row when people, names, colours or roles change, never
  when a caret moves; the toolbar never subscribes to it. It lands dark:
  the desktop share window (P4.4) mounts it, and the sandbox shows it
  only with `NEXT_PUBLIC_PRESENCE=1`.

#### Fixed

- **Collaborator names:** carets in the sandbox showed no name, because
  the caret plugin broadcast an empty identity after the editor had sent
  the real one. The caret is now configured with your identity.

#### Security

- **Awareness ownership (Hocus):** a connection can no longer write or
  remove awareness for a client id another connection owns (it could
  overwrite someone else's name and caret). Dropped states are logged as
  `ws_awareness_foreign_client` once per document per minute; dropped
  removals are silent (clients send them when a peer's computer sleeps).
  An id is owned only while the server holds its state, so a reconnect is
  accepted once the old state times out. `viewer` is the server's on
  every document: shares set it for view-only links, everything else
  drops it.

**Deploy:** none (`NEXT_PUBLIC_PRESENCE` stays unset). The awareness check
ships with Hocus on deploy; watch `ws_awareness_foreign_client` in the
abuse log for a day.

### Live shares keep to their schema floor (P4.6)

#### Added

- **Sharing:** a live share stays readable by its oldest allowed client.
  `lib/schema-names.ts` records the client schema that first knows each
  node and mark (`textColor` and `fontSize` since 2). Hocus refuses names
  above the share floor in share documents, and the `/s/` view keeps its
  editor inside the floor: actions above it are off, a paste drops marks
  the floor doesn't know, and any other local change that would add one
  is filtered (changes from Yjs always pass). Today's floor knows every
  name, so nothing changes yet; this is what keeps an older desktop from
  freezing when a newer web build ships a new mark.

### Web share view `/s/[id]`, dark (P4.3, P4.3+)

#### Added

- **Sharing (dark):** the `/s/[id]` page for live shares, behind
  `NEXT_PUBLIC_SHARES=1` (off in production, where `/s/` stays a 404).
  The page loads nothing until the reader clicks: it shows a generic card
  ("A live document on TinyDocy"), reads the link's secret once into
  memory and strips it from the address bar and history. **Continue in
  browser** derives the join token in the page (WebCrypto HKDF, S1) and
  opens the one document over its own socket, never touching
  `global-tabs` or storing the document; **Open in TinyDocy** hands the
  link to the desktop app (hidden on iOS, iPadOS and Android; Copy link on
  iOS in Safari). The view follows the share server's contract
  (`share_unavailable` and `busy` retry with backoff, `view_only` reads
  read-only, an ended share says why and turns read-only; a close the
  server would repeat, `document_too_large` or `schema_rejected`, stops
  syncing instead of reconnecting), disables toolbar actions above the
  share's schema floor, and draws `asset:` images fetched with the token,
  verified by hash and cached in IndexedDB (P4.3+; dropped after 14 days
  unused, at most 200 images or 64 MiB, deleted by Delete offline copies
  and by `NEXT_PUBLIC_OFFLINE_CACHE=0`). `/s/` sends
  `Referrer-Policy: no-referrer`, `noindex` and `no-store`, loads no
  analytics and stores no continue position or folds. Report
  opens an email to the privacy contact until the report endpoint
  (P4.2e) ships.

#### Deploy

- None while dark. To turn it on: build with `NEXT_PUBLIC_SHARES=1`, run
  Hocus with `HOCUS_SHARES=on`, add the site's origin
  (`https://tiny.docs.plus`) to `HOCUS_SHARE_ORIGINS` (the page reads
  `/api/info` and images across origins), and route
  `ws.tiny.docs.plus/api/*` to Hocus.

### Desktop: Version History… in the File and ⋯ menus

#### Added

- **File › Version History…** (macOS; "Version history…" on Windows and
  Linux), enabled while a document is open, and **⋯ › Version
  History…** in the document's toolbar menu, both open the version
  history of the document on screen (P4.8). The ⋯ entry is desktop only;
  the web build folds it away.

**Deploy:** none.

### Desktop: version history and the Updated marker (P4.8)

#### Added

- **Version History…** in a document's row menu (desktop): the
  document's saved versions, newest first, each with when it was saved,
  and a read-only preview. **Save Version…** names the document as it is
  now. **Restore This Version** first keeps the current text as an
  automatic version, then brings the chosen one back as one forward edit
  with Undo (the pill and ⌘Z). Only the text changes; comments and other
  parts of the document are left alone. Not the daily snapshots, and not
  a backup restore.
- **Versions are P4.0's** (#276): built by the worker from the stored
  document, never from the window's copy, with its limits (20 named, 14
  automatic, a byte budget) and image protection. This adds the UI and
  the `versions.*` channels over them.
- **The Updated marker:** a dot (and "Updated" for screen readers) on a
  document someone else changed since you last opened it, in the
  sidebar and lists, never on the document a window shows. Every stored
  `remote` update stamps `docs.remote_changed_at` (P4.0's format 3);
  opening, closing or leaving the document clears it. Nothing stores
  remote updates until Live, so it shows nowhere yet.
- **IPC:** `versions.list`, `versions.read` and `versions.save` (no
  `pre_wipe` from a window), in the window's library budget.

**Deploy:** none (desktop only).

### P4.0 desktop sync foundations

#### Added

- **Sync state:** `lib/sync/doc-sync-state.ts` is the pure reducer of
  architecture §6.1. It covers Local, Sharing, Joining, Live (connecting,
  online, offline), Paused (too large, update needed, busy, refused,
  comments full), View only, Ended, Removed and sharing turned off on the
  server.
  - Sharing turned off keeps, persists and restores the state it
    interrupted.
  - Joining backs off offline and can be cancelled, and a join refused
    before its first sync stores nothing.
  - The backoff is jittered: 2 s base, doubling, 5 min cap, ±50%.
  - `share_unavailable` waits like a busy server and is never terminal.
  - Unknown reasons pause as refused and never retry on their own.
  - Paused reasons persist (except busy), so a restart never redials a
    refused document.
  - Editability priority and app health are kept apart.
  - `components/desktop/status-chip/present.ts` gives the chip's word,
    popover and actions for every row of plan §5.5. A test checks each
    row word for word. Nothing renders the chip until P4.4.
- **Ports:** `SyncAttachment`, `ShareService` and `SecretStore`, types
  only. Their comments carry the S1 secret rules: client-made secrets,
  hashes only to the server, owner secrets in main, nothing logged.
- **Desktop storage, format 3:** a plain step that adds two tables and one column.
  - `remotes`: a document's server, share id, role and persisted sync
    state. Secrets arrive sealed by main and are returned only through
    `remoteSecrets`; `setRemoteSecret` replaces or clears one. A
    `pending` row is written as soon as the server mints a share, so a
    crash never loses its owner secret. Every field is validated: the
    server must be an origin, the share id a UUID, and the role/secret
    and status/reason pairs must match. Templates and trashed documents
    are refused, and one share belongs to one document. Every write or
    delete of secrets truncates the WAL.
  - `versions`, the one versions store P4.8 also uses: `INTEGER PRIMARY
    KEY`, with 14 automatic and 20 labelled versions per document,
    newest by id.
    - A version is at most 16 MiB, and a document's versions at most
      64 MiB together (the oldest automatic versions go first).
    - States are garbage-collected, an identical automatic save is
      skipped, and a caller may pass its own state.
    - A pre-wipe version is built from the rows before a remote batch;
      it is refused once a compaction has folded those rows in.
    - Each version's image hashes are kept in `assets`, so pruning and
      GC never parse a state.
  - `docs.remote_changed_at`, for P4.8's Updated marker.
  - Both tables cascade with a purge. The daily copy and the repair
    rebuild copy them too.
- **Identity:** `identity.get` and `identity.set` keep your name and caret
  colour in `meta('identity')`. Main checks every write with the F2
  rules, which move to a DOM-free `lib/identity-rules.ts` that
  `lib/user-identity.ts` re-exports. The editor chunk is unchanged
  (−51 B gz, measured on clean builds).
- **Settings › General:** a "Your name" field and colour swatches. A
  refused name shows its error inline, the document windows' copy
  follows, and Reset to defaults keeps both.
- **Tests:**
  - every §6.1 transition, the backoff and persistence;
  - every §5.5 chip row;
  - the format-3 tables (validation, secrets, pruning, pre-wipe, image
    pins, purge cascade);
  - the identity channels;
  - an `electron` spec for the row, with restart persistence and main's
    refusals;
  - soak T8, which now saves versions and checks their limits.

**Deploy:** none (desktop only). Libraries move to format 3 on the next
desktop build's first open, after the usual pre-migration copy.

### Desktop: reset every document's own width

#### Added

- **Settings › Page (preferences §4.6, §5.8):** under Width, "3 documents
  have their own width." with **Reset them**, which makes every document
  follow the default width in one step; the pill says "3 documents now use
  your default width." with Undo, and open documents change at once. The
  reset and its Undo are Settings-window-only channels; main keeps the
  removed widths for Undo. Reset to defaults now says that documents with
  their own width keep it.

**Deploy:** none (desktop only; ships in the next desktop build).

### Desktop: a page width per document

#### Added

- **Desktop (preferences §4.3, §5.8):** a document can keep a page width of
  its own. The Page popover now starts with **This document**: its Width
  sets this document only, with "Wider than your default." (or Narrower,
  or Full), **Use for all documents** (the default becomes it) and
  **Reset**. View › Page Width, ⋯ › View › Page width and the palette's
  Page width set this document too; the palette adds Default page width.
  The width lives in the library's `doc_view` table, written through a new
  guarded IPC channel (`view.setWidth`, only by the window that holds the
  document) and read before the editor mounts, so the page never jumps and
  the width survives a relaunch. Choosing the default's width removes the
  override. The web is unchanged: the sandbox keeps one app-wide width.

**Deploy:** none (desktop only; ships in the next desktop build).

### Palette: every page and view preference

#### Added

- **Palette (preferences §4.5):** Alt+/ now reaches every page and view
  preference: Page settings, Appearance, Larger text, Smaller text and
  Reset text size, Page style, Page width, Font, Spacing, Letter spacing,
  Reading mode, Check spelling while typing, Smart quotes and dashes,
  Remember my place, Increase contrast and Reduce motion (web) and the
  Settings panes (desktop). Each applies at once, changes nothing in the
  document, and shows a check on the choice in effect. They live in a lazy
  `lib/editor-actions/prefs-actions.ts` that reaches the prefs store
  through `lib/prefs/prefs-api.ts`, which the page now loads on idle in
  place of the prefs runtime, so the palette's first open stays at
  19,762 B gz (budget 20 KB) and the editor chunk group is unchanged.

**Deploy:** none.

### Page fonts: Arabic-script and Hebrew fallback faces

#### Added

- **Page fonts (preferences §5.13, languages §5.2):** Arabic-script and
  Hebrew text in the page now has bundled faces of its own, so it looks
  the same on every system instead of falling to whatever the OS has.
  Default, Sans, Mono and Legible use Vazirmatn and Noto Sans Hebrew;
  Serif uses Noto Naskh Arabic and Noto Serif Hebrew. Only the Arabic or
  Hebrew subset of each is bundled (46, 94, 12 and 18 KB woff2), fetched
  only when such text renders, cached offline and shipped in the desktop
  app; their OFL notices are on `/licenses`. Each face takes the page
  font's baseline, so a mixed line keeps its height. Browsers still on
  the previous look (`classic`) keep today's fonts. First load and the
  editor chunk group are unchanged; the page-text stylesheet, which loads
  with the editor, grows 254 B gz.

### Library lists test: pinned clock for "groups by date"

- **Tests:** `library-lists.spec.ts` "groups by date" pins the page's
  clock to midday. The harness seeds a document an hour before "now", so
  before 01:00 it fell on yesterday and the Today group never showed.

**Deploy:** none.

### Press kit, claims table and the Gate 5 launch checklist

#### Added

- **`brand/press/`** (brand design §4.8, B9): the press kit (a 100-word
  blurb and a one-liner, name and pronunciation rules, "by docs.plus",
  facts, the privacy sentence as written, screenshot pointers, colour and
  type; the mark and lockups wait for B1; a press contact placeholder) and
  **`claims.md`**, every public claim about the desktop app with the test
  that backs it: 11 rows backed, 5 not yet (the update check as the only
  automatic request and its payload, readable backups, sharing, the
  diagnostics privacy test), so they are cut or tested
  before the product pages turn on.
- **`tests/unit/brand/claims.test.ts`**: every product feature has a claims
  row, every test file the table names exists, every row has a status, and
  "No account" stays true (no sign-in, log-in or account route under `app/`).
- **The `Gate 5 launch` issue template**: §4.8's website, claims, press and
  community checklist, and the announcement draft in the tone rules.

**Deploy:** none (documents and a test).

### Screenshots for the download page

#### Added

- **`scripts/capture-marketing.ts`** (brand design §4.7, B8) regenerates the
  `/download` screenshots from the desktop app's test build: it runs
  `tests/electron/marketing.spec.ts` (skipped unless `CAPTURE_MARKETING=1`,
  so the electron job doesn't run it), which types three fictional sample
  documents, tags them and captures at 2× in light and dark, then checks
  every shot and prints the masters' sizes.
- **`app/download/_media/`**: the first set, 8 PNG masters (Library and a
  document with its outline, a folded section, Quick Open, Settings › Page;
  77–204 KB each), `shots.ts` with each shot's alt text and the shots still
  to come (the per-OS hero with its native frame, the first-run sheet, the
  share dialog), and the demo video's storyboard and transcript draft. A
  private folder: nothing is served until OB4's `/download` uses them.

**Deploy:** none (no route serves these files).

### Web library storage honesty: states and copy (W6), dark

#### Added

- **Storage states** (`lib/platform/web/library/storage-states.ts`):
  which web library §9 state shows, with its exact copy and actions,
  decided from plain inputs so the components only render.
  - **Main area:** turned off, unavailable, removed by the browser (the
    eviction marker names a library that is gone), the installed Safari
    app's empty library, first run, or documents.
  - **Storage card:** persistent, not persistent, refused after Keep my
    documents, or a Safari tab, whose 7-day cap applies whatever
    `persisted()` says. It adds "About 12 MB used.", the private-window
    line, and "Back up to a folder" only where the browser can pick one.
  - **Banners and dialogs:** Can't save (with its reason), Storage almost
    full (with what is left), the reminder card ("You changed 4 documents
    since your last backup on 2 Nov."), the backup-folder states, and the
    Delete my library dialog with its 2-second delay.
  - `countChangedSince`, and `deleteLibrary` in its own file
    (`delete-library.ts`). The eviction marker is cleared first, so a
    half-finished delete reads as a fresh start, and it is put back if
    the delete fails. The kill-switch guard test now scans the app's
    code: only `delete-library.ts` may delete the library database, and
    only the §6.5 dialog may import it.
  - Other tabs: a delete reaches them as `versionchange` with no new
    version. They now close at once without draining into the deleted
    library, and report `library_deleted` instead of "updated in another
    tab". Proposed §9 copy for that state and for a delete waiting on
    other tabs is marked for the owner.

Nothing shows it yet: the library stays off (`NEXT_PUBLIC_LIBRARY=0`), and
the card, banners and pages are W5/W6 components. Editor chunk +0 B.

**Deploy:** none.

### Web library backups: reminder rules (W7), dark

#### Added

- **Backup reminders** (`lib/platform/web/library/backup-reminders.ts`):
  the web library §6.2 rules for the sidebar's "Back up your documents"
  pill. The interval is none with a healthy backup folder, 3 days on
  Safari, 14 days with persistent storage, else 7 days. A reminder shows
  only once a document has changed since the last full export.
  "Remind me in a week" snoozes it, and "Don't remind me again" is
  offered (and honoured) only while storage is persistent or a folder
  is connected, and never in a Safari tab. The installed Safari app is
  exempt from the 7-day cap and follows persistence. Times from a clock
  that ran ahead (an export or snooze in the future) never silence
  reminders. The first-run nudge opens the storage card once, at 3
  documents or 30 minutes of editing, claimed by one tab only. The state
  lives in the library's `meta` store, so every tab agrees, and editing
  time from several tabs adds up.

Nothing shows it yet: the library stays off (`NEXT_PUBLIC_LIBRARY=0`), and
the pill and card are W5/W6's. Editor chunk +0 B.

**Deploy:** none.

### Product copy, the download share image and desktop JSON-LD (dark)

#### Added

- **Product register** in `lib/site-config.ts` (brand design §3.6, B7):
  `PRIVACY_PROMISE` (the first-run sentences, verbatim), `PRODUCT_ANSWER`,
  `PRODUCT_FEATURES`, `PRODUCT_PLATFORMS`, `PRODUCT_OPERATING_SYSTEMS` and
  the `/download` title, description, headline and subhead (§3.5). A unit
  test keeps the privacy sentence verbatim and the copy free of the words
  the tone rules forbid.
- **`/download` share image** (`lib/og/download-og-image.tsx`, §4.6):
  1200 × 630 on paper, the mark at 120 px, the lockup with "by docs.plus"
  in Inter (subset WOFF files and their OFL licence in `lib/og/fonts/`,
  because Satori can't use `next/font`), the headline and the platforms
  line. Not served yet: OB4's `/download` wires it in one line.
- **With `NEXT_PUBLIC_PRODUCT_PAGES=1` only:** the JSON-LD graph gains the
  desktop app as a `SoftwareApplication` (`/download#desktop`; no ratings or
  reviews, so no rich result is expected), and `llms.txt` gains a "for your
  computer" section with the product answer, links and facts.

**Deploy:** none. Off by default, the live site's JSON-LD and `llms.txt`
are unchanged.

### Desktop signing steps (P3.2)

#### Added

- **Release:** the `sign` job of `release-desktop.yml` now signs, once the
  owner sets the credentials (`docs/operations/desktop-signing-runbook.md`).
  - **macOS:** each app is signed inside out in a writable copy of its DMG,
    which keeps the DMG's layout. Every signature has the hardened runtime
    and a secure timestamp, and the app and helpers get
    `desktop/build/entitlements.mac.plist`, which holds `allow-jit` only.
    The DMG is then signed, notarized with an App Store Connect API key,
    stapled and checked (`codesign --verify --deep --strict`, the Team ID,
    and `spctl` "Notarized Developer ID"). The update zip is rebuilt from
    the notarized app.
  - **Windows:** the installer is signed with Azure Artifact Signing over
    OIDC. The job fetches Microsoft's signing client before `azure/login`,
    pinned by version and SHA-256 and checked for Microsoft's
    Authenticode. It then signs with the runner's `signtool` and that
    client. It installs nothing: no signing action, no PowerShell module.
    It checks the signature is valid and timestamped, and its CN is the
    publisher name.
  - **Both:** `sha512` and `size` in the update manifests are rewritten for
    re-signed files, and their stale block maps are dropped.
  - Credentials are all or none per OS. None leaves the files unsigned and
    labelled so; some fails the job and names what is missing.
- **Updates:** on tag runs the build learns its signer through
  `TINYDOCY_UPDATE_PUBLISHER_NAME` (Windows) and
  `TINYDOCY_UPDATE_MAC_TEAM_ID` (macOS), from repository variables, for
  the updater (P3.3). They are empty on dry runs and before enrolment.
- **Builder:** `electron-builder.yml` gains the hardened runtime, the
  entitlements and `notarize: false`. These are inert while
  `identity: null`, so PR builds stay ad-hoc signed.
- **Tests:** the secrets-job allowlist adds `azure/login` only. Workflow
  tests cover every credential missing on its own, the step conditions,
  the manifest rewrite, and (on macOS) an ad-hoc sign of a tiny app inside
  a DMG.

**Deploy:** none for the web app. Desktop releases stay unsigned until the
owner sets the variables and secrets in the signing runbook's owner
checklist.

### Releases page and feed (dark)

#### Added

- **`/releases`** (brand design §4.4, B6): the desktop release notes from
  `desktop/whats-new/*.md`, newest first, each with its version anchor
  (`#1-2-0`), date, channel and a **Security** label for a release with a
  `**Security:**` bullet, plus the format and schema line. It renders with
  the same `ReleaseSection` as the app's Help › What's New. An Atom feed of
  the same notes is at **`/releases/feed.xml`** (linked from the page's head
  and text). Both are built once at build time; nothing is fetched.
- **`NEXT_PUBLIC_PRODUCT_PAGES`**, off by default: off, `/releases` and the
  feed answer 404 and stay out of the sitemap; on, the sitemap lists
  `/releases` and the desktop app's Settings › About gains "All releases".
  The web's ⋯ › Help › What's new still links to this CHANGELOG.

**Deploy:** none. The pages stay dark until the owner sets
`NEXT_PUBLIC_PRODUCT_PAGES=1` in `.env.production` (Gate 5).

### Web library image store (W11), dark

#### Added

- **Web library images:** `IdbBlobStore` keeps images for the web library
  in IndexedDB (`blobs` and `doc_blobs`, created empty by W2), behind the
  same `BlobStore` port as desktop and passing the same contract suite.
  Every put re-checks the size cap and the magic bytes, recomputes the
  SHA-256 with Web Crypto, and stores the bytes and the provisional
  reference in one strict transaction before the image is inserted. A
  full browser refuses the image with "Your browser is out of space for
  TinyDocy. Export or delete some documents, then try again." and stores
  nothing. GC matches desktop: 30-day grace, nothing a stored snapshot or
  update still names, batches of 100 re-checked in each transaction, at
  most once a day across tabs (`gcIfDue`). Images render through the
  shared object-URL cache, and every URL is revoked once its views and
  the editor go. `createWebLibraryImages` is the editor host for the
  library root (W4) to pass; the desktop host now shares its code
  (`components/document-editor/store-images.ts`).
- **Tests:** the contract on `fake-indexeddb`, quota, GC and leak cases,
  and `image-store-idb.spec.ts`, the store on a real browser's IndexedDB
  with a real `QuotaExceededError` from Chromium's quota override.

Nothing in the web app imports it yet: the library stays off
(`NEXT_PUBLIC_LIBRARY=0`) and the public sandbox keeps inline images.
Editor chunk +0 B.

**Deploy:** none.

### Phones M20a: the slash menu on the keyboard store

#### Changed

- **"/" menu** (phones and tablets design §4.6, PR M20a): the menu no
  longer adds a `visualViewport` listener of its own; it follows the
  keyboard and rotations through the page's one measurement
  (`lib/keyboard-inset.ts`), held once per open, without the page-wide
  CSS variables: the store now writes `--keyboard-inset` and
  `--visual-viewport-height` only while something styles with them, so
  opening "/" on a desktop never restyles the page (about 80 ms per write
  in a 1,000-heading document). Placement is unchanged.

### Phones M19: writing on phone keyboards (dark)

#### Added

- **`NEXT_PUBLIC_PROSE_AUTOCORRECT`** (build time, `off` by default;
  phones and tablets design §5.7, PR M19): `on` lets a phone keyboard
  autocorrect prose and capitalise sentences, `caps` capitalises only.
  Either way inline code and code blocks are never corrected,
  capitalised or spellchecked. The desktop build ignores it. It stays
  off until the M18 real-device checks (§5.8) pass. Editor chunk group
  +11 B gz off, +61 B on (ledger raised by the 21 B over M19's line).

#### Fixed

- **IME composition (§5.8 audit):** a heading fold's animation end and a
  Markdown paste whose conversion finishes mid-word no longer dispatch
  into a phone keyboard's composition; both wait for it to end.

### P2.5b direct storage port: measured, not built

#### Added

- **Docs:** `docs/research/2026-11-30-p2-5b-storage-port.md` measures the
  direct renderer-to-storage port before anything was built. Electron 45
  refuses a `MessagePortMain` in a `worker_thread`'s transfer list, so the
  port can't reach the storage worker (D-A1). A port that main relays
  stalls main longer than today's IPC: an 8 MiB load costs main 1.8 ms
  that way, against 1.1 ms over IPC (median). Only a utility process takes
  main out of the path. At the 32 MiB document cap, today's path stalls
  main 15.1 ms median (45 ms worst) for a compaction, over S5's 8 ms
  rule: an owner decision. T22 over today's path: typing p95 while the queue
  drains is 0.94× idle. The probe that produced these numbers is in
  `docs/research/spike-evidence/p2-5b/` and runs with
  `node_modules/.bin/electron` alone. The write-up recommends closing
  P2.5b and lists what a utility-process port would have to keep:
  per-window authorisation, SEC-003, the library and derive budgets, the
  guards, and teardown on reload.

#### Changed

- **Docs:** the offline revision's Transport paragraph and P2.5b row, and
  architecture D-A1, record the measurement and leave the utility-process
  choice to the owner.

**Deploy:** none.

### Linked from (LK4, part 2)

#### Added

- **Linked from (desktop):** after a document's last block, inside its
  page card, a collapsed "Linked from 3 documents" row lists the
  documents that link to it, including ones never opened (the derive
  queue's rows): each section's title, "› Heading" and two lines of
  context with the link text in bold. Activating a row opens that
  document at the section. The list updates about a second after a link
  changes in any window (reads at most once a second), and it is hidden
  when nothing links here.
- **Desktop IPC:** `index.linkedFrom` (`{ linkKey }`, 32 hex) answers
  the rows (each with its source's title and section heading, newest
  opened first, links from the document to itself left out), the exact
  number of linking documents, and whether the rows stopped at the
  2,000-row cap. The read's cost is bounded by the cap.
- The section lives in the desktop shell and the library components, so
  the web build and the editor chunk are unchanged.

**Deploy:** none.

### Local update feed and the N-1 → N update test (Q11)

#### Added

- **Tests:** Q11's local generic update feed,
  `scripts/fixtures/local-update-feed.ts` (a Bun static server on
  127.0.0.1 with release writers). electron-updater 6.8.11 with the app's
  feed provider runs against it over HTTP on every PR: a build reads its
  platform's channel file, a beta build is offered a stable release, Beta
  → Stable never downgrades (with the spike's negative control), a halt
  (`stagingPercentage: 0`) reaches nobody and the controller drops the
  download it had (the download itself is stubbed there), and signed
  Linux manifests are checked, including a replayed older one. The
  `electron` spec runs the app against the same feed (automatic checks
  off with the new test hook `TINYDOCY_UPDATE_MANUAL_ONLY`): N-1 finds N,
  a halt and a lower version offer nothing, and choosing Beta reads the
  beta file and still isn't offered the lower version. It also checks
  that an unsigned Windows or macOS build only offers Download, and that
  a redirect off the feed, a manifest naming another origin and (on
  Linux) a badly signed manifest are refused before anything reaches
  another host. Nothing in the
  unit job loads the `electron` package, whose entry downloads the
  Electron binary.

**Deploy:** none.

### Drafts: desktop privacy section and install help

#### Added

- **Docs (drafts for the owner, not published):**
  `docs/operations/privacy-desktop-draft.md` is the proposed `/privacy`
  summary row and `#desktop` section (local library, no telemetry, update
  checks, what goes online and when, crash information, Report a Problem).
  Each claim is traced to the code or to the PR that will make it true, and
  the open items (controller, contact, retention, update host) are listed.
  `docs/operations/desktop-install-help-draft.md` is the install help copy
  for Gate 3 testers: Gatekeeper, SmartScreen and Defender, the `.deb` (recommended
  on Ubuntu 24.04+) and the AppImage with `libfuse2t64`, checksums, and the
  library folder. The live `/privacy` page is unchanged (P3.5 is owner-only).

**Deploy:** none. Owner: review both drafts before Gate 3.

### Desktop: Load for remote images, with the per-document consent (OF2 follow-up)

#### Added

- **Remote images on desktop wait for the user, then load through the
  app.** A document that opens with remote (`http`/`https`) images shows
  the "Remote images blocked" banner with it (UX §5.3): "This document has
  images from the internet. Loading them tells those sites you opened
  it." **Load Images** ("Always load images in this document") is saved
  for that document only (`doc_view.remote_images`, never a setting), and
  every image in it loads, now and each time it opens. Each image's
  placeholder has **Load** (that image, until the window reloads), named
  "Load image from example.com" for screen readers; Enter or Space on a
  selected placeholder does the same. An image pasted later gets its
  placeholder only, never the banner.
- **The fetch is main's, after a check.** The CSP keeps `img-src 'self'`.
  A loaded image draws from `app://tinydocy/_remote/<token>/<src>`. The
  token is random, one per window and document (`remoteImages.get`),
  never stored, and forgotten when the page reloads; a request from any
  other window is cancelled. Main answers only while that window holds
  the document and its consent is on, or that window loaded the image,
  and refuses (403, logged) before any request otherwise. A stored src
  naming the route itself never loads. The consent is per document, so an
  image added later loads without asking.
- **Where main fetches from:** Node `http`/`https`, never the page's
  network stack. Single-label names and `.local`, `.internal`, `.lan`,
  `.home.arpa`, `.localhost` are refused before resolving (trailing dot
  dropped). Every address a name resolves to must be global (IPv4-mapped,
  NAT64 and 6to4 checked as the IPv4 they carry), and the socket connects
  to the checked address, so DNS rebinding has no window. Address literals
  get the same check. Redirects are followed by hand, at most 3, each
  re-checked. At most 2 MiB in 20 s, six fetches at once (four per
  document, one per src), only PNG, JPEG, GIF or WebP within the pixel
  caps, served `no-store`. Remote images ignore the system proxy.
- **IPC:** `remoteImages.get`, `remoteImages.set` and
  `remoteImages.allowOne`, each behind the holder check; storage ops
  `remoteImages` and `setRemoteImages`.
- **Tests:** `tests/electron/remote-images.spec.ts` counts every request
  a local image server gets: none before consent (the route's 403 and the
  CSP's `img-src` refusal included), one per image after; a redirect to a
  refused target never reaches it; another window can't use a token. Unit
  tests cover the address ranges, the name rules, the resolver with a
  fake lookup, redirects and caps against local servers, the guards, the
  route, the tokens, the fetch limits, the storage row and the gate.
  Video and audio stay placeholders. Web build unchanged (+0 B editor
  chunk).

**Deploy:** none (desktop only; ships in the next desktop build).

### Desktop update feed (P3.3)

#### Added

- **Desktop: updates.** TinyDocy checks for updates a minute after it
  starts and every 4 hours, downloads them in the background and installs
  them when you quit; it never restarts by itself. Settings › Updates has
  "Download and install updates automatically", the channel (Stable or
  Beta: a beta build starts on Beta, and nothing is stored until you
  choose) and the status with Check Now, Download and Install, Restart
  Now or, where this copy can't update itself, Download. TinyDocy ›
  Check for Updates… (Help on Windows and Linux) and Restart to Update…
  sit in the menu, and the window in front shows a "ready" pill once per
  launch. It also says when the Intel build runs on an Apple silicon Mac
  or the x64 build on Windows on Arm.
- **Feed:** electron-updater 6.8.11 with a generic feed on the owner's
  host (`TINYDOCY_UPDATE_FEED_URL`, default
  `https://updates.tiny.docs.plus/desktop/`), never GitHub: GitHub hosts
  are refused at build and run time, and the updater's network session is
  confined to the feed's origin, redirects included. A dev run, and a test
  build without a test feed, never checks. `allowDowngrade = false` is set
  after the channel setter before every check. electron-updater's
  `x-user-staging-id` header is dropped.
- **Signed builds only:** Windows installs updates in-app only from a
  build made with `TINYDOCY_UPDATE_PUBLISHER_NAME` (the signing
  certificate's full subject DN), and requires every downloaded
  installer's Authenticode signature to match it; macOS only from a build
  made with `TINYDOCY_UPDATE_MAC_TEAM_ID`. The signing release job sets
  both. Unsigned builds, every Gate 2 build included, offer Download
  update. When a check keeps failing (an expired Linux signature, a wrong
  clock), Settings › Updates also offers the website's download, with a
  hint to check the computer's clock when that is the likely cause.
- **Linux:** an AppImage built with `TINYDOCY_UPDATE_PUBLIC_KEY` installs
  only manifests whose Ed25519 envelope (channel file, feed URL, version,
  issue time, expiry, SHA-512) checks out and is not expired. It refuses
  one older than the newest it accepted (or a different one with the
  same time), and one issued before the build itself. Signatures last 30
  days by default (90 at most), so the owner re-signs at least monthly.
  A `.deb`, or a build without the key, offers Download update. Channel
  files are read with a size cap enforced while streaming, and verified
  on the exact bytes received.
- **Operator tool and runbook:** `bun scripts/update-feed.ts`
  (`keygen`, `sign`, `stage <percent>`, `verify`) and
  [the update feed runbook](docs/operations/desktop-update-feed.md):
  feed host, cache headers, signing key, staged rollout and the halt
  (`stagingPercentage: 0`; electron-updater 6.8.11 has no manual-check
  bypass). macOS builds now also make the `zip` the updater installs.

**Deploy:** none for the web app. Before the first release that uses it,
the owner provisions the feed host's DNS and TLS and generates the Linux
signing key (runbook "Owner actions").

### Desktop: Report a Problem and What's New

#### Added

- **Desktop:** Help › Report a Problem… emails us from your mail app, with
  no account needed; GitHub is there too if you have an account. Nothing
  from your documents is ever included.
- **Desktop:** Help › What's New shows the release notes, built into the
  app, so it works offline. Settings › About › Release notes opens it too.
- **Report a Problem** (plan P3.4, test and release strategy §4.5, D31): a
  native dialog in main with Email (the default) and GitHub. Email opens a
  `mailto:` to the feedback alias with the subject `TinyDocy <version>
  problem`, a short form and the app and OS versions; GitHub opens the
  `desktop-bug` form with the version filled in. The alias is set at build
  time (`TINYDOCY_FEEDBACK_EMAIL`, a plain address or the build fails);
  until the owner creates it the dialog offers GitHub only. No IPC.
- **What's New** (§5.4, Q14 with OB3's page): `desktop/whats-new/<version>.md`
  in a small format (`lib/whats-new/notes.ts`, also for the web's future
  `/releases`), `scripts/desktop-release-notes.ts` to draft a release's file
  from these `Desktop:` bullets (and `--check`), and a desktop-only
  `/whats-new` page built from the files. Help › What's New opens it in one
  window with no preload, which loads no other app page; links in it open
  in the browser. About › Release notes reaches it over one new guarded,
  Settings-only, rate-limited channel, `app.whatsNew`. The after-update pill
  waits for P3.3's release manifest.

**Deploy:** none (desktop only; the web build is unchanged). Owner: set
`TINYDOCY_FEEDBACK_EMAIL` for desktop release builds once the alias exists.

### Link card for document links (LK4, part 1)

#### Added

- **Link card:** document links get the approved link card
  (search-linking §4.5a) as both their hover card and their preview
  dialog: the state icon, the current title (with "› Heading" for a
  heading link), "In Trash · folder path · Edited 12 Nov", a two-line
  snippet, and Open, Copy Link and ⋯ (Open in New Tab, Restore, Use
  Current Title, Remove Link). Hover opens it in reading mode and
  read-only documents, and with ⌘ (Ctrl) held while editing; Mod-K is the
  keyboard path. Details come from the local index (no network request);
  the raw link and its key never show. Web links keep the package's
  popovers and get no hover card.
- The card and its CSS (`lib/links/link-card.css`, with the extension's
  `hovercard.css`) live in the link host's chunk. No production host
  passes a link host yet (LK2 wires it), so nothing changes on the live
  site; the editor chunk group is unchanged.

**Deploy:** none.

### Quit during a daily copy stays inside the 2 s budget on Windows (#223)

#### Fixed

- **Desktop:** quitting while the daily copy runs no longer waits on a
  copy thread stuck in one native SQLite call (a slow write on a loaded
  Windows disk, `integrity_check`, the `COMMIT` fsync). After 400 ms
  without an answer the storage worker terminates the thread and closes
  the library anyway (the copy only reads it, and the quit checkpoint
  never waits for readers), replies, and deletes the partial copy once
  the thread lets go of it (until 1.3 s after the stop, or main's own
  deadline if sooner; the next open sweeps anything left). Main counts that reply as a clean close and no
  longer waits past the 2 s budget for the worker's exit, and the wait
  for a worker still opening comes out of the same budget. The copy now
  yields between every step of its verify tail and writes batches of
  1 MiB instead of 4 MiB, and soak `T4-copy` names the copy step any
  terminated stop was stuck in.

### Desktop release checksums and the web release record (B3)

#### Added

- **Release:** the desktop release job writes `SHA256SUMS` (SHA-256 hex,
  `sha256sum` format) next to the installers and checks it, failing on an
  empty folder, a subdirectory or a symbolic link, and the
  provenance and SBOM attestations now cover exactly the files it lists.
  People can compare the sums with `shasum -a 256`; electron-updater's
  `latest*.yml` only carries base64 SHA-512.
- **Release:** `scripts/desktop-web-release.ts` turns a downloaded release
  folder into `lib/desktop-release.json`, the download page's record (brand
  spec §4.2). It lists only the installers (DMG, NSIS, deb, AppImage) with
  their sizes, sums and feed URLs. Each name must be exactly the version's
  electron-builder name (a stable `1.0.0` never takes `1.0.0-beta.1`
  files), all five installers must be present unless `--allow-partial` is
  passed, and it refuses a checksum mismatch, a missing file, a symbolic
  link, CRLF sums, an impossible date, a dry run or an internal build. It
  keeps the hand-edited `notice` and `requirements` after checking their
  shape. The types live in
  `lib/desktop-release.ts`, which nothing in the web build imports yet.

**Deploy:** none.

### Markdown paste cost: room for long specs

#### Changed

- **Markdown paste:** the cost estimate charges a delimiter that doesn't
  pair (`` ` ``, `<`, `[`, `|`, `@` …) the rest of its run, which is what
  marked scans from it, instead of the whole run. Emphasis, strike and
  highlight delimiters (`*`, `_`, `~`, `=`) keep the whole-run charge,
  because a matched pair re-lexes what it holds. Long paragraphs and table
  cells full of `code`, links and HTML no longer count as an attack: the
  architecture spec's first 64 KiB drops from 98% of
  `MARKDOWN_PASTE_MAX_COST` to 68%, and no spec is above that. The cap is
  unchanged, and nested emphasis pairs are admitted at the same size as
  before (18 ms in Chromium).
- **Tests:** the spec paste test names the file, its cost and its share
  of the cap when a spec outgrows it, and five adversarial shapes, each
  one run under 8,000 characters searched up to just under the cap, are
  admitted and timed (nested pairs in the wrong order among them).

### Desktop release workflow (P3.1)

#### Added

- **CI:** `.github/workflows/release-desktop.yml` builds the desktop
  installers for a `desktop-vX.Y.Z[-beta.N|-internal.N]` tag on `main`.
  The renderer is exported once on Linux with a SHA-256 manifest that each
  package leg (macOS arm64 and x64 DMGs, Windows NSIS, Linux deb and
  AppImage) checks before staging; the tag names the app version. Builds
  run with no secrets. A signing job in the `desktop-release` environment
  (owner approval) installs and checks out nothing; until signing lands
  (P3.2) it passes the files on and the run says "unsigned", and it fails
  closed if credentials are set before the signing steps exist. Tag runs
  attest build provenance and the SBOM (`actions/attest-build-provenance`,
  `actions/attest-sbom`). A manual run is a dry run: version
  `0.0.0-dryrun.<run>`, unsigned, no environment, no attestations.
- **Supply chain:** `scripts/desktop-sbom.ts` writes a CycloneDX 1.6 SBOM
  from `bun.lock` (the production dependency closure plus the Electron
  runtime, with `bun patch` files noted); `scripts/sha256-manifest.ts`
  writes and checks `sha256sum`-format folder manifests.
- **Tests:** a job that uses secrets must name an environment and install
  nothing (`workflow-permissions.test.ts`), and
  `release-desktop-workflow.test.ts` pins that `desktop-v*` tags never
  start the web release and `v*` tags never start the desktop release.

- **Supply chain:** the release workflow installs Bun without the Actions
  cache, compares the renderer manifest with a hash passed between jobs
  (not one inside the same artifact), downloads each artifact by name, and
  checks the tag against the SHA of `refs/heads/main`. No workflow may put a
  secret in its top-level `env` or `defaults`, which every job (including
  the ones that install) inherits. The secrets rule is
  an allowlist: a job with secrets or an environment may use only
  `actions/download-artifact` and `actions/upload-artifact`, no container
  or service containers, and none of a list of shell installs (Bun,
  Node, pip, system package managers, `dotnet tool`, `nuget`,
  `Install-Module`, piped `curl | sh`). `secrets['X']` and
  `toJSON(secrets)` count as using secrets.

**Deploy:** none for the web app. Tag releases are unsigned until P3.2.
Before the first desktop tag, the owner creates:
- the `desktop-release` environment, with the owner as required reviewer
  and deployment branches and tags set to "Selected" with only the tag rule
  `desktop-v*`;
- a tag ruleset that lets only the owner create, update or delete
  `desktop-v*` tags.

Anything that verifies a release's attestations (the feed publish in P3.3,
the release runbook) must pin `--signer-workflow
docs-plus/editor/.github/workflows/release-desktop.yml`, `--source-ref
refs/tags/desktop-v<version>` and `--source-digest <the tag's commit>`, and
pass `--deny-self-hosted-runners`, because a branch copy of the workflow can
also mint attestations. Attestation runs in its own job, on tag runs only,
so a dry run never holds an id-token.

### Desktop release and beta runbooks, SECURITY.md and issue templates

#### Added

- **Docs:** `docs/operations/desktop-release-runbook.md` (versions and
  tags, the weekly beta train, the release steps, staged rollout, halt,
  roll-forward rollback, hotfixes, `format_version` in two steps, security
  releases within 7 days with the documented `minimumReleaseAge` override
  for Electron, Windows Defender false-positive submission, key compromise,
  renewals with named owners, crash triage) and
  `docs/operations/desktop-beta-program.md` (testers, onboarding email,
  weekly focus tasks and check-in, feedback without accounts, severity and
  the 2-working-day reply for data loss, the D0 bar and the exit to Gate 5).
  The schema rollout runbook gains a "Desktop builds" section: server floors
  follow the oldest supported desktop build.
- **`SECURITY.md`:** private reporting through GitHub or email (the email
  contact is a marked placeholder until the owner fills it in), response
  times, scope (the public sandbox is public by design) and testing rules.
- **Issue templates:** the `desktop-bug` form (version, OS, steps, "is a
  document missing or wrong?", optional diagnostics, and "Don't paste
  document text") and the `desktop-release` checklist, plus links to the
  security policy and account-free feedback.
- **Tests:** `tests/unit/ci/release-hygiene.test.ts` keeps every
  `bunfig.toml` at the 3-day `minimumReleaseAge` and refuses a per-package
  exception without an advisory id and an expiry date, and pins the
  templates' field ids and release gates.

**Deploy:** none. Owner, before Gate 3: create the feedback alias and the
labels `desktop`, `beta-feedback` and `desktop-release`, enable private
vulnerability reporting, and fill in the `SECURITY.md` contact and the
runbook's names and renewal dates.

### Windows-built desktop renderer: segment prefetches answer (#103)

#### Fixed

- **Desktop build:** Next 16.4's static export on Windows writes
  segment-prefetch payloads as `out/about/__next.about/__PAGE__.txt`
  where macOS and Linux write `out/about/__next.about.__PAGE__.txt`, the
  name the client requests (upstream vercel/next.js#85374).
  `bun run build:desktop` now moves every file under a `__next.<x>/`
  directory to the dotted name in its parent before checking the export,
  so a renderer exported on Windows prefetches instead of 404ing. Only
  plain files move, each within its own folder; a symlink or a name
  already taken by different bytes fails the build. The protocol handler
  still serves files only under their exported names, releases still
  export once on Linux, and nothing changes on macOS or Linux.

### Right-to-left headings: the drag grip on the start side

#### Fixed

- **Editor:** the heading drag grip now sits on the start side of each
  heading: on the right of a right-to-left heading (a `dir="auto"`
  heading with Persian text included), on the left as before otherwise.
  The fold widget's page-wide margins are logical. Editor chunk group
  +6 B gz (ledger line recorded). Screenshots in
  `docs/design/fix-rtl-heading-gutters/`.

**Deploy:** none.

### Smart quotes by script: « » in Arabic-script text

#### Added

- **Editor:** with smart quotes on, a `"` typed in Arabic-script text
  (Persian, Arabic, Urdu) becomes « or », following the block's first
  letter (languages design §6.5). An empty line takes the script of the
  text before it, so a Persian line can open with «, and a closing mark
  matches the open one before it, so «Next.js» pairs up. Hebrew and Latin
  text keep “ ”, single quotes are unchanged in every script, and English
  typing is unchanged except after a typed « (`<<`), which now closes
  with ». Editor chunk group +218 B gz (ledger line recorded).

**Deploy:** none.

### Tiptap 3.35.1, with the patches carried over

#### Changed

- **Dependencies:** every `@tiptap/*` package moves from 3.34.0 to
  3.35.1 and `@tiptap/y-tiptap` from 3.3.0 to 3.3.1 (supersedes the
  scheduled update #191). Upstream fixes: `nodeInputRule` no longer types
  the last character twice, a Backspace right after focusing on Android
  no longer misplaces the caret, "Ms." and "Dr." no longer start an
  ordered list, and Markdown export keeps spaces outside mark delimiters.
  None of the three Tiptap patches is fixed upstream, so each is re-made
  unchanged on the new version: `@tiptap/core`'s `parseIndentedBlocks`
  next-non-blank lookup, `@tiptap/markdown`'s one HTML schema per
  manager, and `@tiptap/y-tiptap`'s `addToHistory` on appended
  transactions. Editor chunk group +602 B gz (upstream code; ledger
  line recorded).
- **CI:** the daily docs.plus refresh now fails, naming the patch, when
  a patched dependency would be left behind (`bun update` keeps a
  patched package at its old version and exits 0, which would have split
  Tiptap across versions) or when a patch no longer applies to the
  updated lockfile (a clean `bun install --frozen-lockfile`). The run
  summary lists each patch to re-make. `tests/unit/ci/tiptap-patches.test.ts`
  checks that every Tiptap patch is applied and that the Tiptap packages
  share one version.

**Deploy:** none (dependencies install from the lockfile as usual).

### Markdown paste: the replay's slice in a named helper

- **Refactor:** the replayed paste's slice (the worker's, or a main-thread
  parse for inline HTML) is chosen by `replaySlice` in
  `extensions/markdown-paste/markdown-paste-rule.ts` instead of a nested
  ternary. No behaviour change. A unit test now covers the inline-HTML
  path.
- **Editor chunk:** +3 B gz with no editor code: the editor's loader list
  names the rule's lazy chunk, whose content hash changed (clean A/B
  builds, +19,882 → +19,885 B on `main` at `c57b825`). A D23 ledger line
  (`EDITOR_CHUNK_LEDGER_BYTES` 5,117 → 5,120 B).

**Deploy:** none.

### Docs: Phase 2 status after v0.3.0

Documentation only; no app or server change.

- **Docs:** the Phase 2 status page gives every row's state on `main` at
  `c57b825` (`v0.3.0`): #194, wave 1 (#214) and wave 2 (#222), and the
  three deploys on 2026-11-30. Its dated "Still open" list names the
  owner's Gate 2 items, #223, the T22 typing run, the Tiptap 3.35 update (#225),
  the upstream issues drafted in #217 and #219, the architecture spec's
  margin under the paste-cost cap, and the remaining follow-ups and v1
  rows.
- **Docs:** `AGENTS.md` records the desktop library IPC and its per-window
  budget, the derive queue, the asset store, the import worker, the
  Settings window, the Markdown paste guard (linear tokenizers, the two
  `bun patch`es, the paste worker and the paste-rule budget), right-to-left
  `dir` attributes, the nightly `firefox` project and the tests'
  time-budget helper.

### Paint format: the pill stays put when an early brush press arms

#### Fixed

- **Toolbar:** a Paint format brush pressed before the lazy engine
  loaded showed the pill at once, then the engine's arm announced it
  again as a new notice, which remounted the pill mid-animation (a
  flicker under the finger). That race made the phone e2e "the status
  pill sits above the bar" flaky on loaded CI runners (8 of 40 runs under
  load). `announce(…, { continues: true })` keeps a pill that already
  shows the same text, and still speaks the fuller message; the arm uses
  it only when it lands a pending press. A repeated message still
  restarts the pill as before. Editor chunk group unchanged (`announce`
  loads with lazy surfaces only).

**Deploy:** none.

### Markdown paste off the main thread

- **Web, desktop:** a text paste that looks like Markdown no longer parses
  on the main thread. It is held back, converted in a Web Worker on the
  headless schema (`lib/markdown/paste-worker.ts`), checked against the
  editor's schema, and inserted when the worker answers within 150 ms, as
  one undo step: the paste is replayed through ProseMirror's `pasteText`,
  so `transformPasted` and the title paste handler run as for any paste.
  It lands at the original selection mapped through any edits since: what
  is typed (or a split with Enter) during the wait goes after it, the
  caret stays where the writer had moved it, and a collaborator's insert
  at the selection's edge is kept. Late, failed,
  declined, invalid, or after the editor became read-only: plain text, or
  nothing when read-only. ⌘⇧V never waits. Text with inline
  HTML (`<sup>`) is still parsed on the main thread, under the same guard,
  because a worker has no `DOMParser`.
- **Web, desktop:** the worker is built outside Next.js
  (`scripts/build-workers.ts`, run on `bun install`, `bun run dev`,
  `bun run build`, `make dev` and the desktop build) into
  `public/workers/markdown-paste.<content hash>.js` (about 256 KB gz),
  fetched on the first paste that looks like Markdown, which may wait up
  to 1.5 s for it once. `next.config.ts` puts the URL in the build from
  the manifest; earlier versions are kept so pages of the previous build
  find theirs across a deploy; the service worker caches it like
  `/_next/static`, so paste works offline once it has loaded. Through
  `new Worker(new URL(…))` Turbopack re-chunked the editor group around
  the modules the worker shares with it: +117 KB gz of first load,
  measured. Editor chunk +14 B gz (ledger line). A worker still starting
  up is never killed by the deadline.
- **Tests:** unit tests for the worker client (deadline, a stuck or
  missing worker, the cold deadline, the real worker on the headless
  schema), the paste hook (held back, then converted; an edit before the
  caret, typing, a split and a collaborator's edge inserts during the
  conversion; read-only meanwhile; an invalid slice; ⌘⇧V), and the
  service worker's routing of hashed workers. The
  e2e spec checks that every pathological shape's paste event blocks under
  50 ms and is decided within 250 ms, that ordinary Markdown converts as
  one undo step, and that ⌘⇧V is immediate.
- **Deploy:** none (the worker is built by `bun run build`).

### Markdown paste: never freeze the tab on pathological text

- **Web, desktop:** the Markdown paste rule (P2.12) parses on the main
  thread, and several Markdown tokenizers re-read the whole rest of the
  document at every block or inline stop, so parsing was quadratic: on
  `main`, 24 KB of `"*a "` after one `**b**` kept the tab busy for 4.6 s
  in Chromium, 64 KiB of plain paragraphs (`"a\n\n"`) for over 20 s.
  Root causes fixed (`extensions/markdown-linear`, used by the editor and
  the headless schema):
  - the task list tokenizer split the whole remainder into lines at every
    block, and `parseIndentedBlocks` (`@tiptap/core`) copied the rest of
    the lines for every blank line; it now runs only when the first line
    is a task item, on the list's own lines, and a `bun patch` finds the
    next non-blank line once;
  - the table tokenizer's `start` and `tokenize` split the whole
    remainder, and `start` (called mid-line) cut one-character
    paragraphs; `start` now never fires (marked's GFM paragraph rule ends a
    paragraph at a table), and `tokenize` checks the header and delimiter
    cell counts and reads only the table's own lines (a header needs no
    pipe: `Name\n---|` is a one-column table, as in marked);
  - marked's GFM paragraph rule checked "a table starts here" by reading
    every following table row, at every line; its lookahead now stops
    after the delimiter row (same answer), and marked's table tokenizer
    declines rows with different cell counts at once;
  - underline's `start` lowercased the whole remainder at every inline
    stop; it now looks at a short window (marked stops at every `<` anyway);
  - marked's URL trim removed trailing punctuation one pass at a time; a
    long run is cut first;
  - `@tiptap/markdown` rebuilt the whole schema for every inline HTML tag
    (`generateJSON`); a `bun patch` caches it per manager (about 75× faster
    on HTML-heavy text).
- **Web, desktop:** a backstop remains for marked's own emphasis, strike
  and link tokenizers, which are quadratic on unmatched delimiters: the
  block pass (now linear) runs with inline lexing stubbed out to find the
  exact inline runs, and text whose runs would take too long (delimiters
  times length, plus length squared for marked's per-stop copy of the run)
  or that has more than 4,000 runs and blank lines, containers nested
  over 32 levels deep (`>`, list markers, indentation), or tables over
  100,000 cells (header cells times table lines: marked pads every row to
  the header's width), pastes as plain text. The size cap is 64 KiB. Line
  endings are normalised first (`\r\n`, `\r`), as marked does, so every
  check sees the lines the parser builds.
- **Web, desktop:** Markdown where bold and inline code overlap
  (``**`code`**``) pasted as plain text, because the two marks exclude each
  other; the code mark now wins, as in an HTML paste, so design docs paste
  formatted.
- **Editor chunk:** +1,028 B gz, a new ledger line (the tokenizers have to
  be in the editor's extension list and marked instance).
- **Tests:** a seeded fuzz test (`markdown-paste-budget.test.ts`, serial)
  times the paste decision on 42 repeated and 4 built shapes at four sizes
  (8, 16, 32 and 64 KiB) and 150
  random mixes up to 64 KiB (wide tables included) and fails if any takes
  100 ms; `tests/TESTING.md`
  and every spec's first 64 KiB must still convert. The linear tokenizers
  are checked against the stock ones on a corpus and on 12,000 seeded
  random inputs (one documented difference excluded). The e2e spec times the
  rule in Chromium.
- **Upstream:** issues to file with Tiptap (`parseIndentedBlocks`, the
  table tokenizer, underline's `start`, `parseHTMLToken`'s schema) and
  marked (the URL backpedal loop, the GFM paragraph rule's table
  lookahead, quadratic emphasis matching).

### Paste: plain-text pastes no longer stall on Markdown-style syntax

- **Editor:** Tiptap's paste rules (bold, italic, strike, inline code,
  highlight, links, media embeds) converted every match with steps on one
  transaction, so a paste cost the square of its matches: 12 KB of `*a `
  took 1.8 s, 12 KB of `` `a` `` about 10 s, and a 63 KB paste could crash
  the tab. ⌘⇧V and pastes the Markdown rule declines both hit it.
  `PasteRuleBudget` (`extensions/paste-rule-budget/`) now runs every paste
  rule with two caps: 100 matches per textblock
  (`PASTE_RULE_MAX_MATCHES_PER_BLOCK`, where the cost is worst) and 500
  per paste (`PASTE_RULE_MAX_MATCHES`), both across rules. Past them a
  paste converts its first matches and leaves the rest as typed. Ordinary
  pastes convert as before, multi-line ones included (500 lines with a
  link each all link). 64 KB pathological pastes in one block land in
  about 30–50 ms in Chromium; the 500 conversions of a 64 KB paste of
  lines add about 165 ms to the paste itself.
- **Editor chunk:** +490 B gz, recorded as its own line in the D23 ledger
  (`EDITOR_CHUNK_LEDGER_BYTES` 2,231 → 2,721 B).
- **Tests:** `tests/helpers/paste-fuzz.ts` generates seeded,
  delimiter-heavy paste text for timing fuzz tests (shared with the
  Markdown paste work).

### Desktop release smoke: close the app only once it has a window

The Windows release smoke failed once in batch #214: the app did not exit
within 20 s of `taskkill`. The smoke sent the close as soon as
`library.sqlite` appeared, plus a 1.5 s inspector check. With a deep link
the first window opens only after storage confirms the document. On a cold
runner that can come later, and `taskkill` without `/F` then has no window
to post WM_CLOSE to, so nothing asked the app to quit. Once a window
exists, the app's close path is bounded (3 s window flush, 6 s quit
watchdog; it normally closes in about 320 ms).

- **Tests:** on Windows `desktop/build/release-smoke.ts` waits (up to 30 s)
  for a visible window before the close, checks `taskkill`'s answer, and
  prints the process state if the app still doesn't exit: a hung main thread
  (`Responding` false) or a close that never reached a window.

**Deploy:** none.

### Web Download P2.10: save a document as .tinydoc or .md

The web gets its offline way into the library and the desktop app
(local-first design P2.10, web library §5.2). Download makes the file in the
browser, with no server request, from a lazy chunk prefetched when ⋯ opens.
Against this branch's base (#209 and #210 merged; clean builds, gzipped),
the editor chunk group grows 69 B (394,791 → 394,860 B): two more
registry stubs. That is a D23 ledger line (`EDITOR_CHUNK_LEDGER_BYTES` 2,500
→ 2,569 B). The desktop build has no Download and its editor chunk
group is unchanged.

#### Added

- **Editor:** ⋯ › Document › Download ▸ with TinyDocy document (.tinydoc)
  and Markdown (.md), on the web. The `.tinydoc` is the shared `TINYDOC2`
  file (`lib/tinydoc/format.ts`, seam S8: `v: 2`, `minReader: 2`,
  `enc: null`) with the whole document state and a new lineage. The
  desktop's import reads it back as the same document. The `.md` is the
  Markdown export with front matter, written by the open editor and
  byte-identical to the desktop export. Both are named from the title by
  the shared filename rule ("Q4: plan/notes" → `Q4 plan notes.md`), and
  the status pill says "Downloaded “Q4 plan notes.md”.".
- **Editor:** the palette lists Download .tinydoc and Download .md under
  View; the phone's Aa sheet lists them in its Document section. Both work
  in a read-only document.

#### Changed

- **Export:** the Markdown export's renderers moved to
  `lib/headless/markdown-render.ts`, so the headless schema and the open
  editor share them. It no longer ends with blank lines when a document
  ends in a list or table (the editor's trailing empty paragraph).

### P2.12 surfaces: block move and duplicate, word count, print, and the Markdown paste hint

The P2.12 engines that were already merged now have their entry points on
the web and in the shared editor (details spec §5 E2, E3, E4, E6; contract
A23). Against `integrate/wave-1-batch` at `bcaf3d6` (clean builds,
gzipped), the editor chunk group grows 238 B (394,550 → 394,788 B): the
five registry stubs (ids and labels only). That is a new D23 ledger line
(`EDITOR_CHUNK_LEDGER_BYTES` 2,256 → 2,494 B). The block-move engine,
word count and the paste hint stay in lazy chunks.

#### Added

- **Editor:** ⋯ › Block: Move block up, Move block down and Duplicate
  block. A block is every top-level block the selection touches (a list or
  table moves whole, a folded section moves as one), the title never moves
  or copies, and each item says why when it can't run ("Already the first
  block."). Each move is one undo step and is announced on the status
  pill. Menu only, as the spec decides for v1: no keys.
- **Editor:** ⋯ › Document › Word count, a popover beside ⋯ with words,
  characters and characters without spaces, counted once when it opens;
  with a selection each figure reads "12 of 340".
- **Editor:** ⋯ › Document › Print…, the browser's print dialog with the
  print stylesheet; it shows the browser's own ⌘P / Ctrl+P.
- **Editor:** the palette (Alt+/) lists Move block up, Move block down and
  Duplicate block under Format, and Word count and Print… under View.
- **Phones:** the Aa sheet gains a Block section (it stays open, so a
  block can move again) and a Document section (Word count as a bottom
  sheet, Print).
- **Editor:** the first time pasted plain text turns into formatting, the
  status pill says "Pasted as formatted text. ⌘⇧V pastes plain text."
  (⌥⇧⌘V in Safari) once, remembered in this browser (`tinydocy-ui`, kept by Forget my
  choices).

### Desktop P2.6c: inline images move into the asset store

Inline (`data:`) images in desktop library documents are converted to
stored images when the document opens (image store spec §5.5). Desktop
only: the web sandbox keeps inline images.

#### Added

- **Migration:** once the editor is bound, on idle, the window that holds
  the document decodes each raster data-URL image, strips and re-encodes
  it, stores it durably, then swaps every matching `src` for its
  `asset:` ref in one forward edit outside undo (stored as `migration`).
  The stored images stay counted until the next stored-state recount
  (compaction or open) names them; the live document is never recounted.
  A `src` changed
  meanwhile is left alone; SVG and unreadable images stay inline. It runs
  again 2 s after an edit that brings in a data-URL image, never while
  the document is read-only. A second run changes nothing; a crash leaves
  each image either inline or converted, and the next open finishes.
- **Tests:** the migration unit tests (10 images in one update, about
  2.6 MB down to under 10 KB, idempotent, gated), T17 (SIGKILL at each
  step, every stored ref keeps a live row, then resume) and an `electron`
  case.

#### Changed

- **Storage:** a `migration` append no longer moves the document's
  Modified date, and may pass the 32 MiB cap by up to 256 KiB, since
  swapping data URLs for refs shrinks the document at its next compaction.
  This covers every `migration` append: the schema migrations the open
  hook runs (`DocMigration`) now also keep the Modified date and get the
  same headroom; they are the app's edits, not the writer's.
- **Editor chunk:** +36 B gz for starting the host's watch, recorded as a
  D23 ledger line (`EDITOR_CHUNK_LEDGER_BYTES` 2,360 → 2,396 B).

### Desktop P2.6b: images in the library's asset store

Images in desktop documents are stored once, as files beside the library,
and the document keeps only an `asset:sha256-…` reference (image store
spec §3.2, §3.4). Desktop only: the web sandbox keeps inline images.

#### Added

- **Storage:** the worker keeps image bytes as immutable, content-addressed
  files under `<library>/assets/<ab>/<hex>` (mode 0600), indexed by format
  2's `blobs` and `doc_blobs` rows. Every write goes temp file → fsync →
  rename → folder fsync, and only then the rows, so a document never
  references bytes that aren't on disk. Interrupted writes are swept when
  the library opens, orphan files after a day, and unreferenced images 30
  days after their last reference was dropped, in a once-a-day idle job,
  and never while any stored snapshot or update still names the image
  (an undo after a recount, a crash). Duplicating a document keeps every
  live image of the source, a just-inserted one included. An unclean exit
  also samples asset rows for missing files.
- **IPC:** `asset.put`, `asset.has` and `asset.recount`. The guards cap an
  image at 2 MiB and allow only PNG, JPEG, WebP and GIF; main checks the
  window holds the document; the worker sniffs the magic bytes and
  recomputes the SHA-256, refusing a mismatch with the renderer's.
- **Protocol:** `app://tinydocy/_asset/<hex>` serves a stored image from
  disk with its sniffed type, `nosniff` and immutable caching. Only 64
  lowercase hex characters match; links and anything else are 404.
- **Editor:** pasted, dropped and picked images in desktop documents are
  stripped of metadata, stored, then inserted (up to 10 at a time, 20 MB
  each before preparing). They render from the app origin, with no `blob:`
  URL. References are recounted from each stored state (when the document
  opens and at each compaction, never from unsaved edits), and an image
  this window stored stays counted until a stored state includes it, so a
  crash between storing and saving never leads GC to an image a document
  uses. A failed save
  says why ("Couldn't save this image (the disk is full). It wasn't
  added.").
- **Tests:** the `BlobStore` contract (with the GC property test) on the
  engine, T16 (SIGKILL at each write step) and T18 (a simulated year of
  image churn) as unit tests, the route fuzz, the channel guards, and an
  `electron` spec (paste, render, reload, traversal 404s, no off-origin
  request).

#### Changed

- **Editor chunk:** +104 B gz for the editor's `images` option, recorded
  as a D23 ledger line (`EDITOR_CHUNK_LEDGER_BYTES` 2,256 → 2,360 B).

### Desktop: the library wiring's four gaps

Follow-ups to the library in the packaged app. Editor chunk group: +1 B
in clean A/B builds (`check-editor-chunk-size.ts`, +16,662 B → +16,663 B;
the status pill's placements become one map and gain `shell`, whose
layout is desktop CSS), recorded as a ledger line with
`EDITOR_CHUNK_LEDGER_BYTES` raised to 2,257 B.

#### Fixed

- **Desktop:** renaming a document another window holds no longer fails
  (and no longer brings that window forward). Main forwards the rename to
  the holder (`doc.rename` → `doc.renameRequested` → `doc.renamed`), which
  edits the title heading through its own session (G4). A holder that
  closes or reloads fails the rename, and the sidebar reverts it; one that
  hasn't answered in 5 s may still be applying it, so the new title stays
  and the pill says "Rename may take a moment." (`index.changed` corrects
  the sidebar either way). `doc.rename` is charged to the window's library
  budget; the wait for the holder runs outside its queue.
- **Desktop:** after a reload or a renderer crash, a window reopens the
  document it showed, not the one it was first opened for. The shell
  reports each switch (`app.showDocument`, only for a document the window
  holds, and `null` when it moves to a list), and main claims that
  document again for the new page.
- **Desktop:** at 390 px the status pill over a list wrapped to four lines
  and covered the sidebar's search field. It now sits at the bottom of the
  main area on one line, above the Trash row while the sidebar is an
  overlay.

#### Not changed

- **Desktop:** no Playground row yet. The desktop Playground is OB1's
  fixed teaching document (onboarding design §1.3), not the sandbox's
  generator, whose remote images would break the offline rule; the UX
  spec now says so.

**Deploy:** none.

### Links between documents LK4a: the derive queue runs in the packaged app

The desktop app now derives Linked from, headings, title and snippet for
documents no editor has open (offline data-model revision §4.3, D-O2):
the library window's Web Worker drains `docs_stale` through main.
Editor chunk group unchanged; the worker is its own chunk in the desktop
export.

#### Added

- **Desktop:** `derive.next` and `derive.put` IPC channels. Main's guards
  cap the rows (§4.3 step 2: `target_key` 32 lowercase hex, `level` 1–6,
  text ≤ 160, context ≤ 240, ≤ 5,000 link and heading rows, a skip list of
  at most 500 ids); the storage worker still strips controls and hashes
  the rows itself.
- **Desktop (SEC-003):** main forwards `derive.put` only for a document it
  handed that window in `derive.next` (once per hand-out) or one the
  window holds open, checked on the id before the rows' shape; anything
  else is `forbidden` and logged (`derive_refused`). `derive.next` skips
  every document main's registry has claimed, and grants nothing to a
  page that reset while its load ran.
- **Desktop:** one window runs the queue at a time. It hands it on with
  `derive.release` when its worker fails or halts or the library refuses
  writes, and loses it after 15 s without a call when another window
  asks. `derive.*` runs one call at a time per window on its own share of
  the storage worker (2,000 calls and 3 s per 10 s); the renderer waits
  out `rate_limited` and retries, and a hand-out is spent only when its
  write runs. A stopped queue stops retrying, and a quit or window-close
  flush stops the queue first, so no load sits ahead of the flush's saves.
- **Desktop:** `app.focusChanged` tells every window whether any app
  window has focus, and `app.hello` answers it too, so the queue takes one
  document per 250 ms while the app is focused, whichever window runs it.
- **Desktop renderer:** `DesktopRoot` starts the derive worker once per
  window, wakes it on `index.changed` and on focus, and stops it with the
  page. Refusals arrive with their storage code (`DeriveCallError`), so a
  refused document is skipped and a read-only library stops the queue.
- **Tests:** unit tests for the guards, the SEC-003 checks, the queue
  lease, app focus and the fan-out; an `electron` spec that seeds a
  library headlessly and sees titles, headings and Linked from appear with
  no document opened, and refusal codes over the real IPC path; an opt-in
  T22 typing measurement (`T22_TYPING=1`).

#### Changed

- **Desktop:** main sends `index.changed` at once after a quiet second
  and at most once per second during a burst, merged. Each derived
  document used to reload every window's sidebar: T22 measured typing p95
  at 5.9× idle while the queue drained, against about 1.1× without the
  reloads. A merged event carries `fromRev`, and the sidebar skips it
  only when it already reflects every rev from `fromRev` to `rev` (its
  last load or its own writes, `rev-ledger.ts`): a single highest-rev
  watermark skipped another window's change merged with its own.

**Deploy:** none.

### Page controls P2.9c-2, the rest: styles, fonts and letter spacing

The page gets its other three styles, a font choice with bundled fonts and
letter spacing (preferences design §2.1 rows 9 and 11, §4.3, §4.4, §5.13),
on the web and the desktop. Browsers in the previous look and on Default see
no change (the classic pixel guard is green). The editor chunk group is
unchanged (394,559 B gz over #216, clean builds), and so is first load: the
font faces are declared in the page-text stylesheet, which loads with the
editor.

#### Added

- **Page:** Style offers Default, Comfortable reading (Serif, 18 px, Narrow,
  Relaxed), Compact (Sans, 14 px, Wide, Compact) and High legibility
  (Legible, 20 px, Narrow, Relaxed, Wider letters).
- **Page:** Adjust font and spacing (a disclosure in the Page popover and
  sheet, open in Settings › Page) holds Font (Default (Arial), Sans
  (Inter), Serif (Source Serif), Mono (JetBrains Mono), Legible (Atkinson
  Hyperlegible)), Spacing and Letter spacing (Normal, Wide, Wider: WCAG
  1.4.12's 0.12 em letters and 0.16 em words).
- **Fonts:** Source Serif 4, JetBrains Mono and Atkinson Hyperlegible Next
  are self-hosted from `@fontsource-variable/*` (OFL 1.1), roman and italic.
  A browser downloads a face only when document text uses it; the files
  are hashed into `/_next/static/media`, cached offline by the service
  worker and shipped in the desktop export. Each has a metric-matched
  fallback face (`size-adjust`, ascent, descent and line-gap overrides, by
  `next/font`'s formula), so the swap barely moves the text: a layout
  shift of under 0.0001 where it was about 0.025 for Serif and Legible.
- **Licences:** the fonts' OFL notices ship in the desktop app's
  `licenses/fonts/` (checked in every installed app by `check-licenses.ts`)
  and on a new `/licenses` page, linked from `/about` and Settings ›
  About.
- **Page:** right-to-left and Arabic-script text keeps its normal letter
  spacing (spacing breaks Arabic joining).
- **Desktop:** View › Font ▸ (radio items, checked as the window's font),
  and Page settings… in the Page popover, which opens Settings › Page.

#### Changed

- **Prefs:** each knob whose value in effect differs from Default's is an
  attribute (`data-page-font` and `data-letters` are new), so a style needs
  no CSS of its own. The boot script grows from about 2,550 to 2,851
  characters (cap raised to 3,000).

### Desktop P2.9b: the Settings window, backups and Restore This Version

The packaged app gets its Settings window (UX §7; preferences design §4.1,
§4.6, §4.7) and restores a document to a daily snapshot with Undo (UX
§5.5). Desktop only: Settings is a page of the desktop export, styled in
plain CSS outside Tailwind's sources. The editor chunk group grows 4 B
(394,555 → 394,559 B gz over #203, clean
builds) with no editor code: its loader list names the Page popover chunk,
whose hash changed when the panel took Settings' scope line. That is a D23
ledger line (`EDITOR_CHUNK_LEDGER_BYTES` 2,262 → 2,266 B).

#### Added

- **Desktop:** Settings… (⌘, and the app menu on macOS, File on Windows
  and Linux) opens one Settings window, 680 px wide, on the last pane used
  or the one its opener names. A vertical tablist (↑ ↓ Home End) holds
  General, Page, Writing, Storage and About; Esc or ⌘W closes it. Every
  change applies at once in every window, and General, Page and Writing
  end with Reset to defaults, with Undo on the pill.
- **Desktop:** General: Appearance (System, Light, Dark) and Interface zoom
  (75–200 %), which main keeps in the library (`meta('prefs')`) and applies
  to every window (`nativeTheme.themeSource`, the zoom factor). ⋯ › Switch
  theme now sets the app's Appearance too.
- **Desktop:** Page: the Page popover's Style, Text size, Width and Spacing,
  for all documents on this computer. Writing: spelling, smart quotes,
  the simplified toolbar, Remember my place, and Forget my formatting
  choices… with Undo.
- **Desktop:** Storage: the library folder with Show in Finder, the daily
  snapshots ("7 kept · last taken today."), Back up now (takes today's
  snapshot at once, in the copy thread, keeping the day's first one as
  `library-<date>.prev.sqlite`, so the morning's restore point survives;
  Daily Snapshots… lists the latest, Show snapshots reveals both) and
  Show snapshots. About: the
  versions, Copy Version Info, and links to the licence, source code,
  release notes and privacy policy.
- **Desktop:** Daily Snapshots… has Restore This Version: the day's content
  becomes the document's again as one edit the editor's undo tracks, and
  the pill says "Restored “Q4 plan” to how it was yesterday." with Undo
  (offered only while the restore is still the last step; restoring the
  content the document already has says so and offers none). It writes only
  into the editor bound to that document, never one a later open put on
  screen; a document open in another window says to restore it there; and
  content that doesn't fit the schema is refused, never an empty document.
- **Desktop:** IPC `prefs.get`, `prefs.set`, `settings.open`,
  `backup.status`, `backup.now`, `backup.showSnapshots` and `app.about`
  (calls), `prefs.changed` and `settings.pane` (events), and storage ops
  `readPrefs`, `writePrefs` and `backupNow`. The Settings window may call
  only these, `app.hello`, `shell.openLink` and `shell.reveal`; backups and
  About are its alone, a document window may set only the appearance (its
  ⋯ theme), and each Settings channel is rate-limited per window. With
  Settings focused, the menu acts on no document.
- **Desktop:** the interface zoom keeps the native chrome in step: the
  traffic lights stay centred in the zoomed title bar row, Windows'
  caption area is as tall, the Settings window widens with it, and the ≡
  menu pops where its button is.

#### Changed

- **Desktop:** a zoom key or gesture now resets to the interface zoom, not
  to 100 %.

### Desktop P2.9a: window chrome and the native menu

The packaged app gets each OS's window chrome and a full native menu (UX
design §2.1, §2.3–§2.5; preferences design §4.5). Desktop only: the web
build is unchanged (editor chunk group +0 B: 394,550 B gz with and
without it, over `integrate/wave-1-batch` at bcaf3d6).

#### Added

- **Desktop:** a 40 px title bar row in the sidebar's tone. On macOS the
  traffic lights sit in it (`hiddenInset`, none in full screen); on
  Windows the caption buttons are Windows' own (`titleBarOverlay`,
  recoloured with the theme) and a ≡ button, Alt and F10 open the menu;
  Linux keeps its native frame and menu bar. The row shows the window's
  title and a sidebar toggle; the window title is the document's ("Q4
  plan", or "Q4 plan – TinyDocy" on Windows and Linux).
- **Desktop:** the application menu: File (New Document, New Window, Quick
  Open…, Import…, Close Window), Edit (Undo and Redo run the editor's Yjs
  undo, never the native one; the clipboard roles; Spelling), View
  (Show/Hide Sidebar ⌃⌘S, Show/Hide Outline, Simplified Toolbar, Page
  Width ▸, Text Size ▸ ⌘+ / ⌘− / ⌘0, Reading Mode ⌥⌘R, Enter Full Screen),
  Window and Help, with each platform's keys (AltGr combinations are
  menu-only off macOS). Check marks follow the focused window.
- **Desktop:** File › Import… (⌥⌘O on macOS) runs the library's import
  (P2.8b) into the folder on screen, else the library's top level.
- **Desktop:** ⌘ / Ctrl + wheel and trackpad pinch step the document's Text
  size, once per 150 ms, and say "Text size 18 px" on the pill.
- **Desktop:** a native context menu in the document: spelling suggestions
  and Add to Dictionary, Cut / Copy / Paste / Paste and Match Style /
  Select All, Open Link and Copy Link for `https` links, and Look Up on
  macOS. Embedded frames get none.
- **Desktop:** IPC `app.menuState` and `app.popupMenu` (calls), and
  `app.menuIntent` and `app.windowState` (events), each with its guard.

### Desktop: import, daily snapshots and Show in Finder (P2.8b)

The packaged app can bring files into the library, look at a document's
daily snapshots, export a document and reveal the file it wrote. Paths
never reach the page: main keeps them, and every operation goes through a
new guarded channel.

- **Desktop:** Import… (the Library header, a folder's menu and the empty
  Library or folder) takes `.md`, `.markdown`, `.txt` and `.tinydoc` files.
  Each file becomes a new document: Markdown keeps its front matter title,
  tags and dates; links that aren't `http`, `https` or `mailto` keep their
  text; images with another address are left out. One file opens in the
  window with "Imported “notes.md”. The original file isn't changed." Files
  that can't be imported are listed in a sheet with the reason (UX §5.4).
- **Desktop:** a file opened with the app (Open With, `argv`) is imported
  the same way. The `.md`, `.html` and `.tinydoc` paths the P2.5 filter
  already accepted no longer stop at "nothing reads it yet"; `.html` is
  reported as not supported until HTML import (Gate 5).
- **Desktop:** opening a `.tinydoc` of a document the library already has
  (same lineage) asks "This is a backup of “Q4 plan” from 12 Nov." with
  Open Current or Open as Separate Copy. Restore This Version joins it
  with P2.9b.
- **Desktop:** a document's menu has Export as Markdown… and Export as
  TinyDocy Document…. The file is written to a temp file and renamed; the
  pill's Show in Finder (File Explorer, Files) reveals it. `.tinydoc`
  files use `TINYDOC2` (`lib/tinydoc/format.ts`, seam S8): main adds the
  header with the stored lineage and schema, and the content is encoded
  from a fresh document, so deleted text never leaves (SEC-001).
- **Desktop:** Daily Snapshots… shows the days the library was copied
  (P2.6's daily copies, opened read-only) and a static, read-only preview
  of the document on each; days with no change or before the document
  existed are disabled. No remote image or embed loads in the preview.
- **Desktop:** IPC: `dialog.import`, `import.offered`, `import.read`,
  `import.commit`, `restore.listDays`, `restore.readDay`, `dialog.export`
  and `shell.reveal`, plus the `import.requested` nudge. Import jobs belong
  to one window, expire after 10 minutes and commit each file once; a file
  is re-checked when read (regular file, same real path, under its cap).
  The storage worker runs the import guard before `importDoc` writes the
  document, its tags and its `import_sources` row in one transaction.
- **Desktop:** files convert in a dedicated import worker
  (`lib/import/convert-worker.ts`), never on the window's thread, and a
  file still converting after 20 s is stopped and reported ("This file
  took too long to convert."). Tiptap's Markdown tokenizers are quadratic
  on some inputs (`"*a "` repeated: 30 KB took 4 s, 900 KB never ended),
  so Markdown files are capped at 1 MiB; plain text stays at 5 MiB.
- **Desktop:** main reads an import from one open (`O_NOFOLLOW`,
  `O_NONBLOCK`): the handle must be the regular file picked (same device
  and inode), and at most the cap plus one byte is read. A commit claims
  its file before it waits, so two at once can't both import it.
- **Desktop:** the backup question says "from 12 Nov" only for the
  `.tinydoc` header's own save time (`savedAt`, now written on export) when
  it is plausible (2025 on, at most a day ahead); otherwise "(file dated
  12 Nov)". Dates outside this year show the year. A commit whose question
  fails gives its file back for another try.
- **Editor:** imported headings get outline ids, as typed ones do, and the
  outline skips a heading without one instead of crashing (+6 B gz, a new
  editor-chunk ledger line).
- **Tests:** unit tests for the `TINYDOC2` codec, the converter (hostile
  links, history stripped from a `.tinydoc`, newer schemas refused), the
  import worker (a pathological file killed at the timeout, 1 MiB of prose
  under 5 s), the outline's id guard, the engine's `importDoc`, and main's
  jobs, guards, swapped and growing files, concurrent commits, backup
  question, export and reveal. A new `electron` spec covers import, a
  pathological file with the window staying responsive, Open With, export
  with Show in Finder, the backup question and daily snapshots.

### Right-to-left document blocks (P2.13)

Persian, Arabic and Hebrew text now reads right to left block by block,
in any document (details E5, languages design §4.7).

- **Editor:** every paragraph and heading follows its own first letter
  (`dir="auto"`), so a Persian paragraph in an English document reads and
  aligns right to left. An empty line after right-to-left text starts on
  the right, so the caret no longer jumps sides after Enter.
- **Editor:** Align ▾ gains Text direction (Automatic, Left to right,
  Right to left), also in the palette, for a paragraph that starts with
  an English word ("Next.js در …"). An override is stored on the block,
  and in a list, quote or table cell on its container too, so list markers
  and the quote bar move to the right. Align shows "Align right" for a
  right-to-left block with no alignment of its own.
- **Editor:** pasted HTML keeps a direction only where it overrides the
  text (Google Docs marks every paragraph `ltr`). Code stays left to
  right inside right-to-left text, and lists, quotes, table headers and
  collaborators' caret flags use logical CSS. Outline titles are isolated
  (`<bdi>`), so a Persian heading reads right to left in the outline too.
- **Schema:** `dir` (default `null`, never stored until set) on
  paragraphs, headings, quotes, the three lists and their items, and
  table cells and headers; the snapshot and the headless schema follow.
  No client schema bump: an older open tab drops a stored direction from
  the block it edits and the containers around it (its list item, the
  list and any enclosing quote), keeping the text and never freezing, and
  Hocus's ingress checks names, not attributes. Markdown export drops
  `dir`.
- **Editor chunk:** +1,187 B gz against P2.13's 350 B ledger line (the
  direction actions' three icons sit in the eager registry);
  `EDITOR_CHUNK_LEDGER_BYTES` rises by the 837 B over, to 3,127 B.
- **Tests:** `rtl-blocks.spec.ts` on `chromium` and `firefox` (P2.13's
  exit, test strategy Q7), with the Persian letter-spacing check (both
  engines keep joined letters together, so no CSS rule is needed); unit
  tests for `textDir`, parse and render, the Yjs storage of `null`, the
  actions, Align and the empty-block rule.

**Deploy:** none.

### Tests: the `firefox` Playwright project, nightly

Test strategy Q7 defines the one `firefox` project: the chromium suite on
Gecko, run nightly in 4 shards (the `firefox` job in `nightly.yml`).

- **Editor:** in Firefox, a click in the selection bubble just outside its
  rounded corners took focus out of the editor, so the bubble closed and
  typing went nowhere. The bubble's root now keeps the editor's focus, as
  its panel already did.
- **Editor:** on macOS in Firefox and Safari, a click on a toolbar button
  while the outline overlay was open could leave it open: those browsers
  don't focus a clicked button, and an action that rebuilds the outline
  removed the focused item without a blur. The overlay now also closes
  when focus lands outside it from nowhere. Editor chunk +34 B gz, on a
  ledger line of its own (`EDITOR_CHUNK_LEDGER_BYTES` 2,256 → 2,290 B).
- **Tests:** `firefox` runs every chromium spec except the phone bar's
  `mobile-bar*` (Playwright's Firefox can't emulate a phone; phones run on
  Chromium and WebKit). Specs that need Chromium's DevTools protocol, forced
  colours, clipboard permissions or Chromium's computed-style snapshot skip
  there, each with its reason, and so do four whose role queries crash
  Playwright's Gecko build (`GECKO_ROLE_CRASH`). Gecko's autoscroll is off
  in the project: a middle-click over text started it, and it swallowed the
  next click.
- **Tests:** synthetic paste and copy events go through one helper
  (`tests/e2e/helpers/clipboard-event.ts`). Gecko's `ClipboardEvent`
  constructor drops `clipboardData`, so those pastes were empty there.
- **CI:** the nightly `firefox` job is new, on the 03:41 run only, and
  informational until it has a green week: `continue-on-error`, and the
  nightly streak ignores it (`INFORMATIONAL_JOBS`). Pull requests are
  unchanged.
  The web library's `browsers` job (WebKit and Firefox on every pull
  request) waits for W2's library specs.

### Heading extensions: portable folders, app names as options

The heading stack (fold, filter, drag, scale) and its `extensions/shared`
helpers now import only each other, by relative path, plus `@tiptap/*` and
`@floating-ui/dom`, so the folders can be copied into another Tiptap app
(audit brainstorm 11). Nothing changes for readers: stored folds, `?filter=`
links and their caps (#70) work as before. The editor chunk group shrinks
11 B (394,540 → 394,529 B gz against `main` at `44d48d8`).

#### Changed

- **Fold:** the `localStorage` key prefix is the `storageKeyPrefix` option
  (default `heading-folds-`). TinyDocy sets `tinydocy-folds-`, so every
  stored fold keeps loading; a unit test pins it.
- **Filter:** the link parameter names are a `FilterUrlParams` argument of
  the URL helpers (`decodeFilterParams`, `readFilterUrl`,
  `updateFilterUrl`; default `FILTER_URL_PARAMS`, `filter` and `mode`). The
  extension itself never reads the URL.
- **Drag:** headings no longer carry the `has-drag-handle` class. No style
  or script read it, and its decoration set was mapped on every edit; the
  plugin now keeps no state. `headingDragPluginKey` is exported like the
  other extensions' keys.
- **Tests:** `heading-extensions-boundary.test.ts` fails on any import
  that leaves the heading folders or `extensions/shared` (an `@/` alias, an
  app module or an undeclared package).

### CI: nightly starts again, the docs.plus update gets its desktop check

- **Fixed:** Nightly failed with `startup_failure` on every run since
  2026-11-22. `desktop-shell.yml`'s `changes` job asks for
  `pull-requests: read`, and a called workflow cannot get more than its
  caller grants; nightly's `desktop-shell` job now grants it (read-only).
- **Fixed:** the docs.plus extensions update (#191) waited forever on the
  required "Desktop shell (gate)" check: pull requests made with
  `GITHUB_TOKEN` start no workflows. Its `pr` job now dispatches
  `desktop-shell.yml` on the update branch next to `ci.yml`, and only when
  it pushed the branch (not when it leaves someone else's open PR alone).
- **Changed:** nightly also runs the "/" menu chunk budget (`SLASH_BUDGET=1`,
  7 KB gz) on the same production build as the palette budget.
- **Tests:** `workflow-permissions.test.ts` fails when a caller job grants
  fewer permissions than any job of the workflow it calls (actionlint does
  not catch this). `desktop-shell-workflow.test.ts` checks the docs.plus
  update dispatches the shell. `toc-drag.spec.ts` fails with a message
  instead of skipping when it cannot measure the outline rows.
- **Repo:** `.gitignore` ignores `.claude/worktrees/` and
  `.claude/agent-memory/`.

**Deploy:** none.

### Docs: plans and specs brought in line with `main` after batches #139–#190

Documentation only; no app or server change.

#### Changed

- **Docs:** the Phase 2 status page gives every row's state on `main` at
  `44d48d8` and the last deploy. It adds a dated "Still open" list. It
  notes that bubble P5 now waits on P4.10, and that the desktop library is
  not wired into the packaged app yet. The P2.6e entry below says it is.
- **Specs:** the offline data model revision is marked approved and
  partly built. Its §8 records that Linux keeps spellcheck off (#100)
  instead of bundling dictionaries. The desktop plan and architecture name
  the batched daily copy in place of `VACUUM INTO`. The P2.12 rows
  agree: the word count engine is built, and its surfaces are not.
- **Specs:** in the bubble and quick insert spec and plan, Page width is
  superseded (P2.9c-2 owns it). The "/" chunk's latest measured size is
  7,099 B gz. The "/" menu plan's "no memory" and "no placeholder"
  decisions are superseded by #183.
- **Docs:** `tests/TESTING.md` gains a `selection-bubble.spec.ts` row and
  an up-to-date `slash-menu.spec.ts` row. Its notes describe
  `BubbleController`, which registers no plugin. The README describes the
  selection bubble, the "/" menu's Suggested section and `+`, the phone
  Insert sheet, Markdown paste and printing.
- **Docs:** the demo abuse guardrails plan is marked completed, with each
  acceptance box tied to its code. The dynamic heading scale brainstorm is
  marked implemented.
- **Docs:** `AGENTS.md` records that the merge queue is on, the three
  required checks (`Desktop shell (gate)` included), `blob-store.ts` among
  the port files, and shard timings smoothed with the previous timings.

### Links between documents LK4a: the headless derive and the derive queue

Linked from, headings, title and snippet for documents no editor has open
(offline data-model revision §4.3, D-O2). Nothing in the web app or the
desktop shell starts the queue yet: main's `nextDerive` and `putDerived`
forwarding (with SEC-003's batch check) and the library window's worker
start come next. Editor chunk group unchanged.

#### Added

- **Headless:** `lib/headless/derive.ts` derives a stored document (a
  snapshot plus newer rows) into `derive.put`'s rows: links and headings
  from LK1's walk, title and snippet from P2.8a's headless schema. A
  document that doesn't fit the schema throws instead of storing rows from
  content this build can't read. `document-text.ts` holds the title and
  snippet rules, shared with Markdown export. The snippet stops reading
  once it has 300 characters. A 2.2 MB document derives in about 5 ms on
  an Apple silicon Mac.
- **Links:** the derive queue (`lib/links/derive-queue.ts`) takes one
  stale document per call. While the app is focused it derives at most
  one document per 250 ms. When the app is not focused it derives one per
  task turn, yielding through a `MessageChannel` because nested timeouts
  are clamped to 4 ms. A document that fails to derive, or whose rows are
  refused as `invalid_argument`, is skipped for the session and reported.
  After 500 failures the queue halts. A library-wide refusal (read-only,
  too new, corrupt) stops the queue. Any other failure, including a call
  with no reply after 30 s, is reported and the queue waits for `wake()`.
  A `stale` answer is derived again from the newer state. When nothing is
  stale, the queue waits for `wake()`.
- **Links:** the queue's Web Worker (`derive-worker.ts`), its messages
  (`derive-worker-protocol.ts`, any `postMessage` endpoint; job buffers
  move to the worker instead of being copied) and `startDeriveWorker` for
  the library window. Storage error codes cross the worker boundary, and
  the host reports worker and message errors.
- **Desktop:** the storage worker's `nextDerive` op hands out a stale
  document no window holds, with its `head_seq` and content read
  together, and claims nothing. A read-only library hands out no jobs.
  `nextStale` now pages past skipped ids in
  `docs_stale` order, so any number of open or failed documents can't hide
  the rest of the queue.
- **Desktop:** `meta.derive_version`. At open, a library whose stored
  version differs from `DERIVE_VERSION` resets derivation (Rebuild
  index's chunks) and only then records the new version, so a crash part
  way through resets again.

#### Changed

- **Links:** LK1 caps link and heading text at 160 characters (was 200),
  `derive.put`'s stored shape, which refused a whole document for one
  longer row. A `data-toc-id` over 160 characters, or holding a control or
  bidi character (which `derive.put` strips), counts as no id, and a
  document keeps at most 5,000 heading rows. `DERIVE_VERSION` stays 1:
  nothing has been stored with it yet.
- **Tests:** P2.6f's repair tests run on real editor content with the real
  deriver instead of the stub.
- **Tests:** T22 drains 1,000 never-opened documents shaped like
  `library-10k-linked` through the protocol and the queue: 0.66 ms each
  unthrottled on an Apple silicon Mac, with a median of 0.43 ms to derive
  and write one document. It checks every row against a fresh derive (I7),
  check mode, and backlinks. Further tests cover a `derive_version` change
  (the same rows after the reset), open documents (skipped until closed),
  a racing append (`stale`, then the newer title) and a document that
  doesn't fit the schema (skipped, never looped). The typing ratio needs
  the queue running in Electron.

**Deploy:** none.

### Sharing: the HKDF label registry (seam S1c)

- **Sharing:** `lib/crypto/labels.ts` lists every key-derivation label
  (`tinydocy/view/v1`, `tinydocy/auth/edit/v1`, `tinydocy/auth/view/v1`)
  and the shared parameters (HKDF-SHA-256, empty salt, 32 bytes), the
  retired `tinydocy-view` and the prefixes reserved for device sync and
  private links (post-v1 roadmap S1c). Pure data; nothing in the app
  derives keys yet.
- **Tests:** frozen test vectors that Node `hkdfSync` and WebCrypto
  `deriveBits` both match (plus RFC 5869 A.3); labels are unique,
  versioned and never reused; a seam audit fails if a label appears
  anywhere outside the registry. The share test helper now reads its
  labels from the registry.

### Desktop: share deep links keep their server (seam S5b)

- **Sharing:** `lib/sharing/deep-link.ts` reads and writes
  `tinydocy://open?server=<host>&id=<share_id>#e=…`, the link the `/s/`
  page will hand to the app (post-v1 roadmap S5b). The server is part of
  the result: a link naming any host but the build's default
  (`tiny.docs.plus`) becomes `other_server` ("TinyDocy can't open links
  from other servers yet") and is never joined against the default
  server. The fragment goes through the S1b parser.
- **Desktop:** the `argv` and `open-url` filter accepts these links as an
  `openShare` intent instead of refusing them. Joining is P4.5, so for now
  the app only comes forward, as for any other link it can't open yet.
- **Tests:** unit cases and seeded property runs (format and parse round
  trip; only the default host ever joins), and launch-args cases.

### Sharing: one tolerant link-fragment parser (seam S1b)

- **Sharing:** `lib/sharing/link.ts` reads and writes the share link
  fragment (`#e=…` edit, `#v=…` view) for the `/s/` page, desktop joins and
  the web library (post-v1 roadmap S1b). It splits `key=value&…` before
  decoding each pair on its own, so an unknown pair never affects another;
  checks each secret is canonical base64url of the right size; and sorts every
  other link into "newer" ("Update TinyDocy to open this link", never "not
  found": only unknown keys, or a reserved `k`, `s` or `x`), "incomplete"
  (truncated or mangled) or "missing". Pure and browser-safe; nothing uses
  it yet.
- **Tests:** unit cases plus seeded property and fuzz runs (round trip,
  agreement with the server's base64url decoder, unknown keys with
  percent-laden values in any order, truncation and one-character
  mutations never opening a link).

### Desktop quit: a regression test for #106 with a 500-heading document

Spike S5 saw Electron never exit after typing into a 500-heading document
(macOS, Linux) and on every Windows launch. The quit coordinator and the
ignored unload veto already fix it; this pins it on all three OSes.

- **Tests:** a new `electron` spec (`tests/electron/quit-large-doc.spec.ts`)
  pastes a 500-heading document, arms a vetoing `beforeunload`, types under
  a 4× CDP CPU throttle and calls Playwright's `close()`: the app must exit
  0 within the 6 s quit budget with a clean storage close. Without the fix
  it hangs. Its timings join the job summary.
- **Tests:** the `electron` specs read the Hocus port from `E2E_HOCUS_PORT`
  (default 1234), so a renderer exported for another port can be tested
  beside other local servers.

### Desktop: Linux spellcheck, offline with a bundled dictionary

Linux spellcheck was off because Chromium downloads its Hunspell dictionary
from Google at startup (#100). It is now on, with no network.

- **Desktop:** the Linux app ships Chromium's en-US Hunspell dictionary
  (`en-US-10-2.bdic`, byte-identical to the one Electron 45.3.2 downloads).
  Before `ready`, main copies it into `<userData>/Dictionaries/`, where
  Chromium looks first, and turns spellcheck on for en-US. The download URL
  stays on a closed loopback port, so a missing or renamed dictionary fails
  on the machine; if nothing could be copied, spellcheck stays off. A
  `file://` download URL isn't possible: Electron's downloader refuses
  `file:` (`ERR_UNKNOWN_URL_SCHEME`). macOS and Windows keep the OS
  spellchecker.
- **Desktop:** source, commit, SHA-256 and licences (SCOWL's notice,
  Chromium's licence file and `README.chromium`; upstream has no `NOTICE`)
  live in `desktop/resources/dictionaries/`. The build refuses a dictionary
  that doesn't match its pinned size and SHA-256. The notices ship outside
  `app.asar`, in `resources/licenses/hunspell-dictionaries/`, and CI checks
  every installed app for them (`check-licenses.ts`). Main re-copies a
  dictionary whose SHA-256 differs and deletes that language's older
  versions. Installers grow by about 580 KB (uncompressed) on every OS.
- **Tests:** on Linux the `electron` specs require the bundled dictionary
  to load (`spellcheck_dictionary_ready`) and no download attempt on any
  OS. The offline net-log spec proves it while spellcheck is on. Unit tests
  cover the copy (once, atomic, a truncated copy replaced) and the build
  check.

### Page controls P2.9c-2: the Page popover and ⋯ › Page width

The page engine (P2.9c-1) gets its on-screen controls on the web
(preferences design §4.3–§4.7). Each change applies at once and is kept in
this browser. Browsers that used TinyDocy before keep today's look until
they change something; the first change says "Pages now use the new
look." on the status pill, with Undo. Against `main` at `44d48d8` (clean
builds, gzipped), the editor chunk group grows 11 B (394,540 →
394,551 B). That is a D23 ledger line (`EDITOR_CHUNK_LEDGER_BYTES` 2,231
→ 2,242 B): ⋯'s chunk now has two lazy loads, so its loaders move to a
file of their own, and the editor's loader list names one more chunk. No
editor code changes. The ⋯ menu group grows from 15,794 to 16,698 B, and
the phone bar's chunk from 22,230 to 22,648 B (it carries the page copy).
The Page popover is a new lazy chunk: 5,615 B of JS and 1,420 B of CSS
from ⋯, or 10,856 B of JS from the phone's Aa sheet, which doesn't share
⋯'s modules. First-load CSS grows
219 B (the skeleton's outline column for every size and width).

#### Added

- **Page:** ⋯ › View › Page width ▸ (Narrow, Standard, Wide, Full), the
  app-wide width in the sandbox. Nothing is checked in the previous look.
- **Page:** ⋯ › View › Page… opens the Page popover beside ⋯. It holds
  Style, Text size (A− / A+, 14–32 px), Width, Spacing, Show the outline
  (where it docks) and Reading mode. When a setting differs from the
  style, the style reads "Default · Custom" and offers Reset to Default.
  The popover is keyboard-only operable: the arrow keys move and choose in
  each group, and Esc returns focus to ⋯. It loads with its own lazy chunk
  and its own small React root, so the editor shell gets no host.
- **Phone:** the Aa sheet has a Page row, which opens the same controls as
  a sheet. There is no Width control below 640 px, where the page fills
  the width.
- **Page:** reading mode hides the toolbar, so an "Exit reading mode"
  button shows at the top of the window (at the bottom on phones). It
  takes focus when reading mode starts and gives focus back on exit.

#### Changed

- **Skeleton:** the loading page's outline column follows every text size
  and width the controls can set, so it matches the live outline's
  docking. Before, only the Default page's own size and width had a rule.
- **Prefs:** `startPrefsRuntime()` starts once per page, so a control
  used before the idle load starts the runtime itself. The store gains
  `clearPage()`, which is the Undo for leaving the previous look.

### Desktop: embeds and remote images wait for a click (OF2)

Opening a document on desktop no longer reaches the network by itself
(offline data-model revision §7.1 OF2). Before, a YouTube, Vimeo, Loom,
SoundCloud or Spotify embed loaded its player as soon as the document
opened (the desktop CSP allows those frames), and remote images were held
back only by the CSP.

- **Desktop:** embeds draw a placeholder card naming the service and URL,
  with a **Load** button; Load swaps in the player for every copy of that
  URL for the rest of the session. Offline, the button reads **Connect to
  load** (its accessible name too) and waits for the network. Enter or
  Space on a placeholder the user selected (a click or the arrow keys)
  loads it as well; an embed a paste or insert leaves selected keeps
  Enter's meaning, so the next line starts as before. Loading is a meta-only transaction: no
  document change, no undo step, no Yjs update.
- **Desktop:** remote images, video and audio draw "Image from
  example.com" (with the alt text) and load nothing. The per-document
  **Load images** consent and how such images are served stay with P2.9b;
  the CSP still refuses them.
- **Desktop:** Download is hidden for a remote src (the kit's Download
  `fetch`es it), and the asset Copy/Download path never fetches a URL off
  the device.
- **Desktop:** Tiptap's `EditorContent` clears every node view on unmount
  with the editor's DOM still in the page, which redrew each media node from
  `renderHTML` and briefly loaded every embed and image. The gate keeps its
  node views through that clear, and `NodeViewsRenderOnce` now rebuilds when
  any node view is missing (it checked for none). +14 B gz editor chunk,
  recorded as a D23 ledger line.
- **Web:** unchanged. The gate sits in a branch the web build folds away;
  the X link card and the placeholder share the new `stand-in-dom.ts`.
- **CI:** a new build step, `bun scripts/check-web-build.ts`, fails if
  desktop-only code (the gate, the X link card) reaches the web build.
- **Tests:** unit tests for the gate (including the library kit, a
  full-document replace after Load and the keyboard), the `local` project
  opens a saved document with an embed and a remote image and asserts no
  request leaves the app until Load, and loads one with Enter, and the
  Electron net-log session now pastes both.

**Deploy:** none.

### Desktop: no analytics, asserted (OF1)

The desktop app makes no request at boot (Gate 2), and Google Analytics was
the one web feature that could break that: a desktop build that inherited a
measurement ID would ask for consent and then load gtag.js
(offline data-model revision G8, §7.1 OF1).

- **Desktop:** the build has no GA measurement ID, no consent banner and no
  gtag.js, whatever `NEXT_PUBLIC_GA_MEASUREMENT_ID` or a stored consent says.
  `GA_MEASUREMENT_ID`, `<GoogleAnalytics />` and its mount in the root layout
  each check `NEXT_PUBLIC_APP_TARGET` as a literal, so the tag and prompt
  are compiled out, not just hidden.
- **Desktop:** `bun run build:desktop` fails if a GA host or the configured
  ID (from the shell or a `.env` file, through `@next/env`, a new dev
  dependency pinned to Next's version) reaches any page, chunk, RSC payload
  or stylesheet in `out/`. CI and the desktop shell workflow build the export
  with a decoy ID, and the `desktop` project boots `/` and `/about` with
  consent already granted and asserts that no request or socket leaves the
  app origin.
- **Web:** unchanged. Every chunk is byte-identical apart from one module
  reference in the root layout's client chunk (+11 B raw); the editor chunk
  group is unchanged (394,540 B gz).
- **Tests:** `tests/unit/lib/analytics.test.ts` sets the GA ID through env
  and a fresh import instead of `mock.module`, whose mock outlived the file
  and leaked the ID into later files.

### Desktop: the library in the packaged app

The packaged app opens on the SQLite library instead of one default
document. The shared files sidebar, list views, Quick Open and Move to…
(P2.7a/b) now run against the storage worker (P2.6e), through the renderer,
preload, main and worker.

- **Desktop:** each window shows the files sidebar next to one place: a
  document or a list (Recent, Pinned, Library, a folder, a tag, Trash).
  The following all write to the library: create, rename, move, pin,
  Trash, restore, tags, sort, view and filters. ⌘N creates a document by
  the fixed rule, ⌘O opens Quick Open and F6 moves between regions.
  Below 720 px the sidebar becomes an overlay.
- **Desktop:** opening a document loads it through the window's
  `DocSession` before the editor switches to it. If another window holds
  the document, that window comes forward and this window keeps what it
  shows. "Open in New Window" goes to main (`app.openWindow`), which runs
  the deep link's checks with a budget of its own. A new window reopens
  the last document it showed. A window in an empty library starts with
  one new document. Otherwise it shows Recent.
- **Desktop:** titles and snippets come from the content. The first
  heading travels with each save. A rename from the sidebar edits that
  heading through the session (G4), whether the document is open or not.
- **Desktop:** IPC contract: there is one `index.<op>` channel for each
  library storage op. Each channel has its own guard, and main forwards
  the arguments unchanged. A renderer creates only UUID rows, and it can
  never choose a template kind or a schema. New guards: `safeId`, `hex32`,
  `nullable` and `unique`. The id-less `index.create` channel is gone.
- **Desktop (security):** a request names at most 10,000 rows, each once.
  Each window's library work (`index.*`, `doc.open`, `doc.flush`) runs one
  call at a time behind a queue of 32. It spends 20,000 rows and 2 s of
  measured time per 10 s; past that, calls are refused with
  `rate_limited`. Before this, one call could hold the storage worker, and
  every window's saves behind it, for 19 s.
- **Desktop:** the library retries a `rate_limited` write with backoff
  instead of dropping it, and says so if the write still fails. A quit or
  close flush starts the document saves at once and ends any retry
  backoff.
- **Desktop:** a window is charged the worker's own time on each call (the
  worker reports it), not the time it waited behind others. A library call
  with no reply after 30 s frees its window's queue. A call the old page
  queued before a reload never runs for the new page.
- **Desktop (security):** `purgeDoc` deletes only a document in Trash. A
  live document is refused with `not_found`.
- **Desktop:** a same-origin reload releases the documents the old page
  held, in the registry and in the worker, as a renderer crash does. It
  keeps only the window's own document. Before this, the held documents
  could never be opened by another window again.
- **Desktop:** "Open in New Window" budgets are per asking window.
  `describeDoc` stops reading once the snippet is full; it no longer
  copies every block on each save.
- **Tests:** the `LibraryIndex` contract now also runs over IPC (main's
  guards and handlers, with the engine on `bun:sqlite`). The new unit tests
  cover the channel map, the refusals, the title helpers and the
  session-based rename. A fuzz test checks every accepted library request
  against a bounds check written without the guards. A new `electron`
  spec covers the sidebar, folders, Move to…, ⌘N, rename, Quick Open, the
  lists, Trash, the narrow overlay, a relaunch, Open in New Window with
  its budget, and a reload. `E2E_HOCUS_PORT` moves the electron specs' sync server
  off port 1234.

**Deploy:** none.

### Desktop storage: lock waits, and derived rows without the fsync

Two Windows soak failures on #170 and #171, fixed in the engine.

- **Desktop:** every SQLite connection waits up to 3 s for a lock
  (`busy_timeout`) instead of failing at once. On Windows a scanner or a
  process still letting go of a new file held it for a moment, and the
  next write failed with "database is locked" (T4-copy). TRUNCATE
  checkpoints still never wait, so a running daily copy can't stretch a
  quit.
- **Desktop:** derived rows (`derive.put`) commit at `synchronous=NORMAL`.
  They are a cache: a power cut loses them and their `derived_seq`
  together, and the document is derived again. Backlinks queued behind a
  derive no longer wait for F_FULLFSYNC or FlushFileBuffers (T21: 4.9 ms →
  0.9 ms median on an Apple silicon Mac). Everything else stays FULL; the
  architecture spec's D-A6 records the amendment.
- **Tests:** contention tests hold a lock from a second process (a write
  and the daily copy wait it out; a reader never slows shutdown), and the
  derive commit's `synchronous` trace is checked. T21 runs its harness 5
  times on one seeded library and gates on the median of the runs, with
  p95 over every round and the derive's SQL time reported.

**Deploy:** none.

### Selection bubble P1: Style ▾, strike, code, clear and a gap-free link field

The selection bubble gains the rest of its v2 row (spec
`2026-11-17-bubble-and-quick-insert-design.md` §7, v1 contract A21):
Style ▾ │ B I U S ‹› Tx │ A▁▾ 🔗 🖌, and named colour rows. With P2–P4, the
editor chunk group grows 26 B: 394,545 B gz against 394,519 B on `main` at
`2764fb5`. That is a D23 ledger line the owner approved on 2026-11-22
(`EDITOR_CHUNK_LEDGER_BYTES` 2,205 → 2,231 B), covering the style-lift hook,
List and Quote in the style value and the Insert sheet's nested load. The
per-item lift behind the text styles is injected from the lazy chunks.
Merging `main` `2764fb5` first measured +981 B: the lazy menus imported
lucide's Type, which made Turbopack split the editor group's small modules
into two files. The menus now draw their own copy of the icon
(`components/smart-toolbar/type-icon.ts`). The
"/" chunk is under its 7 KB budget, 7,099 B gz by its own test
(`SLASH_BUDGET=1`; 7,334 B on the P4 tip): the phone Insert sheet now gets
the "/" items at load instead of importing them. The bubble chunk is
14,860 B gz (9,797 B on `main` at `2764fb5`) and the colour chunk
6,580 B gz (3,639 B).

#### Added

- **Bubble:** Style ▾ shows the selection's block type as one word (Text,
  H1–H6, Title, List, Quote, Code, Mixed), sized once to the longest word,
  and opens Turn into away from the text. Strike, inline code and clear
  formatting join B, I and U. A comment slot is reserved at the end and
  renders nothing until the comments work registers `comment.add`.
- **Turn into:** one menu body for the bubble and the row's Text style ▾:
  Text, Heading 1–3, More headings ▸ (4–6), the three lists, Quote and Code
  block, with icons, shortcuts and a trailing ✓, and no Markdown chips.
  The row keeps Your formats below them.
- **Text styles:** Text and the headings turn the selected list items or
  quote lines into that block, lifted to the top level, in one undo step,
  wherever they run (Turn into, the palette, the "/" menu, the phone's
  Style rows, the shortcuts); unselected items and lines stay in their list
  or quote, and a range across a paragraph and a list converts every
  block. The lift loads with the bubble (on idle), the menus, the phone
  bar or the palette; before any of them, a style shortcut or a "/" pick
  in a list restyles in place, as before.
- **Turn into:** after select all it converts everything but the title
  ("The title stays a heading."); Code block and Quote lift list items and
  quote lines first; Code block over formatting says "Formatting
  removed"; a range with table cells converts around them ("Table cells
  keep their type."). Each pill has Undo. Opened toward the text, it goes
  past the selection's lines, never over them.
- **Colour:** the bubble's and the row's colour menus are named rows:
  Recent, then Text | Highlight side by side (Default and No highlight
  first, five colours each, the rest under More colours ▸ and More
  highlights ▸), with ✓ on the current value, typeahead and the hover
  preview. From the bubble the menu opens below or above the selection,
  never over it. Enter or Space picks and closes the menu (a change from
  O4, spec §7.10), and the pick is announced with Undo.
- **Phone:** the Aa sheet keeps the swatch grid, six per line, names the
  current colours under it, and each tap shows a pill naming the colour
  ("Teal text") with a 44px Undo.
- **Bubble:** a keyboard selection (Shift+arrows, ⌘A) shows the bubble
  300 ms after Shift is released and the selection is still, never while
  Shift is held or a key repeats.
- **Bubble:** Alt+F10 shows a bubble that is still waiting (its delay) at
  once, with focus on Style ▾.
- **Bubble:** applying inline code over linked or coloured text says "Link
  and colour removed" (or "Link removed", "Colour removed") on the status
  pill, with Undo.

#### Changed

- **Text style:** the paragraph style is named "Text" everywhere (the
  registry label, so the row, the palette, the "/" menu and the phone
  agree), and the row's face reads "List" or "Quote" inside a list or
  quote, as the bubble's does.
- **Bubble:** inside inline code, B, I, U, S, colour and link say "Inline
  code can't take other formatting." instead of the generic refusal; the
  Paint format brush says the same on inline code on every surface
  (phone cells included), where it said "Code has no formatting."
- **Bubble:** a lighter edge in light mode, its own darker-than-page
  surface in dark mode (`oklch(0.24 0 0)`, edge `oklch(1 0 0 / 36%)`), focus
  rings drawn inside each button, a dashed bar for a mixed mark, and a
  `CanvasText` edge under forced colours.
- **Bubble:** motion follows the O10 token: 120 ms scale-in from the anchor
  side, 80 ms fade out, and none at all under reduced motion
  (`prefers-reduced-motion` or `data-motion="reduce"`).

#### Fixed

- **RTL:** the "/" menu's Markdown hint caps sit at the row's inline end
  again (they had drifted next to the labels); the row ⋯ menu's rows line
  up; menu shortcut glyphs read left to right; the phone Insert sheet keeps
  a note ("3 × 3") next to its label, so it no longer reads as the next
  column's.

- **Bubble:** clicking 🔗 and pasting or typing a URL at once no longer
  replaces the selected words: focus moves to the link field in the click
  itself, and the bubble hides in the same task.
- **Bubble:** Esc while the bubble is still waiting to show (its delay or
  a keyboard selection's settle) cancels it.

### Phone Insert sheet, Style first in the Aa sheet, words on tablet stand-ins (P4)

Phase P4 of the selection bubble and quick insert design (spec §8.3, §13.1,
§13.2). Phones get an Insert sheet in place of the desktop dropdown, the Aa
sheet leads with Style, and touch tablets name the row's unclear stand-ins.

#### Added

- **Phone:** the bar's Insert cell opens a bottom sheet
  (`components/smart-toolbar/phone/insert-sheet.tsx`): the "/" menu's items
  as a two-column grid of 44px cells. Suggested (the "/" menu's own rows for the
  recent kinds) comes first when there are any, then "Blocks" (the caret's block is empty)
  or "Turn into" (it has text), then Insert. Kinds that can't run here show
  their reason on a second line. Table and Embed open their step inside the
  sheet; Diagram lists the templates. A pick closes the sheet and puts the
  caret in the new block, with the keyboard back. "/embed" on a phone opens
  the sheet at the embed step. The sheet rides above the keyboard while the
  link field has focus, and a pick refused since it opened (a
  collaborator's edit) says why inside it. Its cells and steps are their own
  lazy chunk, fetched when the browser is idle and on the cell's press.
- **Touch tablets:** on a coarse pointer from 768px, the row's stand-ins
  read `T Format ▾`, `¶ Layout ▾` and `⫶ Block ▾` (O8 a), from first paint
  (CSS in `app/globals.css`). Below an 848px window the row has no room for
  their 120px in a code block or table, so (owner decision, option b) Redo
  moves from the row to the top of ⋯ there, and the list button keeps only
  List ▾. ⌘⇧Z still redoes. Desktop's ⋯ menu is unchanged.

#### Changed

- **Toolbar:** the stand-ins are named "Format" (was "More text
  formatting"), "Layout" (was "Paragraph") and "Block: Section tools" and so
  on (was "Section tools"), so each name begins with the word shown on it
  (WCAG 2.5.3). The phone's slot cell takes the same name.
- **Phone:** the Aa sheet starts with Style: Text and H1–H3, a More
  headings disclosure for H4–H6 (open when the current style is one of
  them, closable all the same), then the lists and Quote, the current style
  pressed. Colours follow. Both sheets end in a 16px fade while they scroll,
  above the home indicator.

Measured against `main` at 84a9458, with the "/" menu's P2 and the grouped ⋯
menu's P3 work merged in: the editor chunk group gets 23 B smaller (393,995 B
gz against 394,018 B). The phone bar chunk grows 978 B gz (18,175 B), and the
sheet body is a chunk of its own, 3,926 B gz. The app's CSS grows 494 B gz
(16,487 B): 138 B for the tablet words and 71 B for the touch step that
moves Redo; the rest is P2 and P3.

### Quick insert P2: Suggested, the "/" hint and footer, and the `+` on empty lines

The "/" menu gains what the second reference set showed it lacked, and a
pointer path to it (spec `2026-11-17-bubble-and-quick-insert-design.md`
§8.2, §8.5; v1 contract A20). The editor chunk group is unchanged
(393,817 B gz, −3 B against `main` at `1548d5e`); the slash chunk grows
from 5,772 B to 7,041 B gz, and its test budget (`SLASH_BUDGET=1`) is
raised from 6 KB to 7 KB (7,168 B) by the owner's decision of 2026-11-22.
The growth by feature (gz): the `+`'s undo handling 336 B, the footer
269 B, the "Type to search" hint 258 B, Suggested 154 B, the RTL anchor
66 B; "New" badges compile out while none is declared. The bubble chunk, which now mounts the
`+`, from 9,798 B to 10,930 B gz. The footer lives in `slash-menu.tsx`
rather than its own `slash-footer.tsx` (the plan's file list): it shares
the menu's state and placement, and a separate module would only add
bytes.

#### Added

- **"/" menu:** a Suggested section leads with your last 3 inserted kinds
  (table, image, divider…) that can go at the caret; each stays in its own
  section too. A new writer sees no Suggested section; "Forget my choices"
  clears it. A query hides it and puts a recent kind first among equal
  matches.
- **"/" menu:** "Type to search" sits after the "/" while the query is
  empty and nothing follows the caret (never during IME composition); a
  pinned footer teaches the active row's Markdown shortcut ("Type ## then
  space for Heading 2") and has a Close button (Esc still works). On touch
  the footer is only a 44 px Close. Hints stay left to right in RTL ("1.",
  never ".1").
- **"/" menu:** rows can carry a "New" badge until a date, hidden once you
  have used that kind; none are declared yet.
- **`+` on an empty line:** on a mouse or trackpad, a `+` in the start
  margin of an empty paragraph (in line with the heading grips; the right
  margin in RTL) types the "/" for you, so the ordinary "/" menu opens. It
  shows beside the caret 300 ms after you stop typing, or under the
  pointer after a 150 ms rest, never in the title, a list, a quote or a
  table cell, and never on touch. The "/" it types is an ordinary one: a
  query, a pick, Esc and undo work as after a typed "/". Only with the
  query still empty, Esc removes it without an undo step and a pick
  undoes to the empty line. It is mounted by
  the lazy bubble chunk's desktop wrapper, so it appears once that chunk
  has loaded (a deviation from the spec's §15 file split, which put it in
  `SlashMenuHost`: that would have grown the editor chunk).
- **Insert menu:** each row shows its "/" alias ("/table", "/code").

#### Changed

- **"/" menu:** 320 px wide (was 288); in an RTL paragraph its right edge
  is at the "/".
- **Placeholder:** an empty paragraph reads "Type / for blocks" (was
  "Type something...").

### Row ⋯ menu in three labelled groups (BQ4)

The row's ⋯ menu is now Text (Superscript, Subscript, Inline code, Clear
formatting, Paint format), View (Simplified toolbar, Appearance) and Help
(All actions…), with "Forget my choices…" alone at the end. Each group has a
visible heading and `role="group"` with the same label, and every row keeps a
16 px leading slot so the labels line up (Simplified toolbar shows its check
there). Nothing is added or removed. Page width follows with the preferences
work. Editor chunk +1 B against `main` at `84a9458`, from chunk-name hashes only; no eager code.

### CI: shard timings averaged across runs

One run's per-file times are noisy (`mobile-bar.spec.ts` took 116 s in one
run and 263 s in the next), and a plan packed from a single run inherits
that noise, so a shard could carry 16% more than planned.

#### Changed

- **CI:** when a green push to `main` publishes `e2e-timings`, each file's
  time is averaged with the timings that run packed by (an exponential
  moving average, half weight to the newest run). A new spec keeps its own
  time and a deleted one is dropped; without usable previous timings the
  run's own are written, as before.
- **Tests:** `e2e-shards.test.ts` covers the average; `ci-workflow.test.ts`
  pins that the publish step reads the timings the run packed by.

**Deploy:** none.

### CI: four shards, two perf jobs and parallel unit tests

The suite has grown to 627 browser tests (about 3,500 s), so three packed
shards still took about 8 minutes, perf took 7 and the checks job 5 (half
of it the serial unit tests and the informational stress probe).

#### Changed

- **CI:** the browser suites run in four duration-packed shards
  (`Playwright shard 1/4` … `4/4`).
- **CI:** perf runs in two jobs, each on its own runner with one worker:
  `Playwright perf (typing budget)` (`performance.spec.ts`,
  `toolbar-perf.spec.ts`) and `Playwright perf (features)` (every other perf
  spec, so a new one lands there). `Playwright (Chromium)` needs both.
- **CI:** unit tests run with `bun test --parallel` through
  `scripts/unit-tests.ts`; the files that assert a wall-clock budget run
  serially after them. The repository variable `UNIT_SERIAL=1` runs every
  file serially. A parallel shadow run matched the serial one file by file
  on 6 of 6 runs (#155, folded in here).
- **CI:** the stress probe moved from the checks job to the nightly
  `unit-runs` job, which also runs the unit tests fully serially and as CI
  runs them and compares the two file by file (`scripts/compare-unit-runs.ts`).
- **CI:** `Changed files` logs how many shard timings it found instead of
  the whole JSON.
- **Tests:** `tests/unit/ci/unit-tests.test.ts` fails when a unit test with
  a wall-clock budget is missing from the serial list;
  `compare-unit-runs.test.ts`; `ci-workflow.test.ts` pins the four shards,
  the perf split and the unit-test step; the nightly streak classifies the
  new nightly steps as test steps.

**Deploy:** none. **Owner:** each merge queue entry now runs about 17 jobs
(CI and the desktop shell), so the runbook recommends build concurrency
**1** instead of 2.

### Desktop storage: a power cut loses only derived rows

The condition on D-A6's amendment (derived rows commit at
`synchronous=NORMAL`).

- **Tests:** `derive-crash-loss.test.ts` simulates a power cut after a
  FULL append and a NORMAL derive, as a dropped last commit and as a torn
  WAL tail. The append survives, the derived rows and `derived_seq` are
  lost together, the document reads as stale, and the next derive
  restores the rows. A control keeps the whole WAL and the derive.
- **Docs:** the architecture spec's D-A6 amendment records the approval
  and points to the test.

**Deploy:** none.

### Desktop P2.6f: repair and rebuild the library

Repair and rebuild for the format-2 library (offline data-model revision
§4.5), in `desktop/storage/engine/repair.ts`. Every entry point is
idempotent: a second run changes nothing.

#### Added

- **Desktop:** check mode (`checkLibrary`, `Library.repairCheck`), in one
  transaction:
  - raises `head_seq` to the newest row or snapshot, never lowering it (I6);
  - recomputes `size_bytes` as the snapshot plus the remaining rows (I9),
    moving `rev` only when it fixes something;
  - reports I1–I4 violations as lines (`foreign_key_check`, folder depth
    and cycles, trash columns without `trashed_at`, live items under a
    trashed folder) and fixes none of them;
  - counts `doc_blobs` rows of purged documents with no `dropped_at`, and
    never deletes them.
- **Desktop:** Rebuild index (`resetDerivedChunk`, `Library.resetDerived`)
  clears `derived_seq` and both derived hashes on up to 500 documents per
  transaction, so appends interleave. It clears the hashes because
  `derive.put` skips a side whose hash is unchanged, and damaged rows would
  otherwise stay.
- **Desktop:** after a failed `quick_check` (SEC-009), `rebuildIntoNewFile`
  reads the damaged file read-only and builds a new format-2 file next to
  it. The damaged file is never changed.
  - The schema comes from `SCHEMA_V1` and the same format steps a new
    library runs.
  - Rows are copied table by table in the explicit format-2 order, in
    batches. A damaged page is stepped over: rowid tables find the first
    readable rowid after it, keyed tables resume at the next document.
  - The damaged file is never written to: with no `-wal` or `-journal`
    beside it, it is opened immutable, so no `-shm` appears on any OS.
  - `meta` is copied except `format_version`.
  - The `updates` sequence is carried, so a seq is never reused.
  - Rows whose parent was lost are settled: a lost folder sends its items to
    the root, and other orphans are dropped and counted as skipped.
  - Derivation is reset, and `foreign_key_check` and `integrity_check` are
    reported on the new file.
- **Tests:** a seeded property test (P1, 6 seeds × 220 operations) runs
  create, append, compact, Trash, restore, purge, folder Trash, restore and
  purge, duplicate, tags, moves, image rows and `derive.put` with a stub
  deriver. It checks I1–I9 with an independent checker and asserts that
  check mode is a no-op throughout. P2 damages `links`, `doc_headings` and
  `derived_seq`, rebuilds, drains, and gets the same rows back. The rebuild
  tests corrupt a page of `updates` or `links` in a copy of a library.
  - The engine half of T22 drains 1,000 stale documents with the stub
    deriver (0.27 to 0.47 s on an Apple silicon Mac). The real T22 waits for LK4a's queue.
  - The repair sweep found that `restoreFolder` could nest a folder deeper
    than 4, and that a malformed file made open throw instead of opening
    read-only as `corrupt`. P2.6d fixes both, and the folder case runs here
    as an ordinary test.

### P2.12 part 2: plain-text Markdown pastes as formatting

Pasting plain text that is Markdown (a README, a notes app, a chat
assistant's answer) now gives headings, lists, quotes, code blocks, rules,
tables, links and images, through the same paste pipeline as an HTML paste
(details spec E2). ⌘⇧V still pastes plain text. Inline bold, italic, strike
and code already converted through Tiptap's own paste rules. Editor chunk
group +152 B gz on its D23 line (measured +152 B on `main` at `1548d5e`,
+129 B at `84a9458`).

#### Added

- **Markdown paste** (`extensions/markdown-paste/`): the editor's
  `clipboardTextParser` prop (`EDITOR_PROPS`) hands plain text to the rule
  in `lib/markdown`, which loads as a lazy chunk in the editor's post-sync
  idle callback (also on desktop, where a hydrated local document counts as
  synced). Until it has loaded, and always for ⌘⇧V, text pastes as plain
  text, as before.

#### Changed

- **Editor budget:** the D23 ledger gains P2.12's 152 B line (2,205 B, or
  2,285 B with M19's conditional line), owner-approved 2026-11-22.

### Bun 1.4.5 (security release)

TinyDocy moves from Bun 1.4.4 to 1.4.5, released 2026-11-19. 1.4.5 is a
security release covering HTTP/3, TLS, DNS, zlib and BoringSSL, and it moves
`bun:sqlite` from SQLite 3.53.4 to 3.54.1 (on macOS, Bun 1.4.5 uses the
system SQLite, 3.54.0 on the machine this was tested on). `bun.lock` is
unchanged. Deploys now refuse to run on a host whose Bun is not the one the
commit pins.

#### Changed

- **Runtime:** `.tool-versions`, `packageManager` and `engines` pin Bun
  1.4.5. CI, the nightly and the desktop workflows read `.tool-versions`.
- **Deploy:** `scripts/deploy.sh` compares the host's `bun --version` with
  the Bun the commit's `.tool-versions` pins. If they differ, it exits 11
  before it creates the build checkout, installs anything or restarts Hocus.
  The deploy runbook has a new
  [Upgrading Bun](docs/operations/deploy-runbook.md#upgrading-bun) section.

#### Added

- **Tooling:** `bun run test:fast` (`bun test --parallel`, which also
  isolates each file) and `bun run typecheck:fast` (`bun check --no-script`
  over the same four projects as `bun run typecheck`). They
  are for local speed only. CI still gates on `bun run test` (serial) and
  `bun run typecheck` (`tsc`), because `bun check` follows TypeScript 7
  semantics.
- **Tests:** `tests/unit/ci/deploy-bun-version.test.ts` runs the real
  `deploy.sh` against a throwaway repository and checks that a version
  mismatch or a missing pin stops it before the build.

#### Security

- Bun 1.4.5's fixes to HTTP/3, TLS, DNS, zlib and BoringSSL reach the Next.js
  server, Hocus and the purge on the next deploy.
- SQLite 3.54 refuses `ALTER TABLE` on columns named `rowid`, `oid` or
  `_rowid_`. No code does that: `desktop/storage`, `lib` and `scripts` only
  read `rowid` in `SELECT`s (`copy-library.ts`), and the only
  `ALTER TABLE` (a test migration) adds a column named `extra`.
- The desktop storage and `scripts/` tests (193), including the purge's
  `VACUUM INTO` backups, which the test reopens and compares, pass on the
  macOS system SQLite. CI covers Linux on SQLite 3.54.1.
- Bun 1.4.5 validates custom root CAs more strictly. TinyDocy passes no
  custom CA (`ca`, `NODE_EXTRA_CA_CERTS`, `rejectUnauthorized`) anywhere.

#### Deploy

- **Done 2026-11-22:** the owner installed Bun 1.4.5 on the host with the
  pinned installer, before this merged:
  ```bash
  ssh <user>@<host> 'curl -fsSL https://bun.com/install | bash -s "bun-v1.4.5"'
  ssh <user>@<host> '~/.bun/bin/bun --version'   # prints 1.4.5
  ```
  The running apps switch to 1.4.5 when a deploy next restarts them. Any
  deploy does that, including this one. No other step is needed: the
  automatic deploy of this merge is enough, or run `gh workflow run deploy.yml`.
- The deploy that ships this change still runs the host's previous
  `deploy.sh`, which has no version check. The check applies from the
  deploy after it. From then on, a deploy on a host that is not on 1.4.5
  fails with exit 11 and changes nothing on the host.
- Every later Bun upgrade follows the runbook: merge the `.tool-versions`
  change with automatic deploys off, upgrade the host, then deploy.

### Links between documents LK1: the document links core

The pieces desktop and the web library need to link one document to
another (search-linking design §4.1–§4.7, §5, D25). Nothing in the web
sandbox uses them: the editor gains a `linkHost` pass-through that the web
never sets, so the web keeps #168's `isWebLink` policy. Editor chunk group
−3 B gz against `main` 1e535b4 (its D23 ledger line is 60 B); web CSS
unchanged.

#### Added

- **Links:** `lib/links/doc-link.ts` parses `tinydocy:doc/<link_key>`,
  `tinydocy:doc/<link_key>#<heading>` and `tinydocy:here#<heading>`
  strictly, tells a form from a later version apart from an invalid one,
  and recognises our scheme behind whitespace, controls, zero-width and
  bidi characters in any case, so none of them reaches an external opener.
- **Links:** `createLinkHost` (`lib/links/link-host.ts`) builds the
  Hyperlink options a host passes the editor, with one identity for its
  life:
  - `isAllowedUri`: document links that parse, and https, http and mailto
    (`isWebLink`), applied by #168's `LinkPolicyHyperlink` to commands,
    paste, rendering and opening. No `protocols`, so typing `tinydocy:`
    never autolinks;
  - `linkIcon`: one icon per state, in the link's own colour — FileText
    (opens), Hash (`here#`), FileMinus (In Trash) and FileQuestion (Not
    available, Not a valid link, Needs a newer version); the states that
    don't open are `role="img"` with their label, and `refreshIcons`
    redraws icons and labels after index changes
    (`createIconRefresher` debounces it, 100 ms);
  - `navigate`: ⌘-click opens in this tab, ⌘⇧-click or middle-click in a
    new one, `here#` jumps in place, web links open as before after a
    second allowlist check; a link that can't open shows its preview card,
    or is announced from the keyboard. One announcement per follow.
    `onFollow` gives the shell the source document and a Yjs relative
    position for Back;
  - `popovers`: a document link's preview shows its title and place
    ("Library › folder", In Trash) or why it can't open, with Open, Copy
    Link and Remove Link (never the default focus) — never the href or
    key. Web links keep the package's preview;
  - `openAtHeading` goes to the heading after a document opens, looking it
    up again after the first sync before saying "The section this link
    pointed to was removed."
  - `lib/links/doc-links.css` dashes the underline of links that don't
    open, inner styled runs included.
- **Links:** `lib/links/extract-links.ts`, the links-only pass:
  `deriveDocument` lists link rows (section, key, heading, text, context;
  text capped at 200 characters; deduplicated on key, heading and section,
  at most 2,000 per document) and heading rows in one walk, under 8 ms at
  500 headings and 10,000 links. `toLinkRows` and `toHeadingRows` map them
  to format 2's `links` and `doc_headings` columns; `linksHash` and
  `DERIVE_VERSION` (1) tell when to derive again, and `trackLinkChanges`
  marks a document dirty only when its links may have changed.
- **Links:** `stripPrivateDocLinks` turns links to documents that aren't
  shared into plain text in one transaction when a document is shared
  (D-O8), keeping `here#` links; `countPrivateDocLinks` and
  `consentLinksLine` give the consent line ("3 links to your other
  documents will become plain text." with Keep Links).
- **Platform:** `LibraryIndex` entries carry their `linkKey`, and the
  snapshot lists `trashed` documents. `MemoryDocumentIndex` mints keys and
  the contract suite covers both and the snapshot's identity.
- **Desktop:** `RpcLibraryIndex` passes the same suite. `create` mints the
  32-hex `link_key` with the id and sends it, and the engine's `createDoc`
  keeps it (refusing a malformed one). `sidebar` returns each document's
  `linkKey`, and `trashList` adds `trashed`: every document in the Trash,
  alone or in a folder, with its key. No schema change.
- **Editor:** `DocumentEditor` takes an optional, stable `linkHost` and
  spreads it into the Hyperlink configuration; it imports only its type
  (import-boundary rule). `DocumentEditor` passes its props through as
  given, so new props need no plumbing.
- **Links:** `lib/web-link.ts` holds `isWebLink`, shared by the editor
  config and the link host so the two policies can't drift.
- **Tests:** unit tests for every module (a navigate table, a no-host
  safety test on the real editor, bare Y.Doc derive tests and a timing
  budget), and a links view in the library harness (`?view=links`, with a
  read-only toggle and `&matrix=1`) with Playwright specs for every state,
  the gesture table in both modes, previews, `here#` jumps, the external
  opener, and a visual matrix (icon colour, 4.5:1 contrast, dashed runs,
  RTL) in light and dark.

### P2.12 part 1: print stylesheet, block move, word count and the Markdown paste rule

Printing (and Save as PDF) now prints only the document. The block move and
duplicate commands, the word count engine and the Markdown paste rule are
built and tested but not yet wired to a menu or to paste, so P2.12 stays open
(details spec §5, "P2.12 status"). The paste hook waits on a 152 B gz ledger
line. The editor chunk group is unchanged: 393,820 B gz, 0 B against `main`
at `1548d5e` (every editor JS and CSS chunk identical; `1548d5e` changed no
web code since `903b5c8`). An import-boundary test keeps these modules out
of it.

#### Added

- **Print:** a print stylesheet (`styles/_print.scss`, loaded by the root
  layout). It hides the tab bar, toolbar, outline, bubbles, notices and status
  chips. It prints folded sections open, keeps headings with the text after
  them and lets the document run across pages. Pages without the editor print
  as before.
- **Print:** the dark theme prints light. `ThemeRuntime` removes the `dark`
  class for the print and restores it afterwards (`lib/print-theme.ts`),
  also when `beforeprint` fires twice first (Chromium rebuilds the preview
  when a setting changes). The saved theme is not changed.
- **Block move and duplicate** (`extensions/block-move/`, E4): `moveBlock`
  and `duplicateBlock` work on the top-level blocks of the selection.
  - Each run is one Yjs undo step on the live document.
  - The title never moves and is never duplicated.
  - A folded section moves as one unit.
  - A duplicated heading gets new ids.
  - On a concurrent edit, the larger side of a move keeps a collaborator's
    typing. The smaller side is re-created whole, so typing anywhere in
    it, a list item or table cell included, is lost.
- **Markdown paste rule** (`lib/markdown/parse.ts`, E2, shared with IM1):
  `markdownPasteSlice` returns formatted content only for plain text with
  explicit Markdown syntax that parses to formatting. Bare URLs are left to
  the link and embed rules. `parseMarkdownFragment` gives IM1 schema-checked
  blocks from any parser, with no DOM or editor.
  - It gives nothing an HTML paste of the same content would not: a
    Markdown image is the image node an `<img>` paste makes, iframes are
    dropped, and a link whose href the link extension empties
    (`javascript:`, `data:`) keeps its text without the link.
  - Markdown with a raw HTML block (`<div>`, `<img>` on its own line) and
    text over 256 KiB paste as plain text. The parser turned an HTML block
    into a level-1 heading against the title-first schema.
  - The syntax check stays linear on long lines (a 200 KB line of `[`).
  - The caller passes `Fragment` and `Slice` (`MarkdownModel`), so the
    rule can load as a lazy chunk of the editor without splitting the
    editor's chunk group (+1,092 B gz when it imported them itself).
- **Word count** (`lib/word-count.ts`, E3): `countWords` counts words,
  characters and characters without spaces in the document, or in the
  selection when given one, using `Intl.Segmenter` (a ZWNJ stays inside a
  Persian word; an emoji sequence is one character).

### CI: shards packed by duration

Playwright's own `--shard` splits by test count, so the specs with slow
tests shared the middle shard, which ran 1.5–2.5 min longer than the others
(median slowest shard 8m38s over six runs). Shards are now packed by each
spec file's measured time.

#### Changed

- **CI:** `scripts/e2e-shards.ts` packs the `chromium` and `library` spec
  files into the three shards by duration (longest first, into the
  least-loaded shard) and hands each shard its files with `--test-list`.
  The per-file times come from the `e2e-timings` artifact that `Playwright
  (Chromium)` publishes on green pushes to `main` only; `Changed files`
  reads it once per run, so every shard packs the same plan. With no usable
  timings the shards use Playwright's `--shard`, as before.
- **CI:** each browser job logs its runner's CPU model, which explains most
  of the remaining shard-to-shard spread.
- **Tests:** `tests/unit/ci/e2e-shards.test.ts` covers the packer, the
  timings parser and the report reader; `ci-workflow.test.ts` pins that only
  a green push to `main` publishes timings and that all shards read the same
  ones.

**Deploy:** none. The first green push to `main` after this merges
publishes the first timings; until then the shards split as before.

### CI: the desktop shell can be a required check

`desktop-shell.yml` ran only on pull requests that touched the shell, so a
required check from it would have waited forever on every other pull
request and in the merge queue.

#### Changed

- **CI:** `desktop-shell.yml` runs on every pull request (no paths filter;
  `ready_for_review` included) and in the merge queue. A `Changed files` job
  builds on a pull request only when it is ready for review and touches the
  shell's paths (the same list as before); the merge queue, nightly
  (`workflow_call`) and manual runs always build.
- **CI:** `Desktop shell (gate)` always runs and passes only if the renderer
  and every package leg passed, or if they were skipped on a pull request
  for a draft or for no shell changes. In the merge queue, nightly and
  manual runs a skip fails it.
- **Tests:** `tests/unit/ci/desktop-shell-workflow.test.ts` pins the
  triggers and the gate, and runs its decision and verdict scripts; the
  nightly streak classifies the new steps as setup steps, so the gate never
  turns a void nightly run red.

**Deploy:** none. **Owner (once, after merge):** add `Desktop shell (gate)`
to the required checks of ruleset **Protect main**
(`docs/operations/deploy-runbook.md`, "Requiring the desktop shell").

### Desktop P2.11: find and replace in the document

⌘F (Ctrl+F) opens a find bar over the document, on the web and in the
desktop app (spec `2026-11-15-desktop-local-first-design.md` §8.4 row P2.11,
details spec E1). P2.11 has no ledger line, and the editor chunk group does
not grow (393,776 B gz, −44 B against `main` at `903b5c8`). The keys add
766 B gz to first-load JS (320,081 → 320,847 B, summed over the JS chunks
`index.html` loads, the same tree built with Find off and on, on `main` at
`7b9fdc7`), and the bar is a lazy chunk of about 7 KB gz fetched when the
browser is first idle.

#### Added

- **Find:** ⌘F / Ctrl+F opens the bar, seeded with a short selection.
  Enter / Shift+Enter, ⌘G / ⌘⇧G, Ctrl+G and F3 / Shift+F3 step through the
  hits; Esc closes and selects the current hit once you have moved to one
  (typed, changed an option, stepped or replaced); a bar reopened on the
  remembered query and dismissed leaves the caret where it was. Match case
  and Whole word are toggles. Only the document's text is searched, never
  the outline or other sidebar text. A key a focused list has already
  handled, or one pressed in another text field (a node view's included),
  another editable area or a dialog, is left alone.
- **Replace:** from the bar's ▸ toggle; ⌥⌘F (macOS) and Ctrl+H (Windows and
  Linux) open it in the desktop app only, since the browser owns Ctrl+H.
  Replace moves past the replacement and keeps the replaced text's marks
  (never a caret toggle's), and replacing a block's whole text with nothing
  keeps the block. Replace all is one undo step. The toggle is hidden in a
  read-only document.
- **Replace limits (abuse guard):** the replacement field stops at 1,000
  characters, and Replace all refuses ("Too large to replace") when it
  would add more than 256 KiB (counted in UTF-8, erring high). That keeps
  one click's growth far below the server's 2 MiB limit, past which the
  document turns read-only with the change unsaved.
- **Right-to-left and Persian or Arabic text:** without Match case, Arabic
  ي/ك match Persian ی/ک, Persian and Arabic-Indic digits match ASCII, and
  harakat and tatweel are ignored. Whole word keeps ZWNJ inside a word.
  Highlights follow the text's own direction.
- **Fast on large documents:** hits are painted with the CSS Custom
  Highlight API (no plugin, no decoration, no change to the editor's DOM),
  so typing, IME composition and a collaborator's edits are never redrawn
  for Find. Rule 6 of the details spec is amended to allow such
  paint-only layers when they add no editor bytes (coordinator decision,
  2026-11-22). An edit, local or remote,
  rescans only the textblocks it touched, and hits whose text did not
  change keep their painted ranges, which the browser moves with the text.
  Chromium updates every live range in a text node on each edit, so a
  block with more than 25 hits paints the 25 around the current hit; the
  window follows each step, and every hit is still counted (coordinator
  decision, 2026-11-22). The first CI run of `find-perf.spec.ts` showed a
  200 cap adding +25 ms per key in one paragraph of 5,000 hits. Measured
  at 3× CPU throttle, the median it adds is +0.2 ms at a cap of 1,
  +1 ms at 25, +4 ms at 50, +9 ms at 100 and +20 to +34 ms at 200
  (budget +4 ms; the table is in the details spec, rule 6). At most
  10,000 hits are kept ("10,000+"); Replace all replaces every one.
- **Browsers without the Highlight API** (Firefox before 140, Safari
  before 17.2): Find still works. It paints no hits, but the bar shows the
  count, and each move to a hit (typing, Enter, ⌘G, a replace) selects it
  in the editor without taking focus, so it shows as the blurred
  selection. Typing in the document never moves that selection.
- **Config:** Find is on for the web and the desktop app (owner decision,
  2026-11-22): ⌘F / Ctrl+F, ⌘G and F3 open and step Find on the document
  page instead of the browser's find bar. `NEXT_PUBLIC_FIND=0` turns it off
  for any build and leaves the key listener out. A unit test pins the
  default.

#### Deploy

- Find turns on at tiny.docs.plus with the next deploy. `NEXT_PUBLIC_FIND`
  is a build-time value and Find is now on by default, so there is nothing
  to change on the host. To keep the browser's own find bar instead, add
  `NEXT_PUBLIC_FIND=0` to the host's `.env.production` before that deploy
  (or later, then redeploy).

### Desktop P2.5 follow-up: link and deep-link hardening

Follow-up to the security review of #135. Required before any public
desktop release (N2).

#### Changed

- **Desktop:** main denies every `window.open` and never opens one in the
  browser, so an embed or ad frame can't open a tab (N2). The app's own
  links go through a new bridge call, `shell.openLink`, which main accepts
  from the app's top frame only, `https` only, at most 3 per window per
  10 s. DesktopRoot's link router sends `window.open` and new-window link
  clicks outside the editor to it.
- **Desktop:** a deep link's existence check is a read-only `exists`
  storage op, so it never holds a document a window is opening (N3); the
  checks are throttled before storage is asked (N4).
- **Desktop:** the sync URL baked into `connect-src` must have a DNS name
  or IP literal host; `*.example.com` and other wildcards are refused (N6).
- **Tests:** unit tests for the Bluetooth, HID, serial and USB refusals,
  the always-denied `window.open`, and the release fuses pinned in
  `electron-builder.yml` (SEC-001). `codesign --verify` on the installed
  Mac app is now a hard check.

### CI: draft pull requests run the checks job only

About a dozen agent sessions keep draft pull requests open, and each CI run
takes eight jobs of the organisation's twenty, so runs queued for up to
nine minutes before starting and up to eleven before the gate got a runner.

#### Changed

- **CI:** while a pull request is a draft, the shards, perf and the desktop
  job are skipped and `Playwright (Chromium)` passes with a notice; the
  checks job still runs. `ready_for_review` is now a `pull_request` trigger,
  so marking a draft ready starts the full run.
- **CI:** the gate fails closed: a skip passes only on a pull request run,
  for a draft or a docs-only change. In the merge queue, on `main` and in
  manual runs every suite runs, and a skip fails the gate.
- **Tests:** `ci-workflow.test.ts` runs the verdict script over a table of
  events, skip reasons and job results, and the decision script with the
  draft flag.

**Deploy:** none. **Agents:** open pull requests as drafts and mark them
ready for review when they are.

### Phones M20: one keyboard measurement, sheets ride the keyboard

The on-screen keyboard is measured once for the whole page (phones and
tablets design §4.6, §6.4, §6.5, PR M20). Phones only: desktop subscribes to
nothing and renders the same. The editor chunk group is unchanged (393,820 B
gz, 0 B against `main` at `903b5c8`, 1,207 B under the fence); everything
lives in the phone bar's lazy chunk.

#### Added

- **Phones:** `lib/keyboard-inset.ts`, one `visualViewport` listener set
  shared by every subscriber and removed with the last one. While anything
  subscribes, `<html>` carries `--keyboard-inset` and
  `--visual-viewport-height`, written at most once per frame.
- **Phones:** bottom sheets ride the keyboard by default: they sit on
  `--keyboard-inset` and never grow past the visual viewport, so a field in
  a sheet stays above the keyboard (iOS Safari and Android Chrome). A
  caller caps the height with `[--sheet-max-h:…]`, which keeps that cap. A
  sheet with no field passes `keyboard={false}`; the Aa sheet does, so it
  looks and moves exactly as before.
- **Phones:** after a rotation (or an iPad window resize below 768 px) the
  caret is scrolled back into view once, if you were writing. No
  transaction steps, so no Yjs traffic or undo entry.
- **Tests:** the hidden-page flush starts in the `visibilitychange` task
  (sandbox device copy) and a library `flush()` appends at once and never
  compacts; a leak spec checks the listener set leaves with the bar.

#### Changed

- **Phones:** `hooks/use-keyboard-inset.ts` moved into
  `lib/keyboard-inset.ts`; the phone bar reads the shared store.
- **Docs:** the awareness rate check (§6.5): carets are sent on every
  selection change, not at most every 100 ms; the throttle is an open owner
  decision. Moving the slash menu's own `visualViewport` listener onto the
  store is follow-up row M20a; the old plans now point at
  `lib/keyboard-inset.ts`.

#### Fixed (review)

- **Phones:** a rotation and a blur in the same frame no longer cancel each
  other: the viewport events and the focusout share one task, which applies
  the reset or measures and then always checks the width, so the caret still
  comes back into view. A viewport scroll in that frame no longer cancels
  the iOS drift reset.
- **Phones:** the Aa sheet no longer mounts on the keyboard and drops a
  frame later when opened while writing; it stays on the screen bottom.
- **Phones:** the phone bar scrolls the caret on mount and unmount only when
  the width moved, once per frame: not twice under StrictMode, not on an
  editor switch, and still on the first mount, so a page loaded in landscape
  and rotated to portrait gets its caret back.
- **Tests:** the leak spec counts `visualViewport` and `document` listeners
  against a bar-less baseline instead of matching source names, so it works
  on minified builds and also catches a leaked `focusout`.

### Image store A1: the shared asset core

The shared core of the image store (spec `2026-11-16-image-store-design.md`,
D4, PR A1). Library documents will store `asset:sha256-<hex>` refs instead of
data URLs; desktop storage (P2.6b) and the web library (W11) build on this.
No web code path produces a ref yet, and the public sandbox is unchanged:
its editor imports none of this. The editor chunk group and first-load JS
are byte for byte the same as `main` at `84a9458` (+0 B gz; A1 has no D23
ledger line).

#### Added

- **Image store:** `lib/assets/`:
  - `asset-ref` (format, parse, `findAssetRefs`, `rewriteAssetRefs` for
    exports);
  - `sniff` (magic bytes, plus header-only sizes: refuses SVG renamed as
    PNG, mismatched types, truncated headers and pixel bombs);
  - `hash` (SHA-256);
  - `prepareImageAsset` (the insert pipeline: GIFs pass through without
    their comments and XMP, within 2560 px a side, 1,000 frames and 160 MP
    summed over frames; PNG and WebP metadata stripping; JPEG always
    re-encoded; a 2 MB / 2560 px cap; a format whose size the header doesn't
    give, such as AVIF, HEIC or BMP, decodes only in the worker);
  - an encode worker (`createImageBitmap` + `OffscreenCanvas`) that falls
    back to the main-thread canvas when it can't load or times out (60 s),
    but never retries an image that crashed it. A 12 MP photo encodes with
    the main thread's longest gap at 11 ms, against 75 ms on the main
    thread (Chromium);
  - the resolver, and a reference-counted object-URL cache released through
    `AbortSignal`.
- **Platform:** the `BlobStore` port (`lib/platform/blob-store.ts`) over
  format 2's `blobs` and `doc_blobs` tables (no new tables), `MemoryBlobStore`,
  and a framework-free contract suite for P2.6b and W11
  (`tests/helpers/blob-store-contract.ts`), including the GC property test:
  no referenced or restorable blob is ever collected.
- **Editor:** `AssetHyperMultimediaKit` (`extensions/hyper-multimedia/asset-kit.ts`)
  for hosts with an image store (P2.6b, W11). It renders `asset:` images
  through the §6.2 fallback until HyperMultimedia 2.4 (U1), drops pasted
  `asset:` images with a notice when the document has no image store, adds
  Alt text… to the image toolbar, copies an image as PNG (so it pastes as a
  picture anywhere), and keeps `<img alt>` in step with alt changes,
  including undo and collaborators' edits. Everything but its
  routing is one lazy chunk. The upstream request is written up in
  `docs/research/2026-11-22-hypermultimedia-2.4-u1-upstream-note.md`.
- **Headless:** `extensions/hyper-multimedia/asset-image-parse.ts`, the
  `asset:` image parse rules with no runtime imports, for the headless
  schema (P2.8a).

#### Changed

- **Schema:** `CLIENT_SCHEMA` is 3 ("knows asset refs"). The server's floor
  stays 2, so schema-2 bundles still connect and are counted as `low` in the
  per-minute `client_schema` log line. No deploy step.

### Live sharing P4.1 and P4.2a–d: the share server, dark

The server side of live sharing, in the Hocus process, shipped **dark**:
`HOCUS_SHARES` and `HOCUS_DELETE_ROUTE` default to off, and with both off
production behaves as before. The only visible difference is that
`/api/info`, `/api/shares…` and `/api/documents/…` on the Hocus host answer
404 instead of the health check's `ok`. No client code changes (editor chunk
+0 B).

#### Added

- **Sharing (P4.2a):** `lib/sharing/`, with these parts:
  - the `shares` table, created only when shares are on;
  - the `share:<uuid v4>` name validator, which also refuses the reserved
    `sync:` prefix (seam S6b);
  - no auto-create: a share document needs its row;
  - `MAX_TOTAL_SHARES` (2,000), counted apart from `MAX_TOTAL_DOCUMENTS`;
  - per-address (IPv4, IPv6 /64, and a larger shared budget per /48) and
    global hourly creation limits;
  - a share that stays `pending` for an hour stops counting toward the cap
    and is ended as `expired` on first contact;
  - each hash column is unique, so a create or reset that reuses a hash
    answers `409 hash_in_use`;
  - `created_ip_hash` (an HMAC), cleared 30 days after creation by an
    hourly sweep.

  The client generates every secret. The server mints only `share_id` and
  stores three distinct 32-byte SHA-256 hashes (seam S1). The token wire
  format is frozen in `lib/sharing/share-token.ts`, with test vectors.
- **Sharing (P4.2b):** `onAuthenticate` for `share:*`, active only with
  shares on. It looks up the row by `share_id`, compares with
  `timingSafeEqual`, and treats a view token as `readOnly`.
  - An unknown share, a wrong token and a share over its failed-token
    limit get the same refusal (`share_unavailable`, byte for byte), and an
    unknown share costs the same digest comparisons. Only token holders
    learn `sharing_stopped`, `link_reset`, `expired`, `removed` or
    `view_only`.
  - Failed tokens are counted per IPv4 address, IPv6 /64 and /48 (past the
    limit the address gets `busy`) and per existing `share_id` (past the
    limit its edit and view tokens are refused too, never its owner
    secret). Both tables evict their least recently used key when full,
    so neither stops counting nor refuses an address it has not seen.
    Clients must retry `share_unavailable` with backoff, never treat it as
    terminal.
  - A connection that joins while its share is stopped or made view-only
    is closed once connected.
  - A share ends 30 days after its last stored edit.
  - Viewers are marked in awareness (`viewer: true`, no cursor).
  - Share connections have their own per-IP cap
    (`SHARE_WS_CONNECTIONS_PER_IP`, 10, refused as `busy`), apart from the
    sandbox's cap.
  - Shares never get `document_activity` rows, so the sandbox retention
    purge never touches them.
- **Sharing (P4.2c):** owner endpoints, which need the owner secret as
  `Authorization: Bearer`:
  - `DELETE /api/shares/:id` (stop sharing)
  - `POST …/reset` (a new `share_id` from three new hashes; the old link
    ends as `link_reset`)
  - `POST …/view-only`

  Each closes the share's live connections. `GET …/status` takes any token
  of the share. CORS is limited to `HOCUS_SHARE_ORIGINS`. A mutation from
  any other `Origin` is refused. Bodies are JSON only, small, and unknown
  keys are refused. The endpoints are rate-limited per address and per
  IPv6 /48 (owner calls only per address, once the address is under its
  failed-token limit), before the origin check.
  `lineage` is a dashed UUID or 32 hex digits.
- **Sharing (P4.2d):** `GET /api/info` returns `apiVersion` 1,
  `serverVersion`, the schemas, `maxDocBytes`, `maxFrameBytes`, `yjsFormat`
  and `features.shares`. Share connections and creates require client
  schema ≥ 3 (`SHARE_SCHEMA_FLOOR`). `HOCUS_SHARES=on|readonly|off` is the
  kill switch.
- **Hocus (P4.1):** `DELETE /api/documents/:id` in the Hocus process
  (`lib/security/hocus-delete-route.ts`), behind `HOCUS_DELETE_ROUTE=on`.
  It keeps the Next.js route's contract and also refuses `share:*` and
  `sync:*` names. The Next.js route stays the live one; a test pins that it
  refuses those names too.
- **Tests:** unit tests for the config defaults, the token format, the
  store, the auth refusal matrix and the HTTP API. Hocus integration tests
  (`tests/unit/scripts/hocus-shares.test.ts`) cover:
  - dark by default;
  - edit and view tokens, guesses and the schema floor;
  - viewer awareness;
  - stop and view-only;
  - the separate share connection cap;
  - the server never receiving, storing or logging a raw link secret.

#### Changed

- **Security:** `readJsonBody` and `withBusyRetry` moved to
  `lib/security/json-body.ts`, so Hocus doesn't import `next/server`.
  `http-route-guards` re-exports them.
- **Security:** `countNonSystemDocuments` skips `share:*` names.

**Deploy:** nothing to do. Leave `HOCUS_SHARES` and `HOCUS_DELETE_ROUTE`
unset. Turning P4.1 on later is its own step: route `DELETE
/api/documents/*` on `tiny.docs.plus` to Hocus in Traefik, set
`HOCUS_DELETE_ROUTE=on`, restart with `--update-env`, and run the close-tab
e2e suite on staging. Shares stay off until Gate 4.

### Comments core (P4.9), dark

The data model, anchoring and re-anchoring for comments (spec
`2026-11-16-comments-design.md` §4–§6, §8–§10), with no visible UI: the
web sandbox and the Playground never take comments, and
`canComment()` is off unless `NEXT_PUBLIC_COMMENTS=on`. The editor chunk
group grows about 140 B gz (P4.9's 150 B line in the D23 ledger, v1
contract A19); the lazy comments chunk is about 5.3 KB gz and its host
chunk about 1.2 KB. `mountComments`, which nothing imports yet, is not in
that figure: it measured +414 B gz with a throwaway import, and P4.10
needs a ledger decision for it. No schema or protocol change; no Deploy
note. `NEXT_PUBLIC_COMMENTS` (default off) and the browser's
`tinydocy-author` device secret are in the README's build-time table.

#### Added

- **Comments:** `lib/comments/` holds the flat `comments` Y.Map model, its
  client limits, cleaning, live byte measure, the per-entry check the
  server validator (P4.2f-2) builds on, the store (every write one
  `transact` outside the editor's undo stack, gated by `canComment()`
  before it runs), anchors (Yjs relative positions with a previous-pair
  fallback) and re-anchoring by the editing client.
- **Comments:** the lazy chunk (`extensions/comments/`) keeps each
  thread's range, re-anchors after local structural edits, re-resolves
  after remote ones, draws open threads in the decoration host's new
  `comments` layer and shows a failing anchor as Detached only after
  1.5 s. Undo (local or a collaborator's) brings a deleted thread back
  for every client; the re-anchor runs in a microtask, before any
  collaborator's update, and one pass is one Yjs update.
  `mountComments` loads it for a document that takes comments; no page
  mounts it yet.
- **Comments:** the author id is per document (SEC-002): HMAC-SHA-256 of
  the document's lineage under a device secret that never leaves the
  browser. `listThreads(ydoc)` lists a bare Y.Doc's threads, Detached
  ones and orphaned keys for repair, without writing.
- **Actions:** `comment.add`, which the bubble, palette and menus will
  call. It is offered only in an editor marked with `setCommentGate`, so
  it never appears on the web.
- **Editor:** `moveSection` names the moved slice in a `sectionMove` meta,
  so comments shift the ranges inside it instead of collapsing them.
- **Tests:** the anchor fuzz (2,000 cases; 50,000 in the stress probe),
  three-client convergence (headless, and through live editors and their
  controllers with undo, redo and held-back updates), client-server
  agreement (including offline catch-up and `comments_full` recovery)
  and view-only silence. The `perf` Playwright typing case with 300
  threads is written but skipped unless `PERF_COMMENTS=1`.

### Desktop P2.6e: the library port on SQLite

P2.7b's `LibraryIndex` port now persists on the desktop SQLite library,
through the storage worker. Nothing in the app uses it yet: the
composition root (P2.5) wires it in.

#### Added

- **Desktop:** `lib/platform/desktop/library-index-rpc.ts`, `RpcLibraryIndex`:
  - It loads the sidebar, the Trash list and the saved list choices into a
    snapshot.
  - It applies each port operation to the snapshot at once, then persists it
    over `call(op, args)` on one serial chain. The same code runs over the
    worker or in-process.
  - Changes not yet saved are reapplied after every reload. A refused write
    reloads what storage holds.
  - It follows the worker's `index_changed` feed with a full reload, skipping
    its own changes.
  - `rename` goes through an injected `renameTitle`, which edits the title
    heading in a session: the title has one writer (G4).
- **Desktop:** storage worker ops for the port: folders, folder Trash, tags,
  pins, Manual order, list choices, the Trash list, lazy snippets, title and
  heading search, `putDerived` and backlinks.
- **Tests:** P2.7b's `LibraryIndex` contract runs on SQLite in two places:
  - on `bun:sqlite` in `bun test`, with `settle` and `reopen`;
  - on `node:sqlite` in the Electron worker, in the soak's `contract` case,
    through a small `bun:test` shim.
- **Tests:** soak case T21, the storage half: 10,000 documents with 200,000
  links and 100,000 headings. It measures:
  - the sidebar's SQL time and its round trip through the worker;
  - backlinks queued behind a `putDerived`;
  - title search against Quick Open's 16 ms budget.

### Desktop P2.6d: library format 2 and the relationship layer

The desktop library moves to format 2, the offline data-model revision's
schema (`docs/superpowers/specs/2026-11-22-offline-data-model-revision.md`,
§3 and §4), in one forward step from format 1. Nothing outside the desktop
storage worker uses it yet; P2.6e persists P2.7b's library port on it.

#### Added

- **Desktop:** `desktop/storage/engine/format-2.ts`, the 1→2 step:
  - It rebuilds `folders`, `docs` and `tags` with foreign keys, CHECKs, the
    folder Trash columns, `head_seq`/`derived_seq` staleness and normalized
    `title_key`/`name_key`.
  - It adds `links`, `doc_headings`, `blobs` and `doc_blobs`, the index each
    named query needs, and triggers: `link_key` and `lineage` are frozen,
    `head_seq` only rises, and a folder can't become its own ancestor.
  - `updates` and `snapshots` are never rebuilt.
- **Desktop:** the migration runner's rebuild mode (§3.1):
  - a read-only preflight refuses bad format-1 rows and writes nothing;
  - `foreign_keys` is turned off before `BEGIN` and asserted;
  - the `updates` row count, bytes and hash are checked before and after;
  - `foreign_key_check` runs before `COMMIT`;
  - `foreign_keys` is back on, and asserted, in a `finally`.

  New libraries start at format 1 and run the same step.
- **Desktop:** engine operations (§4.2):
  - folders: create, rename and move, with the depth limit;
  - folder Trash, restore and purge by trash group; a restore whose old
    parent has moved too deep for the subtree goes to the root;
  - new and imported documents show in Recent at once;
  - tags: create, rename, merge, add and remove by `tagNameKey`;
  - duplicate, and backup restore that never changes identity;
  - `derive.put`, with row caps, control stripping, freshness against
    `head_seq` and worker-computed hashes;
  - pins, Manual order, list views, the Trash list, lazy snippets and
    prefix search on titles and headings.
- **Desktop:** a `quick_check` that throws on a damaged file opens the
  library read-only as `corrupt` instead of failing to open.
- **Desktop:** a 32 MiB per-document cap (D-O3): growth is refused with
  `document_too_large`, which isn't retryable, and deletions still pass.
- **Desktop:** compaction checks that the new snapshot dominates what it
  replaces (I10). New libraries use `auto_vacuum = INCREMENTAL`, and a
  compaction that leaves more than 25% free pages gives them back.
- **Desktop:** `secure_delete = FAST`, a WAL truncate after each purge, and
  pre-migration copies deleted after 7 clean opens (SEC-005).
- **Desktop:** the daily copy uses an explicit table order, checks
  `foreign_key_check` and turns foreign keys back on.
- **Tests:** the migration and engine-operation suites, the §3.5 query-plan
  checks, and soak cases T20 (storage half), T23, T24 and T24b.

#### Changed

- **Desktop:** the title has one writer, the content (G4): the engine's
  `renameDoc` and `moveDoc` are gone (`moveItems` replaces `moveDoc`).
  `modified_at` changes only with content (D-O5).
- **Platform:** `DOC_STORE_ERROR_CODES` gains `document_too_large`, which
  isn't retryable. When an append is refused at the cap, the batcher halts:
  no retry loop runs, and the refused batch and everything after it stay
  queued, never dropped. Every `flush()` rejects with the refusal instead of
  waiting, so close, re-open and quit never hang. `local-session` makes the
  document read-only with `readOnlyReason: "document_too_large"`. The open
  Y.Doc still holds every edit, and "Copy into a new tab" carries them.
  Duplicate copies stored state, which doesn't have them. Any other
  non-retryable refusal halts the same way, except a transient `forbidden`
  during a worker restart.
- **Docs:** the architecture spec allows `lib/search/normalize.ts` and
  `lib/library/tag-rules.ts` into the storage code, and records how format 2
  was built.

### Web library: new documents join Recent at once (dark)

`createLibraryDoc` sets `opened_at` to the creation time, so a document the
user creates, or later imports, is in Recent (`by_opened`) at once instead
of only after it is first opened. The W2 "As built" notes record this and
the other coordinator decisions of 2026-11-22. Nothing in the web app
imports the library, so the web build is unchanged.

**Deploy:** none.

### CI: sharded e2e, a perf job, one gate check, docs-only skip

The Playwright suite runs in parallel, so CI on a pull request or `main`
takes about 7.5 minutes instead of about 27 (median of the last five green
`main` runs, 19.7 to 31.6 min). Required check names are unchanged.

#### Changed

- **CI:** the `chromium` and `library` projects run in three shards
  (`Playwright shard N/3`, `--retries=1`, about 6 min each; every shard
  starts the library's Bun harness), and the typing budget in its own
  job on its own runner (`Playwright perf (typing budget)`, `--no-deps`, one
  worker, about 5 min).
- **CI:** `Playwright (Chromium)`, the required check, always runs. It merges
  the shards' and perf's blob reports (failures are annotated at their file
  and line; the HTML report is uploaded on failure) and passes only if all
  of them passed.
- **CI:** a pull request that changes only `docs/**` or Markdown files (none
  under `desktop/**`) skips the shards, perf and the `desktop` job, and
  `Playwright (Chromium)` passes with a notice. Pushes, the merge queue and manual runs always run
  everything.
- **Tests:** `tests/unit/ci/ci-workflow.test.ts` checks the shards, the
  gate's `needs` and `if`, and runs the docs-only and verdict scripts.

**Deploy:** none. Each CI run now uses about seven jobs instead of two; the
merge queue's build concurrency (runbook) is set with that in mind.

### Hover-preview pixel test no longer races the swatch's leave timer

`action-preview.spec.ts`'s "previews exactly what applying renders" cases
(the table header ones most often) failed about 40% of runs locally and on
both attempts of some CI runs. Moving the pointer off the swatch schedules the
preview's clear after the 80 ms dwell; applying had already removed the
preview, so the test drew its own "applied" render before that clear ran,
and the clear erased it mid-capture (the blurred selection's tint then showed,
about 900 pixels). Test only; no app or Deploy change.

#### Fixed

- **Tests:** before drawing the applied render, the test waits for a page
  timer of the same dwell (`PREVIEW_DWELL_MS`), which fires after the
  pending clear. 40 repeats: no pixel failures (11 of 24 before).

### Nightly back to green: offline shell, palette budget, soak

The nightly had failed on every run since 2026-11-16. Three independent
causes: two fixed in the app, and the soak's filter journey now judges
commands apart from typing (owner's decision).

#### Fixed

- **Offline:** a document is saved on the device at its first server sync,
  not 750 ms later. The tab list could already be on the device, so a reload
  offline in that window showed the tab bar over an editor that never
  loaded, with no message (the nightly's flaky "offline shell" test).
- **Offline:** files a first visit loads before the service worker controls
  the page (the editor chunk among them) are now stored in its static cache:
  the page hands the worker its loaded `/_next/static` URLs once it takes
  control, and then any that were still in flight then (files that did not
  pass through the worker, `workerStart` 0). Before, offline reopening relied
  on the browser's HTTP cache; with that evicted it showed "Something went
  wrong" instead of the editor.
- **Palette:** the first Alt+/ loads 13.4 KB gz again (contract A7: 20 KB),
  down from 24.4 KB. The identity dialog's own chunk (#126/#129) moved the
  shared `Dialog` out of the first-load bundle, so the palette now fetches
  it; that tipped a palette already at 20,475 B. The fix removes dead weight
  instead: cmdk builds its unused `Command.Dialog` from Radix Dialog at module
  level, so all of Radix Dialog (focus scope, dismissable layer, scroll lock)
  rode in the palette chunk. `@radix-ui/react-dialog`, which only cmdk
  depends on, is aliased to a stub (`lib/cmdk-radix-dialog-stub.ts`).

#### Changed

- **Tests:** the `pwa` offline tests clear the browser's HTTP cache before
  going offline, so only the service worker can serve the app; a new test
  checks that every static file the first visit loaded ends up in its cache,
  and the offline shell test waits for the device copy and asserts the
  editor's title, not any `h1` (the error page has one).
- **Nightly:** the palette budget step writes to its own output folder, so
  it no longer deletes the pwa step's traces when both fail.
- **Soak:** the `filter-lifecycle` journey judges its typing at 100 ms and
  its commands (Mod+Shift+F to open the filter bar, Enter to commit a
  filter) apart at 200 ms, INP's "good" bound. Its p95 was decided by those
  six events, each a full editor-shell re-render costing 90–170 ms under
  `next dev` on a runner, so it swung between 64 and 168 ms on one commit;
  typing stayed at 40–72 ms. Moving the filter state out of the shell is a
  tracked follow-up. Journeys log their slowest events with the step each
  fell in and its input delay, processing and presentation times
  (`tests/TESTING.md`, "Soak journeys").

### Languages L0: translation-ready foundation (docs, glossary, i18n groundwork)

PR L0 of the languages design (`2026-11-16-languages-rtl-design.md` §9),
with the unwired groundwork of L1a. Nothing in the app imports the new
modules, so the web app, its English copy and the editor chunk are
unchanged (0 B).

#### Added

- **i18n:** `lib/i18n/` with the eager `t()` (`t-core.ts`: lookup, `{name}`,
  interface locale and `dir`; client-side state, set once at boot), the
  eager direction helper (`dir.ts`: `dirOf` from the locale's likely
  script, so `ku-Arab` is right to left), the lazy ICU MessageFormat 1
  subset (`format.ts`: plural with CLDR categories, select, number, date,
  time, rich tags; `selectordinal` and nested plurals refused; its `t()`
  shows English when a translation fails to parse), BCP 47 matching and
  native names (`locale.ts`, lazy only), bidi helpers (`isolate.ts`,
  including `stripBidiControls` for filenames) and the registry render
  boundary (`registry-labels.ts`; keywords split on `,` `،` `、` `，`).
  English stays in code and needs no catalog.
- **i18n:** `bun run i18n:extract` writes `locales/en/<ns>.json` from `t()`
  calls and the action registry's labels and keywords (88 messages today,
  in `actions.json`), skips `t(` in comments, and fails on imports of
  `t-core` or `format` that would hide calls (relative paths, `t as x`,
  `import *`, re-exports, dynamic imports); `bun run i18n:check` checks
  freshness, ICU syntax, placeholders, plural categories, banned literals
  (⌘ ⌥ ⇧ ⌃, `Ctrl+`, straight double quotes), `core` simplicity (no ICU
  apostrophe escapes either), translations filed under their own
  namespace and reserved shortcuts (Shift+Space); `bun run i18n:pseudo`
  builds `en-XA` and `ar-XB` into the git-ignored `locales/pseudo/`.
- **i18n:** `tests/unit/i18n/catalog-check.test.ts` runs the check in
  `bun run test`, so **changing an action's label or keywords in
  `lib/editor-actions` now needs `bun run i18n:extract`** in the same
  commit. `editor-chunk-imports.test.ts` keeps the formatter, `Intl`
  helpers, `locale.ts` and catalogs out of the editor chunk, and pins
  `t-core` and `registry-labels` to `dir.ts` alone.
- **i18n:** `NEXT_PUBLIC_PSEUDO_LOCALES=1` lists the pseudo-locales; it is
  off by default, never set in production, and nothing reads it yet.
- **Docs:** `locales/glossary.md` (fixed terms per language, seeded from UX
  §9.2) and the L0 amendments: UX §9.4 copy rules, §4.6 RTL keyboard notes,
  §2.4 casing `select` and `.lproj`, §14 RTL checks for S1; preferences
  §5.4 RTL letter spacing, §5.13 script fallback faces, §5.15 `firefox`;
  details E9 Arabic-script and Hebrew folding and §14 `ar-XB` gallery;
  comments §11.2 sides follow the interface; toolbar contract A19.

### Web library W2: the IndexedDB storage engine (dark)

The storage core of My documents, the personal library stored in the
browser (spec `2026-11-16-web-library-design.md` §2, PR W2). It lands dark:
nothing in the web app imports it, `NEXT_PUBLIC_LIBRARY` defaults to off,
and the web build is unchanged: every JS and CSS file under
`.next/static` matches a build of `main` at `903b5c8` (apart from the
build's version string), the editor chunk group measures 393,820 B gz on
both (+0 B, 1,207 B under the fence), and no built file contains the
library. W2 is not done: `IdbDocumentIndex` is still open, and the
contract suite in three browsers and the `perf` comparison are deferred to
the CI session's Q7 job (spec §2.2, "Still open for W2").

#### Added

- **Web library:** `IdbDocStore`, the `DocStore` port over a new IndexedDB
  database `tinydocy-library` (schema version 1, every store the library
  will need, including the image store and Live seams). Every content write
  is one `durability: "strict"` transaction that settles on commit; a full
  disk or any other abort rejects with a retryable error and writes
  nothing, so the batcher keeps the batch and retries it in order.
- **Web library:** version 1 takes the desktop's format 2 data model
  (offline data-model revision §3.6): the derived `links` and `headings`
  stores, `head_seq`, `derived_seq`, `links_hash`, `headings_hash`,
  `title_key` and a numeric `stale` sentinel (`by_stale`) on documents,
  folder trash groups, snake_case `doc_blobs`, `''` for every nullable
  index key part, the `pre-v<n>` copy name, an eviction sentinel with its
  `localStorage` marker, and the `library.json` field lists
  (`lib/library-format/fields.ts`).
- **Web library:** compaction that stays safe with any number of tabs
  writing the same document (W-D3): it merges into the stored snapshot and
  deletes only the rows its own session applied, and returns another tab's
  snapshot as `foreign` for `local-session` to apply.
- **Web library:** compaction treats `foreign` as apply-then-ack: until a
  later compaction's state covers it, each compaction merges the stored
  snapshot again, so a caller that drops `foreign` loses nothing.
- **Web library:** opening handles an upgrade in another tab (close hooks,
  close, "Reload"), a blocked upgrade and its clearing
  (`library_upgrade_unblocked`), a newer database or `format_version`
  (read-only), and a browser that won't store anything (never a silent
  fallback to memory). Close hooks get 5 s together and may throw without
  an unhandled rejection. `IdbDocStore.dispose()` unregisters its close
  hook and forgets every open document, also one still loading. After an
  upgrade in another tab, a reload is the only recovery; the contract W4
  must wire up (register the session drain as a close hook) is tested.
- **Web library:** `persist()`, `persisted()` and `estimate()` helpers with
  the §2.6–§2.7 rules (silent requests on Chromium and Safari only, every
  iOS browser counted as Safari, also in iPadOS desktop mode, the 10 GiB
  Chromium quota report
  ignored), and the `NEXT_PUBLIC_LIBRARY` switch, which never deletes the
  library.
- **Tests:** the shared `DocStore` contract suite on `IdbDocStore` under
  `fake-indexeddb` (new dev dependency), a seeded multi-writer compaction
  property test (2,000 runs from seed 1 on every PR, about 21 s;
  `LIBRARY_PROPERTY_RUNS`, `LIBRARY_PROPERTY_BASE_SEED`,
  `LIBRARY_PROPERTY_SEED`, Yjs client ids from the seed), quota fault
  injection through `local-session`, the exact version 1 schema and an
  upgrade of a populated library, web library import boundaries, and a
  check that no import, static or dynamic, from `app/`, `components/`,
  `hooks/`, `extensions/`, `lib/`, `scripts/` or `types/` resolves into the
  library.
- **CI:** the nightly `library-property` job runs the property test at
  50,000 runs, seeded from the run id.

#### Changed

- **Spec:** a web library append bumps `meta.rev` only when it changes the
  title or snippet; `modified_at` and `size_bytes` never do, and neither
  does compaction. `IdbDocumentIndex` also reloads its snapshot on
  `pageshow` from bfcache and when the tab becomes visible (spec §2.2).
- **Spec:** the image store's web `doc_blobs` and `blobs` rows are
  snake_case, as on desktop.

### Test infrastructure: seeded fixtures and the nightly streak tracker

Test strategy Q1 and Q5 (`2026-11-16-test-release-strategy.md` §1.6, §3).
Scripts and tests only: no app, server or workflow change, and the editor
chunk is unchanged (0 B).

#### Added

- **Fixtures:** `bun scripts/fixtures/generate.ts --set <name> --seed <n>
  --out <dir>` builds the §3.2 sets from a seed it prints first
  (`SEED=<n>` replays): `library-s`, `library-1k`, `library-10k` (written
  through the storage engine), `doc-large`, `doc-near-cap` (1.9 MiB of Yjs
  state), `doc-images`, `doc-rtl`, `doc-legacy`, `exif` and `hostile`. Each
  set writes a `manifest.json`; `--list` names the sets still waiting on
  unmerged work (comments, preferences, the web library, the asset store,
  `.tinydoc`), and `--cache-key` prints a hash of every module the
  generators import (a unit test walks the imports so the list can't fall
  behind). A set folder that already holds files is refused unless `--force`
  empties it; bad input prints one line and exits 2. `FIXTURES_FULL_SIZE=1`
  (off by default) adds the slow full-size replay tests (12 MP photos,
  `library-1k`, `library-10k`). The `doc-images` photos are PNGs with an
  `eXIf` block, not JPEGs; each is written to disk as it is drawn.
- **Nightly streak:** `bun scripts/nightly-streak.ts` reads the scheduled
  runs of `nightly.yml` (and `nightly-desktop.yml` once it exists) with
  read-only `gh` calls and prints the §1.6 streak per gate as Markdown for
  the pinned streak issue: green, red and void days, the one re-run per void
  run, at most 2 void days per streak, and "not running yet" for a gate
  whose job sets no nightly job carries. A job set counts only when every
  job carrying its label finished `success` (a skipped job or matrix leg
  doesn't), a day missing a run of either gating workflow is void, and the
  setup steps that void a run are pinned against the workflow files by a
  unit test.

#### Changed

- **Tests:** `generateLargeDocument` and `generateRandomDocument` take an
  optional seeded `random`; callers that pass none keep `Math.random`.

### Desktop P2.7b: list views, sort, filter and tags

The library's list views for desktop and the web library (D3), in
`components/library/`, on top of P2.7a's sidebar. The web sandbox doesn't
use them: nothing in the web build imports `components/library` or
`lib/library`.

#### Added

- **Platform:** `LibraryIndex` gains tags (`tags`, `addTag`, `removeTag`,
  `createTag`, `renameTag`, `mergeTags`; unique by `tagNameKey`, the shared
  search normalizer, so case, accents and digit shapes don't make a new
  tag; 40 characters, 20 per document), list choices per place (`listViews`,
  `setListView`; a folder's map to `folders.sort`, `view` and `"group"`,
  the rest to `meta`), Manual order inside a folder (`moveInFolder`,
  `docs.sort_key`), the Trash list (`trash`: documents and folder units,
  newest first), one `trashGroup` per trashed folder's subtree, and list
  metadata on entries (`modifiedAt`, `snippet`, `tagIds`, `sortKey`).
  Modified counts content edits only (D-O5), sibling folders may share a
  name (D-O6), and `rename` on
  a `LibraryIndex` is documented as editing the title heading through a
  session, never the stored title (offline data-model revision §4.2). `MemoryDocumentIndex` implements them and the
  shared contract suite covers them for P2.6's `IpcDocumentIndex` and W2's
  `IdbDocumentIndex`.
- **Library:** list views for Recent, Pinned, the Library root, a folder,
  a tag and Trash, as an ARIA grid with one tab stop: sort by Title,
  Modified, Created, Opened or Manual (pin order in Pinned), List or
  Preview (title plus a 2-line snippet), group by date (Today, Yesterday,
  This week, This month, Earlier) or by folder, all kept per folder. The
  tree keeps sorting by title. Lists are windowed (first paint of a
  folder's list 33 ms at 1,000 documents and 45 ms at 10,000 on a
  production build; targets 100 and 300 ms). P2.7a's sidebar tree is not
  windowed yet: expanding a folder of 10,000 documents there takes about
  2.6 s. Arrow, Home/End and Page keys, Shift to extend, Space,
  ⌘A, Enter (a folder opens its list), F2, ⌘⌫ / Delete, ⌘Z, Shift+F10,
  type-to-select, and ⌥⌘↑ / ⌥⌘↓ in a Manual folder.
- **Library:** the filter bar: ⌘F while a list has focus, matching titles,
  tags and folder names through the shared normalizer, never body text
  (D24); a tag filter that combines tags with AND; and a Modified date
  range. It is per window and not saved.
- **Library:** the Tags section in the sidebar (collapsed, no counts),
  each tag opening a list of its documents; F2 renames a tag everywhere,
  and a name another tag has asks "Merge “plans” into “planning”?" with
  Cancel focused.
- **Library:** the Trash list with Restore (row menu, Shift+F10, or the
  header button), "Restored “Q4 plan” to Drafts." in the pill, and the
  UX §5.2 empty states. Delete Forever and Empty Trash come with P2.8.
- **Tests:** `library-lists.spec.ts` (UX §8.3 item 4, list keys, filter,
  per-folder choices, Manual order, tags, axe in both themes and RTL) and
  `library-lists-speed.spec.ts` on the harness, which now seeds large
  libraries (`?seed=10000`), a Trash (`?trash=1`) and builds production
  React with `LIBRARY_HARNESS_PROD=1`.

### Security: the web editor links only to https, http and mailto

The Hyperlink extension's own check is a denylist (`javascript:`, `data:`,
`vbscript:`, `file:`, `blob:`), so a pasted or collaborator-delivered (Yjs)
link to `ms-msdt:`, `search-ms:`, `smb:`, `vscode:` or any other OS protocol
handler stayed a live `<a href>` that Mod-click, middle-click or the
browser's "Open link" handed to the OS. The editor now allows only
`https:`, `http:` and `mailto:` (editor chunk group +145 B gz, CSS
unchanged).

#### Security

- **Editor:** `isWebLink` is the editor's `isAllowedUri`, so commands,
  autolink, paste rules and every open the extension makes refuse any other
  scheme. `LinkPolicyHyperlink` applies the same option where the extension
  skips it: a pasted `<a href>` off the policy keeps its text and loses the
  link, and a stored one (Yjs, older documents) renders with no `href`, so
  it can't be followed at all.
- **Editor:** the scheme is checked after leading whitespace only; a
  scheme split by whitespace or led by a control character is refused.
- **Editor:** pasted link titles are dropped (a tooltip a stranger chose).
  Titles already in a document still render.

#### Changed

- **Editor:** links that worked before and are now refused (none is used by
  the app itself): `tel:` (including bare E.164 numbers, which no longer
  autolink), `sms:`, `ftp:`/`ftps:`, the extension's app-scheme catalog
  (`whatsapp:`, `tg:`, `zoommtg:`, `msteams:`, `slack:`, `spotify:`,
  `vscode:`…), relative links (`#anchor`, `/path`, `./x`, `?q`) and
  protocol-relative `//host` links. The link form shows its error for them;
  existing ones stay as text that looks like a link but does not open.
- **Docs:** search-linking spec §4.4 and §4.8 say what the sandbox now does
  with a `tinydocy:` link; `docs/upstream/extension-hyperlink-allowuri-parse.md`
  is a ready-to-file issue for the extension.
- **Build:** the details spec's editor-chunk ledger (§1 rule 5) and the
  chunk script record "#168 security allowlist: +145 B", a security
  exemption outside LK1's line (coordinator-approved 2026-11-22). The
  fence still passes, so it is unchanged.

### Desktop P2.9c-1: the page engine (text size, width, spacing, reading mode)

Pages now take their text size, width and spacing from preferences, through
`<html>` attributes and CSS variables, on the web and on desktop
(preferences design §5, owner answers Q1, Q2 and Q4). Browsers that used
TinyDocy before keep today's exact look (`classic`) until they change a
setting; a pixel test against `main` proves it. New browsers get the new
Default page: 16 px text, a 33 em line (a 624 px card) and 1.6 line
spacing. There are no controls yet: the Page popover, the palette entries
and Settings arrive with P2.9c-2 and W13. Against `main` at `84a9458`, the editor chunk group grows by 109 B gz
(394,127 B; the ledger's smart-quotes line is 150 B). The first load grows
by 537 B gz of JavaScript (`PageFrame`) and 475 B gz of CSS (the Default
card, the docking threshold and the contrast set). The store and the
page-text rules load later. The boot script grows from 600 B to 2,445 B
(352 B to 1,212 B gzipped) per HTML response.

#### Added

- **Page:** `lib/prefs/` holds the schema (text sizes 14–32 px in rem,
  widths Narrow 30 em, Standard 33 em, Wide 46 em and Full, spacing
  Compact, Normal and Relaxed), the web store over new `tinydocy-ui`
  slots (`page`, `a11y`, `spellcheck`, `smartQuotes`, `rememberPlace`)
  and the attribute applier. They load in a lazy runtime that `PageFrame`
  starts once the page is idle, which keeps `<html>` in step across tabs
  and with the OS contrast setting.
- **Page:** `styles/_page.scss` holds what the first paint needs: the
  Default card, the skeleton's width and outline column, the docking
  threshold and increased contrast. `_page-text.scss` holds the knobs, the
  document text's rules, reading mode and the motion override; it loads
  next to the editor, which waits for it.
- **Page:** boot script v2 (`lib/prefs/boot-script.ts`, replacing
  `lib/theme-boot.ts`) decides the theme and the page look from one
  storage snapshot before first paint. Its allowlists are generated from
  the schema, a parity test runs it against `resolveBoot()` over 224
  payloads, and `BOOT_SCRIPT_SHA256` is its CSP source for the desktop
  shell; `bun run build:desktop` fails if an exported page inlines any
  other string.
- **Page:** `PageFrame` wraps the editor and its skeleton, on the web
  and in the desktop root. It decides whether the outline docks: when
  the main area is at least the card plus 302 px wide, which CSS computes
  from the card's own variables (`--page-dock-min`): 950 px in `classic`,
  as before; 926 px for Default; Full never docks.
- **Page:** reading mode, per tab and never stored (`data-reading` on
  `<html>`): the document is read-only through the editor's `readOnly`
  prop and the toolbar hides. It emits no Yjs update.
- **Writing:** a smart-quotes switch (owner Q2). Typography's input rules
  read `data-smart-quotes`, so turning it off rebuilds nothing; code
  blocks and inline code never curl. A spellcheck switch through
  `<html spellcheck="false">`. A Remember my place switch that gates the
  continue position and forgets stored places when turned off.
- **Accessibility:** Increase contrast and Reduce motion overrides for the
  web (owner Q4, `data-contrast`, `data-motion`). The high-contrast token
  set also follows the OS setting (`prefers-contrast: more`) outside
  `classic`: the boot script and the runtime set `data-contrast` for it.

#### Changed

- **Page:** every paragraph renders at one size, including table cells,
  list items and blockquotes (the Default page fixes the old 15/16 px mix).
  Lists, cells and headings read the page's line spacing.
- **Headings:** HeadingScale writes `--hd-size` in twelfths of
  `--hd-unit` (1 em of the page's text size by default), so headings
  follow Text size; `classic` sets it to 16 px and keeps the old pt sizes
  at any browser text size.
- **Outline:** `PageFrame` alone decides docking, before the first paint;
  the outline panel's fixed 949 px breakpoint is gone.
- **Skeleton:** the loading card takes the same width as the editor card,
  so the page doesn't jump when the editor arrives.

No schema or protocol change; no Deploy note.

### Desktop P2.5: the Electron shell

The desktop app now has a shell: an Electron main process, a sandboxed
preload and an unsigned internal build for macOS, Windows and Linux. It
serves the desktop export on `app://tinydocy` and stores documents through
the storage worker. Nothing changes on the web.

#### Added

- **Desktop:** the typed bridge. `desktop/shared/ipc-contract.ts` declares
  each call (`app.hello`, `app.flushed`, `doc.open`, `doc.append`,
  `doc.compact`, `doc.close`, `doc.flush`, `index.create`) and event
  (`app.flushRequested`, `index.changed`) once, with the guard main runs on
  it. The preload exposes `window.tinydocy` (`build`, `invoke`, `on`) and
  nothing else. Main refuses calls until a window's preload has said hello
  with the same build.
- **Desktop:** the main process (`desktop/main/`):
  - serves the export through the `app://tinydocy` handler with a CSP built
    per page (inline-script hashes, Tiptap's stylesheet by hash, no
    `'unsafe-inline'` scripts, `img-src 'self'`, no X hosts);
  - shows each window on `ready-to-show` over a background that matches
    the OS theme, sandboxed, with no page zoom, reload or DevTools;
  - refuses navigation away from the app origin and `window.open` (an
    `https` link opens in the system browser) and denies permissions by
    default;
  - sets YouTube's Referer to the website's origin;
  - holds the single-instance lock, and filters `argv` and `open-file` to
    `tinydocy://`, `tinydocy://local/<uuid>` and existing `.md`, `.html`
    and `.tinydoc` files (import is P2.8);
  - keeps the open-document registry: opening a document that another
    window holds focuses that window;
  - starts the storage worker beside the first window, restarts it after a
    crash (at most 3 times a minute, replaying the registry), and is
    otherwise read-only.
- **Desktop:** quitting never waits on the page (#106). Main ignores
  `beforeunload` vetoes and asks each window to flush through the bridge
  (at most 3 s). It then shuts the worker down (at most 2 s) and exits; a
  watchdog guarantees the exit.
- **Desktop:** the unsigned internal build (`desktop/build/`): DMG, NSIS
  installer, `.deb` and AppImage. Fuses: `RunAsNode` off, `NodeOptions`
  off, cookie encryption on, ASAR integrity on (Electron enforces it on
  macOS and Windows only), app only from the ASAR. `check-fuses.ts` reads
  them back from the installed binary.
- **Tests:** the `electron` Playwright project runs against the installed
  app on all three OSes (`desktop-shell.yml`, also nightly). It covers the
  D-A12 checks, the bridge, the registry, the refusals and the quit. Unit
  tests cover the guards and the `argv` filter (both fuzzed), the
  registry, the handlers, the supervisor and the quit coordinator.

- **Desktop:** the packaged renderer opens documents from local storage:
  `DesktopRoot` puts `local-session` over `IpcDocStore`
  (`createRpcDocStore` over `window.tinydocy`). A window gets its document
  from main; one opened with none gets this install's default document
  until the library UI (P2.7).

#### Security (review of #135)

- **Desktop:** two build flavors. The **release** flavor (installers) has
  the inspect fuse off and compiles every test hook out (a build check
  refuses a release bundle that names one). The **test** flavor (unpacked,
  never shipped) keeps the hooks and the inspector for Playwright.
- **Desktop:** Windows registers `tinydocy://` as `… -- "%1"`; a link with
  `--inspect=9229` after it opens no inspector (checked on the installed
  release app on all three OSes).
- **Desktop:** only the app's own top frame can send an `https` link to
  the system browser, at most 3 per window per 10 s; embed frames and an
  unknown focused frame are refused. Downloads and device choosers
  (Bluetooth, HID, serial, USB) are refused.
- **Desktop:** every response from `app://tinydocy` carries a CSP (a
  minimal one for non-HTML, SVG sandboxed); symlinks are never served,
  and a renderer export containing one fails the build.
- **Desktop:** a `tinydocy://local/<uuid>` link opens a window only for a
  document that exists, at most 5 new windows per 10 s; CSP reports from
  a page are capped per window; a renderer may append only `local` and
  `migration` updates, and `schemaTo` only with `migration`.
- **Desktop:** the sync URL baked into `connect-src` must be a bare
  `ws:`/`wss:` origin (`wss:` for release). On Windows the library lives
  under `%LOCALAPPDATA%\TinyDocy`.
- **Desktop:** the Linux spellcheck guard is installed on every session as
  it is created. An offline spec reads Chromium's net-log for a whole
  session and finds nothing leaving the machine; the only entry besides
  loopback is Chromium's IPv6 reachability probe, which sends no packet.

#### Changed

- **Desktop:** the D-A12 smoke serves its fixture on `app://tinydocy` with
  the shell's path rules. A test keeps every Electron pin at 45.3.2.
- **Desktop:** Linux spellcheck stays off until dictionaries can be
  delivered without a network download (#100). Turning it off alone still
  let Chromium download a dictionary from Google, so Linux also sets no
  spellcheck languages and a closed loopback download URL; a spec fails
  on any spellcheck event. macOS and Windows use the OS spellchecker.

### Docs: smart chips for document links

A design, approved by the owner on 2026-11-22 (C1–C9). Nothing in the app
changes.

#### Added

- **Docs:** §4.2a "Smart chips" in
  `docs/superpowers/specs/2026-11-16-search-linking-design.md`. It specifies
  an inline `docChip { href, label }` node whose title is resolved only when
  it renders and never written. It covers the DOM and accessible name per
  state, the keys, the card, inserting from ⌘K, "/" and paste, conversion
  both ways, exports, bytes and schema, tests, and nine owner decisions
  (C1–C9). The LK2 row grows to M–L, about 5.5 days.
- **Docs:** a self-contained clickable prototype,
  `docs/design/2026-11-22-smart-chips-prototype.html`, with an Accessibility
  panel showing each element's role, name and state, and 39 headless
  screenshots in `docs/design/2026-11-22-smart-chips/`.

#### Changed

- **Polish round (2026-11-22):** one accessibility-first pass, C1–C9
  unchanged. The states follow the approved linking decisions Q4–Q7: one
  Not available state, `FileMinus` for In Trash, and a card that is the Q7
  preview, whose default focus never lands on Remove Link. The suffix is
  inline (IME-safe, exact names), chip paint fits a 15/1.15 line, the card
  and picker reflow at 320 px, and paste never writes the key. It also adds
  reading-mode preview keys, undo-step and announcement rules, and the tests
  that go with them. The screenshots are re-taken (57 numbered, Chromium,
  Firefox and WebKit) with 11 before/after pairs.
- **Chip colour and corner (2026-11-22):** a per-device Chip colour preference (C10, pending the owner's sign-off: six colours, Blue by default, set as `data-chip-color` before first paint, +0 B to the editor chunk) and the smaller `--radius-sm` corner, with a colour grid scene and screenshots 58–67 and `p12`.

### Link card redesign for document links and smart chips (docs only)

A design proposal, pending owner approval. Nothing in the app changes, so there is no Deploy note.

#### Added

- **Spec §4.5a "Link card (hover and preview)"** in `docs/superpowers/specs/2026-11-16-search-linking-design.md`. It is the card that opens on a document link or a smart chip: a hover card for the pointer, a preview dialog for click, Mod-K and Alt+Enter, and a sheet for a long-press on phones. All three share one body, and the card stays 20rem wide on every surface.
  - It covers the anatomy, tokens, type, spacing, states, copy, motion, keyboard and timing (WCAG 1.4.13), ARIA, phone and right to left.
  - Its acceptance criteria include 16 anti-slop design rules: no gradients, blur, emoji, pills, decorative icons or shimmer; one elevation token; the app's popover radius; type does the hierarchy.
  - It lists the §4.5, §4.6, §8 and §4.2a lines to update on approval, and six owner decisions (L1–L6).
- **Prototype** `docs/design/2026-11-22-link-card-prototype.html`. It is fully self-contained (Inter and its lucide icons are inlined) and has every state in light and dark, right to left, phone and reduced motion. It also has a working "Try it" paragraph and computed Anti-slop checklist and Accessibility panels.
- **Screenshots** in `docs/design/2026-11-22-link-card/`, including side by sides of the #163 and #167 cards and the new one.
- **Revised after the owner's review (2026-11-22):** the state icon leads the title row and actions carry icons again; the hover card and the dialog show only Open, Copy Link and ⋯, with every other action in ⋯ and listed on the phone sheet (decision L2, superseding §4.2a's visible edit group).

### Desktop P2.8a: headless schema, Markdown export and safe file names

The first part of plan P2.8: the parts that need no Electron shell. Nothing in the web app imports them yet. The web build is unchanged against `main` at `903b5c8`: the editor chunk group is identical (393,820 B gz), and so are 98 of the 99 chunk files. The 99th is the Hocuspocus provider chunk, which embeds the build's commit SHA. Its raw size is equal, and the gzipped size moves by about 1 B on every commit.

#### Added

- **Headless schema** (`lib/headless/`): the editor's ProseMirror schema built from its schema extensions, with no view, DOM, React or collaboration plugins.
  - It converts a Y.Doc to ProseMirror and back through `@tiptap/y-tiptap`. Reading never writes to the Y.Doc, and an unknown node or mark name throws instead of being dropped.
  - It runs in Bun, in a `worker_thread` and in a browser bundle.
  - Tests compare it with the editor's schema (names, content, groups, attribute defaults, mark order) and keep it free of `components/`, React, Hocuspocus, DOMPurify, lowlight and Mermaid.
  - Markdown export, the import engine (IM1) and the web library's export (W7) share it.
- **Markdown export:** `exportMarkdown(ydoc, { tags, createdAt, modifiedAt })` writes front matter (title, tags, ISO dates), then the body.
  - The front matter is JSON-quoted, so a hostile title stays one YAML scalar.
  - The body escapes literal Markdown syntax: line starts, `==`, code fences and inline code that hold backticks.
  - The node and mark mapping and every degradation are in `docs/design/2026-11-22-markdown-mapping.md`. Colours, font sizes, paragraph and heading alignment, link titles and embed options are dropped. Line breaks in headings become spaces. Letter and roman list numbers become digits. Merged table cells are unmerged in place.
  - Only the document fragment and the metadata passed in reach the file: comments and secrets never do.
- **Markdown import (first piece of IM1):** `importMarkdown(text)` reads the title (front matter, then a leading H1, then the file name), tags (capped at 40 characters and 20 per document), and dates.
  - A restricted front matter reader accepts string scalars and flat lists only. It refuses anchors, aliases, tags, block scalars and nested maps, and caps the block at 64 KiB.
  - Round-trip tests export then import every editor fixture plus an all-nodes document, and expect exactly the documented losses.
- **Safe file names** (`lib/filenames.ts`): titles become names that work on macOS, Windows and Linux.
  - Separators, `<>:"|?*`, control, bidi and zero-width characters are removed. So are leading dots, trailing dots and spaces, and `..`.
  - Windows device names (`CON`, `nul.tar.gz`, `COM¹`) get a `_`.
  - Names are cut at a grapheme boundary to 255 UTF-8 bytes, and relative paths are kept to 240 characters.
  - Collisions get ` (2)`, compared without regard to case or Unicode normalisation.
  - A property test runs 1,000 hostile titles.

### Typing-latency check judges paired rounds

`performance.spec.ts` failed on clean runs about once in twenty: across 63 CI
results the toolbar-on/off ratio of the two arms' median p95s had an sd of
0.051 around 1.02, so the 10% budget sat about 2 sd out. It failed before
P2.2 as well (1.26 and 1.20 on branches without it); P2.2 did not shift it
(median ratio 1.00 with it). Test only; no Deploy note.

#### Changed

- **Tests:** the verdict is the median of the per-round on/off ratios (each
  round types both arms back to back, which cancels the runner's drift: sd
  0.037 on the same 63 runs). The 10% budget is unchanged.
- **Tests:** a run over budget after `PERF_ROUNDS` (7) runs
  `PERF_EXTRA_ROUNDS` more (default 7, `0` disables) and is judged on all of
  them, so a noisy draw gets a second look and a real regression still fails.

### The editor no longer imports the sandbox status chip

`components/document-editor/` no longer reaches `collab-session` through the
status chip, so the desktop graph won't load it from there (desktop
architecture §3.3). The web looks and loads the same: the chip still paints in
the same commit as the editor (12 cold loads on a production build, median
0.0 ms apart, as on `main`) and no new chunk is made. No schema or protocol
change; no Deploy note.

#### Changed

- **Editor:** `DocumentEditor` takes the connection and identity chip as a
  `statusChip` prop, still shown only with a provider. The web sandbox's root,
  `components/editor-app/sandbox-document-editor.tsx`, wraps the editor in the
  sandbox `DocSession` and passes `CollabStatusGroup`; `EditorApp` lazy-loads
  it in place of the editor, so the chip stays in the editor's chunk group.
- **Tests:** the editor import-boundary test has no exceptions left (the
  `user-identity-button.tsx` entry P2.1c listed is gone).
- **Bytes:** the editor chunk group grows by 198 B gz on `main` after P2.1c
  (about 100 B of code; the rest is the minifier re-ranking names in the
  editor's hoisted module); the app shell grows by 1 B. The D23 ledger
  (details §1 rule 5) gains a 198 B line for it, and the fence rises by
  exactly that, to `main` + 2,053 B.

### Desktop P2.4b: the dev bridge, the desktop root and the `local` project

The desktop renderer now opens a document from storage. Under a
desktop-target `next dev` with `NEXT_PUBLIC_DESKTOP_BRIDGE=dev`, storage is a
dev storage host on `MemoryDocLibrary` reached over a loopback socket, with no
Hocus. The web build is unchanged: its route table, client chunks, pages and
`sw.js` match the P2.1c baseline apart from Next's build id.

#### Added

- `components/desktop/desktop-root.tsx`, the desktop composition root. It
  puts `local-session` over `createRpcDocStore` into `DocSessionProvider` and
  opens one document (`?doc=`, until the library UI). It saves on blur, hide
  and pagehide. `app/page.desktop.tsx` loads it with `ssr: false`.
- The dev bridge. `lib/platform/desktop/dev-bridge.ts` is the renderer's
  `call`, typed against P2.6's `DocStoreCalls`. `desktop/dev/storage-host.ts`
  is the host.
  - The host listens on 127.0.0.1 only, with a random token and an origin
    check, and never runs in production.
  - Each connection is one window: one holder per document, released when it
    closes. Requests run in order.
  - `lib/platform/desktop/dev-bridge-wire.ts` is the binary codec.
  - Errors cross as `{ code, retryable }`, like the real IPC: no exception
    message reaches the renderer, and unknown failures are `internal`.
  - `DesktopRoot` retries `already_open` for about 500 ms, because a reload's
    new connection can beat the old one's release.
  - `next.config.ts` refuses a desktop production build with
    `NEXT_PUBLIC_DESKTOP_BRIDGE=dev`.
  - P2.1's `DocStore` contract passes through the whole path.
  - Architecture §11 lists how the bridge differs from the IPC path, so a
    green `local` run is not read as proof of it.
- The `local` Playwright project: one storage host per worker. An edit survives
  a reload, the only sockets are the dev server's and the host's, and an X post
  renders as the link card.
- A `desktop` CI job builds the export on Linux and runs the `desktop` and
  `local` projects, with no retries for `local`. The nightly copy is
  removed.

#### Changed

- **Desktop routes are an allowlist.** The desktop target's `pageExtensions`
  are `["desktop.tsx", "desktop.ts"]`. Its routes are the root page plus
  re-exports of the layout, the error page and `/about`.
  - This retires P2.4a's move-aside: nothing is parked for the export, and
    `next.config.ts` no longer guards against parked files.
  - The alternatives were measured and rejected. A `page.desktop.tsx` beside
    `page.tsx` loses to it silently. Branching `page.tsx` on the flag pulls
    desktop chunks into the web build.
- The export check also fails on the dev bridge's marker string
  (architecture §11 release check).
- `next.config.ts` always defines `NEXT_PUBLIC_DESKTOP_BRIDGE`, so release
  builds drop the bridge's branch.
- The `desktop` project no longer needs Hocus. The X link card test moved to
  `local`, because a release export has no storage until P2.5.

### Docs: offline data model revision (format 2)

Design only; nothing changes for users and there is no deploy step.

#### Added

- **Specs:** `docs/superpowers/specs/2026-11-22-offline-data-model-revision.md`.
  It contains:
  - the verdict on the offline goal;
  - library format 2 as one forward migration: FKs, CHECKs, `links`,
    `doc_headings`, `blobs`, `doc_blobs`, and `head_seq`/`derived_seq`
    staleness;
  - the relationship invariants and the repair job;
  - the long-document policy and benchmarks T20–T25;
  - the offline feature matrix;
  - new plan rows: P2.6d–f, LK4a, LJ1, P2.5b, B0, OF1, OF2;
  - instructions for the work in progress;
  - owner decisions D-O1–D-O8.

#### Changed

- **Specs:** the desktop local-first plan §3 points to the revision.

### Design: document links UX review (LK1)

A review of the linking UX for LK1 (document links core) by the Head of
Engineering, senior staff, UI and accessibility lenses, with a clickable
prototype for the owner's design review. Documentation only; no app or server
change.

#### Added

- **Docs:**
  - `docs/design/2026-11-22-document-links-prototype.html`: document, web and
    broken links in text; the link states; the preview popover; following,
    arrival and Back; the first-time hint and the consent-window line; and,
    as LK2 and LK4 previews, the ⌘K picker with heading links, the hovercard
    and Linked from. Switches for each owner decision, theme, direction,
    width, mode and reduced motion.
  - 41 headless screenshots in `docs/design/2026-11-22-document-links/`.
  - `docs/superpowers/specs/2026-11-16-search-linking-design.md`: amendments
    to §4.2, §4.3, §4.5, §4.6, §5, §7, §8 and §10–§12 and owner questions
    Q4–Q10, marked
    "Proposed, pending owner approval (2026-11-22)".
- **Finding:** with the link icon as `display: inline-block` (the hyperlink
  package's default), a line can break between the icon and the link's first
  word (18–28% of widths in headless Chromium, LTR and RTL). An inline,
  `nowrap` icon span with a word joiner after the svg never split.

### Desktop P2.1c: the editor opens documents through `DocSession`

`use-yjs-document` now opens documents through the `DocSession` its
composition root provides, instead of importing `collab-session`. The web
provides the sandbox adapter, which wraps `collab-session` unchanged, so
nothing changes for users. The adapter loads with the lazy editor chunk,
not on first load (first load −32 B gz, editor chunk group +275 B gz). The
desktop and library roots will provide `local-session`.

#### Added

- **Platform:** `lib/platform/doc-session-context.tsx`
  (`DocSessionProvider`, `useDocSession`) and
  `lib/platform/web/sandbox-doc-session.ts` (`sandboxDocSession`, the
  sandbox `DocSession` over `collab-session`).
- **Editor:** `components/editor-app/sandbox-document-editor.tsx`, the web
  wrapper that `EditorApp` loads lazily in place of `DocumentEditor`: the
  editor under the sandbox `DocSession`.
- **Tests:** an import-boundary test that neither the hook nor any module in
  `components/document-editor/` loads `collab-session` or a platform
  adapter. One known path remains for P2.2: `CollabStatusGroup` is imported
  statically and its connection status reads `collab-session`.

#### Changed

- **Editor:** `use-yjs-document` returns the same fields as before, now read
  from the `DocSession` handle (`ydoc` and `awareness` are `undefined`, not
  `null`, before the first open).
- **Build:** the D23 editor-chunk ledger gains P2.1c's measured 275 B line
  (K14's P2.1 allowance), and `EDITOR_CHUNK_LEDGER_BYTES` rises by exactly
  that, from 1,580 B to 1,855 B, so the fence is `main` + 1,855 B.
- **Tests:** `FakeClock.advance` (`tests/helpers/platform-fakes.ts`) drains
  promise callbacks instead of waiting on real `setTimeout(0)` macrotasks, so
  the batcher's simulated-kill property test no longer depends on machine
  load (8 s at load average 50 before, 0.25 s now) and no longer flakes
  against the 5 s timeout.
- **Tests:** the SIGKILL batcher test kills its child once at least 10
  tokens are past the 1 s window and it is still typing, instead of at a
  fixed time, so a slow CI runner makes the run longer rather than failing
  its "enough typed" check.
- **Editor:** the read-only notice compares `ReadOnlyReason` strings, and its
  Reload button saves through `DocSession.flush()` (on the web, the same
  device-copy flush as before) before reloading.

### Desktop P2.7a: files sidebar, Quick Open and Move to…

The library's files sidebar for desktop and the web library (D3), in
`components/library/`, driven by a `LibraryIndex`. The web sandbox doesn't
use it: the web build is unchanged (every JS and CSS chunk identical to
`main`; first load and editor chunk +0 B).

#### Added

- **Platform:** `LibraryIndex` extends the `DocumentIndex` port with
  folders (4 levels), all-or-none moves that refuse a folder into its own
  subtree, pins in their own order, `markOpened`, and a folder trashed and
  restored as one unit (to the root when its parent is gone).
  `GlobalTabsIndex` stays a plain `DocumentIndex`. `MemoryDocumentIndex`
  implements it, and the shared contract suite covers it for P2.6's
  `IpcDocumentIndex` and W2's `IdbDocumentIndex`.
- **Search:** `lib/search/normalize.ts`, the one metadata normalizer
  (D-A8): case, Latin, Arabic and Hebrew marks, tatweel, Arabic yeh and kaf
  to Persian, Persian and Arabic-Indic digits to ASCII, with an offset map
  so highlights keep the original text. `lib/search/match.ts` matches word
  prefixes before substrings.
- **Library:** the files sidebar (Search, Recent, Pinned, the Library tree,
  Trash), an APG tree with one tab stop, multi-select, type-ahead, F2
  rename, Move to Trash (⌘⌫ / Delete) and file-operation undo (⌘Z, 20
  steps), Shift+F10 row menus, and pointer drag and drop with
  spring-loaded folders (700 ms, or Space). Move to… lists recent
  destinations first and keeps refused folders visible with the reason.
  Quick Open searches titles and folder names only (D24), shows the folder
  path, offers Create when nothing matches, and opens in a new tab with
  ⌘Enter. Right-to-left sidebars mirror, ← and → included. New Document
  goes into the folder that has focus in the sidebar, else the root.
  Document renames go through the host's `onRenameDocument`, so desktop and
  the web library can edit the title heading (details spec §2.3).
- **Focus:** `lib/region-focus.ts` moves between regions with F6 /
  Shift+F6 and returns to the last focused element of each.
- **Tests:** the `library` Playwright project runs the keyboard checklist,
  folder refusals, drag and drop, RTL keys and axe on a Bun harness
  (`tests/harness/library`, `bun run harness:library`); CI starts it in
  the e2e job. Unit tests cover the normalizer, the matcher, folder and
  drop rules, tree rows, keys, the undo stack and F6 regions; the import
  boundary test keeps the library UI free of sandbox, desktop, editor and
  test code.

#### Changed

- **Build:** `app/globals.css` leaves `components/library` and
  `tests/harness` out of Tailwind's sources; the library styles itself in
  plain CSS on the shadcn tokens, shipped only with the components.

### Retention purge: on

The daily `editor-purge` run now deletes. Four dry runs in production
(2026-11-19 to 2026-11-22, 03:17) each listed the same 2 documents idle for
more than 30 days (`staleTotal` 2), no closed documents past 7 days and no
expired tombstones.

#### Changed

- **Ops:** `PURGE_MODE` is `on` for `editor-purge` in `ecosystem.config.cjs`.
  Each run first backs the database up to `backups/` (`db-first.sqlite` kept
  forever, dated copies 14 days) and deletes nothing if the backup fails.

**Deploy:** nothing to do by hand. The automatic deploy registers the new env
without purging; the next 03:17 run writes `db-first.sqlite` and does the
first real purge. To stop it: set `PURGE_MODE` back to `dry-run` or `off` in a
pull request, or `bunx pm2@6.0.14 stop editor-purge` on the host.

### CI: `main` runs are never cancelled; merge queue support

A merge on `main` no longer cancels the previous commit's CI run, which left
that commit undeployed (29f6faf and e64ae84). CI also runs in the merge queue,
so the owner can require it on `main`. No app change.

#### Changed

- **CI:** only pull request runs are cancelled by a newer push. A started run
  on `main` always finishes and can deploy; runs queue in commit order, and
  when several merges land together the newest commit's run waits and
  deploys everything before it.
- **CI:** a `merge_group` trigger. Merge queue runs never deploy (Deploy acts
  only on CI runs from a push to `main`).
- **Tests:** `tests/unit/ci/ci-workflow.test.ts` pins the triggers, the
  no-cancel rule and the two required check names;
  `workflow-permissions.test.ts` requires explicit read-only permissions on
  every job of a `pull_request` or `merge_group` workflow.

**Deploy:** none. **Owner (once):** to turn the merge queue on, add
**Require merge queue** to the **Protect main** ruleset as
`docs/operations/deploy-runbook.md` → *Turning the merge queue on*
describes; the required checks keep their names.

### Desktop: no partial daily copy left after a quit on Windows

On Windows, a quit during a daily copy could leave
`daily/library-<date>.sqlite.partial` behind. The copy thread was stopped
with `terminate()`, which skips its cleanup, so its SQLite handle could still
hold the file when shutdown tried to delete it. Windows won't delete an open
file, and nothing retried.

#### Fixed

- **Desktop:** quit now asks the copy thread to stop. At its next batch the
  thread rolls back, closes its connection and the read-only attach, and only
  then exits; `terminate()` is the fallback after 500 ms. The partial file is
  then deleted with retries for about 420 ms, inside the 2 s shutdown budget.
  The previous copies are never touched.
- **Desktop:** the storage host's deletes retry briefly on `EBUSY`. Opening a
  library still succeeds when a partial can't be deleted yet; the next open
  removes it.
- **Tests:** T4-copy runs 30 times on `windows-latest`. Every quit must land
  during a copy, and every copy must be stopped with its partial deleted.

### Docs: Phase 2 status, and the runbook and AGENTS.md brought up to date

Documentation only; no app or server change.

#### Added

- **Docs:** `docs/superpowers/plans/2026-11-22-phase-2-status.md`. It
  records:
  - where each Phase 2 row stands;
  - the decisions made while executing it: the daily-copy design, the
    editor-chunk ledger lines and the 0 B rule, the bubble redesign
    rulings, landing dark;
  - how work merges;
  - what waits on the owner;
  - the head-of-engineering estimates.

  The design spec's Phase 2 heading links to it.

#### Changed

- **Docs:** the deploy runbook records that automatic deploys and the
  retention purge are on in production, and that over a non-login SSH
  command PM2 runs as `~/.bun/bin/bunx`.
- **Docs:** `AGENTS.md` records:
  - the desktop and local-first layering: the ports, contract suites,
    storage worker, desktop export, library UI and landing dark;
  - the editor-chunk budget rule;
  - the batch-and-wait merge practice;
  - the Node 14 `install_deps` shim on the host;
  - the purge state.

### Selection bubble P0: a plugin-free controller and a first-line anchor

The selection bubble no longer registers a ProseMirror plugin from its lazy
chunk, and it anchors to the line it belongs to (spec
`2026-11-17-bubble-and-quick-insert-design.md` §12.1, v1 contract A18). The
editor chunk group is unchanged (393,465 B gz, −1 B against `main` at
`29f6faf`, 1,287 B under the P2.2 fence), and the
bubble chunk shrinks from 12,238 B to 9,798 B gz (−2,440 B).

#### Changed

- **Bubble:** a `BubbleController` per editor shows, hides and positions the
  bubble instead of Tiptap's `BubbleMenu`, so the bubble chunk landing no
  longer rebuilds all 29 plugin views. The DOM contract is unchanged: one
  `[data-smart-bubble]` root, appended to the scroll container on show and
  removed on hide.
- **Bubble:** it anchors to the first selected line that shows, not to the
  box between the selection's two ends: a selection that wraps onto the
  next line is centred on its selected part of the first line, not the
  middle of the column, and one that starts at the end of a paragraph
  anchors to the next line's text, never to a whole block. Below the text,
  it stays in view when the selection runs past the bottom of the window.
- **Bubble:** Esc on a bubble item plays the 90 ms exit fade before the
  bubble goes; a re-shown bubble never flashes at its old position.

#### Fixed

- **Bubble:** select all (⌘A / Ctrl+A) shows the bubble, under the first
  visible line; a whitespace-only selection shows none.

### Desktop P2.6 decision 5: daily copies never hold up a save or a quit

A daily `VACUUM INTO` on the storage worker blocked every save behind it, for
up to 9 s on a Windows runner. That included the quit flush, so a quit during
a copy could drop the final batch of edits. The copy now runs in its own
thread and can be stopped.

#### Changed

- **Desktop:** the daily copy (`desktop/storage/engine/copy-library.ts`)
  - copies the library in batches of at most 256 rows or about 4 MiB, from
    one read-only snapshot, inside one transaction;
  - creates the schema verbatim and copies `sqlite_sequence`,
    `user_version` and `application_id`;
  - checks row counts and `integrity_check` before the copy is renamed into
    place, then runs a passive WAL checkpoint;
  - on failure, keeps the previous copies and records `daily_copy_failed`.
- **Desktop:** the storage worker runs that copy in a second thread
  (`desktop/storage/copy-worker.ts`), so saves never wait on it. On quit it
  stops the copy in milliseconds and deletes the partial file; the previous
  copy stays. Opening the library sweeps any partial copy left behind.
- **Tests:** soak case `T4-copy` quits during a copy on all three OSes. T8
  compares the copy's time and size with `VACUUM INTO`'s on the year-end
  library. A unit test restores a copy and runs the `DocStore` contract on it.
- **Docs:** the architecture spec records the quit budget (3 s flush, then
  2 s worker shutdown), the batched copy, and `utilityProcess` as the
  upgrade path once P2.5 exists.

### Desktop P2.6: the library storage worker

The SQLite engine behind the desktop library, where documents, folders and
tags live, and the `worker_thread` that runs it inside Electron main (D-A1).
Nothing in the web app or its build uses it yet; P2.5's shell starts the
worker and P2.7 builds the files sidebar on it.

#### Added

- **Desktop:** `desktop/storage/engine/`, with no `node:`, `bun:` or
  Electron imports, behind a `SqliteDriver` seam (`node:sqlite` in the
  worker, `bun:sqlite` in tests and the dev host):
  - the format-1 schema, so the Local release needs no later migration:
    `docs` (lineage and a `NOT NULL` `link_key` minted at insert, `kind`, the
    list columns), `folders`, `tags`, `doc_tags`, `doc_view(doc_id, width,
    place, remote_images)`, `import_sources`, `snapshots` and `updates` with
    an `AUTOINCREMENT` seq;
  - the open order: cloud-synced folders refused, `library.lock` with a pid
    check, WAL with `synchronous=FULL` (`fullfsync` on macOS), and the
    `format_version` guard before any write, so a newer library opens
    read-only and untouched; `quick_check` after an unclean exit;
  - format migrations with a `VACUUM INTO` copy first (2 kept), one
    transaction per step, and read-only on failure;
  - appends and renderer-driven compaction in one transaction each, with
    one window per document (`already_open`, `forbidden`, `document_open`);
  - documents, folders, tags, Trash (emptied after 30 days) and the sidebar
    snapshot, with a change feed: every change the sidebar shows, appends
    included, moves `rev`, and the worker sends `index_changed` with the
    changed rows;
  - a daily `VACUUM INTO` copy on the first idle moment, keeping 7, and a
    reader for restoring one document from a day;
  - shutdown for the quit flush: WAL checkpoint, `unclean_exit` cleared,
    lock released.
- **Desktop:** `desktop/storage/worker.ts` and `client.ts`: the worker
  answers main one request at a time with `Result` envelopes and transferred
  bytes; the client rejects pending calls with `worker_restarting` if the
  worker dies and ends with a 2 s shutdown.
- **Platform:** `lib/doc-migrations/` (the open-time migration hook list,
  empty so far, and `checkImport`, which refuses an import that is too
  large, isn't Yjs, or carries a node, mark or root this build doesn't
  know) and `lib/platform/desktop/rpc-doc-store.ts` (`DocStore` over worker
  replies, for `IpcDocStore`).
- **Tests:** P2.1's shared `DocStore` contract on the engine, on
  `bun:sqlite` under `bun test` and on `node:sqlite` inside the Electron
  worker; engine suites (open, content, index and its change feed, daily
  copies, codes, and a property test of random appends, compactions,
  crashes and reopens); the import-boundary test's storage rows; and
  `tests/load/desktop-durability-soak.ts` with its Electron harness in
  `desktop/storage-harness/` for soak cases T1–T6 and T8.
- **CI:** `desktop-storage-soak.yml` on macOS, Windows and Linux: 20 kills
  per case on pull requests that touch storage, 200 nightly or with the
  `storage-soak-full` label. `bun run typecheck` also checks the new
  `tsconfig.desktop-node.json`.

#### Changed

- **Docs:** the desktop architecture spec records where P2.6 put the engine
  and the harness, the worker-side registry check and `claim`, the
  import-boundary allowance for `lib/schema-names.ts`, and that T7 is covered
  by `local-session`'s tests, not the storage soak.

### Editor without a provider; WriteGate; the editor-chunk fence (P2.2)

Desktop Phase 2, P2.2. The web editor behaves as before: it still gets its
provider, and nothing passes the new read-only prop. The editor chunk goes
from +15,284 B to +15,578 B (+294 B of P2.2's 300 B line in the D23 ledger),
and the budget drops from 23.5 KB to +16,864 B (`main` plus the 1,580 B
ledger), leaving 1,286 B for the ledger's other lines. No schema or protocol
change; no Deploy note.

#### Added

- **Editor:** `DocumentEditor` takes the session's Awareness and accepts no
  provider. With none, the connection chip isn't rendered and no socket
  opens. Carets use the Awareness directly, and the extension list depends
  on it rather than on the provider, so attaching a provider later never
  rebuilds the extensions (no `setOptions`).
- **Editor:** `WriteGate` (`extensions/write-gate/`), a `filterTransaction`
  plugin over a ref. With the new `readOnly` prop, no local ProseMirror
  change reaches the document, including the writes plugins make when a
  document opens. Changes from collaborators still apply. The schema
  guard's repair writes Yjs directly and is not gated yet; it must be when
  something first sets `readOnly`.
- **Editor:** the decoration host (`extensions/decoration-host/`): declared
  layers each get a plugin holding a `DecorationSet`, set by the meta-only
  `setDecorationLayer` command, either mapped or cleared on document
  changes. No layer is declared yet; comments and Find will declare theirs.

#### Changed

- **Build:** `scripts/check-editor-chunk-size.ts` budget is `main` at
  P2.2 plus the D23 ledger (+16,864 B), and it prints exact bytes.

### Desktop renderer export (P2.4)

`bun run build:desktop` builds the desktop renderer: the static export the
Electron shell will load. The web build is unchanged. Its route table, client
chunks (names and sizes), manifests and every page apart from `/icon`'s URL
match `main`. The `/icon?<hash>` cache-buster changes because `app/icon.tsx`
gained `dynamic = "force-static"`; the PNG is byte-identical.

#### Added

- `bun run build:desktop` (`scripts/build-desktop.ts`) writes `out/` with
  `NEXT_PUBLIC_APP_TARGET=desktop` and `output: "export"`. Desktop routes:
  `/`, `/about`, `/_not-found`, `/icon`. It fails if a web-only route, a web
  metadata tag or the Windows segment layout (#103) reaches `out/`.
- `desktop/shared/export-paths.ts`: the `app://` protocol handler's path rules
  for P2.5. `/about` maps to `about.html`, RSC `.txt` files keep their
  exported names, and the extension-less `/icon` is `image/png`. Unknown
  types and traversal are refused. `scripts/serve-desktop-export.ts` serves
  `out/` with them for tests.
- The `desktop` Playwright project runs on the export instead of `next start`.
  It checks that every request the renderer makes is answered and none goes
  to a web-only route. Nightly runs it on Linux (`desktop-renderer`).

#### Changed

- Web-only route handlers are `route.web.ts(x)` (`app/api/**`, `llms.txt`,
  `pwa-icons/[id]`). `next.config.ts` switches `pageExtensions`, `output` and
  `headers()` on the target flag.
- The export parks the five web metadata files and the `/privacy` and
  `/offline` pages in `.desktop-export-parked/` for the build and puts them
  back, as spike #115 measured is required. Renaming the pages would drop
  their font preload on the web: Next 16.4.6 looks up `page.web` in a font
  manifest keyed `page`.
- `next.config.ts` refuses a web build while anything is parked.
- The desktop build never registers the service worker, whose precache lists
  `/privacy` (#117 follow-up).

### Design: selection bubble and quick insert

A draft design for the owner's review: a fuller one-row selection bubble, a
caret-local way to insert blocks, amendments to the "/" menu (Suggested, an
inline hint, a footer), and a phone Insert sheet. Documentation only; no app
or server change.

#### Added

- **Docs:**
  - `docs/superpowers/specs/2026-11-17-bubble-and-quick-insert-design.md`:
    the audit of today's bubble, Insert, "/" and phone surfaces; research
    across eight editors (two rounds of owner references, including Notion's
    panel and "/" menu) and the platform guidance; the proposed design with
    owner decisions O1–O12; and a phased plan.
  - `docs/design/2026-11-17-bubble-quick-insert-prototype.html`: a clickable
    prototype with a switch for each decision, theme, RTL, reduced motion and
    device.
  - Screenshots of today's UI and of the prototype in
    `docs/design/2026-11-17-bubble-quick-insert/`.
- **Finding:** the lazy selection bubble mounts Tiptap's React `<BubbleMenu>`,
  which calls `registerPlugin` from a lazy chunk. When the chunk lands it
  rebuilds every plugin view (29 of 29 measured), after the editor is already
  interactive. The spec's phase 0 replaces it.

### Desktop P2.1b: `local-session`, the batcher and `MemoryDocStore`

The second half of desktop plan P2.1: the platform-neutral storage path that
desktop and the web library share, behind the P2.1a ports. Nothing in the web
app uses it yet; `lib/collab-session.ts` is unchanged.

#### Added

- **Platform:** `lib/platform/local-session.ts`, the `DocSession` over a
  `DocStore`: load with no timeout, hydrate (never appended), migration hook
  before ready, deferred release (1 s), then flush, compact and close. Edits
  made before the content loads are kept, `flush()` also covers sessions
  that are closing, a refused load is retried on the next open, and
  unreadable content or a failing migration is reported (`corrupt`,
  `migration_failed`) with the schema advanced only past finished steps.
- **Platform:** `lib/platform/batcher.ts`: appends 250 ms after the last
  update or 1 s after the first, one append in flight per document, failed
  appends retried in order with backoff (2 s doubling to 60 s) and never
  skipped, save health (`failing`, `behind` past 4 MiB), and the compaction
  trigger (500 rows or 1 MiB since the snapshot).
- **Platform:** `lib/platform/memory-doc-store.ts`, the in-memory `DocStore`
  (one client per document, `failNext`, load and write delays) for tests and
  the dev bridge.
- **Tests:** the `DocStore` contract suite (`tests/helpers/doc-store-contract.ts`),
  written as runner-neutral cases so P2.6 can run it on SQLite and inside
  Electron; it passes on `MemoryDocStore`. A real-process SIGKILL test and a
  fake-clock property test show a kill loses only the last second of typing.

### Desktop P2.1a: `DocSession` and `DocStore` port types

The first half of desktop plan P2.1: the types the editor, the storage worker
and the web library code against. Types and one error class only; nothing
imports them yet, so the web app is unchanged.

#### Added

- **Platform:** `lib/platform/doc-session.ts` (`DocSession`, `DocHandle`,
  `DocHandleState`, `ReadOnlyReason`, and the `HYDRATE_ORIGIN`,
  `STORAGE_ORIGIN` and `MIGRATION_ORIGIN` transaction origins) and
  `lib/platform/doc-store.ts` (`DocStore`, `LoadedDoc`, `AppendRecord`,
  `CompactResult`, `UPDATE_ORIGINS`, and `DocStoreError` with the
  architecture §9 storage codes plus the web library's `quota_exceeded`).

#### Changed

- **Docs:** the desktop architecture spec now puts each port in its own file
  under `lib/platform/` (no `ports.ts`), and records P2.1's amendments to the
  port shapes. `DocStore.compact` resolves with `{ foreign }` for the web
  library's merge-into-snapshot compaction; the web library design notes it.

### Desktop P2.3: the tab list behind a `DocumentIndex` port (#122)

The shared tab list now sits behind a `DocumentIndex` port, so the desktop
library (SQLite) and the web library (IndexedDB) can serve the same list
later. Tab behaviour is unchanged: the tab e2e specs pass without changes.

#### Added

- **Platform:** `lib/platform/document-index.ts`, the `DocumentIndex` port:
  `snapshot()` (`rev`, `ready`, `items`), `subscribe()` with `load` and
  `change` events, `create`, `rename`, `move`, `trash`, `restore` and
  `destroy`. The active tab stays per window, outside the port.
- **Tests:** one contract suite (`tests/unit/platform/`) runs on
  `MemoryDocumentIndex` (`tests/helpers/memory-document-index.ts`) and on the
  web implementation. Web-only tests cover Playground, bootstrap and
  poisoned entries.

#### Changed

- **Tabs:** `GlobalTabsIndex` (`lib/platform/web/global-tabs-index.ts`) now
  holds the `global-tabs` Y.Doc logic: the bootstrap and legacy migration,
  sanitized reads, rename, reorder, soft close (forgetting the device copy)
  and restore. `useSyncedTabs` is its React adapter. It keeps the active tab,
  the title debounce, the tab cap, the confirmations and the Undo pill.
- **Tabs:** the legacy-list migration keeps the stored active tab id when it
  clears the old list, because the hook now reads that id after the seed.
- **Tabs:** first-load JS grows 564 B gz (319,253 B against 318,689 B on
  `next start`). The editor chunk is unchanged.

### CSS icons as files, so the desktop CSP needs no `data:` images

The eight `data:image/svg+xml` icons in the stylesheets (seven unique) would be
blocked by the desktop app's `img-src 'self'` (#102). They now ship as files.

#### Changed

- **Icons:** the phone bar's context-slot icons (Heading, Code, Table, Media),
  the checklist tick and the heading drag grip are SVG files beside their
  stylesheets. The bundler serves them as hashed `/_next/static/media/*.svg`
  (`image/svg+xml`), so they look the same in both themes. The drag grip is
  now one mask tinted per theme, and draws in the system text colour under
  forced colours.
- **Offline:** when the service worker stores a stylesheet, it also stores
  the `/_next/static` files the sheet references, so CSS icons draw offline
  even before they were first shown.
- **Tests:** a unit test fails if a stylesheet uses a `data:` URL again or
  points a relative `url()` at a missing file.

The web CSP keeps `data:` in `img-src`: images inserted into documents are
stored as `data:` URLs.

### Dark links on highlighted text

Links inside highlighted text are readable in dark mode (#104).

#### Fixed

- Dark-mode document links are lighter: `#93c5fd` instead of `#5b9cf2`. On the
  ten highlight colours they now read at 4.60–6.55:1 instead of 2.95–4.21:1
  (yellow is the lowest), and at 10.98:1 on the page and 9.94:1 on cards.
  Light mode is unchanged (4.54–5.65:1 on highlights). Links keep their
  underline.
- `token-contrast.test.ts` and `link-underlines.spec.ts` check every highlight
  × link pair in both themes against 4.5:1.

### Windows export spike: where the desktop renderer is built

This decides #103 and fixes #111, two Windows problems in building the desktop
renderer (the Next.js static export). Documentation only; no app or server
change.

#### Added

- **Docs:** `docs/research/2026-11-17-spike-windows-export.md` and its
  evidence in `docs/research/spike-evidence/windows-export/`, including a
  draft upstream comment for vercel/next.js#85374 (not posted).
  - On Windows, Next 16.4.6 and 16.5 canary write segment-prefetch files
    into `__next.<segment>/` directories, so prefetch 404s.
  - The renderer is therefore built once on Linux and packaged on every OS.
  - Parking the web-only metadata files inside the checkout fixes `EXDEV`
    on Windows runners.

#### Changed

- **Docs:** the desktop architecture §3.1 and the test and release strategy
  §2.4 now say:
  - The renderer is exported once, on Linux.
  - The stage step refuses a Windows-built `out/`.
  - The metadata move-aside stays in Phase 2, with leftover recovery.

### Tests: run 500-heading perf and soak documents at production's 2 MiB cap

A 500-heading flat document (`generateLargeDocument(500, { shape: "flat" })`,
about 1.2 MB as JSON) was over Hocuspocus's 1 MiB default
`MAX_DOC_SIZE_BYTES`: the server refused it, the editor turned read-only and
a perf run recorded 0 of 220 keystrokes, failing with only "keystroke
samples". Closes #110. Test tooling only; no app or server change.

#### Changed

- **Tests:** `make dev-hocus`, and so `make dev`, Playwright's `webServer`,
  CI's e2e job and the nightly jobs, starts Hocus with production's
  `MAX_DOC_SIZE_BYTES=2097152` (`Makefile`, the one source; an environment
  value overrides it). Local `make dev` now has production's cap too.

#### Added

- **Tests:** `EditorPage.expectSavedToServer()` waits until the server has
  acknowledged every edit and fails with the size notice's text if it
  refused them. The perf, toolbar-perf, collaborative perf and soak specs
  call it after seeding their document; the typing perf spec checks it
  again after typing.

### Desktop seams: Privacy link and X link card (#99, #101)

Web-side groundwork for the desktop renderer, found by spike S1. Every change
sits behind `NEXT_PUBLIC_APP_TARGET=desktop`; the web build is unchanged
(editor chunk group −17 B gz, first load +53 B gz).

#### Added

- **Desktop:** an X post renders as a static link card: "Post by @user", the
  URL and an Open on X button that opens a new window (the system browser in
  the desktop shell). The kit's `x` node stays in the schema, so documents
  with X posts stay valid and web clients still embed them; the card never
  asks X for anything and loads no `widgets.js`.
- **Tests:** a `desktop` Playwright project that checks a desktop-flag
  production build makes no `/privacy` request and no request to X's hosts.

#### Changed

- **Desktop:** the Privacy links (site footer, status strip, analytics
  consent) go to the website's privacy page in a new window instead of the
  web-only `/privacy`, so the app never prefetches a page it doesn't have.
- **Desktop:** the Embed dialog neither lists nor accepts X.

### Deploy: run install scripts on Bun, not the host's Node 14

The first automated deploy failed at `bun install`: husky's `prepare` script
ran on the production host's own `node` (Node 14, used by other services
there), which cannot parse it. Production kept serving the previous build.

#### Fixed

- **Deploy:** `scripts/deploy.sh` installs through `install_deps`, which puts a
  `node` that is Bun first on `PATH` and sets `HUSKY=0`, for both the build
  checkout and the live checkout. PM2 is unchanged.

**Deploy:** `deploy.sh` runs from the live checkout, so pull this commit there
once (`git pull --ff-only` in `/opt/projects/editor.docs.plus`) before the next
deploy.

### Spike S5 results: typing latency and D-A1

Records spike S5 of the desktop Phase 1 plan: typing latency in Electron
against Chrome for Testing 156, and storage commits in the worker against
commits on main's own thread. Documentation only; no app or server change.

#### Added

- **Docs:** `docs/research/2026-11-16-spike-s5-latency.md`, the S5 write-up,
  and its raw results in `docs/research/spike-evidence/s5/`. D-A1 keeps the
  storage worker: commits on main's own thread slow typing by 9–38% and
  stall main's event loop past 8 ms on every machine measured. The verdict
  machines' rows (the owner's M1, a Windows laptop with Defender on) and the
  IME checks are pending owner hardware.

#### Changed

- **Docs:** the D-A1 rows in the desktop architecture and design specs now
  say "keep the storage worker", provisional until the owner's machines are
  measured.

### Closing a tab can be undone

Closing a tab or closing all tabs shows an Undo pill for 5 s, and Recently
closed in the tab bar restores any tab closed in the last 7 days.

#### Added

- Undo after closing one tab or all tabs.
- Recently closed in the tab bar. Anyone using the sandbox can see and restore
  these tabs.

### Closed documents are kept for 7 days

Closing a tab no longer deletes the document on the server. It is kept for
`CLOSED_RETENTION_DAYS` (7) and can be restored; then the daily retention
purge deletes and tombstones it.

#### Added

- `POST /api/documents/restore` and `GET /api/documents/closed` (turn the list
  off with `CLOSED_DOCUMENTS_LIST=0`).
- `scripts/delete-document.ts` deletes and tombstones one document at once,
  for takedowns.

#### Changed

- `DELETE /api/documents/[id]` closes softly. Closed documents count toward
  `MAX_TOTAL_DOCUMENTS` until they are purged.

#### Deploy

- Deploy only after `PURGE_MODE` is `on` for the `editor-purge` app (the daily
  purge from #97). With `dry-run` or `off`, closed documents are hidden after
  7 days but never deleted, and they keep counting toward
  `MAX_TOTAL_DOCUMENTS`. The dry-run log lists them as
  `wouldDeleteClosedNames`.
- No migration: `document_closures` is created on first use; `documents` is
  unchanged.
- `CLOSED_RETENTION_DAYS` (7) is in the shared `storageEnv` of
  `ecosystem.config.cjs`, so Next.js, Hocus and the purge use the same value.
- Closing no longer frees `MAX_TOTAL_DOCUMENTS` capacity for 7 days. To free
  it, or to take content down, run on the host:

  ```bash
  cd /opt/projects/editor.docs.plus && DB_PATH=/opt/projects/editor.docs.plus/db.sqlite bun run scripts/delete-document.ts <id>
  ```
- Rollback: older code ignores `document_closures`; documents closed meanwhile
  stay stored, unlisted, until idle retention removes them (30 days). Browsers
  already holding W1b bundles show Undo, which then fails with "Check your
  connection." This is acceptable for a rollback window.

### Automatic deploys and a daily retention purge, both off until turned on

The Deploy workflow can now deploy by itself after CI passes on `main`, and
a daily PM2 job runs the retention purge, which has never run in production.
Both start off: automatic deploys wait for the owner to set `AUTO_DEPLOY`,
and the purge only logs what it would delete until `PURGE_MODE` is `on`.

#### Added

- **Automatic deploys (opt-in).** The Deploy workflow also runs when CI
  completes on `main` (`workflow_run`). It deploys that commit only if the
  repository variable `AUTO_DEPLOY` is `on` and the CI run passed and came
  from a push, never from a pull request or a fork. Unset means off. The
  on-`main` and green-CI checks and the `production` environment are
  unchanged, and the runner still checks out no code.
  `gh workflow run deploy.yml` still deploys by hand at any time.
- Only runs that will deploy join the `deploy-production` concurrency group,
  so a skipped run (failed CI, a fork's `main`, automatic deploys off) cannot
  cancel a deploy waiting its turn.
- **`editor-purge`**, a PM2 app in `ecosystem.config.cjs`, runs
  `scripts/purge-retention.ts` daily at 03:17 (host time, `cron_restart`,
  `autorestart: false`). It shares `DB_PATH` with `editor-next` and
  `editor-hocus` through one `storageEnv` object, where retention settings
  also belong. Only the cron purges: `scripts/deploy.sh` registers or
  updates it (`startOrRestart --update-env`) after the new build is live,
  and writes a marker, `.purge-skip-next`, first. The run PM2 starts then
  exits without purging (`retention_purge_registered`). Starting it by hand
  or `pm2 resurrect` does run it.
- **`PURGE_MODE`** for the purge: `off`; `dry-run` (the default, and the
  file's value), which logs `retention_purge_dry_run` with the documents an
  `on` run would delete (`wouldDeleteNames`), the whole backlog
  (`staleTotal`) and the expiring tombstones, and changes nothing; and `on`.
  An `on` run first copies the database with `VACUUM INTO` into `backups/`
  next to `DB_PATH`, and deletes nothing if that fails (exit 1,
  `retention_purge_backup_failed`). The first backup, `db-first.sqlite`, is
  kept forever; later `db-<UTC time>.sqlite` copies are deleted after 14
  days by age, not count. Copies are written as `*.partial` and renamed when
  complete. An unknown value is refused.
- Tests: the purge modes, the dry run (it writes nothing and lists exactly
  what the purge deletes), the backups (the first kept forever, 14-day age
  rotation), the deploy marker, and the CLI in each
  mode, including a failed backup; `workflow_run` workflows must not check
  out code and must require a successful CI run from a push; the ecosystem
  file, `deploy.sh` and the Deploy workflow are checked against each other
  (`tests/unit/ci/deploy-config.test.ts`).

See "Automatic deploys" and "Scheduled jobs" in
`docs/operations/deploy-runbook.md`.

#### Deploy

Nothing deploys by itself and nothing is deleted on merge. In order:

1. **Finish the one-time setup** in the deploy runbook if it is not done:
   the deploy key on the host, the `production` environment limited to
   `main` with its secrets, and `git pull --ff-only` once on the host.
2. **Deploy by hand:** `gh workflow run deploy.yml`. The deploy that first
   brings this change runs the host's previous `scripts/deploy.sh` (script
   changes apply from the next deploy), so it may not start `editor-purge`.
   If `bunx pm2@6.0.14 ls` does not list it, register it the way
   `deploy.sh` does (the marker makes that first run exit at once), then save
   the PM2 list so it survives a reboot:
   ```bash
   cd /opt/projects/editor.docs.plus
   date +%s > .purge-skip-next
   bunx pm2@6.0.14 start ecosystem.config.cjs --only editor-purge
   bunx pm2@6.0.14 save
   ```
   Its first real run is the next 03:17, as a dry run: it deletes nothing.
3. **Turn automatic deploys on** only after a manual deploy has succeeded:
   `gh variable set AUTO_DEPLOY --body on`.
4. **Turning the purge on** is a later, separate change. Read the
   `retention_purge_dry_run` lines from a few daily runs
   (`bunx pm2@6.0.14 logs editor-purge`). If the listed documents should go,
   set `PURGE_MODE: "on"` in `ecosystem.config.cjs` in a pull request. From
   the next 03:17 run, every run backs up to `backups/` before it deletes up
   to 100 documents: the first to `db-first.sqlite` (kept forever), then
   dated copies kept 14 days. Check the disk has room for about 16 copies of
   `db.sqlite`.

### Phase 1 shell spike results (S1, S4)

Records what the Electron shell spikes found and the decisions they settle.
Documentation only; no app or server change. The spike code stays on its
`spike/*` branches.

#### Added

- `docs/research/2026-11-16-spike-s1-shell-origin.md`: the static export in
  Electron on both candidate origins, on macOS, Windows and Linux (CSP,
  embeds, spellcheck, preload, sender check, menus), with screenshots in
  `docs/research/spike-evidence/s1/`.
- `docs/research/2026-11-16-spike-s4-electron-e2e.md`: Playwright `_electron`
  relaunches the packaged app and the text comes back offline; the spec is
  kept as a reference for P2.5.

#### Changed

- Desktop specs: the app origin is `app://tinydocy` with a YouTube Referer
  rewrite (D-A11); `pageExtensions` covers pages and routes while metadata
  files are moved aside for the desktop build (D-A9); main, worker and
  preload stay CJS bundles that find their files through
  `app.getAppPath()`.

### Storage and packaging spike results (S2, S3)

- **Docs:** Phase 1 storage and packaging spike results (S2, S3) and the
  decisions they settle: the storage worker stands until S5 decides D-A1,
  `bun electron-builder` with no `node` exception, the update-channel
  mapping with `allowDowngrade` reset last, and signed Linux manifests.
  Documentation only; no app or server change.

### Two tabs editing one document offline keep each other's edits

Each save now reads, merges and writes the device copy in one IndexedDB
transaction.

#### Fixed

- A second tab's save no longer drops the first tab's offline edits.
- Each save carries its own id, so a tab never mistakes another tab's save
  for its own, even one of the same size in the same millisecond.

### Offline copies keep unsynced edits after a slow read

When the device copy took longer than 1 s to read, the next save replaced it
with the server's state and edits made offline were lost. Saves now merge into
the stored copy.

#### Fixed

- A copy read after the 1 s timeout stays on the device and opens on the next
  visit.

### Playwright CI job gets 45 minutes

The Playwright job was cancelled at its 30-minute limit on busy runners
before its tests finished, failing pull requests whose tests all passed.

#### Changed

- The Playwright (Chromium) job's `timeout-minutes` rises from 30 to 45. The
  lint, typecheck, unit test and build job stays at 20.

### Link underlines and dark link colour

Document links stay underlined everywhere (WCAG 1.4.1), set slightly below the
text.

#### Fixed

- Dark-mode document links are brighter (≥4.5:1): `#5b9cf2` reads at 7.05:1 on
  the page and 6.39:1 on cards, instead of 4.39:1 and 3.98:1.

#### Changed

- The underline sits `0.15em` below the text, clear of descenders.

### Identity validation

Your name and caret colour are checked before they are sent to
collaborators, and collaborators' names are cleaned before their carets are
drawn.

#### Fixed

- A stored colour outside the 8 swatches, or a name with control,
  direction-override or zero-width characters, is repaired.
- Blocked browser storage no longer breaks the editor; the identity lasts for
  the session.
- The identity dialog says "Enter a name." or "Use 32 characters or fewer."
  instead of silently keeping the old name, and counts emoji and Persian names
  correctly.
- Names are capped in length and in stacked accent marks, so a collaborator's
  name can no longer draw over the document.

### System theme

New browsers follow the system's light or dark setting, from the first paint and live as it changes.

#### Added

- ⋯ › Appearance offers System, Light and Dark. The row button still switches between light and dark.
- On phones, which have no ⋯ menu, the theme button in the Aa sheet steps through System, Light and Dark. Its label says what comes next.

#### Fixed

- The palette's Switch theme works.

#### Changed

- Browsers that used TinyDocy before keep Light (written once on the next load) or the Dark they chose.

### Shortcut clashes

⌘⇧R only aligns right, also on the Playground, and outside the editor it
reloads the page again. Regenerate Playground is in the Alt+/ palette, the
keyboard path to the Playground tab's Regenerate button.

#### Added

- Alt+/ › Regenerate Playground, listed only on the Playground (no key).

#### Fixed

- ⌘⇧R no longer regenerates the Playground; the Regenerate button's tooltip
  no longer shows it.

#### Changed

- Desktop builds (`NEXT_PUBLIC_APP_TARGET=desktop`) bind Subscript to ⌘⇧, so
  that ⌘, can open Settings. The web keeps ⌘,; Strikethrough keeps ⌘⇧S.

### Image privacy

Inserted and pasted images no longer carry camera metadata.

#### Fixed

- JPEG photos are always re-encoded, which removes Exif and GPS location and
  bakes in the rotation.
- PNG and WebP keep their pixels but lose text, time, Exif, XMP and unknown
  chunks. A PNG or WebP carrying an Exif rotation is re-encoded instead.
- Re-encoded JPEGs (Safari, which cannot encode WebP) lose the Exif and
  Photoshop segments its encoder adds.
- New images get empty alt text instead of the file name.

#### Changed

- Small JPEGs over 1600 px on the longest side are now downscaled, and
  re-encoded JPEGs are converted to sRGB.
- GIFs are unchanged, so animations keep working.

### Desktop smoke test (D-A12)

- **CI:** a desktop smoke test checks, on every Electron bump and nightly,
  that `node:sqlite` loads, WAL works, SQLite runs in a worker thread and a
  custom app protocol serves pages (D-A12).

### Dark primary text contrast

In dark mode, primary-coloured text, borders and lines (the heading filter's
ALL button, link-style buttons, the outline's drag drop line, the privacy
notice border and the table picker's cell borders) use a new `--primary-ink`
token.

#### Fixed

- Dark primary text reads at 9.3:1 on the page instead of 2.8:1. Light mode
  and filled primary buttons are unchanged.
- The outline's drop line reads at 8.4:1 on the dark sidebar instead of
  2.5:1.

### Desktop local-first planning documents

Adds the planning set for TinyDocy Desktop: the installable app for macOS,
Windows and Linux, the personal web library, live sharing and comments.
Documentation only; no app or server change.

#### Added

- `docs/superpowers/specs/`: the desktop design (v8, decisions D0–D41),
  architecture, UX, details, preferences, web library, image store,
  comments, onboarding and import, languages, search and linking, phones and
  tablets, brand and website, test and release strategy, and the post-v1
  roadmap.
- `docs/research/`: the research reports behind them.
- `docs/design/2026-11-15-desktop-prototype.html`: a throwaway clickable
  prototype.
- `docs/superpowers/plans/`: the Phase 1 implementation plans (web fixes and
  spikes).

### Deploy workflow

Production now deploys through a manual GitHub workflow,
`.github/workflows/deploy.yml`. `gh workflow run deploy.yml` deploys the tip
of `main`; `-f ref=<sha>` deploys a specific commit of `main`.

- **Checks before deploying.** The workflow refuses a commit unless it is on
  `main` and its CI run on `main` passed, waiting for that run if needed. It
  never checks out or runs repository code on the runner.
- **SSH.** It connects to the host with strict host-key checking. The key's
  `authorized_keys` entry is a forced command, so the key can only run
  `scripts/deploy.sh`.
- **On the host, `scripts/deploy.sh`:**
  - accepts only a full SHA on `origin/main`, never moves backwards, and
    refuses a checkout with local changes;
  - builds Next.js in a second checkout while the site keeps serving;
  - restarts Hocus from `ecosystem.config.cjs`, then swaps `.next` (the
    previous build stays in `.next.prev`) and restarts Next.js;
  - puts the previous build back if Next.js does not answer within 90 s.
- **Serialised.** One deploy at a time, by the workflow's concurrency group
  and a lock on the host.
- **Tests.** A unit test checks that the script refuses anything but a
  full SHA before it runs anything.

See `docs/operations/deploy-runbook.md`.

#### Deploy

One-time setup, done by the operator (the runbook gives the commands):

- check that the host's plain SSH session finds `bun`, `git`, `flock` and
  `curl` and can `git fetch`, and move any env the running PM2 apps have but
  `ecosystem.config.cjs` lacks into the file first;
- create a deploy key and add it to the host's `authorized_keys` with the
  `restrict,command="…/scripts/deploy.sh"` prefix;
- create the `production` environment, limited to `main`, with the
  `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_SSH_KEY` and `DEPLOY_KNOWN_HOSTS`
  secrets (`DEPLOY_PORT` if SSH is not on 22);
- `git pull --ff-only` once on the host, so the script exists there before
  the first run.

Production env now has to live in `ecosystem.config.cjs`, because every
deploy restarts with `--update-env` from that file.

### Legacy highlight rewrite on in the PM2 config

`ecosystem.config.cjs` now sets `HOCUS_REWRITE_LEGACY_HIGHLIGHTS=1` for
`editor-hocus`, so Hocus rewrites stored legacy highlight colours
(`var(--tt-color-highlight-X)`) to their token as each document loads.
Production has run with it since 2026-11-15 (set with
`pm2 restart --update-env` and `pm2 save`); the config now matches, so
`pm2 start` or `pm2 reload ecosystem.config.cjs` keeps it.

#### Deploy

No action: the running process already has the flag. The next
`git pull` brings the config in line with it.

### Seed out of undo history; stable bubble-in-row matrix

The selection bubble's "bubble-in-row matrix" e2e test failed about one
run in seven under load, in Chromium and WebKit. It had two causes, one
of them in the app. The editor chunk grows by 18 B (the y-tiptap patch);
the palette's first Alt+/ is unchanged.

#### Fixed
- Undo could remove a document's seeded content. A change made with
  `addToHistory: false` (the Playground seed, which has headings) still
  became an undo step: UniqueID and the outline add heading ids in a
  transaction appended to it, and y-tiptap took the history flag from
  that last transaction. Undo was enabled on a fresh Playground, and Undo
  wiped it, together with any edit made within the next 500 ms (the Yjs
  undo manager merges changes that close). `@tiptap/y-tiptap` 3.3.0 is
  patched (`patches/@tiptap%2Fy-tiptap@3.3.0.patch`) so an appended
  transaction keeps its root transaction's `addToHistory: false`. User
  edits stay undoable as before.
- `selection-bubble.spec.ts`: the matrix test loaded its fixture as an
  undo step, so its first Bold could join the fixture and the undo after
  it wiped the page ("some words" not found). Fixtures in that spec now
  load outside the undo history, as the app seeds a document.
- The same test lost a click on the bubble (the Link popover never
  opened, or a mark was missing): when the bubble was still sliding in,
  Playwright retried the click and scrolled the page, which brought the
  text under the sticky row; the bubble flipped below the text between
  mousedown and mouseup, and the click landed on the page. The matrix now
  runs on a page too short to bring the text under the row.

#### Deploy
- Run `bun install` before `bun run build`: the new `patchedDependencies`
  entry patches `@tiptap/y-tiptap` at install time.

### No unstyled flash of lazy surfaces in Safari

The editor chunk goes from +19,519 B to +19,679 B of the 23.5 KB budget
(+160 B); the palette's first Alt+/ is unchanged (20,475 B). Nothing to do
when deploying.

#### Fixed
- Safari: the phone bar could show unstyled for a moment (Redo and the
  Insert label shown, cells narrower than 44px), and the colour popover
  as a column of bare icons, when another lazy stylesheet was still
  loading, such as a window narrowed below 768px while the desktop
  surfaces were still preloading. Safari keeps a loaded stylesheet inactive until every other
  one has loaded or failed, so a lazy chunk could render before its own
  CSS applied. The phone bar, every lazy surface (colour popover, Insert
  steps, selection bubble, diagram templates, Your formats, the Continue
  chip) and the palette now render once the CSS loaded so far applies
  (`lib/styles-applied.ts`), at once outside Safari. A stylesheet that
  failed (offline) does not count, and none waits longer than 1.5 s.

### Paint format pressed before the formatting tools load

No schema or protocol change; no Deploy note. The editor chunk grows by
10 B (the shared "Couldn’t load formatting tools." string); the palette's
first Alt+/ is unchanged (20,475 B).

#### Fixed
- The Paint format brush (selection bubble and phone selection cells)
  pressed before the lazy formatting engine had loaded did nothing
  visible, and the press was dropped as soon as the user selected the
  text to paint: early actions run only if the selection has not moved,
  and for the brush the next selection is the point. The brush now shows
  pressed at once, with the copy cursor and the pill, keeps the text it
  was pressed on (following edits, a collaborator's too), and once the
  engine lands arms on that text and paints a mouse selection made
  meanwhile (on touch, the second tap) if it is still the selection then.
  As when armed, the mouse selection is read a frame after the pointer-up
  and only a non-empty one counts: a plain click then Shift+arrows only
  arms, and the keyboard selection takes the brush or ⌘⌥V. A second press
  on the same text or Esc cancels; a failed load says so with Retry.
  Other early actions still run only on an unmoved selection.

### No colour preview over inline code

The hover preview of a colour swatch now shows only what applying does.
No schema or protocol change; no Deploy note. The editor chunk grows by
109 B, to +19,628 B of the 23.5 KB budget (4,436 B left); the palette's
first Alt+/ is untouched.

#### Fixed
- Resting on a text colour or highlight swatch painted the colour over
  inline code and code blocks in the selection, although applying never
  colours them (inline code excludes every mark; a code block allows
  none). The preview now skips the text the mark cannot go on, decided by
  the editor schema the same way applying is, so that text keeps its
  selection tint. `setActionPreview` takes `{ attrs, mark }`.

### Phone sheet: Remove and Restore keep keyboard focus

In the phone "Text format" sheet, Remove a format and "Restore ‘X’"
unmounted the button that had keyboard focus, which fell to the sheet
itself. No schema or protocol change; no Deploy note. The editor chunk
measures 1 B more (build noise: only lazy phone-bar code changed); the
palette's first Alt+/ is untouched.

#### Fixed
- After a remove from a hardware keyboard, focus moves to the next
  remove button (the previous one after the last), or to the "Your
  formats" heading once the list is empty, with the buttons' focus ring.
- After "Restore ‘X’", focus moves to the restored format's button.
- Opening the sheet at its Remove list (the Save dialog's cap link)
  focuses the first remove button once; before, every new first row
  took focus again, e.g. after a restore.
- Taps leave focus where it was, and the status pill's announcements are
  unchanged.

### Phone status pill clear of the footer chips

CSS in the lazy phone bar chunk, plus a slash menu load retry that adds
3 B gzipped to the editor chunk; the palette's first Alt+/ is untouched.
Nothing to do when deploying.

#### Fixed
- On a phone the status pill (a refused "/" pick, a removed format's Undo,
  an unavailable cell's reason) covered the presence chip and the
  Discord, GitHub and Privacy chips: it spans the bar's width 8 px above
  it, in the chips' band. The chips now hide while a pill shows on the
  bar, as they already did for the selection bar, and come back when it
  closes (design pass §5).
- After the "/" menu's chunk failed to load, a "/" typed while that
  failed fetch was still settling (the runtime fetches a failed chunk once
  more, a moment later) never opened the menu, even once the chunk could
  load. A failed load is now fetched once more at once.

### Toolbar roving skips Base UI focus guards

The toolbar's roving tabindex no longer takes over the focus guards Base
UI renders around an open menu or popover's trigger. No schema or
protocol change; no Deploy note. The editor chunk grows by 25 B; the
palette's first Alt+/ is untouched (it does not load the toolbar).

#### Fixed
- With a menu open and focus back on its trigger (a screen reader's
  cursor can do this), ArrowRight closed the menu and threw focus out of
  the toolbar into the document: the toolbar counted Base UI's
  `tabindex="0"` guards as items, stamped them `tabindex="-1"` and
  `data-toolbar-item`, and roved onto them. It now skips them, in every
  engine (on Safari they also carry `role="button"`), and never rewrites
  their `tabindex`. Tab and Shift+Tab out of an open menu, and from its
  trigger, behave as before.

#### Added
- `toolbar-focus-guards.spec.ts`: the guards keep `tabindex="0"` and no
  `data-toolbar-item` with the text style and list menus open; Tab and
  Shift+Tab out of an open menu and from its trigger; arrows from the
  trigger of an open menu reach the same items as with it closed.

### Filtered sections re-fold after collaborator edits

With a heading filter applied, the folds now follow edits that change
which sections match, such as a collaborator renaming or adding a heading.
No schema or protocol change; no Deploy note. The editor chunk grows by
198 B (gzip, measured against `main` on the same machine); the palette's
first Alt+/ is untouched.

#### Fixed
- A heading filter folded the unmatched sections only when its words or
  mode changed. A collaborator renaming a heading so it now matches (or no
  longer matches), or adding a section, left the folds stale. Now, 250 ms
  after such an edit (as often as the outline rebuilds), the filter
  unfolds the sections that started to match and folds the ones that
  stopped matching. Folds you set yourself stay as they are, the section
  holding your caret is never folded, and nothing moves while you type a
  new filter word.
- Pressing Enter within 250 ms of typing a filter word committed it, but
  the word's pending preview landed afterwards and stayed applied. Closing
  the filter bar or clearing the filters had the same race. A pending
  preview is now dropped on commit, close and clear.

#### Added
- `tests/e2e/filter-collab.spec.ts`: a collaborator's rename unfolds the
  section on a filtered reader's screen, and a section they add that does
  not match arrives folded.

### A refused "/" pick puts the query back in the right place

No schema or protocol change; no Deploy note. The editor chunk and the
palette's first Alt+/ are unchanged (0 B); the "/" menu's chunk grows by
224 B, to 5,784 B of its 6 KB budget.

#### Fixed
- When a "/" menu pick was refused after its "/query" had been removed
  (the run declined, or the document changed under it), the text went
  back at the position it had before the pick, ignoring anything
  dispatched in between: a wrap in a quote or a paragraph added above
  left "/query" in the wrong block and the caret one character off. The
  position is now mapped through every change made meanwhile, in the
  order they applied; nothing is put back when the line itself is gone.

### Filter links carry at most 8 words

A `?filter=` link applies on load, and each of its words is matched
against every section, then again on every edit, so a crafted link with
thousands of words could stall the reader's tab. No schema or protocol
change; no Deploy note. The editor chunk goes from +19,519 B to +19,595 B
of the 23.5 KB budget (4,469 B left); the palette's first Alt+/ is
untouched (20,475 B).

#### Security
- A filter link keeps its first 8 distinct words, each cut to 64
  characters (never inside an emoji), and drops the rest; the URL then
  shows only the words applied. Real filters are a few short words, so
  the cap bounds the matching work at 8 × 64 characters per section
  (`MAX_FILTER_WORDS`, `MAX_FILTER_WORD_LENGTH` in
  `extensions/heading-filter/helpers/filter-url.ts`). Filters added in
  the filter bar are not capped.

### Guardrail refusals without a stack trace

Server only; the editor chunk and the palette's first Alt+/ do not change.
Nothing to do when deploying beyond the usual Hocus restart.

#### Fixed
- Every guardrail refusal (`document_deleted`, `invalid_document_name`,
  `ws_connection_limit_exceeded`, `doc_creation_rate_limit_exceeded`,
  `max_total_documents_exceeded`) printed a Bun code frame and an
  `[onConnect]` or `[onLoadDocument]` hook error to the Hocus error log next
  to its `ws_guardrail_rejected` abuse line: emptying `.stack` does not stop
  Bun's code frame. Hooks now throw a plain `{ reason }` value
  (`guardrailRefusal()` in `lib/security/guardrail-refusal.ts`), as
  outdated-client refusals already do, so each refusal writes only its abuse
  line. Clients get the same reasons and the abuse lines are unchanged.

### WebKit compatibility pass

A `webkit` Playwright project runs the core editing specs in Safari's
engine (by hand; CI still runs Chromium only), and the Safari bugs it
found are fixed. No schema or protocol change; no Deploy note. The editor
chunk grows by 1 B, to +19,284 B of the 23.5 KB budget (4,780 B left);
the palette's first Alt+/ is untouched.

#### Added
- `bun playwright test --project=webkit` (after
  `bun playwright install webkit`): toolbar, selection bubble, Paint
  format, palette, "/" menu, Continue chip, hover preview, phone bar,
  collaboration and leak specs. Tests that need Chromium's DevTools
  protocol (heap and listener counts, raw touch drags, CPU throttling) or
  forced colours skip there; `tests/TESTING.md` lists what WebKit does
  differently.

#### Fixed
- Safari: the selection bubble could open on top of the selected line
  instead of above it, so a drag over the next words hit the bubble and
  Paint format never applied. Safari keeps a loaded stylesheet inactive
  while another one is still loading, so the bubble was placed before its
  lazy stylesheet made the scroll container its containing block, then
  dropped 38px when it did. That rule now lives with the container's own
  styles.
- Safari: the code language select in the phone's Aa sheet (below 360px)
  was 22px tall; it is 44px, like every other target there.
- Safari: Back (✕) on the phone's selection cells, pressed from the
  keyboard, left focus on Insert instead of the bar's first cell: WebKit
  fires no `focusout` for the removed button, so the toolbar's own focus
  repair ran first.

### The outline follows a heading jump

The editor chunk goes from +19,283 B to +19,355 B of the 23.5 KB budget
(+72 B); nothing to do when deploying. Headings themselves land where they
did: the editor's scroll area already keeps jump targets clear of the
toolbar (`scroll-padding-top`, measured flush under it at 800 to 1440 px),
and a heading `scroll-margin-top` on top of it would land them 44 px lower
and make the outline mark the heading before as active. Whether the
outline centres or tops its heading is unchanged.

#### Fixed
- After a jump (an outline pick, the Continue chip's Go) or a scroll, the
  outline now keeps the active heading's row in view (as
  `block: "nearest"`). Go to Section 45 of a long document used to leave
  the outline showing Sections 1 to 25. Only the outline's own box
  scrolls: `scrollIntoView` would also move the page the jump has just
  positioned. A drag, or the drop that ends it, never scrolls it.
- The docked outline stuck 16 px from the top of the scroll area, so its
  top 28 px (the "Outline" header, or the active row) sat under the
  sticky toolbar once the page scrolled. It now sticks right below the
  toolbar (`--tt-toolbar-height`), where it already starts.

### Colour popover keeps clear of the selection

The editor chunk goes from +19,283 B to +19,381 B of the 23.5 KB budget
(4,683 B left; the avoidance itself is in the lazy colour chunk), and the
first Alt+/ palette load is unchanged; nothing to do when deploying.

#### Fixed
- The text colour and highlight popovers, opened from the toolbar row with
  the page at the top, covered the first lines of the document, hiding the
  very words the hover preview colours. The popover now keeps off the
  selection: it slides along the row while it still spans its button, or
  else opens just below the selected lines, still under its button.
  Keyboard focus, the selection bubble's popover and the phone's Aa sheet
  are unchanged.

### Accurate "Default text" and "No highlight" previews

No change to the editor chunk (the rules load with the colour popover);
nothing to do when deploying.

#### Fixed
- Hovering "Default text" or "No highlight" now previews exactly what
  applying gives over links, inline code and table header cells. The
  preview used to paint the page's text colour and background, so a
  coloured link previewed black instead of link blue, inline code lost
  its grey box and colour, and a highlighted header cell lost its tint.
  Inside the mark it previews away, the preview now reads what is under
  that mark (the page, a link's colour, or the header tint over the
  page); elsewhere it lets the context's own colours show through.

### Previewed colours stay true under the phone sheet

In the lazy phone bar and colour chunks: the editor chunk and the
palette's first Alt+/ chunk are unchanged; nothing to do when deploying.

#### Fixed
- On a narrow window with a mouse, the "Text format" sheet's scrim dimmed
  the document, so a colour previewed by hovering a swatch showed darker
  than applying it would. While a preview shows, the scrim now fades
  clear (it still catches taps) and comes back when the preview ends.
  Touch never previews, so its scrim is unchanged.
- Opening that sheet with a mouse could preview a colour nobody pointed
  at: the swatch that slid up past the still pointer kept the hover, so
  its colour showed on the selection and the scrim cleared. A swatch now
  previews only once the mouse moves over it.

### Colour preview from the keyboard on touch devices

The editor chunk is unchanged (+19,281 B of the 23.5 KB budget; the
change is in the lazy colour chunk) and the first Alt+/ chunk is
unchanged; nothing to do when deploying.

#### Fixed
- On a touch-first device (`pointer: coarse`), such as an iPad or an
  Android tablet with a hardware keyboard, arrowing through the colour
  swatches showed no preview: the preview was gated as a whole on a fine
  hovering pointer. Arrow keys now preview there as on a desktop, while a
  tap, or a pointer such as an iPad trackpad, still previews nothing and
  does not clear the keyboard's preview. Forced colours and
  `NEXT_PUBLIC_ACTION_PREVIEW=0` still turn previews off everywhere.

### Clear marker on the previewed colour swatch

The editor chunk does not grow (the change is in the lazy colour panel);
nothing to do when deploying.

#### Fixed
- In the colour popover the swatch under the mouse, the one previewed on
  the selection, only darkened its border, while a mouse-opened popover
  put its full focus ring on the pressed swatch, so the ring pointed at
  the wrong colour. The swatch under a mouse or pen now wears the focus
  ring (Highlight in forced colours, with or without a preview), and
  keyboard focus on another swatch steps down to a dashed 1px ring until
  an arrow key hands the ring back. Touch shows no marker; the Aa sheet's
  colours behave the same.

### "/" menu says why a pick was refused

The editor chunk goes from +19,283 B to +19,270 B of the 23.5 KB budget
(4,794 B left); the "/" menu chunk grows by 50 B gz (5,341 B of 6 KB) and
the first Alt+/ not at all; nothing to do when deploying.

#### Fixed
- A "/" menu row whose block could no longer go there (the document
  changed after the menu opened, for example a collaborator wrapped the
  line in a quote) closed the menu and did nothing, without a word. The
  status pill, and the screen reader, now say why, in the menu's own
  words ("Quote: Already in a quote."), and "/quo" stays as typed. A
  pick that was allowed but did nothing still says nothing.

### Home, End, Page Up and Page Down in the "/" menu

The code is in the lazy slash chunk only (5,509 B gz of its 6 KB budget);
the editor chunk is unchanged (+19,282 B of the 23.5 KB budget) and the
palette chunk is untouched; nothing to do when deploying.

#### Added
- The open "/" menu takes Home and End (first and last option) and Page Up
  and Page Down (the farthest option still on one screen of the list with
  the active one, never wrapping). The editor's `aria-activedescendant`
  follows, and the active option scrolls into view. Modified keys
  (Shift+End, Ctrl+Home) and every key while the menu is closed stay
  caret keys.

### Paint format keyboard test waits for the brush to arm

Test only: no app code changes, and the editor chunk is unchanged (0 B).
Nothing to do when deploying.

#### Fixed
- `paint-format.spec.ts` "activating the brush again applies to the new
  selection" failed intermittently on loaded CI runners. It clicked the
  brush and moved the selection at once. A click that lands before the
  lazy formatting engine has loaded waits for it, and is dropped if the
  selection has moved by then, as designed, so the brush never armed.
  The test now waits for the brush to show as pressed before it selects
  the next text, as the other Paint format tests do.

### Status pill stays clear of a bubble that appears later

The editor chunk is unchanged (−2 B, loader hashes); the selection bubble
and phone bar chunks, which hold the pill, grow by 136 B and 153 B gz; the
palette's first Alt+/ is byte-identical. Nothing to do when deploying.

#### Fixed
- On desktop the status pill moved beside the selection bubble only if the
  bubble was already there when the notice showed. A bubble that appeared
  or moved afterwards (a new selection, a scroll) could sit under the pill,
  covering the brush. While it shows, the pill now places itself again,
  at most once a frame, whenever the bubble appears, moves, closes or
  scrolls, and goes back under the row's centre once the bubble is gone.
  Its observers stop when it closes.

### Restore a removed format from the phone sheet

The editor chunk goes from +19,283 B to +19,296 B of the 23.5 KB budget
(13 B: one more export of the eager actions module); the code is in the
lazy phone bar chunk (+142 B gz) and the first Alt+/ chunk is unchanged.
Nothing to do when deploying.

#### Added
- On phones, the Aa sheet's Your formats offers "Restore ‘X’" for the
  last removed format, until the next removal, a restore or a reload.
  Phones have no Alt+/ palette, so the status pill's 5-second Undo was
  the only way back. It runs the same `formats.restore` action as the
  palette: it puts the format back where it was, keeps the sheet open
  and, when it cannot run (the name was saved again, or the 20-format
  cap), says why on a visible line. Full width, 44 px tall, no sideways
  scroll at 320 px.

### One label for saving a format

The editor chunk goes from +19,283 B to +19,284 B of the 23.5 KB budget
(4,780 B left); the first Alt+/ palette chunks stay at 20,475 B. Nothing to
do when deploying.

#### Changed
- Saving a format is called "Save selection as format…" everywhere: the
  Alt+/ palette said "Save as format…" while the text style dropdown and the
  phone's Aa sheet said "Save selection as format…". The save view's title is
  now "Save selection as format" too. The dropdown and the sheet read the
  label from the `formats.save` action, so the three can no longer drift
  apart. Typing "save as format" in the palette still finds it.

### Align items with icons and shortcuts

Menu chunk only: the editor chunk and the first Alt+/ palette load are
unchanged; nothing to do when deploying.

#### Changed
- The four align items in Align ▾ and in the T3 ¶ (Paragraph) menu now
  show their icons and shortcuts (Mod+Shift+L, E, R, J), like Outdent and
  Indent beside them in ¶, which used to leave them as inset text. The
  radio check sits in a fixed slot before the shortcut, so every shortcut
  ends at one edge. Each item announces its keys with
  `aria-keyshortcuts`. All four keys reach the editor in Chromium
  (Mod+Shift+R does not reload and Mod+Shift+J does not open Downloads),
  and `toolbar-row.spec.ts` now checks it.
- A toolbar menu with these items grows to fit them, so "Ctrl+Shift+E"
  stays on its label's line off macOS; reason lines wrap within that
  width instead of widening the menu.

### One name for justified alignment

The editor chunk goes from +19,283 B to +19,208 B of the 23.5 KB budget
(4,856 B left); the first Alt+/ palette load is unchanged (20,475 B);
nothing to do when deploying.

#### Changed
- The Align ▾ trigger now takes its name and icon from the `align.*`
  registry action instead of its own copy of the labels, so the trigger,
  the menu items, the ¶ menu, the palette and the phone Text format sheet
  share one source: "Align left", "Align center", "Align right" and
  "Justify". The old "Align justify" tooltip wording left with the
  pre-registry text-align button; no visible wording changes.

### Trash icon on Delete row and Delete column

The editor chunk goes from +19,283 B to +19,282 B of the 23.5 KB budget
(the icon is in the lazy menu chunk); nothing to do when deploying.

#### Changed
- In the table's Row ▾ and Column ▾ menus, and in the Table tools menu
  that stands in for them on narrow windows and phones, Delete row and
  Delete column now have a trash icon and line up with the other items,
  instead of inset text with an empty icon column. The palette and the
  phone "Text format" sheet are unchanged.

### Image resize gripper survives plugin view rebuilds

The editor chunk grows by 116 B gzipped (measured +19,283 B to +19,399 B
of the 23.5 KB budget); nothing to do when deploying.

#### Fixed
- Hovering an image while a lazy chunk was still loading could hide its
  resize gripper and media toolbar at once, and a resize drag could stop
  midway. A lazy chunk that registers a plugin (the selection bubble's
  `BubbleMenu`) reconfigures the editor; ProseMirror then destroys and
  recreates every plugin view, and the destroy hooks of
  `@docs.plus/extension-hypermultimedia`'s media controls hide the active
  gripper and abort a running drag. The editor now uses
  `extensions/hyper-multimedia/`'s `HyperMultimediaKit`, which skips those
  two destroy hooks when only the plugin list changed; they still run when
  the editor is destroyed or the plugin is removed. This retires the
  "known, not fixed" note from the resize gripper test fix, and the test
  no longer waits for the bubble's plugin before hovering.

### Shared filter links apply on load

The editor chunk goes from +19,283 B to +19,294 B of the 23.5 KB budget;
nothing to do when deploying.

#### Fixed
- Opening a link with `?filter=…` never applied the heading filter: the
  filter hook wrote its empty state to the URL on its first render, before
  the editor existed, so the query was gone by the time it was read (and
  React's development remount stripped it again). The link's filter is now
  read on mount and applied after the first server sync, so it folds the
  real sections, not an empty or stale device copy. The URL keeps the
  filter until then, and mirrors it afterwards as before.
- A hand-typed filter link with a bare `%` (`?filter=50%25`) threw while
  decoding; that slug is now kept as typed.

### Outdated-client refusals without a stack trace

Server only; the editor chunk does not change. Nothing to do when deploying
beyond the usual Hocus restart.

#### Fixed
- Every refused outdated client printed a Bun code frame and stack trace to
  the Hocus error log. Hocuspocus logs a hook error whenever it has a
  `message`, and Bun's code frame ignores the emptied `.stack`. `onConnect`
  now throws a plain `{ reason: "client_outdated" }` value instead, which
  Hocuspocus still sends to the client as the refusal reason but does not
  log; refusals show up only in the per-minute `client_schema` aggregate.

### Quiet production build: quoted highlight colour keys

Build output only: the compiled CSS is byte-identical, so the editor chunk
and the first Alt+/ palette chunk do not change; no Deploy note.

#### Fixed
- `next build` printed ten Sass warnings from the document highlight rules:
  the token list held bare colour names (`gray`, `blue`, ...), which Sass
  reads as colours and warns about when interpolated into a selector. The
  names are now quoted strings, like the maps in `text-style-marks.scss`
  already were, and the build compiles without Sass warnings.

### Selection bubble brush size test tolerates sub-pixel boxes

Test only; no app, schema or protocol change; no Deploy note.

#### Fixed
- `selection-bubble.spec.ts` checked the Paint format brush's box with an
  exact `toBe(28)`, and a CI runner measured 28.000015 px. It now uses
  `toBeCloseTo(28, 1)` for the width and height.

### Menu focus after a quick second open

The editor chunk goes from +19,248 B to +19,283 B of the 23.5 KB budget
(4,781 B left); nothing to do when deploying.

#### Fixed
- A toolbar menu opened while the previous one was still animating out
  (Esc, then a click on another menu) closed again at once: when the old
  popup unmounted, Base UI moved focus back to its trigger. Toolbar menus
  and the desktop List menu now return focus to their trigger only while
  it is still lost with the closing menu, as the Insert menu's step
  already did. This turned `toolbar-ladder.spec.ts` red on slower CI
  runners.

### Continue chip phone test waits for the page to stop

Test only; no app, schema or protocol change; no Deploy note.

#### Fixed
- The 375px touch test of "Continue where you left off" tapped Go 300 ms
  after its touch pan, while the page was still coasting. On Linux,
  Chromium treats a tap that stops a coasting page as stopping the scroll
  rather than as a click, as phones do, so the chip stayed and `main`
  went red. The test now checks that the pan scrolled the page and taps
  Go once the page is at rest.

### "/" block menu

Type "/" at the start of a line, or after a space, for a short menu of
text styles, lists and Insert kinds under the caret: one more view of the
action registry, with no command of its own (plan
`docs/superpowers/plans/2026-11-13-smart-toolbar-later-slash-menu.md`,
contract amendment A17). No schema or protocol change; no Deploy note.

The editor chunk grows by 888 B, to +19,248 B of the 23.5 KB budget
(4,816 B left); the budget is unchanged. The menu is a lazy chunk
of 5,291 B gz (budget 6 KB), fetched when the browser is idle. The
palette's first Alt+/ is unchanged, file for file (403 B + 20,072 B =
20,475 B).

#### Added
- Typing "/" in a paragraph (including list items, quotes and table
  cells) at the block start or after whitespace opens a listbox under the
  caret: Text (Normal text, Heading 1–3; "/h4" finds 4–6), Lists, Insert
  (the table at its last size, shown as "3 × 3") and Diagrams (the five
  templates, the last used one noted). Typing filters by word prefix over
  labels, keywords and Markdown shortcuts ("/h2", "/##", "/quo", "/pic");
  each section shows once, best match first.
- Enter or a click applies the block and removes "/query" as one undo
  step; Esc leaves the text as typed. "/" then Enter, with nothing typed
  or arrowed, stays a line break. A match that cannot go here says why
  ("Quote: Already in a quote."); a finished word with no match closes the
  menu, as do "1 / 2", "/usr/bin" and a query over 24 characters.
- It never opens mid-word ("and/or"), in URLs, the title, headings, code,
  inline code, a read-only document or from a collaborator's typing; a
  collaborator deleting the "/" closes it.
- Focus never leaves the editor: the editor carries `aria-controls`,
  `aria-autocomplete`, `aria-haspopup` and `aria-activedescendant` while
  the menu is open, and a polite live region says "Block menu, 18
  options.", then each active row ("Table, 3 by 3, 9 of 18"). IME composition keeps its
  keys. Rows are 44 px on touch, and a tap keeps the phone keyboard; the
  list flips above the caret near the bottom, the phone bar and the
  keyboard (never apart from its caret: when content above the caret
  changes size or the keyboard opens, the caret is scrolled back into view
  first), and spans the screen below 640 px.

### Continue where you left off

Reopening a document offers a way back to the section you were in (spec
M15): a small chip above the title, "Continue where you left off ·
*Section*", with Go and ✕. No schema or protocol change; nothing to
deploy beyond the app.

The editor chunk grows by 475 B, to +17,724 B of the 23.5 KB budget
(6,340 B left); the budget is unchanged. The chip, its recorder and its
styles load as one lazy chunk (2.5 KB gz) when the browser is idle. The
palette's chunks are unchanged.

#### Added
- The place is remembered on this device only (`tinydocy-continue`: the
  section heading's id and a time, never text; 30 documents, 14 days),
  when you leave the text after choosing a place in it. A place in the
  title or the first sections is not offered. `NEXT_PUBLIC_REMEMBER_CHOICES=0`
  turns it off; "Forget my choices" keeps it, like the outline and folds.
- The chip shows after the server confirms the document (not offline, not
  in Playground, not when the heading is gone or hidden by a filter). It is
  never focused or announced and moves nothing. Go unfolds the sections
  hiding the heading, puts the caret at its end and scrolls it to the top,
  as an outline pick does. Your first click, key or typing in the
  document, Dismiss or Esc removes it until the next open; a touch scroll
  does not.
- Phones show "Continue · *Section*" above the presence chip and the bar;
  touch tablets show it at the bottom too.
- The section name is shown without control, invisible or bidi-control
  characters, so a collaborator's heading cannot spoof the chip.

#### Changed
- The outline's jump to a heading is shared with the chip
  (`lib/heading-navigation.ts`) and now scrolls without animation when you
  prefer reduced motion.

### Colour hover preview

Pointing at a text colour or highlight swatch shows it on the selected
text before you apply it (amendment A14). No schema or protocol change,
and nothing to do when deploying.

The editor chunk goes from +17,249 B to +17,464 B of the 23.5 KB budget
(+215 B; 6,600 B left); the colour popover chunk grows by 641 B gz. The
palette is unchanged.

#### Added
- Rest the mouse on a swatch for 80 ms, or move to one with the arrow
  keys, and the selection shows that colour. Moving away, Esc, closing
  the popover, applying, or your own change to the text or selection
  removes it; a collaborator's edit keeps it on your moved selection.
  Opening the popover previews nothing, and holding an arrow key waits
  for it to settle. Works in the row and bubble popovers, and in the
  Text format sheet with a mouse.
- Previews are drawn with decorations only: nothing reaches the
  document, the undo history or collaborators. They are off on touch, in
  forced colours, when read-only, for an empty selection, and over more
  than 200 blocks or 20,000 positions. `NEXT_PUBLIC_ACTION_PREVIEW=0`
  turns them off.

### Simplified toolbar

A "Simplified toolbar" setting in ⋯ (and in the Alt+/ palette) shows the
row's compact set at every width (later-phase plan "progressive
disclosure"; contract amendment A15). It is off by default, changes only
when the writer turns it on or off, and never reorders the row. No schema
or protocol change.

The editor chunk goes from +17,249 B to +17,701 B of the 23.5 KB budget
(+452 B; 6,363 B left); the budget is unchanged. The palette's first
Alt+/ is unchanged at 20,475 B gz (the palette entry costs it nothing).

#### Added
- ⋯ → Simplified toolbar (a checkbox; focus returns to ⋯) and the palette
  entry "Simplified toolbar" (keywords: compact, fewer tools, minimal,
  full toolbar). The row then shows the ladder's T4 set at any width:
  alignment and indent behind ¶, the context slot as one button, the
  colour pair as one button, Outline and Filter behind View, size as one
  menu, Insert without its label, Theme in ⋯. Every tool stays one click
  away through those stand-ins; below the T4 width the ladder applies as
  before.
- The status pill confirms each change ("Simplified toolbar on" or "Full
  toolbar on") with Undo.
- The setting is remembered in this browser (`tinydocy-ui`), survives
  "Forget my choices" and is read before the first paint, so the full row
  never flashes on load. With `NEXT_PUBLIC_REMEMBER_CHOICES=0` the item is
  disabled with "Remembering choices is turned off."
- Turning it on or off keeps the row at one Tab stop, and a stop on a tool
  it hides moves to that group's stand-in.

#### Fixed
- When the responsive ladder hides the item holding the row's Tab stop,
  the stop now moves to that group's stand-in (¶, View, colour) instead
  of whichever item is now at the same position.

### Palette leak test baseline

#### Fixed
- **Tests:** `palette-leaks.spec.ts` compares window and document listener
  counts only once two reads 1.5 s apart agree. A tab left within the last
  second keeps its provider (and that provider's `pagehide` listener) until
  `collab-session`'s deferred release, so on a slower runner the baseline
  missed one listener the after-switches read still had (101 vs 102,
  failing `main` since #37). A listener leaked per switch still fails.

### Design sign-off follow-ups

What the design sign-off of the smart toolbar design pass (#35) left
open: two narrow-phone layout fixes, a palette way back from "Remove a
format", palette polish, and an idle prefetch for cold offline starts.

The editor chunk goes from +16,680 B to +17,249 B of the 23.5 KB budget
(6,815 B left, was 7,384 B); the idle prefetch trigger is 58 B of that.
The palette's first Alt+/ loads 20,475 B gz of its 20,480 B budget (5 B
left, was 36 B); single-entry sets in `palette-sections.ts` became plain
id checks to make room. Budgets are unchanged.

#### Added
- After a saved format is removed, the Alt+/ palette offers
  "Restore ‘X’" first under Suggested here, until the next removal, a
  restore or a reload. The pill's Undo lasts 5 s, which a keyboard user
  may not reach. Restore puts the format back where it was; a row that
  cannot run says why (the name is taken again, or the 20-format cap).
  It is never kept in Recent.
- When the browser is idle after the first server sync, the app also
  fetches the formatting engine, the announcer and, on desktop, the
  selection bubble with its status pill, so the service worker has them
  and a load failure on a cold offline start is still said.

#### Changed
- Palette: Paint format and Repeat formatting show their icons
  (Paintbrush, Repeat); the ⋯ menu's Paint format shows the brush too.
  Size rows read "Extra small text" instead of "Font size: Extra small".
- Phone Aa sheet: Save's reason line sits right under "Save selection as
  format…" (about 2px, was about 13px), so the two read as one item.

#### Fixed
- On narrow phones (320px) the empty title's placeholder wraps to two
  lines and covered the first body line. It is in flow now, so the title
  grows with it; the caret still starts the first line.

### Toolbar menu alignment

Three visual inconsistencies in the toolbar menus. The layout changes sit
in the lazy menu chunk; only the list labels are in the editor chunk,
which grows by 1 B to +16,680 B of the 23.5 KB budget (7,384 B left).

#### Fixed
- Items without an icon start their text in the icon column, beside the
  items that have one: Delete row and Delete column (Row ▾, Column ▾ and
  the T3 Table tools menu), Paint format and All actions… (⋯ More
  formatting), and the four align items in the T3 ¶ menu.
- In ⋯ More formatting, the plain items keep the toggles' check column,
  so every shortcut ends at the same edge.
- The desktop List menu says "Bullet list", "Numbered list" and "Task
  list", as the phone and the action registry do, and is as wide as its
  longest label.

### Touch-tablet toolbar test flake (fix/e2e-focus-title-race)

#### Fixed
- **Tests:** `EditorPage.focusTitle()` waits for the frame in which
  Tiptap's deferred `view.focus()` runs. In a touch context on a Mac
  host, Tiptap takes the browser for iOS and focuses the editor at once,
  so the helper returned early. The late focus then pulled focus back
  from the toolbar after Alt+F10, and the touch-tablet "no tooltips"
  test in `toolbar-surfaces.spec.ts` failed about one run in three under
  three workers.

### Lazy toolbar menus

Every toolbar menu's popup and items move out of the editor chunk into one
lazy chunk (owner decision O1, the "menu bodies lazy" lead in contract A9;
amendment A13). Nothing changes for the writer.

The editor chunk goes from +23,994 B to +16,679 B of the 23.5 KB budget
(7,385 B left, was 70 B); the budget is unchanged. The palette's first
Alt+/ loads 20,444 B gz of its 20,480 B budget (36 B left, was 8 B).

#### Changed
- The triggers and Base UI's menu root stay in the editor chunk; the
  popups, positioner and items (Text style, Alignment, List, Insert, ⋯,
  the context slot's menus, the ladder stand-ins and the phone List cell)
  load as one chunk on a trigger's hover or focus, when the browser is
  idle after the first sync, or on the first open, which waits for it.
  Keys pressed while it loads are replayed into the menu, so a keyboard
  open still lands on the first item and loses no key.
- A menu whose chunk does not load says "Couldn’t open the menu." on the
  status pill, with Retry, as the palette does.

### Smart toolbar follow-ups

Minors left by the a11y review of the smart toolbar (contract §10), and
the design pass of PR E's surfaces
(`docs/superpowers/specs/2026-11-13-smart-toolbar-design-pass.md`).

The editor chunk ends at +23,994 B of the 23.5 KB budget (70 B left);
the budget is unchanged. The palette's first Alt+/ loads 20,472 B gz of
its 20,480 B budget.

#### Fixed
- Back on the phone selection bar dismisses the cells for that
  selection only.
- The Repeat extend session merges into its own bundle, not the shared
  memory another tab may have replaced (bold here plus red here no
  longer repeats as the other tab's italic plus red); "Forget my choices"
  ends the session.
- Saved formats stay fresh across tabs with no component mounted (the
  palette no longer lists or applies a format another tab deleted).
- Format names also lose the soft hyphen, the Arabic letter mark, the
  word joiner and the invisible operators.
- Alt+/ no longer takes Option-hyphen (en dash) on German and Swiss Mac
  layouts: it needs a key that types "/" (or "÷" on US-like Mac
  layouts); Alt+Shift+Z stays the fallback.
- While the engine loads, remote and meta-only transactions no longer
  push the user's own out of the capped buffer, and every engine use
  records the buffer first.
- **Selection bubble:** the bubble stays while any of its popups is open
  (the colour dialog).
- **Action palette:** no zoom under reduced motion. Esc in the save view
  goes back to the list, with focus in the search field; a second Esc
  closes. The format name is capped at 40 characters (it was cut silently
  at 40 after accepting 160) with a visible "Up to 40 characters" hint,
  saving announces "Saved format ‘name’", and the same error or an
  unavailable action's reason is read again on every try.
- **Palette order:** Repeat formatting is suggested once a bundle exists
  and Format opens with Paint format; saved formats have their own Your
  formats group; Undo and Redo moved to their own History group. A search
  for "repeat" ranks Repeat formatting above Paint format.
- New `lib/announce.ts` (`announce(message, options)`): one polite,
  visually hidden status node for messages that outlive the control that
  sent them, which also feeds the status pill.
- **Phone List menu:** tapping the list type that is already checked kept
  removing the list; it now only closes the menu, as on desktop.
- **One Esc leaves the row (M3):** Esc on a row, bubble or phone-bar item
  returns to the editor with its selection in one press, even while the
  item's focus tooltip shows (the toolbar takes the key in the capture
  phase; the tooltip still closes). A hover tooltip keeps its own Esc
  (WCAG 1.4.13), and an item whose popup is open keeps the key.
- **Short text style at T5 (M8):** the narrowest ladder tier shows "Text",
  "Title", "H1"–"H6" or "Mixed" instead of a truncated "N…". The trigger
  is named by its visible text, "H2 Heading 2" at T5 and "Heading 2" above
  it (WCAG 2.5.3).
- **Outline overlay below 950px (M11):** focus leaving it (Tab, a click in
  the row or the tabs) closes it, Esc anywhere closes it and returns focus
  to the trigger, and an outline with no headings focuses the dialog
  instead of dropping focus on `<body>`.
- **Connection chip at 320px (M15):** the status and links cards wrap and
  a long name truncates, so nothing is clipped off the left edge (WCAG
  1.4.10).
- **Lazy surface failures:** a colour popover or Insert step whose chunk
  does not load names it in the popup ("Couldn’t load colours.", "…the
  table picker.") with a muted alert icon and a Retry button that fetches
  the chunk again in place (design pass §12); reopening also retries. A
  palette that cannot load says "Couldn’t open actions. Check your
  connection and try again." on the status pill, with Retry, instead of
  staying silent. The bubble still just stays away.
- **Palette ranking:** groups sort by their best match again (a cmdk
  1.1.1 bug looked groups up by a value they never had, so any weak match
  under Suggested here beat a strong one in Format): "paint format",
  "format painter" and "brush" find Paint format first, "repeat" still
  finds Repeat formatting. The highlighted row stays in view as the
  groups reorder while typing.
- **Saving a format** announces once, as a confirmation ("Saved format
  ‘X’" or "Replaced format ‘X’"); the palette said it a second time.
- **Aa sheet colours:** ↑/↓ follow the swatch lines as the sheet lays
  them out (its grid fills the width), so they keep the column.
- **Touch tablets:** tooltips and shortcut glyphs are hidden on a coarse
  pointer at any width, not only with the phone bar.
- **Alt+F10 at 800px:** no longer reproducible on `main` (62 runs of the
  old repro pass); the 768px handoff test drives Alt+F10 again, and a new
  test repeats Alt+F10, arrows and Esc at 800px, loaded there and after a
  resize hid the tab stop.
- **Design sign-off (PR #35):**
  - Near the top of the page the desktop status pill no longer covers
    the selection bubble: it moves 8px right of it (or below it), so a
    second click on the armed brush cancels.
  - The phone Aa sheet no longer scrolls sideways at 320px and 375px:
    "Save selection as format…", "Remove a format" and the Remove list
    span the sheet, the list is inset under its toggle instead of mixed
    into the formats, and long names truncate. Why Save (or a format) is
    unavailable is a visible line, since phones have no tooltips.
  - A disabled menu item's label dims (a bare-text label did not), and
    its reason is read once, as the description, not also in the name.
  - While Paint format is armed, Esc on a toolbar item or in a menu no
    longer closes its pill: only Esc in the text does, which also
    cancels painting.
  - Arming Paint format and cancelling no longer replaces the Repeat
    bundle; it is remembered only once applied. A bundle that only clears
    reads "Plain (removes formatting)" and is not suggested first in the
    palette.
  - The presence and Privacy chips hide while the phone selection bar
    shows, instead of showing through behind its pill.
  - The phone brush pill says "Select text, then tap the brush again"
    (no emoji), and the "Couldn’t load" hint is no longer padded twice.

- **Typing budget flipped between runs, partly addressed**
  (`performance.spec.ts`). Every trial generated its own random document,
  so the two arms typed into different documents; at 50 headings that
  difference outweighed the toolbar's (resampled, about 27% of runs failed
  with a new document per trial, about 1% with one shared document). All
  trials of a heading count now share one document. One discarded warm-up
  trial per arm runs first, each arm waits for its own end state (toolbar
  mounted or gone) and then for an idle main thread, trials time 200
  keystrokes after 20 warm-up ones (was 90 after 10), and `PERF_ROUNDS`
  defaults to 7 (was 5). Both sizes can still fail on the 10% budget (see
  Known below): in isolation 50 headings passed 10/10 (was 8/10) and 10
  headings 8/10 (unchanged), and in a full chromium + perf run 50 headings
  failed once (5.0 vs 4.5 ms). The test timeout is now 300 s (about
  1.4 min per heading count locally, was about 36 s).
- **Arrow p95 measured the toolbar arm first and colder, on a cliff**
  (`toolbar-perf.spec.ts`). At 720 px the 60-key walk scrolled about five
  times; the frame after a scroll lays out the revealed blocks and costs
  several times a normal key, and those frames were about 5% of keys, right
  at the p95 rank, so one more or one fewer moved an arm's p95 by hundreds
  of ms. Both arms now open the same generated document in fresh 1280×4000
  contexts (the test checks that the walk does not scroll), run a discarded
  warm-up round each, then three interleaved rounds from the same start
  once the main thread is idle. Each press is one sample (Shift's own
  keydown used to count as a second) and waits for the previous press to
  paint, and p95 is taken over all of an arm's presses. Scroll frames are
  therefore no longer part of this budget. `TOOLBAR_PERF_CPU_THROTTLE`
  throttles both arms for local reproduction. The test timeout is now
  300 s.
- **Leak spec heap bound sat close to warm-up growth**
  (`editor-leak.spec.ts`). The baseline is now taken after 12 warm-up tab
  switches (was 6), and each measurement repeats GC and reads until two
  readings agree, instead of one reading after a fixed 2 s.
- **Resize gripper test timed out** (`extensions.spec.ts`). The lazy
  selection bubble registers its plugin when its chunk lands; that
  reconfigures the editor, ProseMirror recreates every plugin view, and the
  media controls hide an active gripper when theirs is destroyed. On a busy
  machine this landed after the hover. The test now waits for the bubble's
  plugin first.
- Known, not fixed here: the same reconfigure hides an active gripper for
  a user who hovers an image while the bubble chunk is still loading. The
  hide on plugin-view destroy is in `@docs.plus/extension-hypermultimedia`.
- Known, not fixed here: at 10 and 50 headings (p95 about 3-6 ms) single
  trials still swing by about 10% in both arms, from bursts of consecutive
  slow keystrokes whose cause was not found (they hit both arms alike, and
  line up with neither offline copy writes nor WebSocket sends), so the
  typing budget can still fail on noise. At this p95 and 0.1 ms timer
  ticks a 10% budget sits at the measurement floor; the ways out (gate on
  a larger document only, more rounds, or another measure of the
  toolbar's per-keystroke cost) change the gate and are the owner's call.

#### Added
- **Diagram ▸ templates in the Insert menu (M17b, design pass §9):**
  Diagram is one standard submenu row (hover, click, Enter or →) with the
  five Mermaid templates and their icons (Flowchart, Sequence, State,
  Mind map, Pie chart); the last used one is noted "Last used" and
  focused first. A collision flips the submenu to the menu's other side,
  never over its rows. When no template can go here (the title, inside a
  diagram) one note at the top says why instead of a reason per row.
  E's `template.mermaid` no longer shows up as a second, icon-less
  "Insert diagram" row. The submenu rides in the insert step's preloaded
  chunk; until it lands, Diagram is one item that inserts.
- **Paint format (design pass §1–2)** replaces Copy formatting: a brush
  after a separator in the selection bubble (28×28, `aria-pressed` while
  armed), "Paint format" in ⋯ and the palette. It picks up the formatting
  at the selection or caret (plain text picks up plain) as the remembered
  Repeat bundle. While armed the editor shows a copy cursor; the next
  mouse selection paints it as one undo step; on the keyboard, Alt+F10 to
  the brush, Esc back to the text, select, then ⌘⌥V (Ctrl+Alt+V or F4)
  or the brush again; on touch, tap the brush, select, tap it again
  (never on its own). Esc in the text, the brush on the same selection, a
  document switch or read-only cancel it.
- **Status pill (§5):** every announcement also shows as a short pill,
  8px under the sticky row on desktop and 8px above the phone bar (beside
  its cells, never in a masked element; the presence and Privacy chips
  sit under the bar's layer). It closes after 2.5 s (5 s with Undo or
  Retry), stays while hovered or focused, and Esc closes it. Repeat with
  nothing remembered says "Nothing to repeat yet. Format some text or use
  Paint format."; Repeat confirms "Repeated Bold, Yellow highlight".
- **Your formats in the text style dropdown (§4):** after the styles,
  each saved format named in its own formatting (described by its long
  label), "Save selection as format…" (the palette's save view) and
  "Remove a format ▸", which removes at once with Undo on the pill. The
  section is a lazy chunk loaded with the dropdown. A disabled item says
  why on a visible second line. The Aa sheet has the same Your formats
  section, with "Remove a format" (a tap removes, Undo on the pill, which
  sits above the open sheet). The Save dialog's "Remove a format" link
  at the cap opens the dropdown, or the sheet on a phone, at that list.
- **Format chips in the palette (§8):** Your formats rows show "A" in
  the format in their leading slot.
- **Phone selection bar (§6):** eight 44px cells, B I U A▁ ✎▁ 🔗 🖌 ✕,
  with no scroll or edge fades (U moves to the sheet below 360px; strike
  and clear formatting are in the sheet). The colour cells show the
  remembered colour as a bar; ✕ has a left divider.
- **Announcements** through one polite live region (`lib/announce.ts`):
  "Repeated Bold, Italic", "Picked up Bold. Select text to apply.",
  "Formatting applied", "Applied 'X'", "Saved format 'X'" / "Replaced
  format 'X'", "Removed 'X'", and the reason when the Repeat key cannot
  run (the key is then handled, not passed on).
- **Phone context slot cell:** the docked bar shows the current block's
  tools as one 44×44 cell between Indent and Insert (spec §4.7): section
  fold and moves, code language and copy, table rows and columns, and
  media options (a direct button, as in the row), from the same registry
  actions as the row's slot. It is held
  while focus is in the bar or its menu, so another writer's edit never
  removes it under focus. Below 404px Redo lives in the sheet, so the cell
  never shifts the others; below 360px the cell's tools move into the
  sheet (the language as a native select). The cell shows its kind
  (heading, code, table or image icon) beside its chevron, and the code
  menu has a "Language" group after a separator, with the current
  language checked, aliases included (`js` checks JavaScript).
- **Safe areas:** `viewport-fit=cover`. The tab strip and the loading
  skeleton clear the status bar and notch, the shell keeps clear of
  landscape notches, the phone bar keeps its cells above the home
  indicator while the keyboard is closed, and the Aa sheet and the
  about, privacy and offline pages pad by the insets. Desktop is
  unchanged.
- **Swipe down to close the Aa sheet:** drag its header (new handle)
  down past 80px or flick it; shorter drags snap back, reduced motion
  makes both instant, and Done, Esc and the backdrop still close it.

#### Changed
- **Design pass surfaces (§7–§12 of
  `docs/superpowers/specs/2026-11-13-smart-toolbar-design-pass.md`):**
  - **Save as format:** "Reuse this style anywhere. Saved on this
    device.", a preview box with "Sample text" in the format and its long
    label, an empty name with the placeholder "e.g. Warning", and Save
    disabled until the name is non-blank. Saving over a name says
    "Replaces your format ‘X’." first; at 20 formats the dialog says so
    with a "Remove a format" link (`formats.remove` UI intent). The view is its own chunk, loaded when it
    opens, so the palette chunk could take the row changes.
  - **Palette rows:** a leading `size-4` slot with the registry icon or a
    colour chip; 32 px rows, 48 px with a second line. Colour rows are
    named once ("Orange text"); saved formats get their own "Your
    formats" group, named by the format. An action under "Suggested here"
    (now at most 4) is not repeated in its home group, and unavailable
    rows sort to the bottom of theirs with the label at full contrast,
    the reason muted (`text-foreground/70` when selected) and no shortcut.
    The selected row's bar uses the focus-ring colour. Repeat formatting
    is named alone, with what it applies as its second line.
  - **Shortcuts:** toolbar tooltips use the palette's and menus'
    formatter, one `<kbd>`: "⌘⌥V" on macOS, "Ctrl+Alt+V" elsewhere (it
    said "Mod" off macOS).
  - **Menus:** a disabled item shows its reason as a visible second line
    (`DropdownMenuReason`, still its description); only the label and
    icon dim. Title-only and hidden reasons are gone from the row menus
    and Insert.
  - **Colour popover:** low-contrast highlights are no longer dimmed;
    their dotted border is 60% foreground (≥ 5:1), and the note names the
    colour: "Dotted: hard to read with Red text". The popover body and the
    table grid styles load with their own chunks, off the editor chunk.
- **Loading is not a state the user sees:** before the formatting engine
  lands, its actions are available and a click waits for it, as the
  Repeat key does; "Formatting tools are still loading." is gone. A
  failed load (a brush, Your formats, the Repeat key or a palette row)
  says "Couldn’t load formatting tools." on the pill, with Retry.
- "In this doc" formats left the menus and the palette, and the short
  "B · I · Red" notation is gone from all UI text.
- **Touch:** no tooltips and no shortcut glyphs on a coarse pointer; a
  tap on an unavailable phone cell or sheet row shows its reason on the
  pill instead, and a focused phone cell keeps its ring inside the bar.
  The Aa sheet's sections and row labels have a clear hierarchy, and its
  swatches fill the width.
- PR E's formatting engine (`lib/editor-actions/v11-engine.ts`) now lives
  in one lazy chunk. The selection bubble and the phone selection cells
  reach it through `getV11Engine()` / `loadV11Engine()` like the palette,
  instead of each carrying a copy (about 5 KB gz each). A unit test
  fails on any static import of the engine from app code.
- The selection-wide code check runs once per snapshot and stops at the
  first formattable character.
- E's palette keywords ride with the engine, and the eager shell drops
  its listener set, to keep the editor chunk near flat (+148 B gz).

### Smart toolbar later-phase plans (docs)

Docs only, no runtime change.

#### Added
- Implementation plans for the features spec §8 item 6 lists as "Later",
  in `docs/superpowers/plans/2026-11-13-smart-toolbar-later-*.md`:
  Continue where you left off (M15), the "/" menu, hover preview and the
  progressive-disclosure toggle. Each plan is grounded in `main` at
  `7abadc1` and states that it needs no schema or protocol change. Each
  also gives its WCAG 2.2 AA requirements, its performance and test plan,
  and its share of the editor-chunk headroom left under contract A12. The
  four allocations, plus Turbopack's split cost for new lazy chunks, add up
  to more than that headroom, so expect an owner budget amendment. The
  progressive-disclosure toggle is the cheapest and should be measured
  first.
- No plan for Document styles (M14b): its `styleRef` allowlist entry must
  ship in a deploy before the mark (spec §3.1), and nothing has been
  deployed yet. The "/" menu plan records why under "Not in scope".

### Smart toolbar v1.1, PR E: action palette and repeat formatting

Rebuilt on `main` after v1 (#32), branch `feat/smart-toolbar-e`.
Ships with v1's first deploy: the owner waived spec §8's 14-day hold and
raised the editor-chunk budget to 23.5 KB for E (contract A12; growth
+22.9 KB, of which E's eager shell is about 2.4 KB).

#### Added
- **Action palette:** Alt+/ (fallback Alt+Shift+Z) opens a searchable list
  of every registry action, grouped Recent, Suggested here, Format, Insert,
  Section, View and History; unavailable entries stay listed with their reason. The
  palette (cmdk 1.1.1) is a lazy chunk loaded on the first open, rendered
  in v1's `SurfaceBoundary`; one capture-phase key listener serves every
  tab.
- **Repeat formatting and Copy formatting:** Mod+Alt+V (and F4 off macOS)
  applies the last formatting as one undo step, setting marks rather than
  toggling them; Copy formatting picks up the selection's formatting.
- **Your formats** (saved in `tinydocy-formats`, kept by "Forget my
  choices"), **In this doc** (formats the document already uses, scanned on
  demand and never stored) and **Mermaid templates** (flowchart, sequence,
  state, mind map, pie).
- **Repeat split button** in the selection bubble, with the Formats menu
  (Repeat, Copy formatting, Save as format…, Your formats, In this doc).
- **Phone selection cells:** on the docked phone bar a text selection swaps
  the cells to B, I, U, S, text colour, highlight, link, clear and Repeat,
  with a sticky "Back to all tools". The bar never swaps under keyboard or
  VoiceOver focus or with the Aa sheet open, stays one toolbar, and scrolls
  sideways with scroll padding under the Back cell.
- Remembered choices (the Repeat bundle, Recent, the last diagram template)
  persist in v1's memory layer (`tinydocy-choices`).
- No schema, server or environment change; no Deploy step.

#### Changed
- **Bundle:** E's action bodies, Repeat commands, bundle recorder, saved
  formats, doc scan and diagram templates load as a lazy engine chunk when
  the editor is created; only the action definitions, the Repeat key
  binding and the palette listener stay eager. Until the engine lands
  (milliseconds), E's actions read "Formatting tools are still loading."
  and up to 50 transactions are buffered for the recorder. Measured with
  `scripts/check-editor-chunk-size.ts`: 401,311 B gz, +23,423 B over the
  baseline against the 20,480 B budget (v1 r2 alone: +19,346 B); E as first
  built measured +28,250 B. The budget is not raised here.
- **Palette budget** is 20 KB gz (owner decision O5, contract A7): 19,981 B
  on a local production build. The nightly `pwa` job runs the
  `PALETTE_BUDGET=1` check on its production build.
- The smart-toolbar barrel no longer re-exports `RepeatSplitButton` and
  `PhoneSelectionCells` (contract A6, E's sub-bullet): it pulled them into
  the editor chunk.
- Edits outside E's file scope (`nightly.yml`, cmdk's
  `patchedDependencies`, the phone bar, the barrel, `tests/TESTING.md`) are
  listed under the owner's ownership grant, contract A6.
  `tests/unit/ci/cmdk-patch.test.ts` fails when cmdk moves off 1.1.1 or the
  patch is missing.
- `palette-leaks.spec.ts` logs tab-switch heap and live editors.

#### Fixed
- **Repeat pressed before the engine chunk loaded did nothing.** On a slow
  network or a busy device the shortcut could arrive first; the key is now
  taken and Repeat runs once the engine lands, if the selection has not
  moved.
- The palette's search field keeps `aria-activedescendant` on the
  highlighted option on open, after arrow keys, while filtering, and drops
  it when nothing matches (WCAG 4.1.2); `patches/cmdk@1.1.1.patch` re-syncs
  the attribute.
- Palette rows name their keys with `aria-keyshortcuts` and hide the glyph
  from assistive technology; on a coarse pointer the rows and the Save as
  format field and buttons are 44px tall.
- Palette rows are named for their own action ("Heading 1", not "Heading 1:
  Normal text"), and the current style and alignment show a check and ",
  current" (WCAG 2.4.6).
- A polite status region announces "N actions" or "No matching actions"
  300 ms after the search changes (WCAG 4.1.3).
- In forced colours the palette and the Save as format form keep a
  CanvasText border.
- A palette or engine chunk that fails to load (offline, or replaced by a
  deploy) leaves the editor working: the palette closes and the next Alt+/
  fetches it again; without the engine the palette still opens.

### Smart toolbar plans for PR C, D1, D2 and E (docs)

Docs only, no runtime change.

#### Added
- Implementation plans for the rest of the smart toolbar rollout in
  `docs/superpowers/plans/`: PR C (text colour and font size schema,
  release N+1), PR D1 (action registry, sorted row and context slot),
  PR D2 (surfaces, memory and the responsive ladder) and PR E (palette,
  Repeat formatting and saved formats). They are the plans the work started
  from; where they differ, the v1 contract
  (`docs/superpowers/specs/2026-11-13-smart-toolbar-v1-contract.md` on the
  integration branch, §10 amendments) records what was built.

### Editor leak on tab switch (fix/editor-tab-leak)

Not specific to the smart toolbar: `main` has leaked since `@tiptap/markdown`
was added, so this fix can ship to `main` on its own.

#### Fixed
- **Destroyed editors stayed in memory.** `@tiptap/markdown` registered each
  editor's tokenizers on the module-wide `marked` instance and never removed
  them, which kept every closed editor reachable: 20 tab switches left 7
  extra live editors and 6 MB more heap, without limit. Each editor now gets
  its own `Marked` instance (`marked` is now a direct dependency, at the
  version already installed), and `tests/e2e/editor-leak.spec.ts` checks
  that 20 switches return to the baseline.
- Known, not fixed here: while a Playground image request is still pending,
  Chromium keeps the `<img>` alive and, through the media resize gripper's
  listeners, its closed editor. They are released once the request settles.
- **Tab-cap e2e timed out in CI.** `tabs.spec.ts` "create tab is blocked
  when cap is reached" slept 120 ms after each of its 48 clicks; on `main` it
  had grown from 16 s to 30 s in CI and already failed once there. It now
  waits for each new tab instead (about 9.8 s to 5.5 s locally), checks the
  tab count equals the cap in the button title, and allows 60 s for the 49
  editor mounts. The leak fix did not slow tab creation (about 80 ms per tab
  before and after).
- **Leak spec heap bound.** Heap still grows about 5% over 20 switches
  without a leak (it levels off near 10%), so the 5% bound in
  `editor-leak.spec.ts` failed most local runs. It is now 10%; the leak
  added about 17%, and the live-editor count stays the main check.

### Smart toolbar v1 integration (PR C + D1 + D2, r2 surfaces)

**Release order (owner override O10, 2026-11-13):** the owner chose to merge
v1 to `main` before release N (PR A + B) was deployed and before the N+1
adoption reading. The next deploy therefore goes from pre-N straight to N+1:
follow PR B's Deploy note and then PR C's in one window (Hocus first,
confirm `min=2 (floor 2, env 0)` and the refusals, then Next). Tabs still
open on the old build are refused per document (`client_outdated`) until
they reload; the mixed-version soak shows no content lost and no throttle
bans. PR E (palette, Repeat formatting, saved formats) is **not** part of
v1: it stays on its own branch until D's metrics hold for 14 days.

**What v1 has:** the sorted row, the context slot, the colour popover with
split faces, the size stepper, List and Insert menus, the memory layer with
Forget, the responsive ladder, the desktop selection bubble, the outline
overlay below 950px, and the docked phone bar with the Aa ("Text format")
sheet.

**Not in v1 yet** (spec §8 PR D items, deferred by contract §1.3): the phone
bar's context slot cell, and the mobile selection swap and Repeat split
button (PR E).

**Gates** (contract §10): the Nightly soaks (A10) and the Linux CI chunk
measurement (+18.9 KB of 20 KB) passed on the integration branch; release N
and the adoption reading are waived by the owner (O10), and the ladder
thresholds (A5) ship as measured. O1 to O4, O6, O8 and O9 are
decided: O2 (arrow-key p95) is log-only in v1, O8 waives the collab typing
comparison, and O9 accepts production's 2 MiB cap as the limit for
format-toggle growth (2026-11-13). O7, the perf typing budget, is closed by
the combined run (toolbar on 4.6/5.4 ms vs off 4.8/5.8 ms median p95). The
owner's O5, the palette budget, is E's A7 on `feat/smart-toolbar-e-v11` and
not part of v1.

#### Added
- **Selection bubble** (spec §4.3, desktop only): selecting text with a fine
  pointer shows B · I · U │ text colour split │ link above the selection
  (below it when the sticky toolbar or a collaborator's caret label is in
  the way). Every bubble action is also in the row. Typing, a node
  selection, code and Mermaid blocks, a selection inside one link and a
  read-only document hide it; Esc fades it out (90 ms) and keeps the
  selection; Alt+F10 focuses it when it shows, else the row. The colour
  popover opens from the bubble, away from the selection, and keeps it
  attached. Focus leaving the editor or the bubble (Tab, another control)
  hides it, and a click between its buttons keeps the editor focused. While
  the selection is scrolled out of view, or the bubble is wholly under the
  sticky row, it reads closed: Alt+F10 goes to the row and focus inside it
  returns to the editor. The bubble is its own lazy chunk (owner decision
  O1); touch devices and phone widths never load it.
- **Outline overlay below 950px** (spec §4.6, D2 Decision 5): from 768 to
  949px the outline slides over the page below the sticky toolbar instead of
  pushing it aside. It is a non-modal "Outline" dialog with a "Close
  outline" scrim; it focuses the active item when it opens, closes after a
  heading pick (caret at the heading's end), and Esc or the scrim return
  focus to the outline trigger (View ▾ at T4). Esc during a keyboard drag
  only cancels the drag. Its open state is never remembered, so a
  remembered "open" never covers the page on load; crossing 950px shows the
  docked state (M6) and keeps focus, or moves it to "Toggle outline".
- **More remembered choices** (spec §5, local only, cleared by Forget):
  - M4: a new code block takes the language most code blocks in the doc
    use (Mermaid excluded), else the last language you picked, else plain.
  - M9: the list face follows the last list type from the face, the list
    menu or a shortcut; the menu now runs the registry's `list.*` actions.
  - M10: at T1 the last inserted kind gets a labelled face beside the Insert
    menu; from T2 the plain menu pre-highlights it. A fresh profile keeps
    "+ Insert" (the fallback was "table").
  - M17a: the table grid reopens at your last size (now proven end to end,
    across reloads and Forget).
- **Responsive ladder** (spec §4.6): the fixed row is a size container and
  fits its width from 1440px down to 768px, mouse and touch, in paragraph,
  heading, code and table contexts. Tiers hide groups and show stand-ins:
  T2 size stepper to "M ▾", Insert icon only, Theme into ⋯; T3 align and
  indent to a ¶ menu, the slot to one button; T4 the colour pair to one
  button, Outline and Filter to View ▾; T5 U and S to an Aa menu, a short
  style value and no separators. Thresholds are the measured row widths
  (contract A5). Hidden items leave the roving order, and a resize re-stamps
  it so the row keeps one Tab stop. `toolbar-ladder.spec.ts` asserts the fit
  at every tier.
- **Docked phone bar** (spec §4.7, contract A6): below 768px the sticky row
  gives way to one 44px `role="toolbar"` docked above the on-screen keyboard
  (`visualViewport`, reset when focus leaves editable content, for iOS), with
  44×44 cells: Undo, Redo (from 360px; narrower phones find it in the sheet),
  Aa, Bold, Italic, List, Indent and Insert. Toggles show their state with
  `aria-pressed`. It hides in a read-only document. The caret and
  `scroll-padding-bottom` stay clear of the bar and the keyboard. The bar
  and its sheet are one lazy chunk, loaded only below 768px, so desktop
  never fetches them (contract A9).
- **Aa "Text format" sheet**: Colours first (the colour popover's panel:
  text, highlight, Recent, low-contrast dimming), then Style (Normal,
  H1–H6; locked in the title), Size (the XS–XL stepper, disabled in
  headings), Align and More (redo below 360px, outdent, underline,
  strikethrough, superscript, subscript, inline code, clear formatting,
  Forget my choices, link, a labelled theme switch), all registry actions
  with their reasons. It is modal: the page behind it is inert, the popup
  says `aria-modal` and Tab wraps inside it. Picks keep the sheet open;
  Link closes it and leaves focus in the link popover; Done returns focus
  to Aa. The bar's List menu is a radio menu like the row's.
- Crossing 768px with focus in the row or the phone bar moves focus to the
  toolbar that replaces it (same action when it shows one) instead of
  dropping it to the page.

- **Schema soaks in Nightly** (contract A10): a 50,000-toggle colour, highlight
  and size soak across three clients (convergence, stored copy, schema and
  size checks) and a mixed-version soak (pre-N clients refused, a release N
  editor freezes, nothing lost). `bun run test:soak:color` and
  `bun run test:soak:mixed-version`; see `tests/TESTING.md`.

#### Changed
- Mouse T2 starts below 1264px (was 1232px, contract A6): the widest M10
  face ("Code block") overflowed the T1 row by 31px. Touch is unchanged.
- The `list.*` actions use the list menu's in-place toggle (a list of
  another type is retyped in one step, nested lists too) and refuse the
  title; `toggleList` reports success only when the document changed.
- The row's scrollbar is no longer hidden: where it still overflows, the
  clipped controls can be found.
- On touch every row target is 44×44.
- Phones lose the sideways-scrolling row and its **Text style and colour**
  panel: the docked bar and the Aa sheet replace both.
- **Colour popover keeps open after a pick** (owner decision O4, spec
  §4.5): Enter or a click applies the swatch and keeps the popover open with
  focus on it, so writers can try several colours; Esc returns focus to the
  trigger. Focus opens on the applied swatch, else the section's first;
  arrows follow the token order; the check glyph sits on its own badge. PR
  A's per-swatch forced-colours border check runs on D2's swatches.
- **Low-contrast highlight swatches are dimmed** (owner decision O3, spec
  Appendix A): a highlight that would put the current text colour below
  4.5:1 is dimmed and described "Low contrast", but stays selectable; the
  focus ring keeps full strength. Text swatches never dim.
- **Editor chunk budget raised to 20 KB** (owner, contract A11): the r2
  fixes are eager and the budget had 16 B left; the combined branch measures
  +18.8 KB.
- **Editor chunk budget** (owner decision O1, contract A9): the Insert
  menu's table grid and embed form now load as their own chunk, on the
  Insert button's hover or focus (the colour popover and the bubble already
  did). The CI gate's budget is now +18.5 KB gz over the `58a9d22` baseline
  (measured +18.43 KB; spec §7 said +6 KB). Lazy slot controls and menu
  items were tried and reverted (contract A9).

#### Fixed
- **A lazy chunk that fails to load no longer crashes the page** (contract
  A9). If the colour popover body, an Insert step or the selection bubble
  cannot be fetched (offline, or a deploy replaced it), the popover stays
  empty or the bubble does not show; the editor and the tabs stay mounted
  and typing works. The next open fetches the chunk again. The colour and
  Insert chunks are now also fetched when the browser is idle after the
  first server sync, so the service worker caches them for offline use.
- **The selection bubble could vanish while open.** When its chunk arrived
  after the selection, the bubble was shown and then detached a frame later
  without closing, and it did not come back until the selection changed. It
  showed up as the intermittent `selection-bubble.spec.ts` failures under
  three e2e workers (contract A9 has the cause).
- **A selection change with focus inside the bubble threw.** Collapsing the
  selection programmatically (for example a remote edit) while a bubble
  button had focus made the bubble's hide run twice inside one transaction,
  and the second removal threw from the dispatch. Focus now returns to the
  editor instead.
- **Tab past the last bubble item dropped focus on the page.** It now
  returns to the editor with the selection intact, and the bubble stays
  away until a new selection, as after Esc.
- **The Insert face could undo a quote.** At T1 the remembered kind's face
  read as a "Quote" toggle, and a click with the caret in a quote unwrapped
  it. Faces are now named with a verb ("Insert quote"; the visible text is
  unchanged) and never show a pressed state, and Quote only inserts: inside
  a quote it is unavailable ("Already in a quote.").
- **The Insert step took focus back after it closed.** Base UI returns
  focus when the table grid or embed form unmounts, after its exit
  animation, and it always moved focus to Insert. A menu opened in that
  window (More formatting right after Esc on the grid, on a slow device)
  lost focus and closed at once; it failed CI under three workers. Picking
  a table size also ended with focus on Insert instead of in the new table.
  The step now stays rendered until it has finished closing, and focus goes
  back to Insert only when it is still inside the closing step.
- **A fold could stay half-animated.** Registering any editor plugin while
  a section was folding (the selection bubble mounts its plugin lazily)
  rebuilt the plugin views and dropped the timer that ends the animation,
  so the section stayed mid-fold until the next edit. The rebuilt view now
  finishes it.
- **Menu items read their shortcut as part of the name** ("Superscript⌘.").
  The hint is hidden from assistive technology and the item announces its
  keys through `aria-keyshortcuts`.
- `tests/e2e/editor-leak.spec.ts` also opens and closes the bubble and its
  colour popover 100 times and checks that the `document` and `window`
  listener counts (per event type, through CDP) return to the baseline.
- **Focus fell to the page when the ladder hid the focused control** (for
  example Underline at 850px, or browser zoom). It now moves to the same
  tier's stand-in, or the nearest visible item.
- **Crossing 768px with focus in the toolbar lost it.** Focus moves to the
  other toolbar, on the same action when it shows one.
- **The phone format sheet was not modal.** Tab escaped to the tab strip and
  the covered bar; the app shell is now inert while it is open, the popup is
  `aria-modal` and Tab wraps inside it. Link from the sheet leaves focus in
  the link popover.
- **A mixed state looked off.** `aria-pressed="mixed"` (bold on half a word)
  now shows a 6×2px half bar (≥3:1); in forced colours it is a dashed border,
  so the focus ring stays visible.
- **Menu items were 28px tall on touch.** On a coarse pointer they are at
  least 44px; mouse sizes are unchanged.
- **Colour popover polish:** a visible note under Highlight when swatches
  are dimmed for contrast, swatch borders at ≥3:1, and the roving focus
  follows a clicked swatch.
- **Reduced motion** turns off menu and popover animations, and the phone
  sheet's, not only the bubble's.
- An empty context slot no longer leaves two separators side by side.

### Smart toolbar v1, PR D1: action registry, sorted row and context slot

#### Added
- **Action registry** (`lib/editor-actions/core-actions.ts`, bodies in
  `lib/editor-actions/core/`): every toolbar command is one action with a
  label, icon, display shortcut, markdown hint, contexts and a reason when it
  cannot run. History reads the Yjs UndoManager stack; section moves, lists,
  tables and indent compute a real `can()` once per selection snapshot.
- **Context snapshot** (`lib/editor-context/snapshot.ts`): one O(depth) walk
  gives the kind (media, Mermaid, code, table, title, heading, list,
  paragraph), ancestor flags and the marks across the selection.
- **Sorted row** (spec §4.1): history, text style, size, B I U S, colour,
  link, Align ▾, List ▾, outdent and indent, the context slot, Insert and
  ⋯ More formatting (superscript, subscript, inline code, clear formatting).
  Controls never move or disappear: in a read-only document each says "This
  document is read-only." Group roots carry `data-toolbar-group` and
  collapsible items `data-collapse-tier` for the responsive ladder.
- **Context slot** (spec §4.2): a fixed 168px group before Insert with
  section tools (fold, move up, move down), the title lock, the code or
  diagram language and copy, table row and column menus, header row and
  merge or split, and Media options… (opens the media kit's toolbar with
  focus on its first control; Esc closes it and returns to the slot
  button). Contents hold while focus is in the toolbar; a section move
  carries the held heading id and refuses when a collaborator deleted it.
  The slot never clips focus outlines, and a long language name truncates
  (full name in the tooltip) instead of overflowing under WCAG 1.4.12 text
  spacing.
- **Keyboard model:** one Tab stop with a roving tabindex owned by the
  toolbar, Alt+F10 to the toolbar, Esc back to the document with its
  selection. With a focus tooltip open, the first Esc closes the tooltip
  and keeps focus (WCAG 1.4.13); the next returns to the document.
- **Clear formatting** (`Mod-\`, #392): removes every inline mark except
  links in one undo step; never touches block type, alignment or indent;
  disabled in code.
- **Shortcut hints** with `aria-keyshortcuts` on every toolbar action (#612).
- **Tests:** `toolbar-row.spec.ts` (row order, one Tab stop, Alt+F10 and Esc,
  slot per context, remote heading deletion while the slot has focus, clear
  formatting keeps links, read-only keeps focus, catch-up render budget,
  light and dark screenshots); unit tests for the snapshot, key combos, the
  core actions and the keymap.

#### Changed
- Indent and outdent mirror Tab (`sinkListItem`, then text indent).
- The toolbar Profiler records each update's `actualDuration`
  (`window.__toolbarRenderMs`, dev only); `toolbar-row.spec.ts` logs the
  catch-up render per burst in a 500-heading document and writes it to the
  perf report.
- Disabled reasons are full sentences ending in a period.
- Text style applies to a mixed range (the Style menu reads "Mixed") and
  keeps the range selected; a range that starts in the title is disabled
  with "Title is always H1."
- The toolbar's roving tabindex does no layout reads while focus is in the
  document, so slot swaps on arrow keys stay cheap; mark state for a range
  comes from one selection walk. `toolbar-row.spec.ts` reports arrow and
  Shift+Arrow p95 in a 500-heading document with and without the toolbar.
- `sanitizeCodeLanguage` moved to `lib/code-language.ts`.

### Smart toolbar schema (PR C, release N+1)

Release N+1's data layer for the smart toolbar. No toolbar UI. Merge and
deploy **only after the N+1 ship gates pass** (runbook: ≥ 95% `schema=2` over
24 h held ≥ 48 h, the refused-client and mixed-version soaks, the staging
drill).

#### Added
- **`textColor` and `fontSize` marks** (`extensions/text-style-marks/`):
  standalone, inclusive like bold, one token attribute each (`color`: the ten
  palette names; `size`: `xs sm lg xl`, the default size has no mark). They
  render only `data-text-color` / `data-font-size` for a known token, never
  inline style; anything else renders as plain text.
- **Commands for the toolbar:** `setTextColor`, `unsetTextColor`,
  `setFontSize`, `unsetFontSize`. Each is one transaction, an empty selection
  sets a stored mark, and an invalid token returns false. `setFontSize`
  refuses headings and the title.
- **Appendix A palette** in `extensions/text-style-marks/text-style-marks.scss`
  for light and dark, with a contrast test (text ≥ 4.5:1 on the page, page
  text ≥ 7:1 on every highlight) and a test that the SCSS matches
  `lib/text-style-tokens.ts`. Palette text on a palette highlight is often
  below 4.5:1 (77/100 light, 49/100 dark pairs): an open decision for PR D
  (spec Appendix A), with the failing set pinned in the palette test.

#### Changed
- **Highlights store tokens:** `setHighlight` / `toggleHighlight` accept a
  palette token or the release N `var(--tt-color-highlight-X)` form (stored as
  the token X) and refuse anything else, so the old "Default background"
  swatch is a no-op. `toggleHighlight()`, Mod-Shift-H and `==x==` now use
  yellow instead of an invisible mark; Mod-Shift-H on any highlight removes it
  in one press. Toggling and the popover's pressed state compare tokens
  (`activeHighlightToken`), so a legacy value counts as its token.
- **Hocus can rewrite stored legacy highlight colours** to their token on
  load (`afterLoadDocument`, alongside the `link`/`code` rename in
  `lib/yjs-mark-migration.ts`); tokens and unknown values are left alone.
  Off by default (`HOCUS_REWRITE_LEGACY_HIGHLIGHTS=1` turns it on): release
  N's popover compares raw values, so on a rewritten highlight N tabs would
  show no pressed swatch and need two clicks to remove it.
- **Paste keeps only our own styling:** our `data-text-color`,
  `data-font-size` and `data-highlight` (and release N's `data-color`) survive
  a paste between tabs; foreign colour, font size and background (Google Docs,
  Word, any `<mark>` without a token) paste as plain text. The Docs and Word
  tests use synthetic clipboard fixtures, not checked against a real
  clipboard.
- **Sizes stay out of headings:** a local edit that puts `fontSize` in a
  heading or the title (turning a sized paragraph into a heading, paste, drop)
  drops the size in the same undo step; sized text that reaches a heading
  remotely renders at the heading's size.

#### Security
- **Client schema floor in code:** `SCHEMA_FLOOR = 2`
  (`lib/security/client-schema-gate.ts`). Hocus enforces
  `max(HOCUS_MIN_CLIENT_SCHEMA, 2)`, so the gate is never log-only again and
  the env can only raise it. The startup line prints the effective minimum.
- **Ingress allowlist:** `textColor` and `fontSize` are allowed (this
  release's server half). Unknown names are still refused with 4422.

#### Deploy
Only after the N+1 ship gates pass, at low traffic. Hocus runs TypeScript from
source and the running `next start` keeps serving its existing `.next` until
it restarts, so pulling without building puts the server half live first.
1. In the live checkout: pull, then `bun install --frozen-lockfile` (no
   dependency changes in this release). **Do not build yet.**
2. **Restart Hocus first:** `bunx pm2@6.0.14 restart editor-hocus --update-env`.
3. **Confirm** `[hocus] client schema gate: min=2 (floor 2, env 0)` in its log,
   and within a minute a `client_schema` line: `ok` counts release N clients,
   `refused` counts any pre-N bundles (`client_outdated`; 0 is fine if none
   are left).
4. **Then build in a second checkout and swap it in.** Do not build in the
   live checkout: measured on spare ports (contract §2.3 builder check), an
   in-place `next build` under a running `next start` made the probed chunks
   return 500 for a moment during the build, and every changed chunk return
   500 from then until the restart while the old HTML still points at it, so
   pages that need a changed chunk fail (about 3 s locally with a warm
   Turbopack cache; longer on the live host). A `.next` built in another
   checkout and moved in served every page and chunk after the restart
   (checked locally, not on the live host). From `/opt/projects/editor.docs.plus`:
   ```sh
   git worktree add --detach ../editor-build HEAD
   cp .env.production ../editor-build/   # build-time NEXT_PUBLIC_* values
   (cd ../editor-build && bun install --frozen-lockfile && bun run build)
   rm -rf .next.prev && mv .next .next.prev && mv ../editor-build/.next .next \
     && bunx pm2@6.0.14 restart editor-next --update-env
   git worktree remove --force ../editor-build
   ```
   The floor and the allowlist are already live, so no N+1 bundle exists
   before the server half. Only the second between the `mv` and the restart
   can serve a missing chunk. To roll Next back, swap `.next.prev` back the
   same way; delete it once N+1 is healthy.
5. **Later, once release N tabs are gone** (the `client_schema` line's
   `builds` shows only the N+1 build id for a day), add
   `HOCUS_REWRITE_LEGACY_HIGHLIGHTS=1` to the Hocus env and restart it with
   `--update-env` at the next routine restart. It only tidies stored values;
   N+1 reads both forms.
6. Leave `HOCUS_MIN_CLIENT_SCHEMA` unset. **Never roll back below release N,
   and never lower the floor.** Before rolling Hocus back below this release,
   roll Next back first and set `HOCUS_MIN_CLIENT_SCHEMA=2` (release N's code
   has no floor); N+1 tabs still open then get 4422 on the new marks until
   they reload. See the runbook.

### Added
- **Smart toolbar surfaces and memory (v1, PR D2).** Not deployable on its
  own: it ships with PR C's marks and PR D1's row, after the N+1 ship gates.
  - **Memory layer** (`lib/remembered-choice.ts`): versioned local storage
    under `tinydocy-choices` (cleared by the new **Forget my choices**
    action) and `tinydocy-ui` (outline open state, kept by Forget). Every
    read is re-validated against an allowlist; hostile, oversized or
    other-version payloads fall back to defaults. Written only by actions
    after their command succeeds. `NEXT_PUBLIC_REMEMBER_CHOICES=0` turns it
    off.
  - **Registry actions** `color.*`, `size.*`, `insert.*` and
    `memory.forget` (`lib/editor-actions/surface-actions.ts`).
  - **Colour split pair** with remembered faces ("Apply text colour: Red")
    and a lazily loaded popover: Recent (five mixed colours, frozen while
    open), text colours and highlights as named `aria-pressed` swatches in
    a roving grid.
  - **Size stepper** (`spinbutton`, disabled in headings with a reason),
    **Insert menu** listing the registry's insert actions with a table size
    grid that opens at the last size and an embed link step, and a
    remembered **list face** for D1's list actions.
  - **Phones** reach text colour, highlight and size from the colour panel.
    On touch every target is 44×44: the panel wraps to a second line at
    360px instead of scrolling sideways, popover swatches wrap at six per
    line (arrow keys follow the lines), the table grid caps at 6×6, and a
    tap opens the colour popover without taking focus.
  - Swatches of a colour kind that can't apply here stay focusable but are
    `aria-disabled` with the reason. Forced colours keep each swatch's
    colour and show pressed as a ring, separate from the focus outline.
  - **Bundle gate:** `scripts/check-editor-chunk-size.ts` (CI step) keeps
    the editor chunk group within 6 KB gz of the `58a9d22` baseline.
- **Toolbar accessibility tests:** `@axe-core/playwright` (dev dependency), an
  axe sweep of the toolbar in seven editor contexts and three open popups in
  light and dark (`toolbar-a11y.spec.ts`, WCAG 2.2 AA including target size),
  the toolbar behaviour spec (`toolbar.spec.ts`), and a typing-budget
  assertion in `performance.spec.ts` (p95 with the toolbar within 10% of
  toolbar off, per-keystroke timer, `PERF_ROUNDS` default 5).
  `E2E_BASE_URL` overrides the Playwright base URL.
- **Rollout safety for the smart toolbar (release N).** Lets later releases
  add new marks and nodes without corrupting older clients: a client that
  meets a name it does not know freezes the document read-only by design and
  asks for a reload, and never deletes it. See
  `docs/operations/schema-rollout-runbook.md`.
  - **Client version gate, log-only:** `HOCUS_MIN_CLIENT_SCHEMA` (default 0,
    no floor yet). Hocus logs per-minute `client_schema` counts and refuses
    nothing until an operator raises it.
  - **`schema` and `build` socket parameters** sent by the client
    (`NEXT_PUBLIC_BUILD_ID`, default the git short SHA).
  - **Ingress name allowlist:** updates that introduce a node or mark name
    outside the schema (current names plus legacy `link`/`code`), or put
    anything but an element at the top of a document, are refused: Hocus
    closes that document's connection with 4422 (`schema_rejected`, logged
    as `ws_unknown_schema_name`) and the client does not reconnect. The
    toolbar's `textColor` and `fontSize` are refused until the release that
    ships them deploys its server half first.
  - **Freeze on unknown, repair on misfit:** the editor goes read-only on an
    unknown schema name or an outdated client and shows a notice (outdated:
    reload, device copy kept; Reload waits at most 2 s for the copies). Any
    misfit of known names is fitted to the schema instead (a missing title,
    an emptied document, a top-level list item or hard break, a list holding
    a bare paragraph), so one raw write cannot lock a document; a failed
    repair shows a banner and sends `schema_repair_failed`.
  - **Offline `~s2` namespace** for device copies, with a transactional merge
    of legacy copies (the legacy key is deleted only after a successful
    save; IndexedDB writes now settle on commit). Saves and removals of one
    document run in order, so a merge still in flight when its tab closes or
    the document is deleted never writes the copy back, and a removal drops
    every later save of a session opened before it (one still flushing on
    release, which a tab close cannot reach, or one connected without its
    copy after the hydrate timeout).
  - **Token-aware highlight rendering** (attribute key stays `color`) and a
    teal highlight variable. The playground seed uses tokens.
  - **Schema snapshot test** and **schema rollout runbook**.
  - Hocus servers spawned by tests (`spawnHocus()`) no longer outlive an
    interrupted test run.
- **Smart toolbar design** (`docs/superpowers/specs/2026-11-12-smart-toolbar-design.md`):
  sorted toolbar, colour and font-size tokens, a memory layer that remembers
  your choices, a context slot, responsive tiers, and a five-PR rollout with
  a client version gate. The research sources and rollout experiments sit
  alongside it. Docs only, no runtime change.

### Changed
- **Typing budget runs on its own:** `performance.spec.ts` moved to a `perf`
  Playwright project (one worker, starts after `chromium`). CI and
  `make test-e2e` run `--project=chromium --project=perf`; `make test-perf`
  runs `--project=perf --no-deps`.
- **Toolbar updates catch up within 1 s** (`TOOLBAR_MAX_WAIT_MS`) during
  continuous remote edits, such as a collaborator typing without pause; local
  typing still waits for a pause, so it never forces a toolbar commit.
- **Toolbar controls derive visibility in render,** so they hide at once when
  a document turns read-only, and per-keystroke listener work is gone.
- **Highlights with an unknown value render as plain text:** a highlight
  whose value is not a known token (old hex highlights, the old "Default
  background") renders without an inline style. Stored values are untouched.
- `.gitignore` ignores `.claude/launch.json`, the local preview config.
- **Nightly runs twice a day:** 03:41 UTC (night) and 08:00 UTC (morning).
- **docs.plus extension refresh runs daily** at 04:17 UTC instead of every
  three days. `bunfig.toml` still holds back releases younger than 3 days.

### Fixed
- **Focus outline and pressed underline on every button:** `Button`
  (`components/ui/button.tsx`) draws a 2px solid focus outline and, while
  `aria-pressed` is true, a short centred underline (12px wide, 2px tall, 3px
  above the bottom edge, at least 3:1), so the new look applies app-wide, not
  only in the toolbar. Both stay visible in dark mode and in Windows High
  Contrast (forced colours, where the underline uses `HighlightText`).
- **Disabled toolbar controls stay focusable** and say why they are disabled.
- **Style and list menus are named by value** ("Normal text", "No list") and
  use radio items; picking the checked item does nothing. They close after a
  pick and return focus to the editor at once, so the next keystroke lands in
  the document.
- **Text styles are disabled in the title,** with the reason "Title is
  always H1"; the style button still reads "Title".
- **Highlight swatches are named pressed buttons** in a dialog. Focus stays
  in the dialog, Esc returns it to the Highlight button, and toolbar arrow
  keys move from whichever control has focus.
- **Switching list type keeps the whole list:** bullet, ordered and task
  lists convert in place in one undo step, keeping every item and nested
  lists (task checked state stays only in lists that remain task lists).
  Before, only the caret's item moved to the new list and the rest became
  paragraphs.
- **"No highlight" keeps focus in the highlight dialog,** so Esc still
  returns focus to the Highlight button.
- **Typing stays in the editor after arrowing in the toolbar:** a later
  toolbar re-render no longer pulls focus back to the last arrowed control.
- **Indent and outdent buttons work in lists,** like Tab.
- **Headings and the caret stay clear of the sticky toolbar.**
- **Focus no longer drops to the page** when a toolbar control disappears.
- **Undo no longer wipes a new document:** the empty-document seed is kept
  out of the undo history.

### Security
- **Top-level content can no longer lock a document:** content other than an
  element directly in a document's editor fragment made y-tiptap throw before
  the client repair could run, so no client could open that document and open
  editors could later overwrite it from a stale view. Ingress refuses it when
  it can place it, but a client could slip it past by sending it before the
  block it follows (and before this release, with a single update). Hocus now
  deletes such content after every change to the fragment's top level, in the
  same broadcast that delivers it whatever its size (Hocuspocus no longer
  flushes its broadcast queue early at 1 MiB), and cleans stored documents
  when they load (`editor_root_swept` abuse event, at most one line per
  document per minute plus a count).
- **Size-cap bypass closed:** the update-size guard decoded frames by hand
  and could be bypassed with SyncReply frames or padded varints. It now
  decodes with lib0 exactly as Hocuspocus does, so the cap and the new name
  allowlist see every update.

### Deploy
1. Pull, `bun install --frozen-lockfile`, then `bun run build`.
2. Restart Hocus first: `bunx pm2@6.0.14 restart editor-hocus --update-env`.
   Confirm `[hocus] client schema gate: min=0 (log only)` in its log.
3. Then restart Next: `bunx pm2@6.0.14 restart editor-next --update-env`.
4. Leave `HOCUS_MIN_CLIENT_SCHEMA` unset. Read the `client_schema` counts.
5. From now on, never roll back below this release, and never lower the gate
   once raised (see the runbook). `NEXT_PUBLIC_BUILD_ID` is optional.
## 2026-11-11 · #23 Unit tests on bun test, advisory gate in CI

### Changed
- **Unit tests on `bun test`:** Bun's test runner with a happy-dom preload
  (`tests/setup.ts`) replaces Vitest. `bun run test` takes about 8 s,
  against 9–12 s with Vitest; the stress probe runs on its own
  (`test:stress`). Module mocks use `mock.module()` and `await import()`,
  and modules that read env at import time load through `importFresh()`.
  Make targets write JUnit XML to `test-reports/`.
- **Load harness:** clients use Bun's built-in `WebSocket`.

### Added
- CI fails on high and critical advisories (`bun audit --audit-level=high`).

### Removed
- `vitest`, `jsdom`, `@vitejs/plugin-react`, `ws` and `@types/ws`.

### Deploy
- Pull, build and restart as usual.

## 2026-11-11 · #21 Bun runtime everywhere, one SQLite driver

### Changed
- **Bun runtime everywhere:** `bunfig.toml` `[run] bun = true` runs Next.js
  (dev, build, start), Vitest, ESLint, Playwright and commitlint on Bun
  instead of Node. Node.js is no longer needed. Bun 1.4.4 or later is
  required (`.tool-versions`, `engines`, `packageManager`).
- **One SQLite driver:** the documents API, the retention script and the
  tests use `bun:sqlite` through `openSqlite()` in `lib/sqlite-open.ts`,
  like Hocuspocus already did. The app `tsconfig.json` now uses Bun types,
  so `tsconfig.hocus.json` is gone.
- **CI:** workflows no longer install Node. After install, CI puts a failing
  `node` stub on `PATH`, so anything that falls back to Node fails the run.
  Plain `bunx` ignores `[run] bun`, so workflows, git hooks and scripts call
  local tools as `bun <bin>` (`bun playwright test`, `bun lint-staged`).

### Removed
- `better-sqlite3` and `@types/better-sqlite3` (native addon).

### Deploy
- Upgrade Bun on the server to 1.4.4 or later **before** pulling
  (`bun upgrade`; check with `bun --version`). This change is tested and
  pinned on 1.4.4.
- Then `bun install --frozen-lockfile`, `bun run build` and restart the apps
  as usual. They run on Bun because `bunfig.toml` sits in their working
  folder.
- Optional: to move the PM2 daemon itself off Node, run
  `bunx --bun pm2@6.0.14 kill` and then
  `bunx --bun pm2@6.0.14 start ecosystem.config.cjs` (and `save` if you use
  a saved process list).
  After that, Node can be removed from the server.

## 2026-11-11 · #20 Brand favicon, dependency updates

### Fixed
- **Favicon:** `/favicon.ico` was still the Create Next App default, so
  browser tabs, bookmarks and other clients that ask for it showed the wrong
  icon. It now holds the brand "T" mark at 16, 32 and 48 px, generated from
  the same `BrandMark` as `app/icon.tsx` by `scripts/generate-favicon.tsx`
  (run `bun scripts/generate-favicon.tsx` after changing the mark).

### Changed
- **Dependencies:** `@docs.plus/extension-*` 2.2.0 → 2.3.0, Tiptap 3.33.0 →
  3.33.1 (`@tiptap/y-tiptap` 3.2.0 → 3.3.0), Next.js and
  `eslint-config-next` 16.4.5 → 16.4.6, `lucide-react` 1.72.0,
  `react-hotkeys-hook` 5.4.0, `@vitejs/plugin-react` 6.3.0, `sass` 1.108.2.
  Installed ahead of the 3-day `minimumReleaseAge` window on purpose (the
  guard in `bunfig.toml` is unchanged). TypeScript 7 is left for its own
  change.

### Deploy
- Pull, build and restart as usual.

## 2026-11-09 · #18 README badges, release workflow, testing docs

### Added
- **README badges:** CI and nightly status, latest release, license, live
  demo, docs.plus links (website, source, npm extensions, Discord) and the
  stack.
- **Releases:** pushing a `v*` tag publishes a GitHub release
  (`.github/workflows/release.yml`) with the pull requests merged since the
  previous tag and a link to this file. The first tag is `v0.1.0`.

### Changed
- The workflow-rules test allows a workflow without actions (the release
  workflow only runs `gh`) and checks once across all workflows that the
  action parser still finds some.
- `tests/TESTING.md`, the repo-conventions skill and `AGENTS.md` describe the
  current test layout, CI and nightly runs, the server-sync wait in e2e
  helpers and the resize-gripper exception.

## 2026-11-09 · #16 Caret after Enter, nightly tests, CI for update PRs

### Added
- **Nightly workflow** (`.github/workflows/nightly.yml`, 03:41 UTC and on
  demand) for the layers CI skips: the `pwa` project against a production
  build, the Yjs and quick multi- and single-user soaks, and the load
  harness (100 clients, distributed and conflicting edits).

### Fixed
- **Typing right after Enter or a heading shortcut no longer scrambles the
  text.** Chromium misplaces the caret when a character is typed into a
  block whose content `content-visibility: auto` (added in #12) is still
  skipping, such as one just created: "marker" became "arkerm". The block
  holding the caret now stays rendered (`CaretBlockVisible`,
  `extensions/render-once/`). Reproduced without TinyDocy in a plain
  `contenteditable`; with the fix, stress runs that failed 23–60% of the
  time pass, and switching it off brings the failures back. This was the
  real cause of the e2e caret races #15 worked around, so the tests' caret
  waits (`settleCaret`) are removed again.

### Changed
- **Extension update PRs run CI.** Pull requests opened with the workflow
  token start no workflows, so the scheduled `@docs.plus` update PR would
  wait forever on the required CI checks. The update workflow now starts CI
  on its branch (`gh workflow run`, the documented exception).
- The soak's filter journey and bot used a class that no longer exists, so
  they never filtered; they find the input by its label again. `openFilter`
  leaves an open bar alone.

### Deploy
- Pull, build and restart as usual. Start the first nightly run from
  Actions → Nightly → Run workflow if you want results before 03:41 UTC.

## 2026-11-09 · #15 Image resize handles, e2e races

### Fixed
- **Image resize handles appear on the image again.** A host rule made every
  top-level editor child `position: relative`, including the media
  extension's resize gripper, so its handles were drawn below and beside the
  hovered image (wherever the gripper sat in the document flow). The rule now
  skips the gripper.

### Changed
- **E2E tests no longer race the editor.**
  - Helpers wait for the server's first sync before editing (the editor is
    editable earlier, from the device copy); the editor region carries
    `data-server-synced` for them.
  - `buildDocument` puts the caret in the title through the editor;
    `openFilter` no longer closes a bar the shortcut just opened;
    `typeInNewParagraphAtEnd` replaces three copies.
  - The Mod-K test waits for the shift-arrow selection; the offline banner
    test waits for a full reconnect before testing that the banner returns.

## 2026-11-09 · #14 CI on every pull request

### Added
- **CI on every pull request and push to `main`** (`.github/workflows/ci.yml`).
  - The checks job runs Biome, ESLint, the typecheck, unit tests and the
    production build.
  - The e2e job runs the Playwright Chromium suite against `next dev` and
    Hocuspocus.
  - Jobs get a read-only token and no secrets, and actions are pinned to
    commit SHAs.
  - The stress probe is a timing benchmark, so it runs as a separate,
    non-blocking step.

### Deploy
- Nothing to deploy. To require these checks before merging, add the two CI
  jobs as required status checks in the `main` branch protection rule.

## 2026-11-09 · #13 Faster typing, changelog and README

### Added
- `CHANGELOG.md` (this file). Contributors add an entry under Unreleased with
  every pull request.

### Changed
- **Typing is 3–4x faster in large documents.** With 1,455 blocks, a
  keystroke reaches the next frame in 13–14 ms on desktop (was 52–69 ms) and
  50–56 ms on an emulated phone (was 203–282 ms). Mount time is unchanged.
  - The editor shell no longer re-renders on every transaction, and the
    editor options stay stable, so Tiptap no longer reconfigures the view per
    keystroke.
  - Toolbar controls share one store per editor: selection, mark, focus and
    editable changes update them at once; document changes update them after
    150 ms of quiet (`TOOLBAR_SETTLE_MS`).
  - Heading ids are assigned only when a change touches a heading, instead
    of walking the whole document.
  - The outline rebuilds at most every 250 ms while typing, notifies only
    when it actually changes, and re-renders only the sidebar.
  - Code blocks are re-highlighted only where a change touches them
    (`components/document-editor/incremental-lowlight.ts`).
  - The Yjs sync plugin skips its pass when the document is unchanged.
- Root README restructured for evaluators, self-hosters, operators and
  contributors.

## 2026-11-09 · #12 Installable app, offline editing, faster large documents

### Added
- **Installable app (PWA).**
  - Full web app manifest with a frozen `id` of `/`, plus icons: any-192/512
    and maskable-512 from `app/pwa-icons/[id]`, and an opaque apple-touch-icon.
  - `theme-color` follows the dark-mode toggle; iOS web-app metadata.
  - An install button in the status strip, with a one-line iOS
    "Add to Home Screen" hint.
  - Analytics records `pwa_install { outcome }` only.
- **Service worker** (`lib/pwa/*`, Next 16's native Turbopack worker):
  - pages are network-first, falling back to a stored copy or `/offline`;
    `/_next/static` is cache-first;
  - `/api`, RSC requests, cross-origin requests and WebSockets are never
    handled by the worker;
  - two-layer kill switch: `NEXT_PUBLIC_SERVICE_WORKER=0` plus a source
    `KILL_SWITCH` constant.
- **Offline editing, on by default** (`lib/offline/`, `lib/collab-session.ts`):
  - documents and the tab list open from IndexedDB before the server answers,
    and offline edits sync on reconnect;
  - copies last 14 days, at most 30 documents are kept, and offline edits pause
    at 512 KiB;
  - `/privacy` discloses the copies and has a "Delete offline copies" button;
  - `NEXT_PUBLIC_OFFLINE_CACHE=0` turns copies off and deletes stored ones.
- **Connection UX.**
  - Online / connecting / offline status with one live region.
  - Amber offline banner; tab create and close are disabled while offline.
  - A calm pre-ready offline notice; `100dvh` layout.
- Unsynced edits survive tab switches, and the leave-page prompt appears only
  while edits are unsynced.

### Changed
- **Large documents render once on mount instead of three times**
  (`extensions/render-once/`), and off-screen blocks skip layout
  (`content-visibility: auto`). With 1,247 blocks on an emulated phone, content
  appears at 3.9 s (was about 6 s), the longest freeze is 1.2 s (was 3.1 s) and
  heap use is 28 MB (was 53 MB).
- Tab titles change only from the visitor's own edits, never from cached or
  remote renders.

### Fixed
- Playground regenerate no longer replays on every editor remount.
- A closed tab's still-open session can no longer write its offline copy back.

### Security
- **Deleted documents stay deleted for offline clients.**
  - Tombstoned names are refused at connect.
  - Tab repair drops their tabs.
  - The retention purge tombstones expired documents.
  - Tombstones last `TOMBSTONE_RETENTION_DAYS` (default 90).
- Updates that only delete content may pass the size cap, so an over-cap
  document can be trimmed.
- CSP gains `worker-src 'self'` and `manifest-src 'self'`.

### Deploy
- Pull, build, and restart with `--update-env`.
- Check that `/_next/static/service-worker/sw.js` keeps
  `Cache-Control: public, max-age=0, must-revalidate` through the proxy. See
  `docs/operations/service-worker-runbook.md`.

## 2026-11-09 · #11 Faster first load, app-shell skeleton

### Added
- **App-shell skeleton** (`components/app-skeleton`). It is server-rendered in
  the live editor's geometry (tab bar, toolbar, outline, page card), with the
  SEO intro in the page card, and one skeleton covers every loading phase.

### Changed
- **The editor bundle is code-split** and preloaded while the tab list syncs.
  Initial JavaScript went from about 590 KB to 289 KB gzip.
- **One shared WebSocket** carries the tab list and documents, through a
  reference-counted session cache with deferred release
  (`lib/collab-session.ts`).
- **A cheaper table of contents** (`extensions/table-of-contents`): no forced
  layout per keystroke, rebuilds once per frame, and React is notified only
  when the active heading changes.
- Code blocks without a language skip highlight auto-detection.

### Fixed
- A document refused for size no longer triggers a reconnect storm. Before,
  clients retried about three times a second until Throttle banned their IP for
  five minutes.

## 2026-11-09 · #10 Over-cap documents open again

### Fixed
- The size guard counted the empty sync step 2 every client sends on connect,
  so documents already over the cap could not even be opened. Refused edits now
  make the editor read-only with a notice.

### Deploy
- Production allows 2 MiB documents (`MAX_DOC_SIZE_BYTES` in
  `ecosystem.config.cjs`); restart with `--update-env`.

## 2026-11-09 · #8, #9 Dependabot action updates

### Changed
- `actions/checkout` 7.0.1 and `actions/setup-node` 7.1.0, still pinned to
  commit SHAs.

## 2026-11-09 · #7 SEO, analytics and security hardening

### Added
- **SEO.**
  - Server-rendered intro instead of an empty body.
  - Metadata, Open Graph and Twitter cards, and a canonical URL.
  - `robots.txt`, `sitemap.xml`, manifest, icons and a share image.
  - `llms.txt` and a JSON-LD graph.
  - `/about` (features and FAQ) and `/privacy`.
  - `SEO_NOINDEX=1` for previews; `lib/site-config.ts` as the single source of
    copy.
- **Opt-in Google Analytics 4** (`NEXT_PUBLIC_GA_MEASUREMENT_ID`).
  - Nothing loads before the visitor clicks Allow, and GPC, DNT and automated
    browsers are never asked.
  - Consent Mode v2, with the query string stripped from page URLs.
  - Content-free events only. Setup checklist:
    `docs/operations/analytics-runbook.md`.
- Privacy controller and contact from `NEXT_PUBLIC_PRIVACY_CONTROLLER` and
  `NEXT_PUBLIC_PRIVACY_EMAIL`.

### Changed
- The Playground generates 4–6 sections, 3 levels deep (was 32–56, 6 deep).
- Tab can leave the formatting toolbar (WCAG 2.1.2).
- Embedded images are downscaled in the browser to
  `NEXT_PUBLIC_MAX_EMBED_IMAGE_BYTES` (default 256 KB).

### Security
Fixes from a full OWASP review in which each finding was confirmed by two
independent reviewers (3 high, 5 medium, 7 low):
- `global-tabs-*` test documents are only accepted with
  `HOCUS_ALLOW_ISOLATED_TABS_DOCS=1` (dev and tests); system documents are
  size-capped.
- The shared tab list is sanitized on every client read and repaired on the
  server.
- Size is enforced on incoming updates. Frame size, backpressure and awareness
  state are capped.
- Connections are counted only once established. Sockets are capped per IP and
  in total, upgrades are rate-limited, and unauthenticated sockets time out.
- `HOCUS_ALLOWED_ORIGINS` origin allowlist; deleted documents are tombstoned
  against resurrection.
- Code block languages are validated (`SafeCodeBlock`).
- A `Permissions-Policy` header; JSON-encoded Hocuspocus logs; structured abuse
  events.
- The dependency-refresh workflow runs without a write token, and its actions
  are pinned to SHAs.

### Deploy
- Set `HOCUS_ALLOWED_ORIGINS` (already in `ecosystem.config.cjs`).
- Back up the database and remove stray `global-tabs-*` rows.
- Click Regenerate on the Playground after deploying.

## 2026-11-09 · #6 Hocuspocus 4

### Changed
- Hocuspocus 4 on `Bun.serve`, with `bun:sqlite` persistence in the Hocuspocus
  process and better-sqlite3 13 on Node.

## 2026-11-09 · #5 Trailing paragraph

### Fixed
- The trailing node appends a paragraph instead of an empty heading.

## 2026-11-09 · #4 Tooling

### Changed
- Biome skips files ignored by git, and the extension refresh workflow runs on
  Node 24 actions.

## 2026-11-08 · #2 Trusted proxy

### Security
- Forwarding headers are trusted only with `TRUSTED_PROXY=1`, so clients can no
  longer spoof their IP to dodge per-IP limits.

## 2026-11-08 · #1 docs.plus editor extensions

### Added
- The `@docs.plus/extension-*` packages: Hyperlink, InlineCode, Indent,
  Placeholder, Mermaid and HyperMultimediaKit. Stored `link` and `code` marks
  are renamed on load.
- The Playground showcases the extensions, Mermaid diagrams and charts.
- A workflow refreshes the extensions every three days and opens a pull
  request.

### Changed
- All dependencies were updated to their latest versions, and the CSP allows
  the media embed providers by exact host.

### Fixed
- Heading fold animations finish after the editor remounts, tab import keeps
  the last active tab, and the TOC marks the active entry.

## 2026-03-16 – 2026-03-21 · Testbed baseline

The foundation these releases build on (see `docs/plans` and
`docs/brainstorms`):
- title-first schema;
- heading fold, drag, filter and scale extensions;
- TOC sidebar with drag-and-drop section moves;
- synced tabs with reorder and close-all;
- collaboration carets and user identity;
- shadcn/ui migration;
- abuse guardrails and retention purge;
- optional Redis and PM2 runtime;
- unit, e2e, soak, stress and Yjs load test layers.
