# Testing Infrastructure

TinyDocy uses a multi-layer testing strategy covering schema correctness, feature behavior, performance, long-running stability, and real-time collaboration at scale.

**Recent additions:** Configurable performance tests — `make test-perf` (single-user typing latency, `PERF_HEADINGS`, `PERF_SHAPE`) and `make test-perf-collab` (multi-user concurrent typing on a shared document, `PERF_COLLAB_USERS`, `PERF_COLLAB_HEADINGS`, `PERF_COLLAB_SHAPE`). See Performance Tests and Multi-User Performance Tests sections below. All test layers write reports to `test-reports/` when run via Make targets. Collaboration tests use `retries: 2` and extended waits to reduce flakiness.

**Prerequisites:** Dev servers must be running for Playwright tests.

```bash
make dev
```

## Quick Reference

| Command | What it runs | Duration |
|---------|-------------|----------|
| `make test` | Unit, fuzz, schema and plugin tests (`bun test`) | ~8s |
| `make test-fuzz` | Chaos and structured fuzz tests | ~1s |
| `make test-stress` | Headless stress probe (binary search for heading ceiling) | ~30s |
| `make test-e2e` | Playwright `chromium` E2E suite (features, collaboration), then the `perf` project (typing budget) | ~90s |
| `make test-perf` | Typing latency tests only, `perf` project without its `chromium` dependency (default 10, 50 headings; `PERF_HEADINGS=200` for custom) | ~4 min |
| `make test-perf-collab` | Multi-user typing latency on shared doc (default 2 users, 50 headings) | ~30s |
| `make test-load` | Yjs load harness (100 headless clients, convergence) | ~40s |
| `make test-soak-quick` | Single-user soak (5 min, 50 headings, rich content) | ~6 min |
| `make test-soak-collab-quick` | Multi-user soak (30s, 3 users, 10 headings) | ~50s |
| `make test-soak` | Full soak suite (single + multi-user, 30 min) | ~35 min |
| `make test-yjs-soak` | Yjs reconnection + rapid tab switch | ~20s |
| `bun run test:soak:color` | Alternating colour soak (3,000 toggles; nightly 50,000) against a running Hocuspocus | ~8s (50k: ~1 min) |
| `bun run test:soak:mixed-version` | Mixed-version soak (N+1, N and pre-N clients on one document) against a running Hocuspocus | ~7s (300 rounds: ~20s) |

## Test Architecture

```
tests/
├── setup.ts                              # `bun test` preload (happy-dom window, Bun-native fetch/timers)
├── helpers/
│   ├── create-test-editor.ts             # Headless Tiptap Editor factory
│   ├── document-builders.ts              # ProseMirror node builders (via prosemirror-test-builder)
│   ├── document-generators.ts            # Random and large document generators
│   ├── env-parsers.ts                    # Generic parseEnvNumber (?? semantics)
│   ├── perf-config.ts                    # PERF_* env parsing (parsePerfShape, parsePerfHeadings)
│   ├── report-writer.ts                 # writeReport(filename, data) → test-reports/
│   ├── import-fresh.ts                   # importFresh(): re-import a module after changing env
│   ├── memory-document-index.ts          # MemoryDocumentIndex: the in-memory DocumentIndex and LibraryIndex (folders, pins, folder trash; deferLoad, failTrash, purgeTrash)
│   ├── fake-idb.ts                       # fake-indexeddb browsers for the web library (createFakeBrowser, createFakeLibrary, injectQuotaFault)
│   ├── image-bytes.ts                    # PNG, WebP, Exif (GPS, orientation) and two-frame GIF bytes built in code (Bun and Playwright)
│   ├── editor-keymap.ts                  # collectEditorKeys(): every combo the editor's extensions bind; normalizeCombo()
│   ├── soak-config.ts                    # SOAK_* env parsing (parseSoakDuration, parseSoakHeadings, etc.)
│   ├── css-tokens.ts                     # readThemeTokens (globals.css :root/.dark) + oklchToHex, readScssVar (editor SCSS custom properties) for contrast tests
│   ├── assert-invariants.ts              # Schema invariant assertions (`bun:test`)
│   └── assert-invariants-json.ts         # Schema invariant assertions (Playwright-safe, no `bun:test` dep)
├── fixtures/                             # Static JSON document fixtures
│   └── clipboard/                        # SYNTHETIC Google Docs / Word clipboard HTML (not real captures; see below)
├── unit/
│   ├── schema/                           # TitleDocument enforcement, paste handling, schema invariants, trailing node
│   ├── plugins/                          # HeadingScale, HeadingFold, HeadingDrag, HeadingFilter state
│   ├── helpers/                          # canMapDecorations, computeSection, fold-storage, filter-url, move-section, tab-api, media-embed URL gate
│   ├── hooks/                            # useSyncedTabs bootstrap + active-tab resolution (mocked Hocuspocus provider)
│   ├── platform/                         # DocumentIndex and LibraryIndex contract suites (`document-index-contract.ts`) on MemoryDocumentIndex and GlobalTabsIndex, plus the sandbox's own rules (Playground, bootstrap, poisoned entries)
│   ├── api/                              # Route handlers: DELETE rate limit; soft close, batch restore and Recently closed list (temp DB_PATH)
│   ├── scripts/                          # Retention purge (stale and closed documents), operator delete-document, Hocus client gate and root sweep, desktop export parking and output check
│   ├── lib/                              # Image embed planner and pipeline; `assets/` PNG, WebP and JPEG metadata stripper; security guardrails (incl. closed-documents store), import boundaries (server entries never reach `lib/tab-api` or `@hocuspocus/provider`), legacy Yjs mark migration (link/code → hyperlink/inlineCode), `addToHistory: false` kept with appended heading-id transactions (y-tiptap patch), design-token contrast (`token-contrast.test.ts`: `--primary-ink` ≥ 4.5:1 on every surface, no `text-primary`/`border-primary` utility in TSX and no `var(--primary)` text or border declaration in stylesheets, document link colour ≥ 4.5:1 on background and card in both themes), theme boot script and System theme (`theme.test.ts`), identity validation and blocked storage (`user-identity.test.ts`)
│   ├── editor-actions/                   # Action contract and core actions; shortcut-bindings.test.ts: every advertised key bound once, tab-bar keys kept out of the editor keymap, Subscript by build target; playground-regenerate.test.ts: Regenerate Playground offered in the Playground only
│   ├── components/                       # React components in happy-dom (toolbar button, menus, insert menu, ThemeToggle's phone cycle in `theme-toggle.test.tsx`); the identity dialog's inline name errors and the normalised broadcast (`user-identity-dialog.test.tsx`)
│   ├── extensions/                       # Render-once, CaretBlockVisible, fast TOC, incremental code highlighting, media controls kept across plugin view rebuilds, remote caret names and colours clamped at render (`safe-caret-render.test.ts`), the heading stack importing only itself (`heading-extensions-boundary.test.ts`), the fold storage key (`heading-fold-storage-key.test.ts`), the paste rule budget (`paste-rule-budget.test.ts`)
│   ├── desktop/                          # The static export's path rules (`export-paths.test.ts`); the dev bridge and its contract run; `storage/` the engine
│   ├── ci/                               # Workflow rules: read-only tokens, no persisted credentials, SHA-pinned actions
│   ├── fuzz/                             # Chaos fuzz (5000 ops) + structured schema fuzz (5000 ops)
│   └── stress/                           # Headless stress probe (binary search for heading ceiling)
├── e2e/
│   ├── helpers/
│   │   ├── closed-documents.ts           # backdateClosure, runRetentionPurgeNow, runDeleteDocumentScript, isTombstoned, hasStoredDocument on the shared DB_PATH
│   │   ├── editor-page.ts                # Playwright Page Object Model for the editor
│   │   ├── playwright-modifier-key.ts    # Meta vs Control for keyboard shortcuts
│   │   ├── perf-observer.ts              # PerformanceObserver injection + latency stats
│   │   ├── soak-bot.ts                   # Weighted-random action generator (10 action types)
│   │   └── soak-journeys.ts              # 2 scripted journeys, 3 results (typing at 100 ms, commands at 200 ms)
│   ├── collaboration.spec.ts             # 2-user collaboration (join + real-time sync)
│   ├── concurrent-first-typing.spec.ts   # 2 windows type first into one empty paragraph at once (#436)
│   ├── drag.spec.ts                      # Heading drag handle visibility
│   ├── extensions.spec.ts                # docs.plus extensions: link popovers, inline code, indent, Mermaid, media embeds, image resize gripper
│   ├── mermaid-source-pane.spec.ts       # #508: code-block styles stay out of the Mermaid source pane (folded gap, one border)
│   ├── filter.spec.ts                    # Heading filter open + query + highlight
│   ├── filter-collab.spec.ts             # Filter folds follow a collaborator's heading edits
│   ├── presence.spec.ts                  # P4.7 avatar row, People list, Go to, cleaned names
│   ├── remote-caret-click.spec.ts        # #382: a collaborator's caret redraw between a click and selectionchange keeps the click
│   ├── remote-block-split-caret.spec.ts  # #523: a collaborator's Enter, paste of paragraphs or Backspace keeps your next keystroke before the same letter
│   ├── remote-inline-caret.spec.ts       # #470: a collaborator's hard break before your caret keeps your next keystroke at the caret
│   ├── line-boundary-keys.spec.ts        # #401: Home, End, Shift+Home, Shift+End stay on the visual line (also on macOS)
│   ├── find.spec.ts                      # Find and replace (P2.11): steps, options, Esc, RTL, IME, collab, limits
│   ├── find-perf.spec.ts                 # Keystroke-to-paint with Find open vs closed (perf project)
│   ├── fold.spec.ts                      # Fold chevron + crinkle unfold
│   ├── image-metadata.spec.ts            # Inserted images lose Exif/GPS/text metadata, keep orientation and pixels, get alt=""
│   ├── link-underlines.spec.ts           # Document links underlined, 0.15em offset, in paragraph, heading, list, table
│   ├── performance.spec.ts               # Keystroke-to-paint latency (10 + 50 headings)
│   ├── toolbar-perf.spec.ts              # Toolbar catch-up render and arrow p95 on 500 headings (perf project)
│   ├── toolbar-focus-guards.spec.ts      # Roving tabindex leaves Base UI's popup focus guards alone
│   ├── performance-collab.spec.ts        # Multi-user typing latency on shared doc
│   ├── pwa-connection.spec.ts            # Offline edits, connection status, offline banner/shell
│   ├── offline-copies.spec.ts            # IndexedDB copies: repeat visit, reload, deletion, clearing
│   ├── tab-close-undo.spec.ts            # Undo pill after closing, Recently closed, purge after the closed window
│   ├── continue-chip.spec.ts             # "Continue where you left off" chip (reopen, Go, dismissal, phone, leaks, axe)
│   ├── desktop-seams.spec.ts             # Desktop static export: every request answers, no web-only route or /privacy request (desktop project)
│   ├── local/                            # Desktop renderer over the dev bridge, no Hocus (local project): storage round trip, sockets, X link card, remote media placeholders
│   ├── toc-sidebar.spec.ts               # TOC rendering + scroll-to-heading
│   ├── toc-drag.spec.ts                  # TOC drag-and-drop reorder + level change
│   ├── sandbox-doc-link.spec.ts          # ?doc=<id>#<heading> links: load opens the listed tab at the heading and cleans the URL, unlisted ids ignored, the card's link switches in place (reading mode too), no Continue offer after a landing, reader input drops a waiting jump, Mod- and middle-click open a new tab
│   ├── tabs.spec.ts                      # Tab bar: regenerate, Mod+Shift+R on the Playground aligns right, Alt+/ › Regenerate Playground (Playground only), new tab, close-all
│   ├── identity-dialog.spec.ts           # Identity dialog: inline name errors, Persian name saved, fresh draft on reopen, opens offline after the idle prefetch
│   ├── security-headers.spec.ts          # Hardening headers + CSP media-embed host allowlist
│   ├── library-copy.spec.ts              # Copy to My documents (W9): consent dialog then a private copy, Cancel stores nothing, a copy from any other origin is ignored, no COOP header; cross-origin with NEXT_PUBLIC_LIBRARY_ORIGIN
│   ├── library-share.spec.ts             # W10 exit test: share from My documents, join in a second browser through /s/ (secret cleared at once), edit both ways, stop sharing; the guest ends Ended with its copy (NEXT_PUBLIC_LIBRARY_SHARING=1)
│   ├── library-share-retry.spec.ts       # W10 retry contract: wrong tokens push a share over its failed-token limit (SHARE_FAILED_TOKENS_WINDOW_MS=8000); a joined browser is refused as share_unavailable, shows Paused (never Ended) and is live:online again only after the window
│   ├── library-route.spec.ts             # My documents on /library (NEXT_PUBLIC_LIBRARY=1): first run, no socket or third-party request, its own CSP, reload, Back/Forward, unknown id, two tabs; the W5 shell (two places, This browser, folders and Trash across a reload, rename through the title, Quick Open) and the sandbox's Public chip; a pasted image stored in the library's `blobs` and decoded again after a reload (W11 wiring)
│   ├── theme-system.spec.ts              # System theme: first frame, legacy Light, live OS changes, ⋯ › Appearance, palette, phone Aa cycle
│   ├── soak.spec.ts                      # Single-user soak (journeys + bot + memory tracking)
│   ├── soak-collab.spec.ts               # N-user collaboration soak (dynamic, configurable)
│   └── yjs-soak/
│       ├── reconnection.spec.ts          # Kill/restart Hocuspocus mid-session
│       └── rapid-tab-switch.spec.ts      # Mount/unmount Yjs providers via tab switching
└── load/
    ├── yjs-load-harness.ts               # Standalone Bun script: N-client Yjs convergence test
    ├── color-mark-soak.ts                # Standalone: alternating textColor/highlight/fontSize toggles
    ├── mixed-version-soak.ts             # Standalone: N+1, N and pre-N clients on one document
    ├── soak-shared.ts                    # Clients, convergence, verifier, schema check, server log scan
    └── soak-dom.ts                       # happy-dom window for scripts that run Tiptap (keeps Bun's WebSocket)
```

## Test Reports (`test-reports/`)

All test layers write reports when run via Make targets:

| Report file | Source | Contents |
|-------------|--------|----------|
| `unit-report.xml` | `make test` | JUnit XML from `bun test` (suites, tests, durations) |
| `fuzz-report.xml` | `make test-fuzz` | JUnit XML |
| `stress-report.xml` | `make test-stress` | JUnit XML |
| `e2e-report.json` | `make test-e2e` | Playwright JSON (tests, outcomes) |
| `perf-report-{ts}.json` | `make test-perf` | Latency stats per heading count |
| `perf-collab-report-{ts}.json` | `make test-perf-collab` | Multi-user latency stats |
| `load-report-{ts}.json` | `make test-load` | Clients, edits, throughput, convergence |
| `soak-report-{ts}.json` | `make test-soak-quick` | Journeys, memory, latency, verdict |
| `soak-collab-report-{ts}.json` | `make test-soak-collab-quick` | Users, actions, errors |
| `*-playwright-report.json` | soak targets | Playwright JSON for soak runs |
| `yjs-soak-report.json` | `make test-yjs-soak` | Playwright JSON for yjs-soak |
| `color-soak-report-{ts}.json` | `bun run test:soak:color` | Toggles, size samples, final and stored state size, growth per toggle, refusals, verdict |
| `mixed-version-soak-report-{ts}.json` | `bun run test:soak:mixed-version` | Per-client outcome, N freeze and updates sent, blocks, surviving marks, verdict |

## Layer 1: Unit Tests (`bun test`)

Fast, headless tests that validate the document model, ProseMirror plugin state, and utility functions without a browser. `bunfig.toml` `[test]` limits `bun test` to `tests/unit` and preloads `tests/setup.ts` (a happy-dom window).

All files share one process, so tests must not leave state behind:

- **Module mocks** — spread the real module into `mock.module()` and replace only what the test needs (other files import the same module), then load the module under test with `await import()` (static imports are hoisted above the mock).
- **Import-time state or env** — load the module with `importFresh()` (`tests/helpers/import-fresh.ts`) after setting `process.env`, and call `resetModules()` in `afterEach`.

```bash
make test          # all unit tests
make test-fuzz     # fuzz tests only
make test-stress   # stress probe only
```

### Schema Tests

Verify the `heading block*` schema (TitleDocument extension) — first node is always H1, heading levels 1-6, paste handling preserves invariants, the trailing node appended after a non-paragraph last block is a paragraph (never a heading). 10 random documents are generated and validated each run.

### Plugin Tests

Assert internal state of HeadingScale, HeadingFold, HeadingFilter, and HeadingDrag after dispatching specific transactions. Validates decoration rebuilds, fold toggling, filter matching, `canMapDecorations` fast-path behavior, and `moveSection` atomicity (reorder, level change, combined, undo). With a filter applied, an edit that re-matches the sections (a heading renamed or added, as a collaborator's edit arrives) moves the folds `FILTER_REFOLD_MS` (250 ms) later: only sections that changed sides, never the reader's own folds or the caret's section, and not while a preview query is typed (`tests/unit/components/use-heading-filter.test.tsx` checks the bar drops a pending preview on commit, close and clear).

### Fuzz Tests

- **Chaos fuzz:** 5000 random malformed operations (invalid positions, null content, out-of-range levels) — verifies the editor never crashes
- **Schema fuzz:** 5000 random valid operations (insert heading, delete, split, join) — verifies invariants hold after each
- **Guard overlap fuzz** (`tests/helpers/pending-overlap-fuzz.ts`, run by `pending-overlap.test.ts`): hand-encoded hostile updates (pending structs, overlaps, collected structs, re-sends, a late client releasing what waits on it) go through `DocumentGuard` into a server document, and after every step a fresh client loading its stored state must hold the same content, as must two clients synced the way Hocus syncs them (sync step 2 without pending structs, `lib/security/sync-step2-pending.ts`) and fed every broadcast, one from the start and one synced before each step; neither may hold a pending struct. 1,500 seeds each: plain, `{ deletes: true }` (deletes over random clocks, so the server collects and splits items) and `{ deletes: true, maps: true }` (items aimed in, before and across map keys' chains, the late client setting values, #399). For a deeper run, loop `runOverlapEpisode` over more seeds in a scratch test: #399 ran 100,000 seeds with deletes, 50,000 with maps and 30,000 plain with no failure, then, with the client checks, 35,000 with deletes, 36,500 with maps and 33,000 plain
- **Squatted clocks** (#413, #414, #421, #428; client ids aren't authenticated, and awareness shows each person's id and next clock):
  - `tests/unit/lib/security/squatted-clocks.test.ts` puts the real `DocumentGuard` in front of a server document, with a viewer fed every broadcast. #413:
    - a delete aimed at clocks nobody has written is trimmed (on update and on load), while an offline re-send's own deletes and deletes over pending structs are kept;
    - a pending plant that matches the owner's next write (their predicted anchor, deleted content or the very character) loses its delete, and a deleted one at the start of the owner's own pending write is cut before Yjs merges the two;
    - an honest re-send of the owner's pending structs keeps its own deletes.
  - #414:
    - a pending plant is cut, and the owner's update lands;
    - an integrated plant is refused with a hint, for its placement or, with the owner's placement, for its content (live and on the reconnect's re-send), then re-issued under a fresh id;
    - an integrated plant with the owner's placement and deleted content, which the server can't refuse: a session running `verifyOnSync` catches its broadcast before Yjs applies it, re-issues and deletes the squatted clocks, and the server, the viewer and the owner converge; the session's own echoes, deleted since or not, never trigger it, and a plant sent in one update with the attacker's own structs (two client blocks) is still decoded and caught;
    - a squat made while the owner was offline is caught by the reconnect's re-send, which stops at the server's clocks (a run past a clock the server collected would be refused);
    - an earlier session's id from the device copy is re-issued too, and comment anchors move with the items;
    - #422: the device copy keeps the ids earlier page loads wrote under (fake Web Locks, `FakeLocks`), so a reload catches a squat longer than its offline edits; two tabs restoring one copy re-issue a stored id once in either order; faked presence doesn't block the lock holder; without Web Locks (with and without stored ids) the reconnect re-sends from clock 0 and the awareness rule re-issues, as before #422; a reload that gets the stored state (Hocuspocus broadcasts it on load) with an earlier load's deletes the copy missed re-issues nothing and the deleted text stays deleted (also when the server collected a deleted paragraph's, list item's or table cell's content, and text deleted after it isn't brought back; the frames are built as Hocuspocus sends them, whose delete set never names collected structs), while another placement or a collected plant over live offline edits at a stored id is still caught, from the load-time broadcast, racing the reload's sync, or with a frame that deletes a block above the text's live parent;
    - the owner then types next to the moved run, and the server, the viewer and the owner converge.
  - #421:
    - the server ends up holding an offline owner's next clocks collected, shorter or longer than what they typed: sent as a GC struct, written as items inside a paragraph the same update deletes or a later one deletes (also as attributes), anchored on the attacker's own collected struct, or written into a paragraph deleted earlier. Each is refused with a `gc` hint on their reconnect (their sync step 2, anchored on it, or the re-send over it), and the server's sync step 2 leaves it out of its delete set, so their text survives on their side; live, a frame over it sent before its broadcast is refused the same way; each then re-issues and converges;
    - a pending plant its owner's write cuts leaves nothing behind: they type on with no hint;
    - honest collected runs pass with no hint: offline text deleted with its paragraph, written and deleted in one transaction, and a repeat of them; an honest re-send past collected clocks is refused as `collected`, without a hint;
    - typing on in a paragraph someone else deleted passes with no hint on the connection that wrote its text, and next to text of theirs collected earlier; after a reconnect (or from another tab of the device) the server can't tell it apart: it is refused with a hint from that paragraph's collected text, not from earlier collected runs (70 of them, offline), re-issues and converges with the paragraph still deleted (also `gc-overlap.test.ts` and `pending-overlap.test.ts`);
    - a forged map entry at someone's next clocks that the guard collects when their own clocks release it is no exemption: their reconnect is refused with a `gc` hint and nothing is lost.
    - with #422's stored ids, a page reload with offline edits under an earlier load's id meets a GC plant of 1, 3 or 1,000 clocks (refused with a `gc` hint, re-issued, converged), and a plant collected by the server, written in a paragraph deleted later, or a forged map entry the guard collects, of 1 to 1,000 clocks: nothing typed offline is lost.
  - #428 (`liveTab`: a provider double whose `onMessage` `verifyOnSync` wraps, as on a real provider; it answers sync step 1, gets every broadcast while connected, and the server handles its frames in order: it acknowledges or refuses each update with Hocus's sync-status frame, echoes sync checks through the real guard unless `oldServer`, and answers `forceSync`; with `queue`, frames made offline go out after the reconnect's count reset, as HocuspocusProvider's socket queue sends them):
    - deleted text planted at Bob's offline clocks in the attacker's own live paragraph (3 or 20 clocks): since #442 he never sent those clocks, so his session re-issues at the sync with no refusal, and the server, the viewer and Bob converge with nothing lost;
    - the same plant over his frames lost in flight (sent on the open socket, never handled): the sync step 2 delete over them is held, the re-send is refused for its placement, re-issued, and they converge with nothing lost; the racing, slow-uplink and stuck cases below use frames lost in flight too;
    - the honest case: Bob's frame landed but the dropped socket lost its acknowledgement, and a peer deleted that text; the delete is held, then applies once the re-send passes;
    - the plant's delete racing the reconnect (it lands after the server's sync frames went out, its broadcast arrives during the hold) is held too;
    - a close drops what was held and the rejoin's sync step 2 brings it again;
    - a Hocus older than #434, which never echoes (#443): each wait (`HOLD_TIMEOUT_MS`, doubling) drops the deletes and syncs again; once the server has answered every one of the `HOLD_RESYNCS` re-syncs with no check echoed, the session falls back for that connection (one more sync applies the honest delete, acknowledgements follow the provider's count, nothing pauses), also with nothing held (its clocks are acknowledged, so the next reconnect re-sends nothing); under the attack the refusal still comes first; one echo on the connection, even late, rules the fallback out (the session gives up waiting and sends nothing more); each connection counts its own unanswered checks; and after a roll-forward the next connection holds the plant's delete again; a re-sync after a late echo keeps the provider's count of frames in flight (it never reaches 0, which `collab-session` takes as saved, before the server has them);
    - the faster sign (#464; `liveTab` with `wire`, which adds a socket per connection, its offline queue and an `outgoingMessage` event per frame, so the session can count acknowledgements): on a Hocus older than #434 the empty update sent behind the check is acknowledged first, so the session falls back in the same flush, with one re-sync and no wait (it failed on `main`: the delete stayed held); on a current Hocus, typing behind the check is acknowledged after the echo, so nothing falls back, and once a connection echoed no more empty updates go out; a check lost with its socket, then offline typing queued for the next one: the queued frames count ahead of the new check (a current Hocus never falls back, an old one does at once); a detach and attach on an open socket with a frame in flight keeps the count, so that frame's late acknowledgement isn't taken for an answer to the new check; a read-only connection gets no empty update; a forced close, which emits only `disconnect`, still lets the next socket count (the old Hocus falls back at once; #494 re-check); without a socket to count on (plain `liveTab`), only the slow sign above applies. `tests/unit/lib/sync/check-overtake.test.ts` checks the count itself (`frameKind`, `queuedAnswers`, `CheckOvertake`): which frames get an acknowledgement, queued frames, a check queued before the open (unknown count), the same socket kept and a new one started over, a session that joins a socket already open (unknown until that socket closes, #494 review), a session set up before the socket opened but attached after (unknown, #494 re-check), more acknowledgements than frames (the count stops for that socket), and that `EMPTY_UPDATE` stays within the guard's `EMPTY_UPDATE_BYTES`;
    - a slow uplink: the wait runs out before anything reached the server; the late echo still applies the honest delete (through the re-sync), and under the attack the refusal still comes first and nothing is applied;
    - two deletes queued offline before the typing: their acknowledgements bring the provider's count to 0 before the refusal, and the hold still waits for the echo (the review's first probe);
    - acknowledged clocks: a frame sent after the sync's check is not acknowledged when the provider's count reaches 0, so when it is lost with the socket and someone writes its clock, the reconnect still re-sends and re-issues it;
    - an echo of a check the session never sent ends nothing;
    - two tabs restoring one copy, in either order: the tab owning the stored id holds and re-issues once, the other applies the delete and gets the moved text, and both converge;
    - `splitDeletes` splits a frame's delete set at the held clocks, and the parts apply as the whole;
    - a `gc` hint at an id the session and its copy never wrote under is not re-issued, even with its lock free; a stored id (with or without Web Locks) and a placement hint still are; the hint carries `kind: "gc"` only for `gc` conflicts. A pinned trade-off: a `gc` plant at an id from a copy saved before #422 (no stored ids) is left alone too, and the reconnect keeps being refused.
    - sync checks at the guard: echoed to the sending connection only, other stateless payloads and echoes left alone, malformed checks unanswered and logged once per window, at most `SYNC_CHECKS_PER_MINUTE` a minute per connection;
    - `verifyOnSync` twice on one provider stops in either order with the other still seeing every frame.
  - #442 (`liveTab` again): deleted content with Bob's predicted placement at his offline clocks, offline frames queued or sent in his sync step 2: the server skips his frames as repeats, and his session, which never sent those clocks, re-issues them at the sync with no refusal; nothing is lost (it failed on `main`). A squat that starts under a frame lost in flight moves that frame too. Frames that landed on an earlier connection (acknowledgement lost), typed after the open, or sent before a re-sync on the same connection are never counted as unsent, and a reconnect after them re-issues nothing. `unsentHeld` gives no bound for a page load's first connection or a device copy's id, and skips given-up ids, other people's and squats past the session's own clocks. A reload or a discarded tab while offline (fake Web Locks, a memory copy, `localStorage` records from `lib/offline/sent-record.ts`): the next load starts the earlier load's id from its record and re-issues the predicted plant at its first sync (it failed without the record), while frames the earlier load flushed at a reconnect before it was discarded, and a live frame its copy saved, count as sent and re-issue nothing; a load that never connected records its id at 0, so a plant at its offline clocks is re-issued too; a load that re-sent an earlier load's offline text and was discarded right after its `connect` (no transaction or save after it) counts that text as sent; a page load folds the keys of sessions that are gone (their Web Lock free) into its own and keeps a live session's; an id's record is the highest of its writers', expires only once its newest key is 14 days old, and a failed write removes every writer's key for that id and leaves a tombstone that no writer (or a write racing it) brings back until it is 14 days old; a session whose writer lock isn't granted writes nothing; a second tab relaying Bob's offline text from the copy records it only once echoed: never over a plant made before it connected or one racing its sync step 2 (Bob re-issues; the hub batches broadcasts to the end of the turn as Hocus does, and the guard's flush before each echo is what delivers the plant first), nor when the server refused the relay (a read-only connection) though it echoed the check, while an honest relay keeps a peer's delete when Bob reconnects; malformed records drop.
  - `collected-plants-perf.test.ts` (serial) times 60,000 collected runs and a frame of 60,000 items anchored on them through the guard, and the sync step 2 after them (a linear scan took seconds).
  - `hocus-persistence.test.ts` checks Hocus drops the tables unreleased builds of this change created.
  - `sync-step2-pending.test.ts` checks the sync step 2 frame Hocus sends leaves a plant out of its delete set, where Yjs's own answer deletes the owner's text, and leaves the store as it was.
  - `tests/unit/scripts/hocus-squatted-clocks.test.ts` runs the same attack against a real Hocus (`spawnHocus()`), with Bob's real `collab-session` and an attacker's provider writing under Bob's id. Three #457 review cases: Bob's offline queue goes out on another document's first frame and the socket drops before his document gets one (nothing is re-issued, and a peer's delete of that text still applies), and text a squatter anchored on his re-issued clocks reaches him through the sync after the re-issue (it stayed pending). A third stalls his uplink from the server's sync step 1 on: the re-sync after the re-issue keeps the provider's count, so his session never looks saved while the re-issued text is unsent (`forceSync()` reset it to 0). It covers a pending plant, an integrated one made while Bob is offline (refused, re-issued, rejoined without a reload, presence following the id), one with Bob's placement and deleted content whose broadcast is held while he types (his session catches it), one made while he is idle (Yjs moves him itself), and a collected one of 1 or 20 clocks made while he is offline, sent collected, collected by the server in the same update or a later one, or anchored on a collected struct, also with a Hocus restart before he reconnects (#421: refused with a `gc` hint on his reconnect, re-issued, nothing lost). Each case ends with Bob typing and his text stored. A last case has a peer delete the paragraph Bob is typing in while the delete is still on its way to him: his keystroke passes with no hint. #428: deleted text planted at his offline clocks (3 or 20) in the attacker's own live paragraph survives on his side, is re-issued and converges (it failed on `main`), and #442: deleted content with his predicted placement at his offline clocks (he types on at the end of his text) survives, re-issued at the sync with no refusal (it failed on `main`: "some text" on his side and the server), and a peer's delete of text whose acknowledgement his dropped socket lost still applies once his re-send passes (his incoming frames are dropped until the disconnect). The same plant after his tab is discarded offline: the next page load (a fresh `collab-session`, his memory device copy, new Web Locks) re-issues it at its first sync from the sent-clock record, and "some textbc" is kept on his side and stored (it failed without the record). The #472 review's two tabs: tab A types "hello" live and dies before its debounced save, tab B saves the copy holding it, a peer deletes it, and A's reload keeps the delete ("some text"; it read "some texthello" everywhere before the record was written on every send). The second #472 review: tab A types "hello" offline and saves it, tab B restores the copy and sends it in its sync step 2, a peer deletes it; when A dies offline the next load keeps the delete, and when A reconnects it re-issues nothing and the delete stays (#457's honest relay; both read "some texthello" before every sender recorded the ids the copy names). The third #472 review: a plant at A's offline clocks made before tab B restored A's copy and connected is still re-issued when A reconnects (B's flush used to record A's id past the plant: "some text"). The #434 review's two ways around the hold: two deletes queued offline ahead of his typing (their acknowledgements used to end the hold before the refusal: "ome tex"), and a slow uplink holding everything he sends for 11 s, past the 10 s wait (the hold used to apply the delete: "some text"); both now keep "Hi …" and converge. #443: with every echo dropped on Bob's socket (a Hocus older than #434) and the session's waits made 50 times shorter, the peer's delete of his lost-acknowledgement text applies after the re-syncs, nothing pauses, and he keeps syncing (it paused with `update_overlap` before).
  - `tests/unit/scripts/hocus-sync-check.test.ts` checks sync checks against a real Hocus: the echo arrives after the acknowledgements of all 31 frames sent before it (one of them 200 KB), and before the acknowledgement of any frame sent after it (typing, presence and an empty update right behind a check that waits behind a 200 KB frame, with a peer connected, #464), never after a frame refused before it (`schema_rejected`), only to the sender, and at most `SYNC_CHECKS_PER_MINUTE` a minute, with one `ws_sync_check_refused` line.
  - `tests/unit/scripts/hocus-sync-check-fallback.test.ts` (serial: it times Bob's catch-up) runs #464 against a real Hocus with Bob's `collab-session`: with every echo dropped on his socket (a Hocus older than #434) and real waits, the peer's delete of his lost-acknowledgement text applies within `budget(2000)` ms of the reconnect, with exactly one extra sync (it timed out on `main`, where it takes about 150 s); with every frame after the server's sync step 1 held for a second (a slow echo) while he types, nothing falls back. The #494 review's case: on one shared socket, a session of a document is released with an acknowledgement still on its way (the socket's incoming frames are held), and a new session of the same document joins the open socket and types; the late acknowledgement reaches the new session, which must not take it for its own (it fell back on a current Hocus 5 of 5 times before the fix), with a control run where nothing is owed. Each runs twice: with the new session's `verifyOnSync` set up as it attaches, and set up before the socket opened but attached after (the #494 re-check; it fell back 3 of 3 times before `opened` took `provider.isAttached`).

- **Ragged table fuzz** (#423, `tests/unit/extensions/table-fill-fuzz.test.ts`). It is seeded (mulberry32) and runs 60 seeds of 30 steps by default, about 1,300 steps in about 3 s. `TABLE_FILL_FUZZ_SEEDS=n` runs n seeds and `TABLE_FILL_FUZZ_SEED=n` runs one; a failure prints its seed, steps and stack. A 10,000-seed run (222,358 steps, 7.8 minutes, memory flat near 210 MB with `TABLE_FILL_FUZZ_MEMORY=1`) passed on the final code. Its windows turn autolink off: the hyperlink extension also links text in a remote render, which y-tiptap never writes, so a window would show a link Yjs lacks, tables or not.
  - **Setup.** Each seed builds random ragged tables: short rows next to each other, spans, a row wider than the first, small and locked fills, and spans at the guard's limits in the first table when it is short enough to fit the pass's fill budget. They sit at the top level, in a blockquote, in a list item or in another table's cell. Two windows open them on their own Y.Docs, with client ids from the seed and a small fill limit (`LIMIT`, Hocus's too).
  - **Steps.** Random steps run in either window: typing in and outside cells, the caret or a selection anywhere, typing over or deleting a selection, Enter, every structure command, cell selections with merges and widths, pasted ragged tables (through the real paste path) outside and into cells, undo, redo, and the first window going read-only and back. Each step's updates reach the other window at once or with a later step.
  - **After each step:**
    - (i) every window shows what a fresh window on its own Yjs shows, with full node equality including `colwidth`;
    - (ii) a position in every text block round-trips through y-tiptap's relative positions in the window, and across windows once they are synced. The other window's caret in the last paragraph stays put, except after y-tiptap 3.3.1's text merge (counted in the summary line);
    - (iii) no locked table's rows change, and Yjs gains no more cells than the step's own plus one fill, at most `LIMIT`, per changed table and per table the caret entered;
    - (iv) nothing throws, no structure command is available or runs in a ragged table, and no cell selection is left in one.
  - **End of each seed.** A real fresh editor shows what the windows show, and Hocus's load-time fill changes only the locked tables' shapes.
- **Ragged tables filled on load** (#423, `lib/table-fill-load.ts`):
  - `tests/unit/lib/table-fill-load.test.ts`:
    - fills each problem shape exactly as the editor's `fillTable` does, in one transaction under the document's own client id, with cells written as y-tiptap writes them: short rows, the last-row-first insert, a hole under a rowspan, column widths, header rows, an empty row and a nested table;
    - a second load finds nothing to fill;
    - leaves whole tables, odd shapes, tables whose spans the editor bounds and fills past one cell per row as stored;
    - fills in document order while each estimate fits half the room under the cap;
    - for the editor's share: 682 short rows are left to the editor and 683 filled here, at T−1, T and T+1 bytes, the editor and Hocus read the same size (also when new cells take column widths, which `fillSize` leaves out and the room counts), and the estimate equals the fill;
    - spends the span budget as windows do: 11 shapes of a crafted 800 × 300 table (widths it can't read, a block or text in a row or between rows, a cell with no block or holding text, its only row dropped, nested in a dropped row) above a 100 × 200 spanned table, and Hocus fills the second exactly when y-tiptap's projection keeps its spans;
    - decides from the schema which tables windows show (#450): the review's probes above the same spanned table B. Windows keep B, and Hocus now fills it, when A's big cell holds only a `listItem`, a paragraph in a paragraph, a paragraph and a `listItem`, a `hardBreak`, a heading holding a paragraph or only text with an unknown mark, when A sits in a top-level paragraph or in a blockquote with stray text, and when B holds empty texts in a row or between rows. Hocus leaves B when windows show A (an unknown element or mark, or an embed, beside A's big cell, in a row or between rows, or text with an unknown mark beside the big cell's paragraph) or drop part of B. Each expectation is read from y-tiptap's projection with the headless schema, not written by hand. A cell windows drop (b holding only a `listItem` above 1,000 one-cell rows) leaves a whole table: nothing is filled and the document keeps its size;
    - `createLoadFill` logs a fill at info level and a skip once per document, and when the fill throws the document loads as stored, with one `table_fill_failed` per document holding the error's name and no content. It loads the editor's schema once, only for a document that holds a table, and a schema that fails to load is logged the same way.
  - `tests/unit/lib/table-fill-shown.test.ts` compares `shownTables` (#450) with a real window, y-tiptap's projection of a copy with the same schema, by Yjs ids (tables, rows, cells, and whether a table is shown as stored): 23 named shapes (each probe above, nested tables in kept and dropped cells, rows of no cells, hashed and refused marks, an element named `text`), 1,500 seeded random documents (mostly table-shaped, with unknown names, marks, embeds and empty texts mixed in) and a schema whose cells and marks have required and validated attributes.
  - `tests/unit/lib/table-fill-map.test.ts` (serial: time budget) checks the load path's linear map (`lib/table-fill-map.ts`) against prosemirror-tables' `TableMap` on 5,000 seeded random tables (rows short and long, spans past the last row, collisions, column widths that disagree, headers, and a few spans that aren't whole numbers, which go to `TableMap`): the same width, map and problems in order, the same cells at their offsets, and the same `fillSize`, `isLargeFill` and `fillTable`. A load of 30,000 rows under a rowspan, whole and ragged, stays within 400 ms (CI 1.2 s; about 40 and 90 ms here, 2.3-7 s with `TableMap`).
  - `tests/unit/lib/table-fill-map-fuzz.test.ts` (parallel, 60 s timeout) runs the same comparison on 3,000 hostile tables (up to 24 rows, spans of 30 and more and now and then a million, empty, short and long width arrays, NaN, infinite, negative and 0 widths): the same map, problems, `fillSize` and `fillTable` (fills past 2,000 cells sized, not built), or a throw where `TableMap` throws (about 5 s). Both files build their tables with `tests/helpers/table-map-tables.ts`.
  - `tests/unit/scripts/hocus-table-fill.test.ts` seeds a database and runs a real Hocus (`spawnHocus()`):
    - a stored table of two cells above 700 one-cell rows reaches two clients that connect together, already filled, every filled cell under one id that is neither client's; both type into filled cells and converge with no cell added twice, and the store holds the filled table;
    - 40 short rows (the editor's) stay as stored with no log line;
    - at 2,000 rows the fill is skipped with a `table_fill_skipped` event that holds no content, and the document stays writable;
    - with `HOCUS_REDIS=1` it fills nothing and says so at startup, and with `HOCUS_TABLE_FILL_ON_LOAD=1` as well (production's one instance) it fills. It starts a `redis-server` of its own on a free port and is skipped where none is installed (CI).

### Web library storage (`tests/unit/lib/platform/web/library/`)

happy-dom has no IndexedDB, so the web library's tests use `fake-indexeddb` through `tests/helpers/fake-idb.ts`: each `createFakeBrowser()` is a fresh, empty profile, and nothing is installed on `globalThis`. `injectQuotaFault()` makes the next readwrite transaction abort with `QuotaExceededError` after its request runs, as a full disk does at commit.

- **Contract:** P2.1's shared `DocStore` suite (`tests/helpers/doc-store-contract.ts`) on `IdbDocStore`, with `exclusiveOpen: false` (any tab may append).
- **Compaction property** (`idb-compaction-property.test.ts`, W-D3): 2–3 tabs append, compact and reload at random, some at the same time; after every step a fresh `load()` must equal the union of every acked update. Every choice and every Yjs client id comes from the seed. Seeds run from `LIBRARY_PROPERTY_BASE_SEED` (1 by default, so every PR run is the same), and a failure prints `LIBRARY_PROPERTY_SEED=<n>` to replay it. `LIBRARY_PROPERTY_RUNS` sets the run count: 2,000 by default; the timeout is 120 s or 30 ms a run, whichever is longer. The nightly `library-property` job runs 50,000 from the run id.
- **Schema** (`library-schema.test.ts`): the exact stores and indexes of version 1, null-free index keys (`''` for null, `stale` as `1`/`0`), `head_seq`, `stale` and `title_key` through create, append and compact, an upgrade of a populated library to version 2 with every row unchanged, the eviction sentinel and its `localStorage` marker, and the `library.json` field lists. It also shows that `fake-indexeddb` leaves records with a null or boolean index key out of the index and throws `DataError` for such a primary key, as browsers do.
- **Opening and versions** (`library-db.test.ts`): an upgrade in another tab, a blocked upgrade and its clearing (also when the open then fails), close hooks that throw or never settle (`CLOSE_HOOK_TIMEOUT_MS`), a newer database or `format_version` (read-only), and no IndexedDB.
- **Reload-only recovery** (`idb-local-session.test.ts`): with `local-session` over `IdbDocStore`, a session drain registered as a close hook writes a queued batch before another tab's upgrade closes the connection; without it the batch stays queued and fails with `library_unavailable`.
- **Writer lease** (`web-doc-session.test.ts`, `web-lease.test.ts`, W3): several tabs share one fake browser through `tests/helpers/web-lease-fakes.ts` (`FakeLocks`: exclusive locks in queue order, `ifAvailable`, `steal`, `signal`; `FakeChannelHub`; `FakeLifecycle` for visibility, `pagehide` and `pageshow`). The first tab writes, the next mirrors live and read-only (`open_elsewhere`), a mirror catches up through `hello`/`diff`, Edit here hands over, an unanswered handoff offers Edit here anyway and the steal loses nothing, a crashed writer promotes the first visible mirror and its unsaved edits are rescued, a hidden mirror leaves the queue, `pagehide` releases and `pageshow` from bfcache writes again or mirrors, and without Web Locks every tab writes and both tabs' edits survive. Also maintenance (`withMaintenance`: one tab at a time, never without Web Locks) and the channel message parser.
- **Route and shell** (W4): `browser-shell.test.ts` (flush on hide, `pagehide`, `blur` and Ctrl/⌘S; `beforeunload` only while unsaved; the basic list), `tests/unit/lib/security/library-csp.test.ts` (the library CSP, the inline-script hashes and their file, `routeLibrary` with and without `LIBRARY_HOST`, robots) and the `web library` rows of `import-boundaries.test.ts` (no collab-session, tab list, connection state, offline cache or analytics from the library's own code; no collab-session, offline cache or Hocuspocus even through the editor).
- **Index** (`idb-document-index.test.ts`, W5): the shared `LibraryIndex` contract with durability (settle, then a second index over the same database), plus the web rules: the index never writes a document's content columns, another tab's announced write reloads it, and new documents store an empty title. `browser-chip.test.ts` pins the chip's copy choice (Safari tabs always warned).
- **Sharing** (W10, #467, #473, #478): `tests/unit/lib/sharing/share-keys.test.ts` (WebCrypto secrets equal desktop main's Node derivation and the frozen S1c vectors; only hashes leave), `idb-secret-store.test.ts` (desktop storage's `remotes` checks: one share per document, no template or trashed document, writes scoped by share id, rows never return a secret, purge deletes them, the stop-key state), `web-share-host.test.ts` (against the share HTTP API in-process, `tests/helpers/library-share-server.ts`, with the library's `Origin`: consent first, a pending share then live on commit, the server's size cap, no image upload, `setStatus` scoped to its own row, the stop-sharing key and Reset making a saved key stale, a pending share left by a closed tab stopped at start-up unless a tab holds its upload lock, or by the tab that became its writer when it shares, a late Cancel or Commit from the old writer never touching the new writer's share, a tab committing or cancelling only the share it began, Stop a link with a key in one tab taking the writer tab to Local, a stop message believed only once the share is gone and ignored after `dispose`, only a well-formed stop message read, a join waiting for its first sync), `stop-key.test.ts` (the key's strict grammar), `backup-reminders.test.ts` (the first share makes the reminder due at once, until an export; a snooze counts only after it; recorded once across tabs), `web-doc-session.test.ts` (`awaitsFirstSync`, `markSynced`, `setReadOnly`), `tests/unit/components/library-share-copy.test.ts` (the consent and chip copy per state), `library-csp.test.ts` (`connect-src` opens to Hocus only while `NEXT_PUBLIC_LIBRARY_SHARING` is exactly `1`), `tests/unit/lib/library/origin-guards.test.ts` (a production build refuses the library, or sharing from it, on the sandbox's origin without `LIBRARY_HOST` or that flag's override, or sharing without a `ws:`/`wss:` `NEXT_PUBLIC_HOCUS_URL`) and, for joining (#478), `tests/unit/lib/sharing/library-join.test.ts` (the join fragment's grammar and addresses; `takeJoinFragment` clears the secret at once, also without sharing, and touches nothing off a join address) with `web-share-host.test.ts`'s joins (Trash restored, two tabs at once). The two-browser exit test is `tests/e2e/library-share.spec.ts` (chromium project; needs `NEXT_PUBLIC_LIBRARY_SHARING=1`, which CI's e2e build sets).
- **Not covered by `fake-indexeddb`:** `durability: "strict"`, the `[docId, Infinity]` key range, `onblocked` and `onversionchange` timing and real quota aborts are only modelled. Only the image store (below) runs on a real browser's IndexedDB so far.

### Web image store (`idb-blob-store.test.ts`, W11)

`IdbBlobStore`, the web library's `BlobStore` on the `blobs` and `doc_blobs` stores (image store spec §3.3, §3.4):

- **Contract:** the shared `BlobStore` suite (`tests/helpers/blob-store-contract.ts`) on `fake-indexeddb`, version rows and the six seeded GC property sequences included.
- **Rows:** a put writes the blob with its sniffed type, size and dimensions plus a provisional row in one transaction; a dedupe keeps the first `created_at` and origin; recount keys rows by `(doc_id, hash, kind)` and stays within its document's key range (`doc` vs `doc-2`); invalid hashes are refused without a read.
- **Quota and failures:** `injectQuotaFault` aborts the put's transaction: it rejects as `quota_exceeded` with the spec §7 copy, stores neither blob nor row, and the same put succeeds once disarmed. A `library_too_new` library refuses writes and still reads; a library that never opened rejects as `io_error`.
- **GC:** a dropped blob that a stored update still names is kept (rows can lag content, as on desktop); 105 blobs go in two batches; a put in another tab racing a GC keeps the bytes; `gcIfDue` runs once a day across two tabs (`meta.blob_gc_at`).
- **Serving:** through the app's resolver and object-URL cache, five rounds of views over present and missing images create one URL per image and, once the editor goes, revoke exactly as many.
- **Host** (`tests/unit/lib/platform/web/library/web-library-images.test.ts`): an upload is stored durably and returns its `asset:` ref; a full browser rejects it with "Your browser is out of space for TinyDocy…" and stores nothing.
- **Real engine** (`tests/e2e/image-store-idb.spec.ts`, `chromium`, also `webkit` by hand): the store bundled with `Bun.build` and served from a route, on the browser's IndexedDB. Images survive a reload, render through object URLs at their real width, and every URL is revoked after teardown. A Chromium quota override (`Storage.overrideQuotaForOrigin`, applied before the origin's first write, since Chromium ignores it afterwards) makes the put abort with a real `QuotaExceededError`, which shows the spec copy and stores nothing.

### Web library backup reminders (`backup-reminders.test.ts`, W7)

The §6.2 interval table (folder, Safari, persisted, best effort, unknown engine), a reminder only after a change since the last full export and once the interval passed, the snooze, "Don't remind me again" offered and honoured only while persisted or a folder is connected, the first-run nudge (3 documents or 30 minutes, once), and the `meta` state: defaults, writes read by a second tab, editing time added up across tabs, the newest `modified_at`, and a read-only library refusing writes.

### Web library storage states (`storage-states.test.ts`, W6)

The §9 decisions and copy: main-area state order (off, unavailable, documents, removed by the browser via the eviction marker, installed Safari app, first run), the storage card's four variants (persistent, not persistent, refused, Safari tab whatever `persisted()` says; the installed app is not a tab), usage rounding and the folder action only where a folder can be picked, Can't save reasons, Storage almost full, the reminder card, the folder states and the delete dialog. On fake-indexeddb: documents changed since a time, and Delete my library (`delete-library.ts`) removing the database and its marker while another tab closes at once and hears `library_deleted` (its close hooks never run), with the marker put back when the delete fails or throws. `library-flag.test.ts` scans the app's code (`app`, `components`, `hooks`, `extensions`, `lib`, `scripts`, `desktop`): nothing but `delete-library.ts` deletes the library database, and only the §6.5 dialog may import it.

### Web library archive (`tests/unit/lib/archive/`, W7)

- **Zip** (`zip.test.ts`): write and read round trips (deflated and stored, from bytes and from a `Blob`); the writer refuses paths and sizes the reader would refuse (with the reader's codes), waits for a slow sink, aborts its sink, and rejects on a failing one. Hostile archives, built by hand with `tests/helpers/raw-zip.ts`: a local header claiming ZIP64 sizes (fflate's streaming reader looped forever on it) and ZIP64 in the directory; a data-descriptor bomb and a directory that understates a size; a 1 MiB entry at the ratio cap; overlapping entries, a local header that disagrees with the directory, and an entry the directory doesn't list; checksum and size mismatches; encrypted entries; case and NFC/NFD collisions, bidi overrides and C1 controls; directories and litter skipped without being inflated; the entry cap; traversal, absolute, drive and backslash names; non-zip, empty, truncated and damaged input.
- **Names and pacing:** names decode as UTF-8 when valid, with or without bit 11, else as CP437; 65,535 entries read as too many. `zip-pacing.test.ts` (serial, wall-clock) checks the longest gap between 1 ms timer ticks while reading a maximally compressed 32 MiB entry, a 60,000-entry directory of long names and 60,000 empty entries (10–19 ms measured, bound `budget(150)`).
- **Layout** (`backup-layout.test.ts`): the zip's local-date name, folder paths with cleaned names, same-title documents kept apart, Trash flat, folder cycles and hostile names staying inside `Documents/` within 240 characters, and `assets/<hex>.<ext>`.

### `library.json` v1 (`tests/unit/lib/library-format/`, LJ1)

- **Reader and writer** (`library-json-read-write.test.ts`): `read(write(x))` is `x` in canonical order and the bytes don't depend on row order; the writer refuses what the reader refuses. The reader treats the file as untrusted: size before parsing, UTF-8, `format` (`too_new` before any other check), every value, every reference (folders, tags, images), the folder forest (cycles, 4 levels), Trash consistency, unique ids, link keys and files, archive paths (`..`, absolute, backslash, control characters), list counts, at most 50 problems listed, and `__proto__`. Unknown keys and derived, platform-only and sentinel columns are dropped; bad cosmetic values read as unset with a warning.
- **Field coverage** (`library-json-fields.test.ts`): every column of a real format 2 library and every field of a real web library is in exactly one `fields.ts` list, and the format's limits equal both engines'.
- **Identity** (`library-json-identity.test.ts`): desktop → web → desktop and web → desktop → web through `bun:sqlite` and `fake-indexeddb`, byte-equal, for a fixture that uses every carried field and for a library built through the desktop engine; a restore is stale until derived.

### Web library Export all (`export-all.test.ts`, W7)

On fake-indexeddb, with the LJ1 rich fixture (nested and trashed folders, tags, templates, Trash) plus a document with content and a stored image: `library.json` comes first and validates, every document has its `.tinydoc` and `.md` at the listed path, the content round-trips through `TINYDOC2` (`assets: "external"`), the Markdown carries the front matter, tags and body, the image is in `assets/` byte for byte, and fixture images without bytes are counted as missing. Also: the reminder clock and `exported_at` recorded on success; a fresh cached body used (with a tag added after it was cached still in the front matter) and a stale one re-rendered; a document purged mid-export left out and counted; a library too big for one archive refused before writing; a failed Markdown keeping its `.tinydoc`; a cancel aborting the sink and recording nothing; a failing sink; the "exported from their last save" count; the stored-state reader; the progress and done copy; and the download and save-picker sinks.

### Web library Import (`import-library.test.ts`, W7)

On fake-indexeddb, with the real converter (`convertImportFile`):
- **Backups:** a backup zip made by Export all restores into an empty library with every id, folder, tag, pin, lineage, `link_key`, content and image (and its provisional row). Into a library that already holds the same documents, ids and link keys are new, lineage is kept, tags merge and a taken top-level folder name gets " (2)". A picked backup folder (one shared top folder) restores the same way. A damaged `library.json` is reported, and the rest imports as loose files.
- **Hostile input:** a zip with a traversal entry, and a zip bomb, are refused whole; unsafe folder paths and unsupported files are reported while the rest imports; a cancel keeps each imported document whole.
- **Loose files:** Markdown with tags, text and `.tinydoc` import, and an export's `.md` twin is skipped. A `.tinydoc` of a document already here returns a lineage match (the dialog's sentence with its date), and Keep as separate copy gets a new lineage. Images come from the `assets/` beside the files, and a swapped image file is never stored under its name. Review round 1: a damaged last entry refuses the whole zip with nothing written; a cancel mid-restore keeps the restored document with its view and image; another library's backup restores views with remote images off (its own keeps them); a newer `library.json` is reported `too_new` and skipped; a lineage match's images are stored under the document already here.

`restore-version.test.ts`: Restore this version is one forward edit that leaves other shared types alone and that one undo takes back, and a backup this schema can't read changes nothing. `single-file.test.ts` adds the converter's `asset:sha256-…` image rule.

### Web library storage UI (W6)

- **Components** (`tests/unit/components/library-storage-ui.test.tsx`): the Delete my library dialog (disabled for 2 s, then deletes; the waiting-on-other-tabs and failure states; Export all only when the host can export), the storage card (best effort, Keep my documents refused, a Safari tab whatever `persisted()` says, the delete entry), the storage-health hook (Can't save while any document's saves fail; the eviction marker read, kept until Start empty, recorded for a library that wasn't cleared), and the library-deleted alert.
- **e2e** (`tests/e2e/library-storage.spec.ts`, `chromium`, `NEXT_PUBLIC_LIBRARY=1`): the storage card's copy; Delete my library across two tabs (the dialog's delay, this tab reloads empty, the other tab shows the alert); a library the browser cleared, until Start empty and after a reload.

### Web library backups UI (W7)

- **Components** (`tests/unit/components/library-backup-ui.test.tsx`): the export pill (progress as a `progressbar` with Cancel, done as a status, failed as an alert, nothing when idle), the reminder hook on fake-indexeddb (due with the card's copy, hidden by a snooze, quiet for an unchanged library), and the first-run nudge (once at 3 documents, one of two tabs).
- **e2e** (`tests/e2e/library-backup.spec.ts`, `chromium`, `NEXT_PUBLIC_LIBRARY=1`): Export all from the storage card downloads `TinyDocy backup <date>.zip`, read back with the hostile-zip reader (`library.json` first, the document's `.tinydoc` and `.md`); the reminder pill on a month-old library opens the card, and Remind me in a week hides it; the nudge waits for a list view, opens once and not again after a reload.

### Web library Import UI (W7)

`tests/e2e/library-import.spec.ts` (`chromium`, `NEXT_PUBLIC_LIBRARY=1`): a Markdown file imported from the first run opens with its text; an Export all zip from one browser restores into a fresh one; a backup `.tinydoc` of a document that changed since gets the lineage dialog, where Keep as separate copy adds a second document and Restore this version brings the backup's text back until one undo takes it away again; a zip with a traversal entry is refused whole, and Show details names it.

### Web library backup folder (W8)

- **Unit** (`tests/unit/lib/platform/web/library/backup-folder.test.ts`, an in-memory folder handle on fake-indexeddb): choosing a folder writes `.tinydocy-backup.json` (hidden files don't count as "not empty"); another library's marker, an unreadable one and a folder with files but no marker (a desktop backup folder) are refused; a cancelled picker changes nothing; `prompt` needs Reconnect, and a mirror without permission writes nothing; the first mirror writes everything with `library.json` last, a second with nothing new writes nothing, a changed document writes its two files and `library.json` without re-reading images, a tag-only change rewrites `library.json` alone; after a move, Trash, restore and folder rename the old files go, after `library.json` is written, every file it lists is there, and `importIntoLibrary` of the folder brings every document back; on a case-insensitive fake disk, renaming a document "notes" → "Notes" and a folder "work" → "Work" keeps every file and imports back whole; `desktop.ini`, `Thumbs.db` and `Icon\r` don't make a folder "not empty"; a record's malformed or foreign `paths` entries are dropped on read; only the maintenance tab mirrors; a folder chosen during a mirror stays chosen; a failed write marks the folder failing until a mirror works; the record round-trips through `meta`. `tests/unit/components/library-backup-folder-ui.test.tsx`: under StrictMode the hook's interval and idle callback are stopped on unmount; no picker, nothing offered; mirrors that change nothing never wake the reminder (no library reads while typing). `import-library.test.ts`: two `library.json` files that differ only in case each restore their own document.
- **e2e** (`tests/e2e/library-backup-folder.spec.ts`, `chromium`, `NEXT_PUBLIC_LIBRARY=1`; the picker returns an OPFS folder): Back up to a folder… mirrors `library.json` and the document's `.tinydoc` and `.md`, and stays connected after a reload; after a move (Move to…), Trash, Trash and ⌘Z (focus returns to the restored row first), and a folder rename, with no stray "New Folder", the next mirror's folder imports into an empty library (`importIntoLibrary` in the test process) with every document; another library's folder is refused with the §6.3 copy; after a permission reset the chip says "Reconnect backups" and Reconnect resumes (desktop and 390 px, light and dark); no picker, no button. `FOLDER_SHOTS_DIR=<dir>` saves the design-review screenshots.

### Desktop image store (`tests/unit/desktop/storage/`, P2.6b)

The engine's `assets/` files and `blobs`/`doc_blobs` rows on `bun:sqlite` with real files (image store spec §3.2, §3.4):

- **Contract** (`assets.test.ts`): the shared `BlobStore` suite (`tests/helpers/blob-store-contract.ts`), GC property test included, on the engine through the renderer's `createRpcBlobStore` (`tests/helpers/engine-blob-store.ts`); then the file layout and mode, the renderer's hash checked against the bytes, the holder check, a lost file put back, the open's `tmp/` sweep, the orphan sweep after a day, batched GC (rows before files), GC keeping an image a stored update or snapshot still names (an undo after a recount), a duplicate keeping a just-inserted (provisional) image of its source, the once-a-day idle GC and the asset sample after an unclean exit.
- **T16** (`asset-kill-t16.test.ts`): a child process stores an image and appends the node, and stops dead at each write step (`ASSET_TMP`, a half-written temp file, `ASSET_SYNCED`, `ASSET_RENAMED`, `ASSET_DIR_SYNCED`, `ASSET_ROW`, `APPENDED`) until it is SIGKILLed. Reopened, no row or stored ref lacks its bytes, `tmp/` is empty, an orphan file goes after a day, an unused provisional row goes after the recount and the grace, and the same image stores again.
- **T18** (`asset-churn-t18.test.ts`): a simulated year (fake clock, real files) of inserts, pastes, removals, compactions, restores from 7 daily copies and purges across five documents, with the daily idle GC: every hash a current state or a fresh copy needs keeps its bytes, an unreferenced one is gone within 31 days, and the folder holds exactly the rows' files. Backups' own `assets/` GC joins it with P2.9b+.
- **Recount after a crash** (`asset-recount-crash.test.ts`): through the real `local-session` and engine, put → a recount (compaction) → insert → crash → reopen: the open recounts from the stored state, and GC 60 days later keeps the image; one stored but never inserted goes after the grace.
- **Main** (`tests/unit/desktop/shell/asset-channels.test.ts`, `asset-route.test.ts`): the `asset.*` guards (size, the four types, hex, renderer origins), the holder check through the handlers to the engine, the mirrored limits and URL; the `/_asset/<hex>` route with probes and a seeded fuzz (traversal, case, length, symlinks, non-image bytes).

- **P2.6c migration** (`tests/unit/lib/assets/inline-image-migration.test.ts`): with the real `prepareImageAsset` on PNGs, 10 data-URL images (about 2.6 MB of state) convert in one `ASSET_MIGRATION_ORIGIN` update outside a `Y.UndoManager`, the bytes are the stripped data URLs, the gc'd state drops under 10 KB, a src changed meanwhile is left alone, a second run writes nothing, a closed WriteGate writes nothing, SVG, broken and refused images stay inline, and the watcher runs on idle and after an update carrying `data:image/` only.
- **Migration and a delete** (`migration-recount-race.test.ts`): through the desktop host's real wiring, the session and the engine, an older image is deleted (unsaved) just after the migration's edit is saved; every image the stored state still references keeps a live row (a live-document recount used to drop it).
- **Format 3** (`format-3-live.test.ts`, P4.0): `remotes` refuses a non-origin server, a non-UUID share id, a view role with an edit or owner secret and a status with the wrong reason, never returns secrets outside `remoteSecrets`, and cascades with a purge; `versions` keeps 14 automatic and 20 labelled, builds a pre-wipe version from the rows before the wipe (refused once compacted), and keeps a version's image through GC until it is pruned.
- **Format 4** (`format-4-share-blobs.test.ts`, P4.4d): a fresh and a migrated library have the same `share_blobs` schema and trigger; rows are kept only for a share a `remotes` row holds, go with Stop sharing, a reset's new share id and a purge's cascade; a joiner's download is stored as `fetched` with its share's row, and refused without the share or with bytes that aren't the named image.
- **Share images in main** (`share-assets.test.ts`, P4.4d), against a server built from the wire contract (`tests/helpers/fake-share-assets-server.ts`): uploads only what the share lacks, two at a time across every document with progress, then asks nothing once confirmed unless a recheck (each sync) asks about every image, which re-uploads one the server dropped; a 429 waits `retryAfter` and tries three times; only the document's own (`doc_blobs`) images go up; counts images missing here; stops at a quota (`asset_quota`) or a server not taking images (`assets_disabled`); refuses offline, view tokens, view-only and ended shares; one run per document. Downloads verify and store; 404, removed, ended, invalid and offline come back apart, and a 404 forgets the stored confirmation. The pre-check sums and its refusal rule (`desktop/shared/share-precheck.ts`).
- **Live images in the window** (`live-assets.test.ts`, `live-share.test.ts`, P4.4d): one fetch per microtask, one retry timer per document (100 images that 404 retry as one call), a refused call keeping each image's reason (`pending` at first, never offline), no call while an image waits out its backoff, retries at 2 s doubling to 5 min and none after 24 h, at once on `asset_available` and reconnects, final for removed, ended and invalid; a share uploads images before attaching, cancels on a refusal, and Cancel during the upload tells main at once; `asset_available` payloads are parsed strictly; an update carrying `asset:sha256-` is spotted by a byte scan.
- **Migration appends** (`format-2-ops.test.ts`): a `migration` append keeps the document's Modified date, and passes the 32 MiB cap by at most `MIGRATION_CAP_HEADROOM_BYTES` (256 KiB) while a local one at the cap is refused.
- **T17** (`migration-kill-t17.test.ts`): a child migrates a stored document with three inline images through the engine and stops dead after each put, after the edit, after its append and after a stored-state recount until SIGKILLed. Reopened, every image is its data URL or fully converted (stored, stripped bytes), all or none, and every stored ref has a live `doc_blobs` row (provisional, then current after the recount); a resumed run converts the rest in one update, and a third run writes nothing.

These run on every PR. The same engine on `node:sqlite` inside Electron (the nightly soak's `T16–T18` label) is a follow-up.

### Stress Probe

Binary search for the heading count ceiling where ProseMirror transaction time exceeds 16ms (one frame budget). Tests 5 transaction types (text insert, heading insert/delete, fold toggle, filter apply) on flat and deep document shapes. Reports the ceiling — expected minimum 200 headings.

## Layer 2: E2E Tests (Playwright)

Browser-based feature verification using Chromium, Firefox (nightly) and, by hand, WebKit. Tests interact with the real editor via the `EditorPage` page object model.

```bash
make test-e2e
```

### WebKit (Safari's engine)

The `webkit` project runs the core editing specs (`toolbar*`, `selection-bubble`, `paint-format`, `palette*`, `slash-menu`, `continue-chip`, `action-preview`, `mobile-bar*`, `collaboration`, `editor-leak`, `image-metadata`, `line-boundary-keys`) in WebKit. CI does not run it; run it by hand before a change that touches layout, focus, selection or lazy surfaces:

```bash
bun playwright install webkit   # once
CI= bun playwright test --project=webkit --workers=2
```

What WebKit does differently, and how the specs handle it:

- **No DevTools protocol.** Tests that call `newCDPSession` (heap and listener counts, raw touch drags, CPU throttling) skip with "CDP only"; the continue-chip phone test skips only its raw-touch pan.
- **No WebP encoding, and the JPEG encoder adds its own metadata.** `toBlob("image/webp")` returns PNG, so re-encoded images are JPEG, and WebKit's JPEG encoder writes an Exif APP1 (colour space, pixel size) and a Photoshop APP13. The pipeline drops them (`stripJpegMetadata`); `image-metadata.spec.ts` checks no APP1 survives.
- **No forced colours.** WebKit has no `forced-color-adjust` and no forced colours mode: forced-colours assertions skip (`NO_FORCED_COLOURS` in `helpers/a11y.ts`).
- **Focus guards.** On Safari, Floating UI gives Base UI's hidden focus guards `role="button"` so VoiceOver can enter a portal; `expectNoSeriousA11yViolations` excludes them.
- **Collapsed ranges measure 0×0**: measure the caret with `view.coordsAtPos`, not a DOM range.
- **PageDown from a focused button scrolls nothing.**
- **A loaded stylesheet stays inactive while another is still loading.** WebKit leaves it out of `document.styleSheets` (and off the page) until every pending `<link>` has loaded or failed, so a lazy chunk's CSS can apply a moment after its import resolved. Lazy surfaces (the phone bar, every `lazySurface`, the palette) therefore wait for `stylesApplied()` (`lib/styles-applied.ts`: every loaded sheet applies, or 1.5 s) before their first render; `mobile-bar-lazy-css.spec.ts` covers it. A Playwright screenshot in WebKit activates pending sheets, so it cannot show such a frame: sample `getComputedStyle` per animation frame instead.

### Firefox (Gecko)

The `firefox` project (test strategy Q7, the only one) runs the chromium suite in Firefox, except the phone bar's `mobile-bar*` specs: Playwright's Firefox cannot emulate a phone (`isMobile`, a meta viewport), and phones run on Chromium and WebKit. Other specs with an `isMobile` describe still run there, but Firefox ignores `isMobile`, so they check touch at a narrow viewport, not phone behaviour. The nightly workflow runs it in 4 shards on the 03:41 run only (`firefox` in `nightly.yml`), on `make dev` with My documents and the share view on (`NEXT_PUBLIC_LIBRARY=1`, `NEXT_PUBLIC_SHARES=1`), as CI's chromium shards run. It is **informational until it has a green week**: the job has `continue-on-error`, so a red shard leaves the night green, and `scripts/nightly-streak.ts` lists it in `INFORMATIONAL_JOBS` so it never decides a streak day; remove both together. Run it by hand before a change that touches selection, focus, paste or right-to-left text:

```bash
bun playwright install firefox   # once
CI= bun playwright test --project=firefox --workers=3
```

What Firefox does differently, and how the specs handle it:

- **No DevTools protocol or clipboard permissions, and forced colours checked in Chromium only.** The same skips as WebKit ("CDP only", `NO_FORCED_COLOURS`: Gecko maps forced colours its own way, which axe's contrast check misreads), plus the clipboard-permission copy test, the IME specs that drive composition through CDP, the Persian-layout ⌘⇧F keys (CDP raw key events) and the page fonts' layout-shift checks (Layout Instability API and CDP's cache switch). The stored visual baselines are Linux Chromium's and skip in every other browser.
- **The `ClipboardEvent` constructor drops `clipboardData`.** A synthetic paste built with `new ClipboardEvent("paste", { clipboardData })` reaches the editor with an empty DataTransfer, so nothing lands. Specs attach the DataTransfer as an own property instead (`Object.defineProperty(event, "clipboardData", …)`, as `helpers/clipboard-event.ts` does), which every engine's handlers read.
- **Playwright's Gecko build segfaults on some role queries.** Reading named groups in an open menu or the palette through the role engine (`getByRole("group", { name }).getByRole("option").evaluateAll(...)`) crashes the content process ("Page crashed"); plain DOM reads don't. It also crashes on `evaluateAll` under a dialog's role locator and on a closing dialog's `toBeHidden()`, so the Word count figures and the web Settings close check read the DOM. The cases that can't avoid it (the palette's two axe tests and its rows test, the ⋯ menu's groups test, the Page popover's axe tests and the phone Page sheet in `page-popover.spec.ts`) skip with `GECKO_ROLE_CRASH` (`helpers/a11y.ts`) until Playwright fixes it. The Page popover's crash is Playwright's Linux build alone (#431): it hit axe's `runPartial` on a first attempt and passed on retry, and the same check runs clean, with no page or console errors, in stock Firefox 161 over WebDriver BiDi (a throwaway project with `browserName: "firefox"`, `channel: "moz-firefox"`) and in Playwright's macOS Gecko.
- **Rounded corners hit-test strictly.** A click just outside a rounded panel lands on its parent. That found a real bug: the selection bubble's root let such a click take focus out of the editor. `selection-bubble.spec.ts` gates the fix on Chromium by dispatching the mousedown on the root.
- **A clicked button doesn't take focus on macOS** (Gecko and WebKit). A toolbar click with the outline overlay open used to leave it open when the action rebuilt the outline and removed the focused item; the overlay now also closes when focus lands outside it from nowhere. `outline-overlay.spec.ts` gates it on Chromium (blur, then focus a toolbar button).
- **Autoscroll.** A middle-click over text starts Gecko's autoscroll (Playwright's build turns it on), and the next click only ends it, so a spec that middle-clicks a link would lose its following click. The project sets `general.autoScroll: false`.
- **Computed styles serialize differently** (`font-family` without quotes, fractional heights), so `page-classic-styles.spec.ts`, whose snapshot is Chromium's, runs on chromium only, and the page font checks compare families without quotes.
- **Gecko runs a big table paste about three times slower** (300 colspan tables: 0.4 to 0.5 s against 0.16 s; its paste handler takes 1.6 times as long, and it lays the new tables out at once), so `table-span.spec.ts` gives that paste twice the time there.
- **Gecko computes collapsed table borders in time quadratic in a rowspan's length** (one colspan-1 cell over 3,500, 7,000 and 14,000 rows: 0.1, 0.46 and 1.8 s in stock Firefox 161, 5 s or more on CI; Chromium 0.1 s), so a hostile stored table froze Firefox readers (#431). Editor tables draw separated borders (`table-node.scss`), linear in both engines; `table-span.spec.ts` times that table's layout in each.

### Phones and tablets (`mobile`, `mobile-webkit`, `mobile-perf`)

The phones and tablets design (§9, PR M28) adds three Playwright projects. Emulation proves layout, taps, coarse-pointer CSS and target sizes; the on-screen keyboard, IME, selection handles, the share sheet and jetsam need the real devices in the [phone release checklist](../docs/operations/phone-release-checklist.md).

| Project | Device | Specs | When |
|---|---|---|---|
| `mobile` | `devices["Pixel 7"]` (Chromium) | `tests/e2e/mobile/*.spec.ts` | Every PR, in the chromium shards (`--project=mobile`, `scripts/e2e-shards.ts` `PROJECTS`) |
| `mobile-webkit` | `devices["iPhone 15"]` (WebKit) | the same files | Nightly 03:41, job "Mobile WebKit (iPhone 15)": informational until a green week (`INFORMATIONAL_JOBS`) |
| `mobile-perf` | `devices["Pixel 7"]`, 4× CPU, Fast 4G | `tests/e2e/mobile-perf/*.spec.ts` | Nightly 03:41, job "Mobile perf (production build)" on its own production build (`MOBILE_PERF_BASE_URL`): informational until a green week, since the budgets were first measured on a Mac |

- `mobile/phone-targets.spec.ts`: the 44 px target audit (§5.3) of the editor page (tab strip, status strip, phone bar), the Aa sheet and the Insert sheet. Today's small controls (the sandbox's tab strip and status strip) are listed by region and name in `KNOWN_SMALL` as follow-ups (a pattern exempts only its own region; the rest of the page has no exceptions; the `.tiptap` content and any node-view chrome in it are out of scope): a new small control fails, and so does fixing a listed one until its line goes. `PLATFORM_SMALL` holds controls only some platforms show (the iOS install hint). In library builds the sandbox's Public place is checked with no exception: hidden from the strip on a phone, a 44 px row at the top of the Aa sheet, and a 44 px hit area on a touch tablet (M21; the test skips when the library is off).
- `mobile/phone-table-scroll.spec.ts` (#505): at 390 × 844 a five-column table keeps every word on one line (each word's range has one line of client rects; before, columns were 68 px and "Guides" split as "Guid/es"), scrolls sideways inside its `.tableWrapper` to its last column, and the page never scrolls: in classic, at every text size of the new look, and in each page style (its own font, size and letter spacing, after `document.fonts.ready`); typing at the end of the last cell keeps its column in view.
- `mobile/library-phone.spec.ts` (M21, needs `NEXT_PUBLIC_LIBRARY=1`): My documents on a phone: the list-first home (Recent, Pinned, Library), 48 px rows that don't select on a long press, the row ⋯ menu as a sheet (no Open in New Tab), [ + New ] (56 px, home only), ‹ Back and the system Back, the drawer (≤ 320 px, close button, Esc, the page inert), rename from the header, Quick Open full screen (`enterkeyhint="search"`), Move to… as a bottom sheet and folder drill-in, the 44 px audit of the header, home, a row sheet and the drawer, and the tablet docking rule (820 px a drawer, 1180 px docked, 44 px targets on touch).
- `mobile/library-phone-storage.spec.ts` (M23, needs `NEXT_PUBLIC_LIBRARY=1`): each test sets the user agent it needs, so both projects run every state: the iOS first-run card ([How to add…] steps, [Use in Safari for now] for good), the iPhone Safari-tab card and the install steps with documents (export first), the Home Screen app (`display-mode: standalone` stubbed) with its own empty library and no deletion line, Android's Install row from a stubbed `beforeinstallprompt` and `persist()` after `appinstalled` (stubbed on `StorageManager.prototype`: WebKit ignores an override on the instance), the in-app browser banner and Copy link, and Can't save on a phone (IndexedDB writes made to throw `QuotaExceededError`).
- `mobile/library-phone-share.spec.ts` (M24, needs `NEXT_PUBLIC_LIBRARY=1`): Send a copy with `navigator.share`/`canShare` stubbed on `Navigator.prototype` for every row: HTML after Preparing, Share… as a second tap (the shared file is checked for its `<h1>` and for no script, in a real browser), Markdown as text, the TinyDocy document download-only with its done line, Print… after the sheet closes, a cancelled share silent and a failed one offering Download, and HTML download-only where `canShare` says no; Export all's iOS done line (the emulated Chromium's `showSaveFilePicker` removed, as on a phone); folder import hidden on Android; the sheet's 44 px audit.
- `mobile/phone-sankey.spec.ts` (#507): at 390 × 844 the issue's Mermaid sankey keeps its six labels apart (no two label boxes intersect, and no label crosses another column's node; before, Pele shrank it to the 308 px column and three of them collided), its host keeps 480 px, the preview scrolls sideways to the whole picture and the page does not scroll; a timeline keeps the phone's width with no preview scroll. Helpers in `tests/e2e/helpers/sankey.ts`.
- `pwa-library.spec.ts` (`pwa` project, M23): on a production build with the library on, a Safari tab gets the iOS card and the installed app (stubbed `display-mode`) doesn't; the manifest is `standalone` with no orientation lock. It skips against a build with the library off.
- `mobile-perf/phone-load.spec.ts`: §6.2's budgets with 1.5× slack, median of five cold runs: skeleton LCP ≤ 3.75 s, first editable document ≤ 6 s, the Aa sheet's first frame after a tap (chunk fetched) ≤ 150 ms. On an M-series Mac: 2.35 s, 2.28 s and 90 ms. The Aa sheet's frame is CPU alone, so on CI its budget is scaled by `budget()` (`tests/helpers/time-budget.ts`, 450 ms): GitHub's runners measure about 190 ms. The warm load, the library home and the typing p95 at 4× CPU are not measured yet.
- **Helpers** (`tests/e2e/helpers/touch.ts`): `waitForScrollRest(scroller)`. After a touch pan, wait until the page is at rest before tapping: Linux Chromium treats a tap on a coasting page as stopping the scroll, not a click, as phones do. `smallTargets(page, scope)` is the target-size audit, leaving out the document's own content.
- Phone specs outside these projects set their own viewport and touch (`mobile-bar*.spec.ts`, `continue-chip.spec.ts`) and keep running in `chromium`.
- Run them against your own servers: `CI= bun playwright test --project=mobile` (and `--project=mobile-webkit` after `bun playwright install webkit`), with `next dev` started with `NEXT_PUBLIC_LIBRARY=1` for the `library-phone*` specs; `mobile-perf` needs `bun run build` and `bun run start` (`MOBILE_PERF_BASE_URL=http://localhost:<port>`).

### Feature Tests

| Test | Validates |
|------|-----------|
| `drag.spec.ts` | Hovering a heading shows the drag handle |
| `extensions.spec.ts` | Link preview + `Mod-K` create; backtick inline code; Tab indent; Mermaid renders; media embeds stack and unsafe URLs are rejected; the image resize gripper covers the hovered image and resizes it, and it and a running drag survive a plugin being registered and removed (each recreates every plugin view, as any `registerPlugin` call does; the selection bubble did this when its chunk landed until P0's `BubbleController`, which registers none) |
| `mermaid-source-pane.spec.ts` | The Mermaid block's source pane keeps the package's own box (#508), in both looks, light and dark: open, the source `pre` fills the pane flush with no border, margin or radius of its own; folded, the head sits on the diagram (gap ≤ 1 px; it was about 82 px when the code-block `pre` rule reached the source) and Show source opens it to its old height; a real code block keeps its border, margin and padding; the head's Copy writes the source and Syntax opens the guide |

| `mermaid-sankey.spec.ts` | Sankey width floor at desktop width (#507): at 1440, 1280 and 820 px the issue's sankey draws at its column's width (over 480 px) with no label overlaps and no preview scroll; Compact at Narrow (a 384 px host, where the labels overlapped too) gets the 480 px floor and a scrolling preview; print fits a phone-drawn sankey to the paper (preview `overflow: visible`, the picture no wider than it). The phone side is `mobile/phone-sankey.spec.ts` |
| `import-sanitizer.spec.ts` | The import sanitiser (IM1, onboarding §4.7) bundled with `Bun.build` into a blank page (no app server): a hostile corpus (`<script>`, event handlers, `javascript:` and `data:text/html` links, `<svg>`, `<math>`, `<iframe>`, CSS `url()`, `<form>`, `<object>`, `<embed>`, `file:` links, mammoth-style `JavaScript:` hyperlinks) leaves nothing that runs or loads and no unsafe address in the parsed JSON; text-align and code languages are the only style and class kept; an https `<iframe>` becomes a link; headings, `<mark>`, lists, tables, web and mail links and inline `data:` images (Word's) come through; nested and block-wrapping formatting keep their marks and cells get no width. `fragmentCost` never counts fewer tags or attributes than Chromium parses (3,000 random tag-soup strings), and every shape built to the fragment caps the bundle exposes (rich text, tables, one long table, the first slice of a long Word table, marks around blocks, 64 deep, 256 attributes, rebuilt formatting) parses in one task under 40 ms here and 300 ms on CI, where runners are 6–7× slower (the caps keep the worst near 20 ms here); markup that hides its depth from the worker's scan (an end tag in a comment, bogus comment or processing instruction, a Kelvin-sign name) and formatting the parser rebuilds in each paragraph are refused by the parsed-fragment walk within the same bound. A 5,000-row table's slices (`sliceTable`) each parse into one table whose first row is its header, 5,000 body rows in all, each slice within the same bound. A sliced table with stray text, a loose paragraph, loose cells (text between them, a `<td/>`), a `rowspan="0"`, two `tbody`s and a `tfoot` keeps each text exactly once in Chromium's parse. 3,000-row Markdown tables through `handOffHtml`: an unclosed comment, `<textarea>` or `<plaintext>` is refused, and a stray `</tr x=">">` or a closed comment between rows keeps all 3,000 rows in order through the sanitiser and schema parse. Each assertion lists every shape's time, so a CI failure shows them all. happy-dom's DOMPurify doesn't sanitise, so this can't be a unit test |
| `table-span.spec.ts` | Huge table spans never freeze the tab (#397; before the clamp, a pasted `colspan="5000000"` held the main thread 13 s and drew 5,000,000 `<col>` elements): a pasted `colspan`/`rowspan` of 5,000,000 lands within 2 s (CI 6 s) with colspan 1,000 and 1,000 `<col>`s; the reviews' shapes (a row of 100 colspan-1,000 cells, a colspan-1,000 cell above 100 one-cell rows, colspan 1,000 × rowspan 5,000 over empty rows, 100 small tables of a colspan-1,000 cell above 9 short rows, 15 of those in one table's cells and 15 nested in each other) paste as tables at most 1,000 columns wide with at most 10,000 cells filled in across the paste, plus each table's own allowance of one per row; 300 one-row colspan-1,000 tables draw at most 250,000 `<col>`s more than their cells, plus four per cell; an honest 200 × 53 Gantt chart (merged months, a merged bar per row) pastes unchanged; a Markdown and a Word (`gridSpan`) table with a huge span convert with it (the converter passes it through), parse clamped through the import's sanitiser and schema parse in Chromium, and open at once; on the dev Hocus (`E2E_HOCUS_URL`), stored documents open waiting up to 30 s for the table rather than `goto`'s 10 s for the editor (300 hostile tables above a sheet take about 9 s to show on a busy CI runner, #447); a stored document holding one opens clamped, a stored colspan-1,000 cell above 100 short rows and a stored document of 50 small fill tables open within 5 s (CI 15 s) with at most 10,000 cells filled in (plus one per row), a stored table of 5,000 colspan-1,000 rows opens within 1.5 s (CI 4.5 s) of the same table without spans opened in the same run (3.6 s with page load and a step per narrowed cell) and takes a collaborator's keystroke within 500 ms (2.4 s before), a colspan-999 cell spanning 14,000 one-cell rows narrows and takes a collaborator's keystroke within 400 ms (CI 1.2 s; about 1 s when each remote change built a new bounded table that prosemirror-tables mapped again), a stored colspan-1 cell spanning 14,000 one-cell rows styles and lays out within 400 ms (CI 1.2 s) in every engine (Chromium 0.12 s, Firefox 0.05 s; 1.7 s in Firefox with collapsed borders, #431), a stored honest 150 × 80 sheet below 300 one-row colspan-1,000 tables, which spend the span map budget, opens with every merge and an edit saves it unchanged, a stored honest Gantt chart opens unchanged and an edit saves nothing to its table, and a collaborator's raw Yjs write of a huge span arrives clamped with the page still responsive. A pasted colspan-1,000 cell above 100 one-cell rows, whose fill is past the editor's 64 KiB (#423), lands as pasted with the locked note; typing in it works, `addColumnAfter` is disabled and its 101 cells stay 101 |
| `table-fill.spec.ts` | Ragged tables (#415, #423). Background: prosemirror-tables' `fixTables` made a step per short row on every remote change, 9.4–9.9 s per collaborator keystroke at 14,000 rows; a window's next edit then wrote the fill, over 1 MB there, past the size cap, and the editor went read-only. On the dev Hocus (`E2E_HOCUS_URL`): (1) Two writable windows open a document and a raw client inserts two cells above 14,000 one-cell rows. Both show it as stored with the locked note (`role="note"`). Each of three remote title keystrokes reaches both within 1.5 s (CI 4.5 s; about 94 ms here). Typing in a cell (with `addRowAfter` disabled) and in the paragraph below writes the text and no fill: Yjs keeps 14,000 one-cell rows, both windows match and stay editable. (2) At 40 short rows, the first window's keystroke in a cell writes the fill with it (Yjs holds 41 two-cell rows) and the second window shows it whole; the second window's edit in a filled cell adds nothing twice. (3) A stored 1,000-row table, past the editor's 64 KiB, is filled by Hocus on the next load. Two windows open it whole with no note, type into filled cells in neighbouring rows at once and converge with every row two cells. Unit twin `tests/unit/extensions/table-fill.test.ts` (serial: timing budget): `fillTable` matches `fixTables` on the problem shapes and 300 seeded random tables, fills at each row's end, sets new cells' widths in the same pass, and refills only a changed row; `fillSize` sizes it without building it, and only column widths that disagree are not ragged. For a short table: it opens as stored and stays so across remote changes; the caret or an edit fills it in the same step (caret fills out of undo, an edit's in its step); an edit elsewhere and a read-only window fill nothing; a second and a fresh window match with positions across them; a pasted ragged table fills; the limit edge is bytes − 1, bytes and bytes + 1, and the default is 682 rows against 683. For a locked table: Yjs gains no cell, every structure command is disabled, the guard refuses row, cell and span changes but takes text, `dir` and a whole-table delete, and the note shows and goes once Hocus's fill arrives; a width-only table past the limit is not locked and keeps its widths as stored, and typing in one of 3,000 rows takes no step per cell (time budget; prosemirror-tables' `fixTables` took 52 s); pasted cells go in as text, and a paste of cells that prosemirror-tables can't place falls back to the plain paste (quietly on its placement errors, with a warning on others, never twice). The note shows the catalog's words once it loads, and in a window opened read-only. prosemirror-tables' keys, triple clicks and column resizing stand aside in ragged tables, a cell selection left over a locked table becomes a caret, and a whole table's cell selection still works. A remote keystroke over 8,000 short rows takes no step per row, and undo and redo throw nothing. |
| `table-scroll.spec.ts` | The table column floor (#505) applies only in a page column under 29em of its text (a container query on `.tableWrapper`). Desktop keeps today's layout: at 1280 and 1440 px in Default/Standard and Default/Narrow, and at 1280 px in every page style and width and in Narrow at every text size, a 9-column table fills its wrapper in equal columns with no sideways scroll (these fail with the floor at every width); a three-column table likewise; stored column widths keep their sizes (three 150 px columns), and two stored 600 px columns keep 600 px with the wrapper (not the page) scrolling to them; dragging a column border still resizes it (`colwidth` written) and dragging across cells still selects them (`.selectedCell`). In a narrow column: a 440 px desktop window (no touch) gives a 9-column table columns over 100 px and a scrolling wrapper; at 390 px, adding columns (after waiting for the editor to read the click's caret, `isActive("tableCell")`, and asserting each `addColumnAfter` returns true) raises the floor until the table scrolls; print fits a six-column table to the page with the wrapper `overflow: visible`. Unit twin `tests/unit/extensions/table-column-floor.test.ts`: `setColumnFloor` counts columns without a stored width from the first row (across a colspan), sums the stored ones, and writes nothing when unchanged |
| `web-import-engine.spec.ts` | The web library's Import on the import engine (IM4), bundled with `Bun.build` and served from a route on real IndexedDB (no dev server), `chromium` and `webkit`: a vault folder picked through `webkitdirectory` imports into a new "Vault" folder with `Notes` inside it, the note's `![[pic.png]]` found in `attachments/`, its highlight kept and its raw HTML sanitised (no `onclick` or script), and the report counts the link between notes; picking the same folder again skips both files by hash |
| `filter.spec.ts` | CMD+SHIFT+F opens filter; typing highlights matches; a `?filter=alpha` link opens the bar with the chip once the doc syncs, folds the unmatched sections, keeps the URL, and Clear all filters removes it; a link of 10 words applies only the first 8 (the 9th and 10th match nothing, and the URL drops them) |
| `filter-collab.spec.ts` | With A's filter "alpha" applied, B renames the folded "Beta Section" to "Alpha Beta Section": A unfolds it (and its body) while Gamma stays folded; a non-matching section B adds arrives folded on A |
| `presence.spec.ts` | P4.7, dark: the test turns presence on with `window.__TINYDOCY_PRESENCE` (dev only). B appears in A's avatar row; B typing changes nothing in A's bar (a MutationObserver counts 0); the People list says "Names aren't verified."; Go to brings B's caret into view without moving A's selection; a name sent straight into awareness (`\u202E…\u0007 <img …>`) shows cleaned, cut to 32 graphemes and as text, with an unknown colour grey; a `viewer: true` state reads Viewer with no Go to. `PRESENCE_SHOTS=<dir>` saves light, dark, 1280 and 390 px screenshots; on a 390 px phone (M26) the row is one avatar and "+N", a 44 px target, opening the People sheet whose 44 px Go to closes it and scrolls to the caret |
| `remote-caret-click.spec.ts` | #382: A's caret sits at the end, A's page holds `selectionchange` back (a capture listener on `window`) and A clicks into the second paragraph; B's caret moves and A redraws it before the late event. A's selection and typing land at the click (before the fix the redraw wrote the old selection back and "X" went to the end). Unit twin `tests/unit/extensions/adopt-pending-selection.test.ts`: the bug with a decoration layer and with y-tiptap's caret plugin (controls without the extension), the fix for both, no read for typing or selection moves, none for a blurred editor, none for the caret the browser places on focus (Tiptap's focus transaction runs before ProseMirror writes its own caret back), and #387's key race: a selection the browser moved (Shift+Home) that ProseMirror hasn't read, then ⌘B, bolds the caret without the extension (control) and the line with it; a selection ProseMirror already has stays untouched, and an IME's key (229) reads nothing |
| `line-boundary-keys.spec.ts` | #401: Home, End, Shift+Home and Shift+End act on the current visual line on macOS too (`LineBoundaryKeys` handles them only on macOS; Linux and Windows keep the browser's keys, which already do). macOS (and Playwright on a Mac host) applies the Cocoa bindings: Shift+Home selected to the document's start, inside an empty title, and Home only scrolled. Covers the share-view document where it was seen (empty title, empty paragraph, "floor check": Shift+Home selects 5–16, not 1–16), Home and End on a line, soft wraps (Shift+Home from a wrapped paragraph's end stops at its last visual line, Shift+End from its start at the first), Shift-key sequences at a soft wrap (End then Shift+Home, Shift+End twice, Shift+End then Shift+Home: the anchor is kept and the caret stays on its line), Shift+Home then Shift+End keeping the anchor, a second client typing between Shift+End and Shift+Home (in the title, then with the keyboard earlier in the same line, where its caret splits the text), Shift+Home after End then ⌘← and Shift+↓ staying on the line (macOS only: it checks the extension's line-end state, and elsewhere the browser's own Shift+Home leaves the wrap), End scrolling a scrolled-away caret back into view, and the title. Selections are read after flushing ProseMirror's DOM observer: off macOS the browser's own keys run and ProseMirror would read the selection only on `selectionchange`. The extension runs only on macOS, so on Linux and Windows these cases pin the browser's own keys and fail without the fix only on a Mac host. Also in the `webkit` project. Unit twin `tests/unit/extensions/line-boundary-keys.test.ts` (stubbed `Selection.modify`): the four keys, the selection read inside the keydown, the anchor kept over Shift+Home then Shift+End, the scroll into view, the step back from a line end (also after a collaborator's edit moved the selection), the line end forgotten once the selection moves or the document changes locally, no keymap outside macOS, and the browser's own key for a node selection, an IME composition and no `Selection.modify` |
| `fold.spec.ts` | Fold chevron hides content; crinkle click unfolds |
| `paste-rule-budget.spec.ts` | A plain paste (Shift held, as ⌘⇧V) still converts `**bold**`, `*italic*`, `` `code` `` and links; a block converts its first `PASTE_RULE_MAX_MATCHES_PER_BLOCK` (100) matches and keeps the rest as typed; 500 URL lines all link; 64 KB of italic-after-bold, inline code and mixed syntax in one block each land in under 200 ms (main: the tab crashed); 64 KB of code or mixed lines add under 250 ms to the same paste without syntax. Unit twin `tests/unit/extensions/paste-rule-budget.test.ts` (serial: timing budgets) adds the per-paste cap across lines and rules, rules after one that changed the block, `applyPasteRules`, `enablePasteRules`, the plugin order (one link per URL, the title paste) and seeded fuzz text from `tests/helpers/paste-fuzz.ts` |
| `image-metadata.spec.ts` | A 40×20 JPEG with Exif orientation 6 and GPS, pasted through the media kit's `editorFileUpload` event, embeds as WebP (JPEG on WebKit) with no APP1, `EXIF` or `XMP ` segment, decodes to 20×40 with red on top and blue below; a PNG with `eXIf` and `tEXt` embeds byte-identical to the same PNG without them; JPEG bytes labelled `image/png` or `image/gif` are re-encoded; a PNG still inserts, re-encoded, when the stripper chunk fails to load (offline, or replaced by a deploy); every inserted image, including one from the upload node's file input, has `alt=""` and no `title`. Fixtures come from `tests/helpers/image-bytes.ts` |
| `link-underlines.spec.ts` | Exactly five links (paragraph, H2, bullet item, table cell, and a bold red link wrapping its marks) are each underlined with `text-underline-offset` at 0.15 × their font size (WCAG 1.4.1) |
| `pwa-connection.spec.ts` | Text typed offline survives a tab switch and syncs to a second browser after reconnecting; reload asks only while edits are unsynced; status strip goes online / reconnecting / offline with one announcement per transition; offline banner and disabled tab create/close; calm notice instead of the red alert before the editor opens offline. Simulates offline with `context.setOffline()` plus `page.routeWebSocket()` (setOffline alone does not close an open WebSocket) |
| `rtl-blocks.spec.ts` | Right-to-left blocks (P2.13), on `chromium` and `firefox`: a Persian paragraph resolves right to left by itself (`dir="auto"`), and the empty block after Enter keeps the caret on the right until its first letter, with nothing stored; smart quotes follow the script (« » in Persian, including an empty line after one and «Next.js» closing with », “ ” in English and Hebrew); the heading drag grip sits outside each heading on its start side (left of an English heading, right of a Persian one); Align ▾ › Right to left stores an override on a paragraph that starts with an English word, Align then reads "Align right", and Automatic clears it; a list set right to left moves its markers to the right; paste keeps a `dir` only where it overrides the text; a stored direction survives a reload, and a double-click selects the same Persian word in the DOM and the document; the Persian spacing check: at 0.12em letter spacing a fully joined Persian word grows by less than one letter-gap while a Latin word of as many letters spreads, in both engines |
| `sandbox-doc-link.spec.ts` | Links to sandbox documents (search-linking §4.8), each test on its own tab list with two documents: loading `/?keep=1&doc=<listed id>#<heading>` makes that tab active, puts the caret at the end of the heading and the heading near the top, and leaves `/?keep=1`; `/?doc=playground` opens the Playground; an unlisted, reserved, over-long or HTML id leaves the active tab and the tab count alone and is stripped; following a `?doc=` link from the preview card switches tabs in the same page (no load, no new browser tab, the card closes) while an outside link still opens a new one (stubbed with `context.route`); in reading mode a click shows the card and only the card's link switches; a stored Continue entry for another section makes no chip offer after a link landed at a heading, while an ordinary visit still gets one; with the server's replies for the target held (`routeWebSocket`), the jump lands once they arrive, and a click in the text or another tab while it waits drops it; Mod-click and middle-click open a new browser tab that lands on the heading. Unit: `tests/unit/lib/sandbox-doc-link.test.ts` (origin, userinfo, path, one `doc` value (a percent-encoded `doc` counts), id rules and the 64-character limit, heading ids, scheme-relative, backslash, `data:`, trailing-dot and look-alike hosts, the cleaned URL keeping other parameters) |
| `task-list.spec.ts` | Task-list checkboxes (#500), on `chromium`, `firefox` and the hand-run `webkit` project: in the new and classic looks, open, done and nested tasks draw a 1em box with a border on the label's `::before` (Tiptap hides the label's span), centred on the first line (within 1 px, at text size 32 too), the tick (`::after`) shows only on done tasks, the box's centre hits the invisible input, and a click on the box toggles that task's `data-checked` only; a press in the gap before the text or just above the box hits no label and toggles nothing; on touch (`hasTouch`) the input is at least 24 px wide and never reaches the next task's; the span keeps Tiptap's visually hidden style and the checkbox its accessible name; in a right-to-left list the box sits right of the text and toggles (Gecko moved the selection on a press on the label there); a read-only editor shows the default cursor and never toggles; a keyboard-focused checkbox draws a solid focus ring; forced colours (Chromium) fill a done box with a system colour, not the canvas, with a tick on it; increased contrast (`prefers-contrast: more`, light and dark) gives the open box a 3:1 border and a 3 px ring; at default contrast the open box's border is at least 3:1 against the page in both looks and both themes (#506, measured from the computed colours over the first opaque background, as for increased contrast), and in print (`emulateMedia`) an open box takes the done box's outline. Keyboard (#503): every box has `tabindex="-1"` (the editor is one Tab stop; Mod+Alt+Enter is the keyboard's way to a task); with the hidden caret where Tab would sink a task or Shift+Tab lift one, Tab and Shift+Tab on a focused box move focus off it, onto no other box, and leave the document unchanged; Space toggles the focused box's task only and keeps focus on it; Escape focuses the editor with the caret at the end of that task's first line (typing lands there); Mod+Alt+Enter in a nested task's text toggles only that task, inserts no line break, and Mod+Z after typing then toggling undoes only the toggle. Unit twin `tests/unit/extensions/task-item.test.ts`: `taskItemPosAt` finds the innermost task and none in a plain paragraph or a task's code block, `toggleTask` flips only the caret's task and changes nothing outside one, the boxes are out of the Tab order, a Tab or Shift+Tab keydown on a box reaches no editor key (it fails without the node view's `stopEvent`), and Space toggles the box's task but not in a read-only editor |
| `tab-close-undo.spec.ts` | Closing a tab shows Undo on the status pill and Undo puts it back in place with its text, including text typed just before closing; Recently closed in the tab bar restores a tab after a reload; a closure backdated past `CLOSED_RETENTION_DAYS` and purged is tombstoned, restore answers `gone` and the list drops it. Uses `helpers/closed-documents.ts` on the shared `DB_PATH` |
| `offline-copies.spec.ts` | A repeat visit opens the document from the device while the collab server is unreachable; edits made while disconnected survive a reload and sync to a second browser; a document deleted while away (operator `delete-document.ts`) disappears from the tab bar and its copy is removed; closing a tab removes its copy and "Delete offline copies" on `/privacy` clears the rest. Inspects IndexedDB without creating it. Needs `next dev` and hocus on one `DB_PATH` |
| `toolbar.spec.ts` | Toolbar behaviour: menus named by value with radio items, indent and outdent in lists, disabled reasons, focus kept when controls hide, headings and caret clear of the sticky toolbar, catch-up within the commit budget |
| `toolbar-row.spec.ts` | Smart toolbar row (PR D1): row order in every context, one Tab stop, Alt+F10 and Esc with the selection, context slot per kind, remote heading deletion while a slot control has focus, clear formatting keeps links, read-only keeps every control and focus, the align items in Align ▾ and T3 ¶ (icon, label, check slot before the shortcut, shortcuts ending at Outdent's and Indent's edge, Ctrl+Shift+E on one line off macOS) and Mod+Shift+L/E/R/J aligning without the browser taking them, light and dark screenshots into `.superpowers/screens-D1/` |
| `find.spec.ts` | Find and replace (P2.11, details spec E1): ⌘F / Ctrl+F opens the bar, Enter, ⌘G and F3 step, Match case and Whole word, Esc selects the current hit only after the writer moved to one (a bar reopened on a remembered query and dismissed leaves the caret and scroll alone), Find keys stay with other fields, Replace and Replace all (one undo step; the replacement field stops at 1,000 characters and Replace all refuses past 256 KiB of growth), a collaborator's edits while open, Persian and Arabic letter forms, IME composition in the editor, axe and design screenshots (`FIND_SCREENSHOTS=1`), phone width. |
| `find-perf.spec.ts` | Typing with Find open, in the `perf` project (one worker): real key presses timed from keydown to the first task after the next frame, Find closed and open in alternating rounds, on 1,000 headings (2,000 hits), one paragraph with 5,000 hits and one at the 10,000-hit cap. Find may add `FIND_PERF_MAX_MEDIAN_MS` (4) to the median and `FIND_PERF_MAX_P95_MS` (20) to the p95; report in `test-reports/find-perf-*.json` |
| `toolbar-perf.spec.ts` | Toolbar timing budgets on a 500-heading doc, in the `perf` project (one worker): catch-up render per burst (`window.__toolbarRenderMs`, dev only; report in `test-reports/toolbar-catch-up-*.json`) and arrow / Shift+Arrow p95 with the toolbar on vs off (`toolbar-arrow-p95-*.json`). Both arms open the same generated document in fresh 1280×4000 contexts (tall enough that the 60-key walk never scrolls, which the test checks: a scroll frame lays out the blocks it reveals, costs several times a normal key, and at 720 px about 5% of keys were such frames, right at the p95 rank), run one discarded warm-up round each, then 3 interleaved rounds (on/off, off/on, on/off) from the same start after the main thread is idle; each press is one sample (the modifier's own keydown is skipped) and waits for the previous one to paint, and p95 is taken over all of an arm's measured presses. `TOOLBAR_PERF_CPU_THROTTLE=4` throttles both arms to mimic a slow runner; the 50 ms ceilings are absolute, so a throttled run is informational |
| `toolbar-a11y.spec.ts` | Focus outline and pressed bar contrast in light, dark and forced colours; highlight dialog and mobile panel keyboard behaviour; axe sweep (WCAG 2.2 AA, no serious or critical violations) of the toolbar in paragraph, title, heading, list, code block, table and read-only contexts and with the style menu, list menu and highlight dialog open, in both themes; the simplified row and its ⋯ menu in both themes; in forced colours the hovered colour swatch wears the Highlight ring and focus elsewhere drops to a dashed one |
| `toolbar-focus-guards.spec.ts` | Base UI's focus guards around an open popup's trigger stay Base UI's: with the text style or list menu open they keep `tabindex="0"` and never get `data-toolbar-item`; Tab out of an open menu closes it and lands in the document, Shift+Tab closes it with focus on its trigger; with focus back on the trigger of an open menu, ArrowRight / ArrowLeft rove to the same items as with it closed, and Tab / Shift+Tab close it and leave the toolbar forwards / backwards |
| `toolbar-density.spec.ts` | Simplified toolbar (contract A15): at 1440px the row shows the T4 set (every stand-in, the never-collapse set, Underline and Strike, Appearance in ⋯); below the T4 width it shows exactly what the ladder shows; ⋯ → Simplified toolbar collapses the row with focus back on ⋯ (mouse and Enter); the setting survives reload and Forget my choices; no flash on load (the first committed row is already simplified); the palette lists and toggles it; a Tab stop on Align left moves to the ¶ stand-in; one Tab stop on touch. The kill-switch case runs only with `E2E_REMEMBER_OFF=1` against a Next built with `NEXT_PUBLIC_REMEMBER_CHOICES=0` (port 6241 in the plan). `toolbar-ladder.spec.ts` sweeps the simplified row too (fit and one Tab stop, four contexts, mouse and touch) |
| `mobile-bar-lazy-css.spec.ts` | The phone bar is never painted unstyled while another lazy stylesheet (the colour popover's, held from the desktop idle preload) is still loading: every animation frame in which the bar exists has its 44px cells, whether the held sheet then loads or fails (offline); with the sheet never finishing the bar still shows (the 1.5 s cap). Matches the CSS chunk by its `next dev` URL (`CSS_CHUNK_URLS`). Fails on WebKit without the fix; Chromium applies each sheet as it loads, so it passes there either way |
| `mobile-bar-followups.spec.ts` | Phone bar follow-ups, as a touch phone: the context slot cell in heading, code and table contexts at 412, 390, 375, 360 and 320px (cells fit, 44×44, named; Redo yields to the cell below 404px, the sheet carries the cell's tools below 360px, the language as a select); its menus move a section and pick a language, Esc returns to the cell and a remote table delete with the menu open never drops focus to the page; safe areas stood in through `--safe-area-*` (bar, sheet and tab strip clear a 47px notch and a 34px home indicator, the bar drops the inset over the keyboard, desktop unchanged); swipe down on the sheet header (CDP touch: short drags snap back, long ones close and return focus to Aa, reduced motion is instant; Done, Esc and the backdrop still close); List re-taps keep the list; Your formats in the sheet keep keyboard focus (Enter on a remove button moves to the next one, the previous after the last, then the "Your formats" heading, with axe; Enter on "Restore ‘X’" moves to the restored format; taps leave focus where it was; from the Save dialog's cap link the first remove button takes focus once, so a restore of that first format focuses the format). 360px light and dark screenshots into `PHONE_SCREENS_DIR` (default `.superpowers/screens-followups-phone/`) |
| `lazy-surfaces.spec.ts` | A colour popover, Insert step, bubble, palette or E engine chunk that 404s leaves the editor and tab strip mounted and typing working, with no uncaught page error; a popup names what did not load with Retry, which fetches the chunk again in place; the palette says "Couldn’t open actions…" on the status pill with Retry, which opens it; a brush click, the Repeat key or a palette row whose engine chunk 404s says "Couldn’t load formatting tools." on the pill, with Retry; the next colour, Insert or palette open fetches the chunk again (without the engine the palette opens; E's rows never say they are loading); a menu chunk that 404s leaves the menu closed and says "Couldn’t open the menu." on the pill, with Retry, which opens it, and the next open loads it; with the menu chunk held, Enter, ArrowDown, ArrowDown on Text style stay on the trigger and land on Heading 2 once it arrives, while Esc (focus stays on the trigger) or a click in the text cancels the open; a "/" menu chunk that 404s shows no menu and no hint, Enter stays a newline, and the next "/" loads it |
| `editor-leak.spec.ts` | 20 tab switches return to the baseline count of live `Editor` instances and heap (within 10%), against a baseline taken after 12 warm-up switches; each measurement repeats GC and reads until two readings agree (same editor count, heap within 1%); 100 bubble and colour popover open/close cycles return the `document` and `window` listener counts (per event type, CDP `DOMDebugger.getEventListeners`) to the baseline |
| `slash-menu.spec.ts` | The "/" block menu: opens under the caret, filters (`h2`, `quo`), Enter or a click applies the block as one undo step (Ctrl/⌘+Z restores "/h2"), Esc leaves "/query" as text; focus stays in the editor and the editor carries `aria-controls`, `aria-autocomplete`, `aria-haspopup` and `aria-activedescendant` only while open (never `aria-expanded`, not allowed on a textbox); ↑ wraps; "and/or", URLs, headings and the title never open it; in a list item and a quote it takes Enter first; "/" then Enter is a line break until a query or an arrow; each section heading shows once ("/b", "/c", with axe); a hidden match says why ("Quote: Already in a quote.") and a finished word with no match closes it; a pick refused since the menu opened (the line wrapped in a quote while "/quo" is listed) says why on the status pill and leaves "/quo" as typed; "No matching blocks" and Enter as a newline; a bare "/" has no active row until an arrow; the polite live region ("Block menu, N options.", then "Text, 1 of N", "Heading 1, 2 of N", "Table, 3 by 3, …"); Home, End, Page Up and Page Down move the active row (Home and End are caret keys once it closes); Suggested leads with the last insert kinds after use, until "Forget my choices"; the "Type to search" ghost shows at an empty line's end only, and hides as IME composition starts or when text follows the caret; the footer tip follows the active row and Close leaves "/" as text; a "New" badge shows before its date and not after first use; in an RTL paragraph the list's right edge is at the "/" and a row's Markdown hint sits at its inline end; Enter before the chunk lands is a newline; with the shared ICU formatter's chunk held, a typed "/" shows no menu until it lands, then announces a formatted plural (#404); read-only closes it; near the bottom it flips above the caret; a collaborator deleting the "/" closes it; axe light and dark open, filtered and empty (`scrollable-region-focusable` off for the list only: axe exempts a listbox controlled by a `combobox`, and this one is controlled by the editor's `textbox`); forced colours; touch: `pointer: coarse`, 44 px rows, above the bar and a stand-in keyboard, a tap applies. The `+` on an empty line (fine pointer only): it shows beside an empty paragraph in the grip column, never by the title, and on hover after a dwell; a click opens the "/" menu with its ghost, and Esc leaves the line empty with no undo step; a pick from it is one undo step; a `+` menu closed before it mounts leaves a later typed "/" alone; after a collaborator's edit above it Esc still removes its "/"; it sits in the right margin of an RTL line and hides as IME composition starts; after a typed query it is an ordinary "/" (a pick undoes to "/h2", Esc leaves "/quo"); on a coarse pointer it never shows. `SLASH_SCREENS_DIR=<dir>` saves the design-review screenshots (open, filtered, empty, near the bottom edge, "/ta", "/dia", the list's end, "/b" and the refused pick's pill, at 1440 and 375, light and dark). With `SLASH_BUDGET=1` against a production build it instead measures the menu's chunk group (gzip, budget 9.25 KB: raised from 6 KB by the owner on 2026-11-22, to 10 KB on 2026-12-02 for the i18n formatter and the keyboard-inset store, then lowered to 9.25 KB the same day once the formatter's engine became one shared chunk, #404), and checks that the engine ships once, in its own chunk of at most 2.5 KB outside the group |
| `comments-suggestion.spec.ts` | Suggested replacements (comments design §9.2, P4.12), on the same dev hook: Suggest a change pre-fills the selection, the card shows the change ("Replace “old” with “new”." for screen readers), Apply rewrites the text with the "Suggestion applied." pill whose Undo puts the text and the highlight back; ⌘Z after Apply reverts only the text and the thread stays in Resolved as "Applied by …"; Apply is disabled with the stale tooltip once the text changed; a range over two paragraphs can't take a suggestion; marked text gets "Replaces formatting in this range." Unit: `tests/unit/extensions/comments-suggestion.test.ts` (one undo step, re-anchor to the new text, the pill's Undo only while Apply is the top step, stale, formatting, read-only). `SUGGESTION_SCREENSHOTS=1` writes the design screenshots |
| `comments.spec.ts` | The comments UI (comments design §11, P4.10), mounted on the sandbox's editor as a Local document by the dev hook `window.__COMMENTS_TEST` (comments are dark on the web): Comment opens the draft card beside the range in the rail (draft tint, "Commenting as … · Change" on first use), ⌘Enter posts and returns focus to the editor at the range's end; Esc with text asks "Discard this comment?" (Keep Editing, Discard), without text cancels; reply, resolve with the Undo pill, delete with its confirm and Undo; a click on a highlight activates its thread; a collaborator in a second context sees the thread and replies; below 280 px of margin the draft opens in the panel and one marker per line opens its thread (Esc closes the panel back to the editor); phones show highlights only and a tap opens the bottom sheet; the toolbar count opens the panel, whose Open and Resolved tabs and Document order / Newest sort list the threads ("Resolved by …", Reopen, the empty copy); Hide Comments hides the rail and highlights for this tab across a reload but not in another window; reading mode keeps the text read-only while the palette's Comment posts; card keys (J/K and arrows, R, E, Enter, Delete) and the palette's Comments, Next and Previous comment and Hide Comments; the copy rows: the count from 1,800 and the 2,000 limit, the client rate limit, "(edited)" and "Reply deleted", Detached and Re-attach to selection, a view link's read-only panel (`window.__COMMENTS_TEST = "view"`, which writes nothing to the comments map: `__comments.localCommentWrites()`) and the 300-thread cap; M26 on touch: the 💬 cell in place of 🖌 posts, replies and resolves in the bottom sheet, Paint format sits in the Aa sheet's Selection section, and a touch tablet's count button becomes Comment with a selection; P4.11's New dot (`window.__COMMENTS_SEEN`): a collaborator's thread is New, never your own, until its card has been on screen for a second, and a later reply makes it New again. `COMMENTS_SCREENSHOTS=1` writes the design screenshots |
| `library-comments.spec.ts` | Comments in My documents (comments design §6.3, D39): needs `next dev` with `NEXT_PUBLIC_LIBRARY=1` and `NEXT_PUBLIC_COMMENTS=on` (CI's e2e env sets both; skipped without `NEXT_PUBLIC_COMMENTS=on`, and it fails rather than skips with the library off). A new library document takes a comment from the selection bubble, a reply and Resolve; after a reload the thread is in the Resolved tab with both messages still the writer's own (same author id), and Reopen brings its highlight back. The sandbox and the Playground offer no Comment and mount nothing. `LIBRARY_COMMENTS_SHOTS=<dir>` saves light and dark |
| `share-comments.spec.ts` | P4.11, the web `/s/` view with comments: spawns its own Hocus with `HOCUS_SHARES=on` and `HOCUS_COMMENTS=on` and needs `next dev` with `NEXT_PUBLIC_SHARES=1` and `NEXT_PUBLIC_COMMENTS=on` (`SHARE_COMMENTS_E2E=1`; skipped otherwise). An edit link comments from the selection bubble; a view link sees the highlight and the thread, read only, with the view-link copy, and writes nothing to the comments map. `SHARE_COMMENTS_SHOTS=<dir>` saves light and dark, 1680 and 390 px |
| `comments-perf.spec.ts` (`perf`) | The comments typing gate (comments design §8): typing p95 in a 500-heading document with 300 threads, the whole comments UI mounted, stays within 5% of the same document with none (median of paired rounds, `PERF_COMMENTS_ROUNDS`, default 5). Skipped unless `PERF_COMMENTS=1` until the gate is on in CI; `PERF_COMMENTS_HEADINGS` and `PERF_COMMENTS_THREADS` resize it |
| `selection-bubble.spec.ts` | The selection bubble, desktop only (spec `2026-11-17-bubble-and-quick-insert-design.md` §7, §10, §12.1): a mouse selection shows Style ▾, B, I, U, S, inline code, clear, colour, link and the Paint format brush, ending with the brush (no Repeat or Formats); Comment ends it after a separator only where comments are on; hidden for an empty selection, a rule, code, a link, read-only, a whitespace-only selection, a coarse pointer and on dragstart; typing hides it, Shift+ArrowRight keeps it, Esc fades it out (the exit fade plays before the root leaves); a keyboard selection shows 300–450 ms after Shift is released, never while held; Alt+F10 focuses it (or shows a pending bubble at once, focus on Style ▾) and Esc returns to the editor with the same selection; focus moving to another control or leaving the bubble hides it, Tab past the last item (or out of the colour dialog) returns to the editor with the selection, a click between items keeps the editor focused, PageDown never drops focus on body, and Alt+F10 goes to the row when the selection is scrolled out; a keyboard colour pick keeps the bubble attached, and read-only while its popover is open closes it; the bubble-in-row matrix, flipping below under the toolbar, and the colour popover opening away from the selection; anchoring to a wrapped second line, a paragraph's end and select all's first visible line; Style ▾ follows the selection, Turn into keeps unselected list items, select all converts all but the title, and RTL submenus; link handoff (click link and paste at once keeps the text, a pasted URL links a selection, a media URL does not) and inline code over linked or coloured text says what it removed, with Undo; inside inline code the marks, colour, link and brush say why; a selection made before its chunk lands still shows; mounting the chunk registers no plugin; a tab switch with it open leaves no root and no listeners; a collaborator deleting the selection hides it; axe, forced colours, 2px inner rings and the 120 ms motion (none with reduced motion) |
| `bubble-comment.spec.ts` | Bubble P5 (bubble design §7.2, §7.6): with comments on (the dev hook), the bubble's Comment is last after a separator, with its icon; in reading mode a double-clicked word shows a comment-only bubble (💬 alone, named "Comment") whose 💬 opens the draft card and posts a comment while the text stays read-only; in the sandbox (no comments) reading mode shows no bubble and an editable document no 💬. `PAGE_UI_SHOTS_DIR=<dir>` saves the screenshots |
| `download-page.spec.ts` | `/download` (OB4, brand §4.2): a 404 while `NEXT_PUBLIC_PRODUCT_PAGES` is off; with it on and `DESKTOP_RELEASE_PATH=tests/fixtures/desktop-release.sample.json`: the neutral hero and every build without JavaScript, macOS detection (Apple Silicon by default, Intel offered; Chromium's `x86` picks Intel), Windows, phones sent to My documents, Copy writes the SHA-256 and says "Copied", axe light and dark at 1280 and 390 px; `DOWNLOAD_SCREENSHOTS=<dir>` saves the shots |
| `shortcut-sheet.spec.ts` | Keyboard shortcut sheet (OB2, onboarding §2.2): ⌘/ / Ctrl+/ opens the lazy sheet on its filter, with registry groups, the web's tab keys and no desktop window keys; the filter narrows, announces the count and says when nothing matches; Esc closes; the palette's "Keyboard shortcuts" opens it; axe light and dark, at 1280 and 390 px; `SHEET_SCREENSHOTS=<dir>` saves the design shots |
| `palette.spec.ts` | Alt+/ action palette (v1.1): loads lazily, opens on Alt+/ and Alt+Shift+Z, Esc restores focus and selection, other text fields keep Alt+/; listbox semantics (every option has `role="option"` and `aria-selected`, `aria-activedescendant` follows the highlight, the search field keeps focus while arrowing); shortcut glyphs `aria-hidden` with `aria-keyshortcuts` on the option; typing highlights the best match and a status region announces the result count; forced colours keep a border; axe in both themes; Repeat formatting sets marks, is one undo step and runs from Mod+Alt+V (F4 off macOS) and the palette; Paint format then Repeat; unavailable entries keep their reason; Save selection as format and Apply format (kept across reloads); diagram templates; design pass §7–§8: the Save view's preview, disabled Save, "Replaces" note and 20-format cap, and the rows' icon and chip slot, bare colour names, reason line (48 px, label at full contrast, no shortcut) and Suggested shown once; a save announced once, as a confirmation; the cap's "Remove a format" link opening the style dropdown at Remove a format; Your formats rows with the format as a chip; with the shared ICU formatter's chunk held, Alt+/ opens nothing until it lands, then the status reads a formatted plural (#404); with the palette's chunk held, what is typed after Alt+/ (Backspace included, Enter dropped) becomes its search, with the best match highlighted and nothing in the document; ArrowLeft, Esc, Mod+Z, an undo or a bold toggle at the caret run as commands each drop the open, so what follows goes into the document, the palette never mounts and the next Alt+/ opens it with an empty search; an untouched open lands with an empty search focused; keys pressed while the chunk lands on a 6× throttled CPU all reach the search; an AltGr character is part of the query; with "za" typed first, ArrowLeft, Shift+Enter, Shift+Backspace, a dead key, IME input (keyCode 229) and an edit without a key each put "za" back in the document before their own effect, while Esc drops it; moving focus into another text field drops the open and puts "za" back; a failed load puts it back too, after a selected range that stays selected; a cancel by ← with a range selected inserts after it, never over it; an undo (from a command or Mod+Z) of an earlier step puts "za" back at the restored caret after the undo; ↑, ↓, Page Up and Page Down keep the open; a tab switch puts "za" back in the document left; a wait says "Opening actions…" and the pill goes when the open lands or Esc drops it; and a collaborator's edit while it loads keeps the open (#476). With `PALETTE_BUDGET=1` against a production build it instead measures the scripts the first Alt+/ loads (gzip, budget 22.25 KB, contract A7; the shared ICU engine counted apart, at most one chunk of 2.5 KB; nightly runs it on the `pwa` job's production build) |
| `palette-prefs.spec.ts` | The palette's page and view preferences (preferences design §4.5, `prefs-actions.ts`): Page width, Larger text (with its pill), Page style, Font, Spacing, Letter spacing, Check spelling, Increase contrast and Appearance each apply at once from Alt+/, leave the document unchanged and survive a reload; the width in effect is marked current; Reading mode, then Page settings opens the Page sheet; Page settings opens the popover beside ⋯. `PAGE_UI_SHOTS_DIR=<dir>` saves the design-review screenshots |
| `action-preview.spec.ts` | Colour hover preview: resting on a swatch shows it on the selection (computed colour) and leaving restores it with the document unchanged; a keyboard open previews nothing, arrows preview, Esc clears and returns focus; applying replaces the preview with the real mark in one undo step; red over blue and "No highlight" over yellow show the previewed result; Red text and Yellow highlight over a line of text and inline code preview only the text runs (no preview inside or around `code`, and no selection tint left inside a highlight's preview) and applying marks exactly those runs; the bubble stays open while previewing from its popover; 0 toolbar commits across previews; read-only previews nothing; the previewed swatch wears the focus ring and focus on another swatch drops to a dashed 1px ring until an arrow takes it back (light, dark); as a touch device (`pointer: coarse` first) a pointer or tap previews nothing, marks no swatch and still applies, while a hardware keyboard's arrows still preview (a pointer neither shows nor clears it) and Esc clears; at 375px with a mouse, a swatch the opening sheet slides under the still pointer (an enter with no move) previews and marks nothing, and the phone sheet's scrim clears while a swatch previews and returns after, and on a 375px touch phone it never changes; "Default text" and "No highlight" over a coloured, highlighted link, inline code and a table header cell match the applied result pixel for pixel (at most 40 pixels differ by more than 2 levels, at anti-aliased edges; a fixed page colour differed in 188 or more), light and dark. `PREVIEW_SCREENS_DIR=<dir>` saves the design-review screenshots of those two previews in context (with close-ups of the preview and the applied result, at 1440 and 375, light and dark); at 1440px the row's text and highlight popovers, opened over a selection on the first body line (a few words or the whole line), do not intersect the previewed text and still sit below and across their chevron, with focus on a swatch |
| `paint-format.spec.ts` | Design pass (§1–5) on desktop: the bubble's Paint format brush by mouse (drag applies as one undo step, copy cursor while armed), by keyboard (Alt+F10, Esc back to the text, Shift+arrows, Mod+Alt+V; or the brush again), ⋯ → Paint format, Esc and a second click cancel; Repeat with nothing remembered and after use (the status pill 8px under the row, centred on the page); Your formats in the text style dropdown (previews, apply, Save selection as format… with its visible reason when disabled, its label dimmed and the reason not in its name, Remove a format with Undo); at 1440px with the bubble over the first body line, the pill moves clear of it and the brush again cancels, and a pill already shown moves clear when the bubble appears over it and back once it goes; Esc on the toolbar keeps the pill while armed, Esc in the text cancels and closes it; after a removal and the pill, Alt+/ offers "Restore ‘X’" first under Suggested here, Enter puts it back in place, and it is gone from the next open; with the engine chunk held, the brush is pressed at once (pill, copy cursor), a drag made meanwhile is painted once the engine lands (the picked-up range follows a paragraph inserted before it), a second click or Esc cancels and nothing is painted, a plain click then Shift+arrows only arms (nothing painted on landing), and a keyboard selection then Mod+Alt+V paints (the touch case, second tap after a new selection, is in `mobile-bar.spec.ts`). `PAINT_EARLY_SCREENS_DIR=<dir>` saves the design-review screenshots of that early press (clicked, target selected, landed; 1440 bubble and 375 phone cells, light and dark) |
| `palette-leaks.spec.ts` | One capture `keydown` listener (`onPaletteKey`) on `window` across 20 tab switches; 100 palette cycles leave window/document listeners, live editors and heap (within 5%) where they were (CDP) |
| `theme-system.spec.ts` | System theme (F3): a new visitor with the OS dark is dark from the first animation frame (loaded at a 20× CPU throttle, which paints before the body's first script) with the dark theme-color meta; the boot script sits in `<head>`, `"system"` stored and no hydration warning; OS light stays light with `"system"` stored; a browser with any other `tinydocy-*` key keeps Light (written once); while System, OS changes flip `html.dark`, the meta and the row button's name live; after the row button picks Dark the OS is ignored until ⋯ › Appearance › System, after which the tab follows the OS both ways again; the palette's Switch theme flips it; at 375 px (touch) the Aa sheet's theme button cycles System → Light → Dark → System, with the next step as its visible label and the current theme in its name, and System follows the OS again. Never uses `window.__tiptap_editor`, so it also runs once against a production build (`E2E_BASE_URL`) |
| `continue-chip.spec.ts` | "Continue where you left off" (spec M15): after reopening, the chip offers the section left, is never focused and sits before the text in Tab order; Go puts the caret at the end of the heading and lands it within 24 px under the toolbar (and the outline scrolls the heading's row into view without moving the page), inside a folded section too and after a collaborator inserted sections and moved it; no layout shift on Dismiss; Esc and keyboard Dismiss focus the text without moving its selection, a click in the text dismisses; no chip near the top, in Playground or before the server sync (collab socket closed); a chunk that 404s leaves the editor working; axe in both themes (one test each: a full open, leave and reopen is about 15 s in Gecko on CI) and a forced-colours border; at 375 px touch: inside the viewport above the presence chip, 44 px targets, "Continue · *Section*", a touch scroll keeps it and a tap on ✕ does not focus the text; listeners back to baseline after 20 tab switches. The kill-switch case needs a `next dev` started with `NEXT_PUBLIC_REMEMBER_CHOICES=0` and `E2E_REMEMBER_OFF=1` (a second `next dev` cannot share the worktree's dev directory, so swap the server) |
| `web-settings.spec.ts` | The web Settings dialog (W13, preferences design §4.2; dark, so each test sets `window.__TINYDOCY_WEB_SETTINGS`, which `next dev` honours as `NEXT_PUBLIC_WEB_SETTINGS=1`): ⋯ › Settings… opens General with focus on its tab, the four panes in a vertical tablist (↓ ↑ wrap, End), Page says "For all documents in this browser.", axe, Esc returns focus to ⋯; it reopens on the last pane; Appearance, Increase contrast and Reduce motion apply at once and Reset to defaults has Undo; Your name saves on Enter and the status card shows it; a browser that kept `classic` (`classic-kept`) stays `classic` after looking through every pane; Delete offline copies… asks first, keeps the open document's copy and deletes another; after a delete in one tab, a second open tab writes its document's copy again (the `BroadcastChannel` re-save); the Page popover's Page settings… opens Settings on Page; the palette's "Settings: Privacy" opens that pane. Phone (390 px, touch): the Page sheet's Page settings… opens the sheet on Page, Back lists the panes with focus on Page, axe, Done closes. `SETTINGS_SHOTS_DIR=<dir>` saves the design-review screenshots |
| `page-popover.spec.ts` | The page controls (P2.9c-2): ⋯ › View starts with Page width ▸ (Narrow, Standard, Wide, Full; Standard checked for a new visitor, none in `classic`), a pick applies at once (card width), keeps focus on ⋯ and survives a reload; the first pick in `classic` shows "Pages now use the new look." with Undo, which restores the 648 px card; ⋯ › Page… opens the Page popover under ⋯ with focus on the chosen style, and Esc returns focus to ⋯; text size, width (arrow keys move and choose) and spacing apply at once, the style reads "Default · Custom" and Reset to Default drops every knob (Spacing sits under Adjust font and spacing); a style sets every knob (Comfortable reading: serif, 18 px, Narrow, Relaxed) and the Source Serif face is requested only once chosen; High legibility gives WCAG 1.4.12's 0.12 / 0.16 em letter and word spacing; a Serif, Mono or Legible page reloaded with the face delayed 1 s (cache off) shifts under 0.005 (CLS), thanks to the metric-matched fallback faces; Font is a select under Adjust, and there is no Page settings… on the web while the W13 Settings dialog is dark; the stepper names its limit ("Smallest text size", `aria-disabled`, focus kept); `classic` shows the previous-look line, 15 px and nothing chosen; Show the outline toggles the docked outline; reading mode closes the popover, hides the row, makes the text read-only and focuses Exit reading mode, which brings everything back and returns focus to ⋯; axe in both themes. Phone (390 px, touch): Aa › Page opens the Page sheet without Width, 44 px stepper buttons, axe, Done returns focus to Aa; reading mode's exit button replaces the hidden bar. `PAGE_UI_SHOTS_DIR=<dir>` saves the design-review screenshots |
| `page-script-fonts.spec.ts` | The Arabic-script and Hebrew fallback faces (preferences design §5.13): Latin text fetches no script face; Default fetches Vazirmatn and Noto Sans Hebrew for Persian and Hebrew (the faces lead the stack, so they win over Arial's own Arabic on macOS); Serif fetches Noto Naskh Arabic and Noto Serif Hebrew; Sans wins over Inter's local-Arial fallback; `classic` keeps `Arial, sans-serif` and fetches nothing; a mixed Latin, Persian and Hebrew line keeps the Latin line height within 1 px. `PAGE_UI_SHOTS_DIR=<dir>` saves the design-review screenshots |
| `document-surfaces.spec.ts` | P2.12's surfaces (details spec §5): ⋯ › Block lists Move block up, Move block down and Duplicate block with their reasons ("Already the first block.", "The title can't be duplicated."); a move or duplicate changes the blocks, says so on the pill, keeps the caret in the block with focus in the text, and is one undo step; ⋯ › Document › Word count opens a popover under ⋯ (8 words, 44 characters, 40 without spaces; "3 of 8" for a selection), Esc returns focus to the text, axe in both themes; Print… shows the browser's ⌘P / Ctrl+P and calls `print()` once the menu has gone; the palette runs Move block down, Word count and Print; phone (390 px, touch): Aa › Block's 44 px buttons move the block with the sheet open, Aa › Document › Word count closes it and opens the Word count sheet, Done returns focus to Aa, axe in both themes; the first formatted Markdown paste shows "Pasted as formatted text. ⌘⇧V pastes plain text." once, remembered in `tinydocy-ui`. `P212_SHOTS_DIR=<dir>` saves the design-review screenshots |
| `print-images.spec.ts` | Print waits for images (P2.9b+): a document whose last block, 80 paragraphs down (off screen, in a `content-visibility` block), is an `https:` image served after 1.5 s; `window.print` is a recorder that counts, when it runs, the images with their pixels (`complete` and `naturalWidth`). ⌘P / Ctrl+P and ⋯ › Print… each print once, with the image loaded. The wait (eager loads, pending views, `decode()`, the deadline, a broken image), one print at a time (a second call, a double ⌘P and a held key open one dialog) and the key's scope (document pages only, never the desktop build) are unit tested in `tests/unit/lib/print-images.test.ts` |
| `library-download-images.spec.ts` | Web Download with images (P2.10+), with `NEXT_PUBLIC_LIBRARY=1`, also in the hand-run `webkit` project (the file is saved after an async read, outside the click): a `/library` document with a pasted image downloads as `Trip.tinydoc` with one `TINYDOC2` asset whose bytes hash to the image's ref, and as `Trip.zip` holding `Trip.md` and `Trip-images/1-<hex8>.png` (the same bytes), the `.md` linking it with no `asset:` ref and no data URL. Each image read once, the 64 MiB cap (stopping at the image that passes it, the next never read), a missing image, a ref quoted in code, the plain `.md` when no image is found and the import into an empty desktop library with identical bytes are unit tested in `tests/unit/lib/document-download.test.ts` |
| `document-download.spec.ts` | Web Download (P2.10): ⋯ › Document › Download ▸ lists "TinyDocy document (.tinydoc)" and "Markdown (.md)" (axe in both themes); the `.tinydoc` is named by the filename rule ("Q4: plan/notes" → `Q4 plan notes.tinydoc`), starts with `TINYDOC2`, carries `v: 2`, `minReader: 2`, `enc: null`, decodes (`lib/tinydoc/format.ts`) to the editor's exact document and passes the desktop's single-file import (`convertImportFile`); the pill says "Downloaded “…”." and focus goes back to the text; the `.md` is the headless export with front matter, byte for byte; the palette downloads both in a read-only document; phone (390 px, touch): the Aa sheet's Document section downloads a `.tinydoc` with 44 px buttons and closes first. `P210_SHOTS_DIR=<dir>` saves the design-review screenshots |
| `toc-sidebar.spec.ts` | TOC lists all headings; clicking scrolls to heading; after a pick the active row (one the outline had scrolled past) is scrolled into the outline's box, below the toolbar, while the page stays where the jump left it; a drop leaves the outline where it was; the docked outline's box never sits under the sticky toolbar |
| `float-wrap.spec.ts` | Text wraps around a floated image (Wrap left / right) with the off-screen block rules on: in the document, after the float is removed and set again, and when a collaborator floats it; the editor root carries `has-floats` only while a block floats (LD1, #312). Fails if the blocks-after-a-float rule stops applying |
| `caret-scroll-settle.spec.ts` | #481: in the Default look (`tinydocy-look` = `new`), with scroll anchoring off in Chromium (`overflow-anchor: none`) and on in Firefox, which loses the caret with it on (the nightly `firefox` project runs this), a paste of 40 eight-line paragraphs leaves the caret at the end of the paste and in view a few frames later. It is checked under the sticky row at 1280×720, and above the phone bar at 667×375 with a 150 px keyboard. Before the fix the caret ended about a screen below. Unit twin in `tests/unit/extensions/caret-block-visible.test.ts`: no frame for typing in the caret's block, for a move without a scroll, for a collaborator's change (y-tiptap scrolls after each one) or for a reconfigure; a second scroll only when layout moved the caret; a stop after two still frames or 12 frames, on a wheel, touch or pointer press (before blocks above the caret render), and when the editor goes |
| `toc-drag.spec.ts` | TOC drag handle visibility; title H1 not draggable; drag reorder moves editor sections; folded section drag handle |
| `touch-organise.spec.ts` | Touch organise (phones and tablets M22), **skipped unless `next dev` runs with `NEXT_PUBLIC_TOUCH_ORGANISE=1`** (it checks `data-touch-organise` on `<html>`; CI runs with the flag off, so run it by hand until the flag ships). As a 390 px touch phone: the Aa sheet's "Toggle outline" opens the outline as a left sheet (≤ 85% and 360 px) with a 44 px close button, 48 px rows, a 44 px ⋯ per section (none on the title) and no drag handle; ⋯ › Move up moves the section as one undo step, announces "Moved “Timeline” above “Budget”." and puts focus back on the row's ⋯ once the outline rebuilds; Move up on the first section is disabled with its reason; a swipe on an overflowing tab strip scrolls it and drags no tab; tapping a heading never shows the editor's section handle. At 1180 px touch: the outline handle is visible, a quick finger move reorders nothing and a 300 ms press then the move does, one gesture mounts exactly one drag ghost, and a mouse still drags after 5 px with no press (raw CDP touch events); a read-only document's ⋯ offers no moves. `TOUCH_ORGANISE_SCREENS_DIR=<dir>` saves the design-review screenshots (390 px outline and ⋯ menu, 1180 px rows, light and dark) |
| `tablet-input.spec.ts` | Tablet input (phones and tablets M27), **skipped unless `next dev` runs with `NEXT_PUBLIC_TABLET_INPUT=1`** (after a mouse move it checks `data-pointer` on `<html>`). At 1024×768 with touch: a mouse (trackpad) hover on Bold shows its tooltip, and after a finger tap no tooltip shows; menu shortcut glyphs stay hidden until ⌘/Ctrl+B is pressed (typing a letter is not enough), then show in ⋯. `TABLET_INPUT_SCREENS_DIR=<dir>` saves the design-review screenshots (tooltip and glyphs, light and dark) |
| `text-scale-measure.spec.ts` | A measurement, not a gate (M27), run only with `TEXT_SCALE_MEASURE=1`: prints whether the touch ladder and the phone bar fit at 100%, 130% and 200% root font size (Android's `text-scale` stand-in) at the touch widths and 390 px, and the phone bar at 200% browser zoom on a 375 px phone (188 px). Results are in the phones and tablets design §8 |
| `toolbar-ladder.spec.ts` | The responsive ladder: the fixed row fits its width at every tier and slot context, for mouse and touch, simplified or not, with the widest Insert face; the tablet stand-in words; Redo in ⋯ below 848 px on touch; phones get the docked bar. M27 adds the real iPad sizes (820×1180, 834×1194, 1024×1366, 1032×1376, their landscapes, 1024×768 and 1133×744; simplified off and on) and iPad mini portrait (744×1133) on the docked bar with 44 px cells and no overflow |

### Languages (i18n, `i18n-english.spec.ts`, `i18n-pseudo.spec.ts`)

Unit: `tests/unit/i18n/` covers `t-core`, the formatter (the engine, and
`format.ts`'s `t()` once `loadFormatter()` has loaded it once), the catalog
checks (the extractor refuses `message-format.ts` imports outside
`lib/i18n`, #404), `lazyWithMessages` (`lazy-messages.test.ts`: English is the
importer alone; catalogs load beside the chunk with no waterfall, once per
language, and a failed one leaves English and retries) and
`bun run i18n:draft` (`draft.test.ts`: the work list, and `--apply`'s
rules and writes, on fixture catalogs).

Languages design §8.2, for the L2 string sweep. Both open the same surfaces
through `tests/e2e/helpers/ui-strings.ts`: the page, the tab strip, the
outline, every row menu, popover and submenu at 1440 px (`wide:`) and at
820 px (`narrow:`, where the collapse ladder's menus show), the palette, the
"/" menu, the selection bubble and the find bar, reading text nodes and
accessible names outside `.tiptap`. Row menus are named by their toolbar
group and place in it (`wide:style-0`, `narrow:more-0>2` for a submenu), so a
button added elsewhere renames nothing.

| Test | Validates |
|------|-----------|
| `i18n-english.spec.ts` | English is byte-identical through the sweep: every surface matches `fixtures/i18n-english-strings.json`, taken on `main` before any string moved into `t()`, as macOS (pinned user agent and `userAgentData`, so shortcut hints match on every host). A sweep check, not a gate: in CI it runs only on `feat/l2-*` branches (and with `I18N_ENGLISH_SNAPSHOT=1`), always locally. A deliberate copy change updates it in the same PR (`UPDATE_I18N_SNAPSHOT=1`, then `bun biome format --write tests/e2e/fixtures`); the failure message names the command. |
| `i18n-pseudo.spec.ts` | `?lang=ar-XB` sets `<html lang="ar-XB" dir="rtl">` and `?lang=en-XA` `lang="en-XA"` before the shell renders, and `?lang=en` goes back; on every swept surface (`SWEPT`) each string is pseudo-localized (inside ⟦ ⟧) apart from that surface's listed exceptions. Needs `NEXT_PUBLIC_PSEUDO_LOCALES=1`, which `make dev` sets. |
| `rtl-interface-text.spec.ts` | English interface text in a right-to-left interface (#468): with `<html dir="rtl">` and English strings, as an RTL interface shows a string it has no translation for, the "…" of ⋯ › Page… and All actions… sits right of its word, and no label, reason line or hint in ⋯, the palette, Recently closed or My documents' first run has its trailing punctuation left of its last Latin letter (measured with a `Range` per text node); each ⋯ label still starts at the row's right; an Arabic label put in the same isolate keeps its "…" on its left; the palette's "Search actions…" hint is `unicode-bidi: plaintext`, right-aligned (not on Gecko, which ignores it there); the editor's placeholder renders inside FSI…PDI. Unit: `tests/unit/components/isolate-text.test.tsx`. |

### Performance Tests

Measure keystroke-to-paint latency using the Event Timing API via `PerformanceObserver`. Reports p50/p95/mean/max. Config is via env vars; the Makefile serves as the CLI interface (e.g. `make test-perf PERF_HEADINGS=200`).

```bash
make test-perf                                    # default: 10, 50 headings, flat shape
make test-perf PERF_HEADINGS=200                  # single size
make test-perf PERF_HEADINGS=10,50,200           # multiple sizes
make test-perf PERF_SHAPE=mixed                   # random heading hierarchy (H2–H6)
make test-perf PERF_SHAPE=deep PERF_HEADINGS=50   # deep shape + 50 headings
make test-perf PERF_HEADINGS=500                  # 500 headings: needs make dev's 8 MiB cap
```

**Document size cap.** A 500-heading flat document is about 1.2 MB as JSON,
over Hocuspocus's 1 MiB default `MAX_DOC_SIZE_BYTES`. The `Makefile` is the
one source of the test cap: `make dev-hocus` (and so `make dev`, Playwright's
`webServer`, CI's e2e job and every nightly job) starts Hocus with
production's `MAX_DOC_SIZE_BYTES=8388608` (`ecosystem.config.cjs`); an
environment value overrides it. A Hocus started some other way (`bun run
hocus` by hand) keeps the 1 MiB default and refuses such a document.
`tests/unit/ci/doc-size-cap.test.ts` keeps the production value, the
Makefile, the nightly colour soak and the fixtures' `PRODUCTION_DOC_CAP_BYTES`
equal, and checks that the frame and outbound buffer caps fit a whole
document at the cap; `tests/unit/scripts/hocus-large-frame.test.ts` sends a
3 MiB transaction through a spawned Hocus at that cap and reads it back from
a fresh client (with the old 2 MiB frame cap it never arrives). Every
spec that seeds a large document (`performance.spec.ts`,
`toolbar-perf.spec.ts`, `performance-collab.spec.ts`, `soak.spec.ts`,
`soak-collab.spec.ts`) calls `EditorPage.expectSavedToServer()` after
`setContent`: it waits until the server has acknowledged every edit and
fails with the size notice's text if the server refused them instead, so a
refusal never passes as a run with no samples. `performance.spec.ts` checks
it again after typing, before requiring all 220 keystroke samples.

| Variable | Default | Description |
|----------|---------|-------------|
| `PERF_HEADINGS` | `10,50` | Comma-separated heading counts to test |
| `PERF_SHAPE` | `flat` | Document hierarchy: `flat` (all H2), `deep` (cycling H2–H6), `mixed` (random H2–H6) |
| `PERF_ROUNDS` | `7` | A/B rounds per heading count (toolbar off vs on, alternating order). The verdict is the median of the per-round on/off p95 ratios: pairing within a round cancels the runner's drift across rounds |
| `PERF_EXTRA_ROUNDS` | `PERF_ROUNDS` | Rounds added when the first `PERF_ROUNDS` exceed the budget; the verdict then uses all rounds, so a noisy draw gets a second look and a real regression still fails. `0` disables. The report records `roundsRun` per heading count |
| `PERF_CPU_THROTTLE` | `4` | CDP `Emulation.setCPUThrottlingRate` applied before typing |
| `PERF_MAX_REGRESSION` | `0.10` | Allowed toolbar-on p95 overhead versus toolbar off in the same run. This bounds **total** on-arm typing latency: the toolbar's own cost is about 2% (median paired ratio 1.02 over 63 CI runs), so the check catches the whole on-arm path getting 15–20% slower (replayed on those runs: 1.15× fails about 98%, 1.20× about 100%), not a 15–20% rise in the toolbar's own small cost. Clean runs still trip the first 7 rounds about 5% of the time |
| `FIND_PERF_KEYS` / `FIND_PERF_ROUNDS` | `30` / `3` | Keys per round and measured rounds per arm in `find-perf.spec.ts` |
| `FIND_PERF_MAX_MEDIAN_MS` / `FIND_PERF_MAX_P95_MS` | `4` / `20` | What Find may add to the median and p95 keystroke-to-paint in `find-perf.spec.ts` |
| `TOOLBAR_PERF_CPU_THROTTLE` | `1` | CDP CPU throttle for both arms of the arrow p95 in `toolbar-perf.spec.ts` (local reproduction of a slow runner; informational, the ceilings are absolute) |

`performance.spec.ts` asserts the typing budget: p95 with the toolbar mounted must stay within `PERF_MAX_REGRESSION` of the same run with the toolbar off (`window.__TOOLBAR_OFF`, dev only). Each keystroke's synchronous handling is timed from its keydown `timeStamp` to a microtask queued by a bubble-phase `input` listener on `window`, after ProseMirror, Yjs and the toolbar's transaction listener have run; deferred renders are gated by the toolbar commit budget instead. Event Timing has a 16 ms floor, `requestAnimationFrame` quantizes to ~16.7 ms, and a task such as a `MessageChannel` message is starved under CPU throttle until typing stops, so none of them can time a keystroke. Every trial of a heading count types into the same generated document (the generator is random, and trials in different documents differed more than the two arms did). Each arm waits for its own end state (toolbar mounted, or gone), then after the click that focuses the editor waits until the main thread is idle (two `requestIdleCallback` periods of at least 40 ms in a row), so both arms start from a quiet page. There is no forced GC before typing: it put the next major GC near the same keystroke in every trial, a cluster of slow keys right at the p95 rank. One discarded warm-up trial per arm runs before the measured rounds. It types 220 keystrokes and drops the first 20 (warm-up) before taking p95 over 200, so first-use JIT and layout cost do not land in one arm; the guard still requires exactly 220 recorded keystrokes. Nightly or manual runs can pass `PERF_HEADINGS=50,500` (against Hocus at the Makefile's 2 MiB cap, see Document size cap above).

The spec, `toolbar-perf.spec.ts` and `find-perf.spec.ts`, run in their own Playwright project, `perf` (one worker, `dependencies: ["chromium"]`), and the `chromium` project ignores them. Selecting both (`--project=chromium --project=perf`, as `make test-e2e` does) times typing only after the parallel suite has finished, so other workers never compete for the CPU; CI runs `perf` on a runner of its own instead. Run it alone with `bun playwright test --project=perf --no-deps` (`make test-perf`).

**Web library:** the `perf` project doesn't exercise the web library's IndexedDB store; no route mounts it.

### Multi-User Performance Tests (`performance-collab.spec.ts`)

Measures keystroke-to-paint latency when **multiple users type concurrently** in the same document. Each user types in a different paragraph to avoid conflicts. Reports per-user p50/p95 and aggregate stats.

```bash
make test-perf-collab                              # default: 2 users, 50 headings
make test-perf-collab PERF_COLLAB_USERS=3          # 3 concurrent users
make test-perf-collab PERF_COLLAB_HEADINGS=100      # larger document
make test-perf-collab PERF_COLLAB_SHAPE=mixed       # random heading hierarchy
```

| Variable | Default | Description |
|----------|---------|-------------|
| `PERF_COLLAB_USERS` | `2` | Number of concurrent users typing |
| `PERF_COLLAB_HEADINGS` | `50` | Document heading count |
| `PERF_COLLAB_SHAPE` | `flat` | Document hierarchy: `flat`, `deep`, `mixed` |

### Collaboration Tests

Two tests with distinct strategies:

1. **"user B sees content created by user A"** — User A types first, waits 4s for Hocuspocus persistence, then User B joins. Uses precondition `expect(.tiptap).not.toHaveText("")` before main assertion. May be flaky; `retries: 2`.
2. **"real-time sync between two connected users"** — Both users connected simultaneously. User A types; 2s wait before asserting on User B. Inherently timing-sensitive; `retries: 2`.

Each user gets a unique identity via `window.__HOCUS_TOKEN` injected through `page.addInitScript()`.

**Concurrent first typing (`concurrent-first-typing.spec.ts`, #436).** A raw client on the dev Hocus (`E2E_HOCUS_URL`) writes a title and an empty paragraph; two windows open it, wait for the server sync, put the caret in the paragraph and type `alpha` and `bravo` at the same time. Both editors, both windows' Yjs copies and the server must settle on `alphabravo` or `bravoalpha`. Before the y-tiptap patch's #436 fix it lost or mangled text in 11 of 30 runs; run it with `--repeat-each=30` after touching the sync or that patch. A second test then has both windows press Shift+Enter after their word at once and type on (#445): every letter and both breaks must land once everywhere; before `alignInlineChildren` it doubled a word in 20 of 20 runs. Its headless twin `tests/unit/lib/y-concurrent-first-typing.test.ts` gives each window its own server and crosses their updates on demand (every keystroke, 300 seeded random schedules, a bold word, a replace and a clear across both words with a crossing keystroke, surrogate pairs; each fails on the patch before #441); its words share no letter, because y-tiptap writes a keystroke by diffing the text and a letter typed next to the same letter can land on either side of it. Client ids are random, so a failing seed may not replay; loop the test. Its second block covers a hard break added in or next to one window's text (#445, `alignInlineChildren`): a break between the two texts or inside the other window's with a crossing keystroke, both windows adding a break at once, deleting a break with a crossing keystroke, two splits of one text at offsets 2 and 8, and 300 seeded schedules of keystrokes, breaks and crossings that check every letter and break lands exactly once; each fails on the patch before it. Those tests fix the client ids (`twoSites({ first })`) to run both word orders, and the schedules keep each window's caret as a Yjs relative position, independent of the editor's own restore (upstream left it one place early after a remote break before it, #470, below). A last case (#444) forces what the live race hit about 1 run in 10: each window's first keystroke also gives the title its id (`FastTableOfContents`), Hocus takes the higher client id's write first, and the merged broadcast brings the other window its own id entries, collected, with the winner's; `squattedClock` must not take that for a squat (it re-issued the window's text, which briefly showed twice).

**A collaborator's inline node before your caret (`remote-inline-caret.spec.ts`, #470).** A raw client on the dev Hocus (`E2E_HOCUS_URL`) writes a title and `quickbrown`; window A puts its caret at the end, window B presses Shift+Enter at offset 2 (#470's repro) and at 9 (near the end, where the split moves the letters after the break to a new Yjs text), and A types `!`. Both editors and the server must hold `qu|ickbrown!` (`quickbrow|n!`). Upstream y-tiptap's selection recovery (`recoverSelectionEndpoint`) put A's caret back at its old offset in the block, one place early (`qu|ickbrow!n`, `quickbrow|!n`); the patch's `mapThroughEdit` maps it through the block's change (#496). Its headless twin `tests/unit/lib/y-remote-inline-caret.test.ts` runs two editors on one in-memory server: a hard break and a smart chip (`docChip`, an inline atom) added before, at and after the caret, deleted before it (also a leading one), several of them one at a time and in one transaction, a range selection, a paragraph in a quote and in a list item, a moved block that holds a break (upstream's recovery still finds it), a node added in the same remote transaction as text edited before or after the caret (offline edits arriving in one update), ties in a run of one letter where Yjs lost the caret's letter (`aaaaaaaaaa`, `Hi|all`, a caret at a text's start), text edited on both sides of the caret in the same change (#496), three cases #493 got wrong where Yjs's anchor was rewritten (#496), two known limits where the collaborator typed and deleted the same letter around the caret (a break or chip deleted and re-added misses the same way) (no client can tell that from the change's cheapest edit; pinned at today's behaviour), and 200 seeded schedules of inserts, deletes, combined node and text edits and keystrokes that check the caret keeps its offset in the text and, unless a node was added or deleted at that offset, its side of the nodes there. All but two fail without the patch's hunk: the moved block passes on `main` by design, and so do the ties, which guard upstream's answer there (an earlier take of the hunk broke them). A second fuzz runs one remote change (a node added or deleted, plus text added or deleted anywhere) over the letters `a`, `ab` and `quickbrown`, 150 seeds each (`REMOTE_CARET_FUZZ_SEEDS=n` for more; it passes at 3,000). Where the text places the caret (one reading of its edit), the caret must go to that offset and, unless the change left a different number of nodes there, to a position some reading of the whole change gives, with any letters that give the same result. Ties, where an edit in a run reads as before or after the caret, are not checked: no client can tell which letter changed. A node inserted exactly at the caret may land on either side of it (Yjs decides, by which side of the split keeps its letters), and so may text added at the caret's own offset on the far side of a node next to it, so the fuzz edits text only at later offsets. The judge fuzz `tests/unit/lib/y-remote-caret-judge.test.ts` (#496) covers that: one remote change with 0–2 nodes added or deleted and text added or deleted in up to three places, over the letters `a`, `ab`, `aab`, a space and `quickbrown`, some documents edited first so their Yjs texts are split or emptied, collapsed carets and ranges, each end judged against ProseMirror's mapping of the collaborator's steps (either side of an insert at the caret). It runs 60 seeds per alphabet and ratchets the misses (`MISSES`, each with how many fall outside every `readings()` of the change; lower them when a fix lands). `REMOTE_CARET_JUDGE_SEEDS=n` runs more, `REMOTE_CARET_JUDGE_OUT=file` writes one JSON line per case to compare two builds of the patch, and `REMOTE_CARET_JUDGE_ONLY=a#114` runs one case. At 5,000 seeds per alphabet the patch is wrong in 4,627 of 25,000 cases (#493: 6,414; 3.3.1: 12,257), mostly ties no client can break. Its last tests check `mapThroughEdit` itself, read from the patched dist: against a full edit table on 3,000 random token pairs, and, counting every table cell it fills, that one selection (a range's two ends together) fills at most `MAX_EDIT_CELLS` when a collaborator replaces 200–300 tokens around it, where the patch hands it to upstream's recovery (before the shared budget a call filled up to about 4.4 times that, twice for a range). The upstream report is `docs/upstream/y-tiptap-hard-break-caret.md`.

**A collaborator's Enter, paste of paragraphs or join around your caret (`remote-block-split-caret.spec.ts`, #523).** A raw client on the dev Hocus writes a title and `quickbrown` (or `abcd` / `quickbrown`); window A puts its caret after `quick` (or after `qui` in the second paragraph), window B presses Enter after `qu`, pastes `<p>X</p><p>Y</p>` there (`view.pasteHTML`) or presses Backspace at the second paragraph's start, and A types `!`. Both editors and the server must hold `qu§ick!brown`, `quX§Yick!brown` and `abcdqui!ckbrown` (`§` between blocks), and, with `quickbrown` / `middle` / `quickbrown` and A's caret after `quickbr`, `qu§ickbr!own§middle§quickbrown` (upstream's recovery found the other `quickbrown` and moved the caret there). Yjs can't follow a block split (y-tiptap types one half's letters again in a new Yjs text, so a caret after them stayed at the split: `qu!§ickbrown`, `qu!X§Yickbrown`) and loses a caret in a joined block (it went to the document's end: `abcdquickbrown!`); the patch maps the caret through the runs of text blocks the change replaced and made (`blocksAround`, `mapThroughEdit`). Its headless twin `tests/unit/lib/y-remote-block-split-caret.test.ts` covers Enter before, after and at the caret (either side is fine there), with breaks and chips on either side, the caret at the block's end, a split list item, a range selection, pastes of two, three and empty paragraphs before and after the caret, Backspace and Delete joins with the caret in either block, at its start and end, a deletion across blocks (also with the caret inside it), a join around hard breaks, the same Enter, paste and join with another paragraph holding the caret block's text (upstream's recovery jumped there), an Enter in a list item with another item, a nested list's item or an item of another list holding its text, an Enter in a quoted paragraph and a deletion joining two list items with a copy in the quote or list (#529: the split or join makes the list or quote a new node, so the copy is told apart by its text block's identity), a paragraph moved near or far (it still follows), and a 70,000-letter paste or deletion before the caret (past the table budget, but only added or only removed tokens); all but the after- and at-the-caret and move cases fail without the hunk. The judge fuzz's second half (`judgeBlocksCase`, `BLOCK_MISSES`) makes one remote change that splits, joins, pastes 2–3 paragraphs or deletes into a later block (sometimes two of them, plus up to two text edits) over 2–3 paragraphs (in a third of the cases one more holds a copy of another's text), judged on the body's blocks as one shape with `§` between them (`bodyShapes`, `bodyOffset`; `readings()` accepts any letters around the same nodes and boundaries); `REMOTE_CARET_JUDGE_ONLY=blocks:a#5` runs one case. At 2,000 seeds per alphabet the hunk fixes 2,448 of 10,000 cases and misses 127 the patch got right (a caret inside a deleted span, or repeated letters where Yjs's guess was right). The upstream report is `docs/upstream/y-tiptap-block-split-caret.md`.

### Schema Safety Tests (`schema-safety.spec.ts`)

Covers the rollout guards in `docs/operations/schema-rollout-runbook.md`: outdated clients, ingress refusal (`4422` `schema_rejected`) and schema repair. It spawns its own Hocus with `HOCUS_MIN_CLIENT_SCHEMA=2` through `spawnHocus()` (`tests/helpers/spawn-hocus.ts`), which starts `bun run hocus` on a random port with a temp `DB_PATH`, the e2e socket limits and Throttle/Logger off, and returns `{ url, dbPath, pid, logs(), stderr(), stop() }` (`stderr()` alone holds abuse events and hook errors). Unit tests use the same helper: `tests/unit/scripts/hocus-client-gate.test.ts` also checks that a guardrail refusal (`document_deleted` at connect, `invalid_document_name` at load) writes its one `ws_guardrail_rejected` line and nothing else to stderr, read after `stop()` because the pipe drains asynchronously. `stop()` sends SIGTERM, SIGKILLs after 12 s and removes the temp DB (pass your own `DB_PATH` to read it afterwards). Servers never outlive the test process: they are killed on its exit, SIGINT or SIGTERM, and each exits when its stdin pipe closes (`HOCUS_EXIT_ON_STDIN_EOF=1`, set only by this helper), which covers a SIGKILLed runner.

- `window.__HOCUS_SCHEMA` (set in `page.addInitScript()`) overrides the `schema` value the client sends, to impersonate an older bundle.
- `E2E_BASE_URL` (default `http://localhost:3000`) points Playwright at a dev server on another port. `E2E_HOCUS_URL` (default `ws://127.0.0.1:1234`) is read only by `global-tabs-poison.spec.ts`, `table-span.spec.ts`, `table-fill.spec.ts`, `concurrent-first-typing.spec.ts`, `remote-inline-caret.spec.ts` and `remote-block-split-caret.spec.ts`, which talk to the dev Hocus directly.

### Copy to a new document (`document-size-copy.spec.ts`)

Issue #431: paste-and-clear cycles take a document past `MAX_DOC_SIZE_BYTES` with its tombstones (deleted items Yjs keeps), and the server refuses it (`document_too_large`). The spec spawns its own Hocus with `MAX_DOC_SIZE_BYTES=40000` (`spawnHocus()`), pastes 300 paragraphs and clears them until the notice shows (three cycles), then:

- checks that the editor is read-only, that **Copy to a new document** opens a third tab right after the source, editable and without the notice, holding the same content, with the "Opened a copy" pill, that a fresh connection reads that content from the server, and that an edit in the copy reaches the server;
- holds the copy's upload (`page.routeWebSocket`, holding Hocuspocus sync updates for documents named by a UUID) past the 20 s deadline: the copy started from the keyboard shows "Still saving the copy…", a second visitor on the same tab list (another browser context) sees no new tab, and once the upload is let through there is exactly one copy, keyboard focus is in its editor, and the second visitor opens it with the same content (no title seeded ahead of it).

Unit tests:

- `tests/unit/lib/tab-copy.test.ts`: the copy is written only after the new document's first sync, under its own client id with no deletions, and listed under that id (right after its source) only once the server acknowledged it; a timeout while connected and unacknowledged reports "saving", not a failure; a second call follows the copy in progress; a lost connection ends with `offline` and the next try resumes the same document without writing it twice; offline fails at once with no session or tab; a refusal or a sync that never comes lists nothing and forgets the device copy; the tab limit at listing keeps the saved copy for the next try.
- `tests/unit/components/document-notice-copy.test.tsx`: offered only for `document_too_large` with a host copy; the button is `aria-disabled` while copying; the Still saving, offline, failed and tab-limit messages go in the `role="status"` line, not the alert.
- `tests/unit/lib/comments/copies.test.ts`: `cloneDocumentInto`.
- `tests/unit/platform/document-index-contract.ts`: `create({ id })` on every `DocumentIndex` and `LibraryIndex`. `bun scripts/measure-paste-clear-growth.ts [cycles]` prints what such cycles add to the stored state.

### Server busy (`server-busy.spec.ts`)

The memory budget (`HOCUS_MAX_LOADED_DOC_BYTES`): past it, Hocus refuses to load another document and refuses edits that add content (`server_busy`). The spec spawns its own Hocus with a 60,000-byte budget (`spawnHocus()`) and fills most of it with a script client holding a 44 KB document open, then:

- opens a stored 24 KB document: refused at load, the editor shows "The server is busy right now…" with **Reload**; over 12 s the page sends one Auth frame for it (no rejoin) and the server logs one refusal; once the filler leaves, Reload opens it, editable;
- opens a new document and pastes about 25 KB: the server closes it with `server_busy`, the editor turns read-only with the notice, and again one Auth frame and one `ws_server_busy` line in 12 s.

Unit tests: `tests/unit/lib/security/hocus-document-guard.test.ts` (`memory budget`: the total across documents, a loading document's stored size held until it loads or fails, unload and store, load and growth refusals, deletions passing, the tab list and Playground outside it, off at 0), `tests/unit/lib/collab-session.test.ts`, `tests/unit/platform/share-doc-session.test.ts`, `tests/unit/lib/sync/doc-sync-state.test.ts` and `tests/unit/ci/doc-size-cap.test.ts` (production's 32 MiB budget and 12 sockets per IP, the startup warnings).

### PWA Tests

Every Playwright project runs with `serviceWorkers: "block"` except `pwa`, so caches never leak into other tests.

| Test | Project | Validates |
|------|---------|-----------|
| `pwa-manifest.spec.ts` | `chromium` (`make dev`) | Manifest shape and omitted members; icon sizes and opaque/rounded corners; apple and theme-color head tags; theme-color follows the dark toggle, reloads and soft navigation; a legacy browser ignores the OS colour scheme; install button (synthetic `beforeinstallprompt`, pre-hydration capture, hidden when installed, iOS hint by keyboard) |
| `pwa-offline.spec.ts` | `pwa` (production build) | Registration after `load` with scope `/`; cache contents (own static files and shell pages only); `sw.js` headers; offline reload of `/` shows the stored shell, unvisited paths show `/offline`; `/api` and other bypass routes never come from the worker; repeat visits are not slower; a fully offline reload reopens the editor with the document from the device; a cold offline start still says a chunk did not load (the idle prefetch cached the announcer) |

The worker runs only on a production build. Use port 3847 and localhost only, never tiny.docs.plus:

```bash
NEXT_PUBLIC_HOCUS_URL=ws://127.0.0.1:1234 bun run build && PORT=3847 bun run start
HOCUS_THROTTLE=0 HOCUS_ALLOW_ISOLATED_TABS_DOCS=1 bun run hocus
PWA_BASE_URL=http://localhost:3847 CI= bun run test:pwa
```

Offline is simulated with `context.setOffline(true)`, which also cuts the worker's own fetches in Chromium. Unit tests for the routing rules live in `tests/unit/lib/pwa-sw-routing.test.ts`.

### Desktop renderer (static export and dev bridge)

| Test | Project | Validates |
|------|---------|-----------|
| `desktop-seams.spec.ts` | `desktop` (the desktop static export, `bun run build:desktop`, served with the `app://` protocol handler's path rules) | Every same-origin request the renderer makes on `/about` and a client navigation to `/` answers (pages as `.html`, RSC `.txt` payloads and segment prefetches, `favicon.ico`), and none goes to a web-only route (manifest, Open Graph image, Apple icon, sitemap, robots, `/api`, `/privacy`, `/offline`); `/` shows the desktop root (no storage in a release build until P2.5); `/about` never requests `/privacy` (its Privacy link goes to the website's page in a new window) |
| `local/local-library.spec.ts` | `local` (desktop-target `next dev` with `NEXT_PUBLIC_DESKTOP_BRIDGE=dev`, no Hocus; one dev storage host per worker) | A document opens from storage and an edit survives a reload (negative control: a library per connection fails it); the only sockets are `next dev`'s and the storage host's, and nothing requests a web-only route |
| `local/editor-seams.spec.ts` | `local` | A pasted X post renders as the static link card, its button opens the post in a new window, and nothing is requested from X's hosts, loads `widgets.js` or requests `/privacy`; a saved document with a YouTube embed and a remote image reopens with placeholders and no request off the app origin (off-origin requests are answered by a route, never the internet) until Load, which brings the player and the first request to its host; Enter on a clicked placeholder loads it without changing the document (OF2) |

Prefetch runs only in production builds, so `desktop` runs on the export. CI's `desktop` job runs both projects on Linux, where releases build the renderer (#103). Use free ports and localhost only. A desktop-target `next dev` shares `.next/dev` with `make dev`, so run it on its own:

```bash
bun run build:desktop
PORT=3849 bun scripts/serve-desktop-export.ts
DESKTOP_BASE_URL=http://127.0.0.1:3849 CI= bun playwright test --project=desktop
```

```bash
NEXT_PUBLIC_APP_TARGET=desktop NEXT_PUBLIC_DESKTOP_BRIDGE=dev bun next dev -p 3926
LOCAL_BASE_URL=http://localhost:3926 CI= bun playwright test --project=local
```

The `local` fixture (`tests/e2e/local/fixtures.ts`) spawns `bun desktop/dev/storage-host.ts` per worker (`tests/helpers/spawn-storage-host.ts`) and hands each page its URL and token through `window.__TINYDOCY_DEV_BRIDGE`; `window.__TINYDOCY_FLUSH` saves every open document (dev bridge only). By hand, start the host with `DESKTOP_BRIDGE_ORIGIN=http://localhost:3926 bun desktop/dev/storage-host.ts` and build with `NEXT_PUBLIC_DESKTOP_BRIDGE_URL` and `NEXT_PUBLIC_DESKTOP_BRIDGE_TOKEN` from its first line.

Unit tests: the desktop route allowlist and the output check (web-only routes, metadata tags, the dev bridge's marker, the Windows segment layout) in `tests/unit/scripts/desktop-export.test.ts`, and the Windows flatten with `path.win32` paths and busy renames in `tests/unit/scripts/desktop-export-win32.test.ts`; the protocol path rules in `tests/unit/desktop/export-paths.test.ts`; the dev bridge's wire, host (token, origin, production refusal, holds, order, closed sockets) and spawned CLI in `tests/unit/desktop/dev-bridge.test.ts`; P2.1's `DocStore` contract through the whole bridge in `tests/unit/desktop/dev-bridge-contract.test.ts`; the desktop build never registering the service worker in `tests/unit/components/service-worker-registration.test.ts`.

The web behaviour with the flag off, and the flag-on branches, are unit tested in `tests/unit/extensions/x-link-card.test.ts`, `tests/unit/extensions/remote-media-gate.test.ts`, `tests/unit/helpers/media-embed.test.ts` and `tests/unit/components/privacy-link.test.tsx`.

### Library UI (`components/library`)

| Test | Project | Validates |
|------|---------|-----------|
| `library-sidebar.spec.ts` | `library` (Bun harness, no Next.js or Hocus) | The files sidebar keyboard checklist (plan §5.6; UX §8.3 items 1, 2, 3, 8 and 12): F6 regions, Enter opens, F2 rename (Esc cancels, empty refused), Move to Trash and ⌘Z in the tree, a folder trashed and restored whole, Quick Open (accents, Arabic→Persian letters and digits, Create, ⌘Enter new tab, Esc returns focus; SR1: `tag:` autocomplete, operator chips and Backspace, operators alone by Modified, a tag match in the row, no Create with an operator, a trashed match "In Trash" and `in:trash`), Shift+F10 menus and Pin; tree keys (→ ← * Home End, Shift+↓, ⌘A, Esc, type-ahead); a folder never moves into itself or past 4 levels (Move to…, drag, New Folder); drag and drop onto folders, Pinned and Trash, spring-loaded folders; RTL arrow keys; axe in both themes |
| `library-lists.spec.ts` | `library` | List views (P2.7b): UX §8.3 item 4 (open Trash and restore with the keyboard), the empty Trash, list keys (arrows, Home/End, Shift extends, ⌘A, Esc, ⌘⌫/Delete with focus on the next row, ⌘Z, Enter on a folder focuses its list), F2 and type-to-select, ⌘F and the filter bar (titles, tags and folders, never the snippet; D24; the `tag:` and `in:` operators and the §8 "No documents match “…”." state with Clear Filter), the AND tag filter, sort/view/group kept per folder, By date groups, Manual order with ⌥⌘↓ and ⌘Z, the Tags section (rename everywhere, merge asks with Cancel focused), axe in both themes and RTL |
| `library-soak.spec.ts` | `library-soak` (nightly, `LIBRARY_SOAK_MS`, default 60 s; 30 min at night) | Three tabs on one library document: random typing where this browser writes, compactions, Edit here, reloads and kills (sometimes right after typing); after each step every tab holds every word typed so far, and at the end storage does. Seeded (`LIBRARY_SOAK_SEED`); `LIBRARY_SOAK_STEPS` replays an exact run |
| `library-*.spec.ts` | `library-firefox` (nightly, informational) | The library harness specs on Gecko |
| `library-lease.spec.ts` | `library` (the harness's `/lease` page: real `IdbDocStore`, Web Locks and BroadcastChannel) | Several tabs on one library document (web library §10, W3): the second tab mirrors live and read-only, Edit here hands over and focuses the editor; closing the writer promotes the mirror and rescues edits whose writes were blocked; an unresponsive writer is stolen from with Edit here anyway and nothing is lost; a duplicated tab mirrors; navigating away releases the lock; a `pagehide`/`pageshow` (persisted) round trip releases and takes it back (Playwright runs Chromium with bfcache off, so these events are dispatched); without Web Locks both tabs edit and both edits survive a reload. Also passes on WebKit by hand |
| `library-lists-speed.spec.ts` | `library` | First paint of a folder list and of Recent at 1,000 and 10,000 documents (details §6.3: ≤ 100 ms and ≤ 300 ms), plus the filter keystroke. Asserted only on a production harness (`LIBRARY_HARNESS_PROD=1`); the development harness in CI records the numbers |

**WebKit and Firefox** (test strategy Q7): the same specs run as
`library-webkit` and `library-firefox` on the same harness, in CI's
"Browsers (webkit)" and "Browsers (firefox)" jobs on pull requests only (not
the merge queue or `main`; not required checks). Playwright's WebKit sends a Mac user agent on every
OS, so off a Mac the `library-webkit` project sends a Linux one: otherwise
the app would take ⌘ shortcuts while `ControlOrMeta` presses Ctrl. On a Mac,
WebKit's Tab key skips buttons (Safari's default), so two keyboard specs fail
there locally; Linux CI runs them. "dropping on Pinned pins, on Trash
trashes" is `fixme` on WebKit (the Trash drop never lands; issue #374). Locally:
`LIBRARY_BASE_URL=http://127.0.0.1:3871 CI= bun playwright test --project=library-webkit`.

Links in exports and imports (LK5) are unit tested: `tests/unit/lib/links/export-links.test.ts` (slugs, relative paths, single-document strip, Export all's rewrite), `import-links.test.ts` (every row of search-linking §4.9, ambiguous basenames, code untouched, the §8 sheet strings), `link-imported-notes.test.ts` (the Obsidian fixture vault in `tests/fixtures/obsidian-vault/`: 9 of 12 links, 1 block, 1 embed, written outside undo) and `tests/unit/lib/headless/markdown-doc-links.test.ts` (Markdown export keeps the text, never `tinydocy:`).

`library-links-chips.spec.ts` (same project) runs the smart chips (§4.2a) in the links view's "Chips:" line (and, at `&insert-chips=1`, inserting them: Insert as defaulting to Chip, ⇧↵ link text, a heading of another document refused with its reason, Turn into Link and Turn into Chip leaving the "Chips:" line's text as it was, Backspace announcing the deletion, axe on Insert as): role `link` and the exact name per state, no `href` and no Tab stop while editing, the current title over the stored label, a click opening the card on its first action (Copy Link on a Not available chip, never Remove Link), Esc back to the text, Remove Link leaving the label, ⌘-click and read-only Enter following, and axe in both themes. Unit tests: `tests/unit/lib/links/doc-chip.test.ts` (label clamp, hostile hrefs, names, zero mutations over 5 refreshes of 50 chips, registry empty after destroy, title guard, the paste rule behind `NEXT_PUBLIC_DOC_CHIPS`) `doc-chip-insert.test.ts` (Insert as over Yjs undo: the chip and its space are one step; ⇧↵; a pasted lone link is a chip in two steps, waiting for a loading index, with the Keep as Link pill the first time only and never undoing later typing; converting in place adds no space; Backspace; `link-host.test.ts` covers Turn into Chip's round trip, its absence in the title and the paste's wait through `subscribe`) and `doc-chip-data.test.ts` (Markdown, links pass, consent and strip, import guard, the sandbox Hocus refusing `docChip`); `tests/unit/schema/schema-snapshot-host.test.ts` pins the host schema as the sandbox's plus `docChip`. Chip colour (C10): `tests/unit/lib/links/chip-contrast.test.ts` checks every colour's nine contrast pairs in both themes from `doc-links.css`, `tests/unit/lib/prefs/schema.test.ts` and `boot-script.test.ts` (parity rows) the `chipColor` slot and `data-chip-color`, and `tests/electron/settings.spec.ts` the Settings › Page radio group applying to a document window.

`library-links-trigger.spec.ts` (same project) runs the `[[` trigger (LK3): `[[q4` lists documents under the caret with `aria-activedescendant` on the editor and no `aria-expanded`, Enter replaces `[[q4` with the link, `[[#` and `[[doc#` list headings, Esc and `]` leave the text, and a click on a row links with focus kept in the editor.

`library-links-picker.spec.ts` (same project) runs the ⌘K link picker (LK2) on the links view: Documents and In this document, ⇥ to a closed document's headings (answered late, as storage would) and ⇧⇥ back with the query, Title › Heading and `here#` inserts, web addresses as before, Esc back to the text, the one-time hint, and axe on the open picker in both themes. The packaged app's wiring (follow, Back with the caret in the link, `index.docHeadings`, Copy Link to Document pasting as a link) is `tests/electron/links.spec.ts`.

`library-links.spec.ts` (same project) runs the document links core (LK1)
on the harness's links view (`?view=links`): each link state's icon and
dashed underline, ⌘-click following to a document and a heading,
⌘⇧-click and middle-click opening a new tab, `here#` jumps, the removed
heading notice, icons redrawn when a target is trashed, and only web links
reaching the external opener.

`library-links-card.spec.ts` (same project) runs the link card (LK4,
search-linking §4.5a) there: the hover card opens only after the
extension's delay, survives crossing the gap and the pointer on its open ⋯
menu, closes after leaving both and on Esc, never opens on focus, never for
web links, and makes no network request; while editing it needs Mod
(pressed before or after the pointer arrives). The preview dialog (Mod-K)
focuses Open, tabs to Copy Link and ⋯, and the ⋯ menu opens with Enter or
↑, moves with ↑ ↓ Home End and wraps, closes alone on Esc and on Tab; a
Not available card focuses itself, never Remove Link. Use Current Title
and Restore act on the hovered link.

`library-links-sheet.spec.ts` (same project, a 390px touch viewport) runs
the link card's phone sheet with a real long-press (CDP touch events): the
rows in the spec's order, the page inert, Open and Remove Link, a Not
available sheet focusing itself and Esc back to the editor, a tap still
showing the preview, and a mouse hold opening nothing.

`library-links-backlinks.spec.ts` (same project) runs Linked from (LK4,
§5) there: hidden when nothing links here, a region named "Linked from 2
documents", collapsed, its toggle in the Tab order, rows from a document
never opened (`MemoryDocumentIndex.setLinks`, the harness's derived rows),
a row opening its source at that section, and a link added in another
document appearing within the 1 s refresh. The Electron `derive.spec.ts`
checks the same section in the packaged app on documents only the derive
queue has read, and Links to This Document there: ⋯ › Word count's
"Linked from 4 documents" and ⋯ › Links to This Document each expand the
section and focus its first row.

The harness (`tests/harness/library/`) serves the shared library components on
a `MemoryDocumentIndex`, built with `Bun.build` and `app/globals.css` through
Tailwind's PostCSS plugin, so nothing reaches the web build. `?dir=rtl`,
`?theme=dark` and `?seed=empty` switch its state, `?seed=10000` generates that
many documents in a folder "Big" and `?trash=1` starts with items in Trash;
below 720 px the sidebar is an overlay. The page bundle is built once at
start, so restart it after edits. `LIBRARY_HARNESS_PROD=1` builds production
React for the speed spec.

```bash
bun run harness:library            # http://127.0.0.1:3871/
CI= bun playwright test --project=library
LIBRARY_HARNESS_PROD=1 bun run harness:library   # then the speed spec
```

Manual install checklist (localhost production build):

- **Chrome desktop:** the install icon appears in the status strip and the address bar; the strip button opens the native dialog; installing opens a standalone window whose title bar follows the theme toggle, and the strip button is gone in both the window and the tab.
- **Chrome Android:** `adb reverse tcp:3847 tcp:3847`, open `http://localhost:3847`, install; the home-screen icon is the maskable title-page mark (brand design §2.3) with no white ring.
- **iOS Simulator (Safari):** the strip's install button shows the Share → Add to Home Screen hint (Enter opens it, Escape closes it and returns focus); the home-screen icon has no black corners and is titled "TinyDocy".
- **Edge desktop:** same as Chrome desktop.
- DevTools → Application → Manifest shows no errors, App Id `/`, three icons; "Show only the minimum safe area for maskable icons" keeps the title-page mark inside the circle.

### Desktop shell (packaged Electron app)

The `electron` project (`playwright.electron.config.ts`, `tests/electron/`) drives the packaged or installed app with Playwright `_electron`. Each launch gets its own `TINYDOCY_USER_DATA` (so its own single-instance lock and library), prints main's diagnostics ring on stdout (`TINYDOCY_DIAGNOSTICS_STDOUT=1`) and logs links instead of opening them (`TINYDOCY_EXTERNAL_OPEN=log`).

| Test | Validates |
|------|-----------|
| D-A12 | The storage worker opens `node:sqlite` in a worker thread (a write leaves `library.sqlite-wal`); `app://tinydocy/` answers with the hashed CSP (no `'unsafe-inline'` scripts, `img-src 'self'`) and `nosniff`; traversal paths are 404 |
| Windows | Shown on `ready-to-show`; the menu has no Reload, DevTools or zoom; Ctrl/⌘ `=` leaves zoom at 0; the page sees only `window.tinydocy` (`build`, `invoke`, `on`, `platform`), no `require` or `process`. Saves `first-window-<os>.png` for the design review |
| Bridge | `index.create`, `doc.open`, `doc.append`, `doc.flush`, `doc.close` round-trip through the real worker; a window that doesn't hold a document gets `forbidden`; a bad id, an extra key, an unknown origin or channel gets `invalid_argument` |
| Registry | A second instance with `tinydocy://local/<uuid>` opens that document's window; the same link again focuses it (no new window); from another window, `doc.open` answers `already_open` and focuses the holder |
| First launch | Started without Playwright (`runOnce`, `TINYDOCY_QUIT_AFTER_READY=1`): bad arguments are refused and counted, and the app still opens one window and quits cleanly; a deep link opens only that document's window |
| Share deep link (S5b) | First launches with `tinydocy://open?server=…&id=…#e=…`: the default server's link and another server's are both accepted as intents (the server is kept for P4.5 to join or refuse) and open one plain window; a bad share id is refused and counted |
| Windows argv guard | On Windows, Electron exits (255) before the app runs when a path follows a URL argument (CVE-2018-1000006), so a deep link must be the last argument |
| Refusals | Bad arguments from a second instance, one per launch as the OS sends them, are refused and counted; an existing `.md` is accepted (and imported, P2.8b); navigation to `https:` or `file:` and `window.open` are refused, only the `https:` ones go to the (logged) system browser, and the page's bridge still works after a refused navigation |
| Strict CSP, spellcheck | With the editor open and text typed, the only CSP violations are remote images (`img-src https:`); on Linux the bundled en-US dictionary loads (`spellcheck_dictionary_ready`), and no other spellcheck event (download attempt, success or failure, failed copy or failed setup) is logged on any OS |
| #106 quit | With a vetoing `beforeunload`, a flush listener and unacked edits (Hocus stopped), quitting exits 0 in under 6 s with the marks `quit_start`, `flush_done`, `storage_closed` (clean), `exit` (with `watcher` `spawned`: the #430 exit watcher's spawn returned, its spawn time in `watcherMs`); timings go to `test-results-electron/quit-timings-<os>.json` and the job summary |
| #106 quit, large document (`quit-large-doc.spec.ts`) | After pasting a 500-heading document (about 840 KB of HTML), arming a vetoing `beforeunload` and typing under a 4× CDP CPU throttle that stays on, Playwright's `close()` resolves and the app exits 0 in under 6 s with the same four marks; timings go to `quit-timings-large-<os>.json` and the job summary. It hangs without the quit coordinator and the ignored unload veto |
| #430 exit watcher (`quit-exit-watcher.spec.ts`) | With `TINYDOCY_TEST_STRANDED_THREAD=1`, quit leaves a worker thread inside a SQLite query that takes minutes, terminated and not waited for, so `app.exit()` hangs in teardown as it did on Windows. The exit watcher must kill the app (code not 0) in under 14 s (6 s quit budget, the 5 s `EXIT_BACKSTOP_MS`, 3 s for PowerShell to start), after the marks `quit_start`, `storage_closed`, `exit` (`watcher` `spawned`), and leave `forced_exit` in `<userData>/exit-watcher.log`. Without the watcher the app is still running at 20 s. On Windows Playwright's process is main's parent, so the spec's cleanup ends the tree (`taskkill /T /F`); killing the parent alone left a hung main holding Playwright's stdio (a 120 s worker teardown timeout). With `TINYDOCY_TEST_SLOW_BEFORE_EXIT_MS` at `EXIT_BACKSTOP_MS` plus 3 s for PowerShell to start plus 1 s (9 s), `beforeExit` (the updater's install step) blocks main as an AppImage install can; the watcher is armed only after it, so the app still exits 0 with no `exit-watcher.log` (armed before it, the watcher killed main about `EXIT_BACKSTOP_MS` into it) |
| Last window | With the same veto and edits, closing the last window flushes it; Windows and Linux then quit, macOS keeps running with no window |
| Hardening (`hardening.spec.ts`) | A subframe can neither navigate the top window to `https` nor `window.open` one (main denies every `window.open`; no `external_open`); the top frame's links reach the browser through `shell.openLink`, at most 3 per 10 s; a download is refused; scripts, stylesheets, `/icon.svg` and a 404 carry a CSP |
| Menu (`menu.spec.ts`, P2.9a) | The application menu has File, Edit, View, Window and Help and no Reload, DevTools or zoom; clicking View › Text Size, Page Width (this document's: `data-doc-width` on the page frame) and Reading Mode (through Electron, as the OS would) changes the page's attributes and the pill, and the menu's check marks follow (`app.menuState`); Edit › Undo and Redo run the editor's Yjs undo; View › Hide Sidebar hides the files sidebar; the title bar row is 40 px with the OS in `data-platform` (none on Linux, which keeps its native frame); the window title is the document's |
| Settings (`settings.spec.ts`, P2.9b) | Settings opens from the menu on General with its tab focused; Dark sets `nativeTheme.themeSource` and both windows go dark; Interface zoom 125 % sets every window's zoom factor; `settings.open` with a pane brings the one window forward on it; a relaunch keeps Dark and the last pane (`meta('prefs')`); Reset to defaults and its Undo; Page's Width and Text size change the document window at once, and the pane has no reading-mode row; Writing's spelling and smart-quotes switches reach the document; Back up now ends with "1 kept · last taken today."; About shows the versions; the Settings window gets `forbidden` for `doc.open`, `index.sidebar` and `app.menuState`, and `invalid_argument` for a bad zoom or an unknown key; ⌘, in a document opens Settings without Subscript, and Esc closes it |
| Updates (`updates.spec.ts`, P3.3) | A test build without `TINYDOCY_UPDATE_TEST_FEED` never checks (`update_feed_resolved` is `off` / `test_without_feed`, no check event); Check for Updates… opens Settings › Updates; choosing Beta stores `updates.channel`; the pane's states (up to date, downloading, ready, Download update, Rosetta) drawn from `update.changed`, with `DESIGN_SHOTS=<dir>` light and dark screenshots. The pure parts (feed URL rules, the channel rule with `allowDowngrade` reset last, the signed Linux envelope, halt, install at quit, the provider's origin and header rules) are in `tests/unit/desktop/shell/update-feed.test.ts` |
| Local update feed (`update-feed.spec.ts`, Q11, P3.3) | Main against the Q11 local feed (`scripts/fixtures/local-update-feed.ts`, a Bun static server on 127.0.0.1, named by `TINYDOCY_UPDATE_TEST_FEED`, with `TINYDOCY_UPDATE_MANUAL_ONLY=1` so no automatic check runs): no request before a check; Check Now finds N on this platform's channel file (an unpackaged Linux run is `manual`, `linux_unverified`, and offers Download); after `stagingPercentage: 0`, and with a lower version, it is up to date; choosing Beta (the channel setter, which turns `allowDowngrade` on) reads the beta channel file at once and still isn't offered the lower version; every request is a `/feed/` path. Windows and macOS run as a signed build (`TINYDOCY_UPDATE_TEST_PUBLISHER`); without it they are `manual` / `unsigned` and offer Download. What leaves the feed is refused: a 302 to another origin is cancelled by the updater session (`update_request_refused`, the other server sees nothing), a manifest naming another origin is `foreign_file`, and on Linux a manifest signed with another key is `bad_signature`. Each check is waited out on main's `update.status` (a new feed request, then a new `checkedAt`), never on text a previous check left. Automatic downloads stay off because an unsigned build can't install; installing N is the pre-release row on signed builds (test strategy §1.9). `tests/unit/desktop/shell/local-update-feed.test.ts` runs electron-updater 6.8.11 itself with `FeedProvider` against the same server over HTTP: the channel files, a beta build offered stable, Beta → Stable never downgrading (with the S3 negative control), the halt reaching nobody and the controller dropping its download (downloads are stubbed there: an AppImage download needs `APPIMAGE`), and the signed Linux envelope (valid, tampered, re-signed halt, a replayed older manifest, an expired one, one older than the build, another feed or channel). It loads electron-updater's modules directly, never its package entry, so the `electron` package (whose entry downloads the binary) never loads; a test checks that |
| Help (`help.spec.ts`, P3.4) | Help › What's New opens one window titled "What's New" on the bundled notes, with no preload (`window.tinydocy` absent); a navigation to another app page is refused, and a second click brings the same window forward; Settings › About › Release notes opens it over `app.whatsNew`; Help › Report a Problem… (native dialog and `shell.openExternal` stubbed in main) opens a `mailto:` to `TINYDOCY_FEEDBACK_EMAIL` with the subject `TinyDocy <version> problem`, or the `desktop-bug` form with the version and the OS option, or nothing on Cancel; a second click while the dialog shows opens no second dialog; without an alias the dialog offers GitHub and Cancel only |
| Marketing (`marketing.spec.ts`, B8) | Not a test: skipped unless `CAPTURE_MARKETING=1`. `bun scripts/capture-marketing.ts` runs it against the staged test build to write the `/download` screenshots to `app/download/_media/` (2×, light and dark), then checks every shot in `shots.ts`; `tests/unit/scripts/capture-marketing.test.ts` checks the committed masters (2× PNGs under 300 KB, alt text) |
| Per-document width (`doc-width.spec.ts`, P2.9c-2) | The Page popover starts with THIS DOCUMENT (a region) and the app-wide section has no Width of its own; Wide sets `data-doc-width` on the frame (never `data-page-width`), says "Wider than your default.", offers Use for all documents and Reset, is stored (`view.get`) and comes back after a relaunch, read before the editor mounts; Reset removes the `doc_view` row; Full then Use for all documents makes Full the default and drops the override; a second document follows the default and keeps a width of its own without touching the first; a window that doesn't hold a document gets `forbidden` from `view.setWidth`. `PAGE_UI_SHOTS_DIR=<dir>` saves the design-review screenshots |
| Reset them (`doc-widths-reset.spec.ts`, P2.9c-2) | Settings › Page says "1 document has its own width." under Width; a document window gets `forbidden` from `view.resetWidths`; Reset them shows "1 document now uses your default width." with Undo, removes the line and the stored width, and the open document follows the default at once (`view.widthsChanged`); Undo brings the line and the document's width back. `PAGE_UI_SHOTS_DIR=<dir>` saves the screenshots |
| Your name (`identity.spec.ts`, P4.0) | Settings › General shows the computer's own identity until the first change moves it into `meta('identity')`; a name that cleans to nothing shows "Enter a name." and stores nothing; a swatch stores the colour and the document window's `tinydocy-user` follows; Reset to defaults keeps both; a relaunch reads them back from main; main answers `invalid_argument` to a raw `identity.set` F2 refuses (controls only, an off-palette colour, 40 characters, an unknown key) |
| Backups (`backups.spec.ts`, P2.9b follow-up) | The readable backup folder: a test userData keeps the default folder at `<userData>/TinyDocy Backups`, never the home folder. Back up now writes `<title>-<short id>.md` (front matter, the typed text) and a `TINYDOC2` `.tinydoc` and shows "Last backup: today, …"; Change… takes a folder only from main's picker (stubbed in main) and refuses the library's own; after the chosen folder is deleted the status says why (`data-problem="missing"`) with Try Again and Change Folder…, the folder is never re-created, and the choice survives a restart; `backup.chooseFolder` with a path and `prefs.set` with `backupFolder` are `invalid_argument`, and a document window gets `forbidden`. Restore from backup… in a second, empty library picks the first library's `.tinydoc` and a damaged file (main's picker, stubbed, opens at the backup folder with `multiSelections`): "1 of 2 documents were restored…", the document appears in the library, and a second restore of the same file says it is already there and adds nothing; `backup.restore` with a path is `invalid_argument` and from a document window `forbidden`. Export all… refuses the library's folder inline, then writes `Q4 plan.md` and `.tinydoc` into a new `TinyDocy Export <d> <Mon>` folder inside the picked one and shows "Exported … to …" with Show in Finder; with 600 more documents a second export shows the progress bar and "Exporting n of 601…", and Cancel ends it with "Export stopped. n of 601 documents were exported to … (2)."; `backup.exportAll` with a path is `invalid_argument` and from a document window `forbidden`. The 390 px check also requires no sideways scroll inside the pane. `DESIGN_SHOTS=<dir>` adds the light, dark, failing and 390 px screenshots |
| Share consent (`share-consent.spec.ts`, P4.4a) | Against Hocus with `HOCUS_SHARES=on` on `E2E_HOCUS_PORT`: without `TINYDOCY_SHARING=1` a test build's `share.*` is `shares_off` (release builds share by default: `sharingOn` in `share-endpoint.test.ts`); Cancel and Esc publish nothing; Share refuses a name F2 refuses in place, moves the identity into `meta`, and leaves a pending share holding only hashes; the consent window can't call `doc.open` and a document window can't answer for it; a relaunch ends the pending share. The desktop build must use that port (`NEXT_PUBLIC_HOCUS_URL=ws://127.0.0.1:$E2E_HOCUS_PORT`) |
| Live share (`share-live.spec.ts`, P4.4b) | Against Hocus with `HOCUS_SHARES=on` and production's socket gate (`HOCUS_ALLOWED_ORIGINS=https://tiny.docs.plus,app://tinydocy`, so the window's `app://tinydocy` origin is proven to pass) on `E2E_HOCUS_PORT`: Share in the titlebar, the consent window, then the chip reads Live once the server reports the share committed; Hocus's stored document holds the typed text; Copy link puts an edit link (`/s/<id>#e=…`) on the clipboard, shown cut short; light and dark screenshots |
| Live images (`share-images.spec.ts`, P4.4d) | Against Hocus with `HOCUS_SHARES=on` and `HOCUS_ASSETS=on` on `E2E_HOCUS_PORT`, main's `net.fetch` wrapped to slow or refuse uploads: the consent sheet counts and sizes two pasted images; the chip shows "Uploading images: n of 2" while they go up; Hocus holds both when the chip reads Live; a joiner (Open Link…) draws both from `app://`; an image whose upload is refused shows the joiner "hasn't been shared yet" and the owner a notice, and arrives once the next image edit reconciles; over `MAX_SHARE_ASSETS` the sheet disables Share and nothing is published. `DESIGN_SHOTS=<dir>` copies the light, dark and 390 px screenshots |
| Backups failing (`backups.spec.ts`, health test) | With a chosen folder deleted and Back up now pressed, the document window shows the footer ⚠ (`backups-health`) and the pill "Backups aren't being written. Your documents are safe."; the popover has the folder, the reason and Open Settings, which brings Settings to Storage; fine again hides the ⚠, and failing again the same day shows the ⚠ but no second pill (one `backups_pill` diagnostics event). Light, dark and 390 px (sidebar overlay) screenshots |
| Join (`share-join.spec.ts`, P4.5) | Against Hocus with `HOCUS_SHARES=on` on `E2E_HOCUS_PORT`, with main's native message boxes stubbed from Playwright: one profile shares a document; a second joins through File › Open Link… (a pasted non-link is explained and the dialog stays; the join asks "Join this live document?" first), holds main's first dial (`__tinydocyJoinHold`, a test-build hook in `desktop/main/test-hooks.ts`, absent from release bundles) so every run sees the first-sync skeleton (`first-sync-gate.tsx`) with its banner ("Opening the live document…", Cancel joining), no editor and the chip "Joining…", then releases it: the shared text shows with no seeded title of its own (exactly one title heading), takes the shared title in the library, syncs an edit back to the owner, and joining the same link again opens the same document without asking; a join held past the driver's 10 s grace shows the Offline banner and chip, and Cancel joining shows the library with "Stopped joining. The empty copy is in Trash." while the link asks again; a third joins from a `tinydocy://` link delivered as macOS `open-url`. Screenshots: `share-join-wait-{light,dark}.png`, `share-join-offline-{light,dark}.png`, `share-join-cancelled-light.png` |
| Show in Finder (`backups.spec.ts`, reveal test) | Before any backup pass, a row's Show in Finder writes that document's `.md` and logs a `reveal` (target `backup`); with the chosen folder deleted, Show in Finder shows the stubbed sheet "“Reveal me” has no backup file yet. Backups aren't being written right now.". Light, dark and 390 px menu screenshots |
| File › Export All… (`backups.spec.ts`, menu export test) | With 601 documents, clicking the `export.all` menu item (folder picker stubbed) shows the window's export pill with "Exporting n of 601…" and its progress bar and no second pill; Cancel ends it with "Export stopped. …"; with one document left the next export's summary pill "Exported 1 document to … (2)." has Show in Finder, which logs a `reveal` (`export_all`). Light, dark and 390 px screenshots |
| Reinstall restore (`backups.spec.ts`, reinstall test) | A library backs up one document; the library folder is deleted (backups kept) and the app relaunched on the same userData: the stubbed sheet is "Restore your documents from the <d> <Mon> backup? \| TinyDocy found 1 document in …TinyDocy Backups. \| Restore · Start Empty"; Restore brings the document back, the window shows the Library (no "Couldn't open" for the old remembered id) and announces "Restored 1 document from the <d> <Mon> backup.". Light, dark and 390 px screenshots |
| File operations (`file-ops.spec.ts`, P2.8b) | The native dialogs are stubbed from Playwright in main (`dialog.showOpenDialog`, `showSaveDialog`, `showMessageBox` on the `electron` module). Import… in the sidebar imports a Markdown file (front matter title and tags, a `javascript:` link kept as text) and opens it; a mixed pick imports the `.txt` and the report sheet (IM1) lists the `.docx`; Export as TinyDocy Document… writes a `TINYDOC2` file and the pill's Show in Finder logs a `reveal`; Export as Markdown… writes front matter; importing that `.tinydoc` again asks "This is a backup of …" (Open Current imports nothing, Open as Separate Copy adds one); `shell.reveal` takes the library but never a path. A `.md` that makes Tiptap's Markdown tokenizers crawl (`"*a "` × 300,000) is stopped by the import worker's 20 s timeout and reported, while the window answers within 1 s throughout. A `.md` passed in `argv` (Open With) is imported and opened. A copy of the library placed in `daily/` as yesterday's shows in Daily Snapshots… as a read-only preview without today's edit; Restore This Version (P2.9b) brings yesterday's content back and the pill's Undo brings today's back. `DESIGN_SHOTS=<dir>` adds the light, dark, 1280 px and 390 px screenshots |
| Import engine (`import-engine.spec.ts`, IM1) | Fifteen picked files (twelve linked notes, the image one uses, a 2 MB `.md`, a `.pdf`) show the preflight sheet ("Import 15 files?", 12 documents, 1 image used by them, 2 files will be skipped); Import ends on the report sheet (12 links between notes kept as text, a dropped property, the `.pdf` and the oversized file listed); the first note opens with its highlight, footnote number, callout title, the image and a Notes heading; importing the same files again says "12 of these were imported before" and skips them by hash; one file imported before shows the Open It / Import Again sheet. A Word file (`tests/helpers/docx-fixture.ts`, IM3) imports with its title, heading, bold text, footnote number and Notes section, table, image and link as text (its `javascript:` address removed); the report counts its one comment. An Obsidian vault folder (IM2) shows "Import 3 files from “Vault”?" and lands in a new "Vault" folder with its `Notes` subfolder, its `![[pic.png]]` found in `attachments/`, and a symlink to a file outside the vault never imported; a zip of a folder imports into a folder named after it with the done pill; a zip bomb is refused ("“Export.zip” is too large to import.") with nothing written. A 201 MiB zip (sparse) is refused on its size alone ("It holds more than 200 MB."), on every OS; on Linux a 190 MiB zip crosses to the window in one reply and imports its note. 300 longer files: the progress pill's bar reads "N of 300", Cancel shows "Import stopped." and Move Them to Trash empties what came in, with Undo. `DESIGN_SHOTS=<dir>` saves each sheet in light and dark at 1280 and 390 px |
| Images in exports (`export-images.spec.ts`, P2.8+) | A pasted image is stored as an asset; ⋯ › Send a Copy ▸ Markdown writes `Trip.md` and `Trip-images/1-<hex8>.png` (the stored bytes, a relative link), Web Page writes one `.html` with the image as a data URL and no `asset:` ref, Copy as Markdown puts the body on the clipboard with the `asset:` ref, and TinyDocy Document writes `TINYDOC2` that imports back (Open as Separate Copy) as a new document drawing the same `app://tinydocy/_asset/<hex>`. A narrow window's phone bar reaches the same items in the Text format sheet. The pure parts (main's image gathering, the folder and its names, HTML data URLs, `.tinydoc` assets verified on read, an import's assets handed to the worker, Share…) are unit tested in `tests/unit/desktop/shell/file-ops.test.ts`; `export-round-trip.test.ts` runs export → import into an empty library on the real engine. `DESIGN_SHOTS=<dir>` adds the Send a Copy shots |
| File › Send a Copy (`file-send-copy.spec.ts`, P2.8+) | The application menu clicked as the OS would (`MenuItem.click` with the window): with a document on screen, File › Send a Copy ▸ is enabled (Share… only on macOS) and Print… is on `CmdOrCtrl+P`; Markdown… and Web Page… write their files through the stubbed save dialog and show the export pill, Copy as Markdown fills the clipboard, Print… calls `window.print` once; with the Settings window focused (stood in for with `getFocusedWindow` and a `browser-window-focus` event, since hidden windows can't take focus) both are disabled and come back on the document window; with Trash on screen, Send a Copy, its items and Print… are disabled. The template per OS and the intents are unit tested in `tests/unit/desktop/shell/menu-template.test.ts` and `tests/unit/components/window-chrome.test.ts` |
| Onboarding (`onboarding.spec.ts`, OB1) | With `TINYDOCY_ONBOARDING=on` (the other specs run with it `off`): the first run shows the welcome sheet over the teaching Playground (filled, with its bundled image) with Start Writing focused; Start Writing opens "Untitled" with the caret in its title; the Playground keeps its sidebar row and stays out of the Library tree; the page requests nothing outside `app://tinydocy/`; a relaunch shows no sheet. Esc is Explore (caret at the first section); Document › Reset Playground… asks with Cancel focused, puts the original back, and ⌘Z brings the changed title back. `DESIGN_SHOTS=<dir>` takes the light, dark, 1280 px and 390 px shots |
| Shortcut sheet and hints (`onboarding.spec.ts`, OB2) | ⌘S shows "TinyDocy saves as you type." once; ⌘/ opens the shortcut sheet with the desktop's rows (New document, no tab keys); Help › Keyboard Shortcuts (`app.menuIntent`) opens it too |
| What's New pill (`onboarding.spec.ts`, OB3) | After a first run the library records the version; with `last_seen_version` set one minor lower, the next launch shows "TinyDocy is updated to X.Y." 10 s in, without taking focus, and its What's New opens the What's New window; the version is recorded again |
| Templates (`templates.spec.ts`, TM1) | Document › Save as Template… with the name filled in ("Enter a name." when empty), the pill; the template never joins the Library tree; File › New from Template… opens the picker on its filter with Your templates and Starters, the preview filled for today, Enter creates the document with `{{date:iso}}` filled; a starter from the keyboard (the journal's title is today's date); Manage Templates opens a template with its notice. `DESIGN_SHOTS=<dir>` takes the picker light, dark and 390 px |
| Library gaps (`library.spec.ts`) | A document in Trash reopened at launch with the library down (`TINYDOCY_TEST_LIBRARY_DOWN=1`: main refuses every `index.*` call as `library_unavailable` until `globalThis.__tinydocyLibraryUp()`, so the window's first load fails and nothing lists it) shows the Trash notice, is never `contenteditable="true"` (a `MutationObserver` from before it mounts) and keeps its text after typing; a normal document reopened the same way takes keystrokes at once and is editable in the frame it mounts (under 50 ms after mount, printed as `[#480]`; 0.0 ms locally) (#480; against `main`'s renderer the Trash case fails: no notice, editable); a window whose first load failed (the renderer's `[library] reload refused: library_unavailable`) loads its library on the next scheduled try once `__tinydocyLibraryUp()` brings it up: the sidebar fills, the Trash notice names the document from the lists, and Restore from the Trash list's context menu puts it back in the tree, editable (#516; against a renderer without the retry the sidebar stays empty); renaming from one window a document another window holds renames it in the holder, with no window brought forward; a reload reopens the document the window showed, not its first; after a renderer crash main keeps that document claimed for the window (Open in New Window from another window focuses it); at 390 px the status pill is one line and clears the search field and the Trash row; `DESIGN_SHOTS=<dir>` also takes the pill's light and dark shots |
| Derive queue (`derive.spec.ts`, LK4a) | A library seeded headlessly before launch (never-derived rows, as an import or restore leaves them; `tests/helpers/stale-library.ts`) gets its titles in the tree, its headings in `index.searchHeadings` and its Linked from rows (read back with the engine after quit) from the library window's derive worker, with no document opened; a `derive.put` for a document main didn't hand that window is `forbidden` and logged (SEC-003); refusals reach the renderer with their codes (`invalid_argument` from the guard, `library_too_new` from a newer library's storage) |
| Document links (`links.spec.ts`, LK2) | ⌘K links a second document and, through ⇥, its section (headings from `index.docHeadings` once the derive queue has read them); ⌘-click follows to the section; Back (⌘[ / Alt+←) returns with the caret in the link; `[[trav` + Enter links from the text (LK3); nothing reaches `external_open`. Copy Link to Document puts `<a href="tinydocy:doc/…">Title</a>` on the clipboard and pasting it makes a link |
| T22 typing (`derive-typing.spec.ts`, opt-in) | `T22_TYPING=1` (`T22_ROUNDS`, default 3): per-key p95 while 1,000 `library-10k-linked`-shaped documents drain, focused (250 ms duty cycle) and unthrottled, against the same library already derived, plus a second idle run as the noise floor; prints one `[t22]` JSON line. A measurement for a quiet machine, never a gate |
| Version history (`versions.spec.ts`, P4.8) | Save Version… names the document as it is; Version History… (row menu) previews only that version, read-only; Restore This Version keeps the current text as an automatic version, then restores the named one as one step, and the pill's Undo brings the later edits back; versions survive a relaunch (`versions.list`). A document with a stored `remote` update (seeded headlessly) shows the Updated dot, with "Updated" in its accessible name, until it is opened. Unit: the Updated marker's storage (`tests/unit/desktop/storage/updated-marker.test.ts`: `remote_changed_at` through compaction, the open time stamped on close and on a lost renderer), the channels (`version-channels.test.ts`), the dialog's words and the marker rule (`tests/unit/components/version-history.test.ts`). `DESIGN_SHOTS=<dir>` adds the dialog and marker shots |
| Images (`images.spec.ts`) | A document seeded through the bridge with a stored `data:` image converts to an `asset:` ref when it opens, renders from `app://`, and ⌘Z doesn't bring the data URL back. A pasted PNG is stored by the worker under `<library>/assets/<ab>/<hex>`, inserted as an `asset:` ref with `alt=""`, drawn from `app://tinydocy/_asset/<hex>` (`image/png`, `nosniff`, immutable caching) and drawn again after a reload; malformed and traversing `/_asset/` paths are 404; `asset.put` refuses SVG; no request leaves the app origin |
| Remote images (`remote-images.spec.ts`, OF2 follow-up) | A document seeded with two images on a local server (it counts every request; `TINYDOCY_REMOTE_IMAGES_ALLOW_HOST=<host:port>` lets main fetch from that one authority, every other loopback address stays refused) opens with the banner and two placeholders and the server gets nothing: `/_remote/` answers 403 before any fetch, and the CSP refuses an `<img>` pointing at the server (`img-src`). Load fetches that one image through main and draws it from `app://`; Load Images saves the consent, loads the other, and the document reopens with both and no banner. A reload forgets a one-image Load. The page never requests the server itself. An image whose server redirects to a refused target (another loopback port, `localhost.`) fails and that server gets nothing; another window's request with this window's `/_remote/` token is cancelled. Main's address rules (ranges, names, the resolver with a fake lookup, redirects and caps against local servers) are unit tested in `tests/unit/desktop/shell/remote-image-net.test.ts`. `DESIGN_SHOTS=<dir>` adds the banner shots |
| Offline (`offline.spec.ts`) | A whole session with Chromium's net-log on, a YouTube URL and a remote image pasted (both stay placeholders): no host off the machine (exact allowlist: Chromium's IPv6 route probe `[2001:4860:4860::8888]`, which sends nothing, and Windows' `wpad` lookup), nothing unparsed, no `gvt1.com`, no YouTube or image host, while spellcheck is on (Linux: the bundled dictionary loaded, #100) and no spellcheck download was tried; hosts go to `netlog-hosts-<os>.json` |

**Two flavors.** `bun desktop/build/build.ts` builds the **release** flavor (no test hooks, `wss:` sync URL; the installers, with the inspect fuse off). `--flavor test` keeps the hooks (`desktop/main/test-hooks.ts`) and is packaged unpacked with the inspect fuse on; the specs and `self-test.ts` run against it. The installed release app gets `check-fuses --inspect off` and `release-smoke.ts`: it starts with its real userData, opens its library, refuses a second instance's `tinydocy://local/<uuid> --inspect=9229`, opens no inspector on 9229, and closes gracefully. On Windows the close is `taskkill` without `/F`, which needs a visible window to post WM_CLOSE to, so the smoke first waits (up to 30 s) for one: with a deep link the window opens only after storage confirms the document, which on a cold runner can be after `library.sqlite` appears. It prints `taskkill`'s answer and fails if no close was sent, and when the app doesn't exit it prints the process state (`Responding` false is a hung main thread; a window handle means the close never reached it).

It runs in `.github/workflows/desktop-shell.yml` (every pull request that touches the shell and is not a draft, the merge queue, nightly, on demand; `Desktop shell (gate)` is the check the ruleset requires) against the unpacked **test-flavor** app on `macos-26`, `windows-latest` and `ubuntu-24.04`; that is where it is verified. Never run it locally with visible windows. On a desktop, set `TINYDOCY_HIDDEN=1` (no window, no Dock icon); the commands below are the CI steps (also run that way on an Apple silicon Mac):

```bash
NEXT_PUBLIC_HOCUS_URL=ws://127.0.0.1:1234 bun run build:desktop
bun desktop/build/build.ts                       # dist/desktop-app
bun -e 'require("electron")'                     # fetch the Electron binary once
TINYDOCY_HIDDEN=1 CI= bun playwright test -c playwright.electron.config.ts
```

Without `TINYDOCY_EXECUTABLE` it runs `electron dist/desktop-app`; set it to an installed binary to test that. The specs start Hocus on port 1234 (the port the renderer was exported with), so nothing else may hold it: another session's `bun run hocus` on the default port clashes. To use another port, export the renderer with `NEXT_PUBLIC_HOCUS_URL=ws://127.0.0.1:<port>`, stage with the same variable, and run the specs with `E2E_HOCUS_PORT=<port>`.

The same workflow also checks, per OS: `desktop/build/check-fuses.ts` reads every fuse out of the installed binary; `desktop/build/check-licenses.ts` finds every third-party licence notice outside `app.asar`, in `<resources>/licenses/` (#100); on Windows, the `tinydocy://` handler the app registers on its first start runs the installed exe and ends with `"%1"`; `desktop/build/self-test.ts` starts the installed app (and on Linux the AppImage) once with `TINYDOCY_QUIT_AFTER_READY=1` and requires a ready library and a clean exit; a failure says what ended the app: its own 120 s limit (`timed out`), a signal from elsewhere (`killed by SIGKILL`), or the exit watcher, when `exit-watcher.log` is in its temporary userData. The pure parts (guards with a seeded fuzz, `argv` filter with a fuzz, registry, `doc-handlers`, storage supervisor, quit coordinator, CSP, the Tiptap style hash, the menu and context-menu templates and the per-OS window options) are unit tested in `tests/unit/desktop/shell/`; `tests/unit/ci/import-boundaries.test.ts` covers main, the preload and `desktop/shared`, and `tests/unit/ci/electron-pins.test.ts` keeps every Electron pin equal.

## Layer 3: Soak Tests (Playwright, long-running)

Sustained editing sessions that detect memory leaks, latency degradation, and schema corruption over time. Documents use realistic content (paragraphs, bullet lists, ordered lists, task lists, code blocks, blockquotes per section).

```bash
make test-soak-collab-quick   # 30s, 3 users — fast verification
make test-soak-quick           # 5 min single-user
make test-soak                 # full suite (30 min)
```

### Single-User Soak (`soak.spec.ts`)

1. Runs 2 scripted journeys (typing + structural edits, filter lifecycle)
2. Warm-up phase with stochastic bot
3. Sustained editing with memory sampling every 30s
4. Reports: JS heap growth, p50/p95 latency, action counts, error count
5. Writes JSON report to `test-reports/soak-report-{timestamp}.json`

#### Soak journeys

Each journey records keyboard events through Event Timing, which reports
only events of 16 ms or more, so a p95 is the p95 of the slow tail and a
few heavy events decide it. Each event is tagged with the journey step it
fell in, and the five slowest are logged with their input delay, processing
and presentation times.

| Result | Events | p95 under |
|--------|--------|-----------|
| `typing-and-structural` | Typing, Enter, heading level, undo/redo | 100 ms |
| `filter-lifecycle typing` | Typing in the document while a filter is active | 100 ms |
| `filter-lifecycle commands` | Mod+Shift+F (open the bar) and Enter (commit a filter) | 200 ms (INP "good") |

Commands and keystrokes are different interactions, so they are judged
apart; typing keeps 100 ms. The split comes from the nightly (2026-11-22, PR
#165): the filter journey's p95 swung between 64 and 168 ms on one commit.
Its six heaviest events were always the bar shortcut (three keydowns in one
frame) and the three commits. Each re-renders the whole editor shell (the
toolbar about half of it, plus all 50 outline rows), costing 90–170 ms under
`next dev` on a GitHub runner; typing in the same journey stayed at 40–72 ms.
Moving the filter state out of the shell is the tracked fix for those
commands. Clear is a click, which the observer does not record.

### Multi-User Soak (`soak-collab.spec.ts`)

1. User 0 seeds a rich document, waits for rendering
2. Users 1..N-1 join sequentially (each verifies initial sync)
3. All N users run stochastic bots concurrently
4. Schema invariants checked every 60s per user
5. Final convergence assertion: all N documents must be identical

**Environment variables:**

| Variable | Default | Description |
|----------|---------|-------------|
| `SOAK_DURATION` | `1800000` (30 min) | How long bots run |
| `SOAK_HEADINGS` | `200` (single) / `20` (collab) | Document heading count |
| `SOAK_USERS` | `3` | Number of concurrent browser users |
| `SOAK_WARMUP` | auto (30s if &lt;10 min, 120s otherwise) | Warm-up duration before memory baseline |
| `SOAK_MEMORY_GROWTH_LIMIT` | `50` | Max heap growth % before fail (single-user soak) |

## Layer 4: Yjs Soak Scenarios

Targeted tests for collaboration-layer resilience.

```bash
make test-yjs-soak
```

### Reconnection Recovery (`reconnection.spec.ts`)

Spawns a dedicated Hocuspocus instance on port 1235 (`bun run hocus`), types content, kills the server, restarts it with SQLite persistence, and verifies no data loss. Uses `window.__HOCUS_URL` to redirect the editor's WebSocket.

### Rapid Tab Switch (`rapid-tab-switch.spec.ts`)

Creates multiple tabs via the tab bar UI, switches between them 20 times, types in each, and verifies content persists. Exercises the Y.Doc cache lifecycle in `useYjsDocument`.

### Schema soaks (standalone Bun scripts)

Two smart toolbar ship gates, run nightly (`color-soak` and `mixed-version`
jobs). They need no browser and no Next.js: start Hocuspocus first
(`make dev-hocus`, or `bun run hocus` on another port with
`HOCUS_ALLOW_ISOLATED_TABS_DOCS=1`), then run the script. With
`SOAK_HOCUS_LOG` pointing at the server's log, each also fails on any
`ws_unknown_schema_name`, `ws_update_too_large`, `document_store_rejected`,
`ws_throttle_ban`, `editor_root_swept`, `document_store_refused_unloadable`,
`document_store_dropped_pending`, `map_entry_split_repaired` or
`map_entry_collected` line written
during the run.

```bash
make dev-hocus > hocus.log 2>&1 &
SOAK_HOCUS_LOG=hocus.log bun run test:soak:color            # 3,000 toggles
COLOR_SOAK_TOGGLES=50000 MAX_DOC_SIZE_BYTES=8388608 bun run test:soak:color
SOAK_HOCUS_LOG=hocus.log bun run test:soak:mixed-version    # 30 rounds per phase
```

**Alternating colour soak (`color-mark-soak.ts`, spec §7 abuse soak).**
Three clients toggle `textColor`, `highlight` and `fontSize` on and off
(token values only, the Yjs format calls y-prosemirror makes) on
overlapping ranges of four shared paragraphs. It fails unless every client
and a late-joining verifier (after the document unloads, so it reads the
stored copy) hold identical state; no document was refused (`4422`
`schema_rejected`, `4413` `document_too_large`); the document fits the real
editor schema and the mark allowlist; the state stays under
`MAX_DOC_SIZE_BYTES` at every checkpoint; and growth per toggle in the
second half is at most 1.5× the first half's. Yjs keeps a tombstone for each
removed format run, so the state grows linearly, about 20–23 B per toggle:
50,000 toggles reach about 1.1 MB, past the 1 MiB default cap, so the
nightly job runs server and script at production's 8 MiB
(`MAX_DOC_SIZE_BYTES=8388608`). The cap is the only bound on this growth.

| Variable | Default | Description |
|----------|---------|-------------|
| `COLOR_SOAK_TOGGLES` | `3000` | Total toggles (nightly: `50000`) |
| `COLOR_SOAK_CLIENTS` | `3` | Concurrent clients (at least 2) |
| `COLOR_SOAK_BATCH` | `5` | Toggles per Yjs transaction |
| `COLOR_SOAK_RATE` | `1000` | Toggles per second, all clients (`0` = unpaced) |
| `COLOR_SOAK_SEED` | time | PRNG seed, printed; set it to replay a run |
| `COLOR_SOAK_URL` | `ws://127.0.0.1:1234` | Hocuspocus WebSocket URL |
| `MAX_DOC_SIZE_BYTES` | `1048576` | Size cap; give the server the same value (`make dev-hocus` alone runs at `8388608`, so the script's default is stricter than the server) |

**Mixed-version soak (`mixed-version-soak.ts`, spec §3.1 N+1 ship gate).**
`HOCUS_MIN_CLIENT_SCHEMA` stays unset (log-only by env), but the built-in
`SCHEMA_FLOOR = 2` makes the effective minimum 2, so the script encodes the
behaviour the design specifies for that:

- **pre-N** clients (no `schema` parameter, and `schema=1`; no new marks)
  get `client_outdated` on the document while the tab list on the same
  socket still syncs. They keep typing and deleting blocks in their device
  copy; none of it may reach the server, and their socket may not be reset
  (`4205`).
- a **release N** editor (`schema=2`, schema without `textColor`/`fontSize`)
  is admitted and must stay editable through the text phase (no unexpected
  freeze), then freeze (`onInvalidContent`, schema guard `outdated`) when the
  N+1 marks arrive and send nothing more.
- the **N+1** editor types and writes colour and size, and never freezes.

The stored copy must keep every seeded block, all text typed before the
freeze and the N+1 marks, contain nothing from the pre-N or frozen N
clients, and fit the editor schema. The nightly job runs it with throttle on.

| Variable | Default | Description |
|----------|---------|-------------|
| `MIXED_SOAK_ROUNDS` | `30` | Edit rounds per phase, text then marks (nightly: `300`) |
| `MIXED_SOAK_URL` | `ws://127.0.0.1:1234` | Hocuspocus WebSocket URL |

## Layer 5: Load Harness (standalone Bun script)

Headless N-client Yjs convergence test — no browser required. Clients use Bun's built-in `WebSocket`. CLI args override env vars (industry pattern: k6 `K6_*`, Benchmark `BENCHMARK_*`).

```bash
make test-load                                              # 100 clients, 30s, distributed
make test-load LOAD_CLIENTS=50 LOAD_DURATION=10000          # env vars
bun tests/load/yjs-load-harness.ts --clients 50 --duration 10000 --scenario conflict
```

| Variable | Default | Description |
|----------|---------|-------------|
| `LOAD_CLIENTS` | `100` | Concurrent Yjs clients |
| `LOAD_DURATION` | `30000` | Steady-state duration (ms) |
| `LOAD_RATE` | `2` | Operations/second per client |
| `LOAD_SCENARIO` | `distributed` | `distributed` or `conflict` |
| `LOAD_URL` | `ws://127.0.0.1:1234` | Hocuspocus WebSocket URL |

Phases: connect → seed (realistic document with paragraphs, lists, task lists) → warm-up → steady-state editing → drain → byte-level + JSON-level convergence verification → structured report.

Each client gets a unique identity token (`load-client-{i}-{docId}`).

## CI (GitHub Actions)

`.github/workflows/ci.yml` runs on every pull request, in the merge queue (`merge_group`) and on pushes to `main`. A newer push to a pull request cancels its older run; a run on `main` is never cancelled once started, so each one can deploy:

| Job | Runs |
|---|---|
| Changed files | Pull requests: decides whether the browser suites run (not on a draft; not when only docs or Markdown changed, from `gh api .../pulls/N/files`). Every run: reads the shard timings from the latest green push run on `main` |
| Lint, typecheck, unit tests, build | `bun audit`, `bun run check`, `bun run lint`, `bun run typecheck`, `bun scripts/unit-tests.ts` (unit tests in parallel, then the clock-budget files serially), `bun run build`, the editor and library chunk fences for the default build, no desktop-only code in the web build (`scripts/check-web-build.ts`) |
| Bundle fences (production flags) | `cp deploy/production.env .env.production.local` (as `scripts/deploy.sh` does), `bun run build`, then the editor and library chunk fences and `scripts/check-web-build.ts`, each with `--production-flags` (`scripts/production-flags.ts`), on a runner of its own; required since 2026-12-08 (#475) |
| Playwright shard 1/4 … 4/4 | `make dev`, a warm-up request per page, the library harness (`tests/harness/library/serve.ts`), then `bun scripts/e2e-shards.ts plan N/4` and `CI= bun playwright test --project=chromium --project=library --test-list=<shard files> --retries=1` with a blob report |
| Playwright perf (typing budget), Playwright perf (features) | the same servers, each on a runner of its own, then `CI= bun playwright test --project=perf --no-deps --retries=1` (one worker): `performance.spec.ts` and `toolbar-perf.spec.ts` with `--test-list`, and every other perf spec with `--test-list-invert` of the same list, so a new perf spec lands in features |
| Desktop renderer (export and local) | not required: `bun run build:desktop`, the `desktop` project on the served export, then the `local` project over the dev bridge (`next dev` on port 3926, no retries) |
| Playwright (Chromium) | a required check: merges the blob reports (`bun playwright merge-reports --reporter=github,html`), then passes only if every shard and both perf jobs passed, or they were skipped for a draft or docs-only pull request |

- **Required checks:** the `main` ruleset requires `Lint, typecheck, unit
  tests, build`, `Playwright (Chromium)`, `Bundle fences (production flags)`
  and `Desktop shell (gate)` (from `desktop-shell.yml`); keep these names,
  and every shard and perf job behind `Playwright (Chromium)`. `tests/unit/ci/ci-workflow.test.ts`
  checks the job names, the shards, the gate's `needs` and runs the docs-only
  and verdict scripts. Merge queue setup: `docs/operations/deploy-runbook.md`.
- **Draft pull requests:** while a pull request is a draft, `Changed files`
  skips the shards, perf and the desktop job, and `Playwright (Chromium)`
  passes with a notice; the checks job still runs. Marking it ready for
  review (`ready_for_review`) starts the full run. Open pull requests as
  drafts until they are ready, so the shared runners go to the ones about to
  merge; run the suites locally meanwhile.
- **Docs-only pull requests:** when every changed path is under `docs/` or is
  a Markdown file, and none is under `desktop/`, the same jobs are skipped
  and `Playwright (Chromium)` passes with a notice.
- **Fails closed:** a skip passes only on a `pull_request` run with one of
  those two reasons. In the merge queue, on `main` and in manual runs every
  suite always runs, and `Playwright (Chromium)` fails if any was skipped.
- **Shards:** `scripts/e2e-shards.ts` packs the `chromium` and `library`
  spec files into four shards by duration (longest first, into the
  least-loaded shard; a new spec counts as the median), from per-file
  seconds that `Playwright (Chromium)` publishes as the `e2e-timings`
  artifact on green pushes to `main` only, each file averaged half and half
  with the timings that run packed by (one run's noise, such as a spec
  taking twice as long on a slow runner, moves the plan only halfway). The `Changed files` job reads them
  once, so every shard packs the same plan; without usable timings (none
  yet, expired after 30 days, or invalid) every shard uses Playwright's own
  `--shard=N/4`. Each browser job logs its runner's CPU before the suites.
  To run one shard locally: `CI= bun playwright test --project=chromium
  --project=library --shard=2/4`, or plan it from a timings file with
  `bun scripts/e2e-shards.ts plan 2/4 e2e-timings.json list.txt`.
- **Shard balance:** Playwright's own `--shard` gives each shard a
  contiguous range of spec files sized by test *count*, so the specs with
  slow tests (palette, selection-bubble, paint-format, slash-menu,
  outline-overlay) shared shard 2, which ran 1.5–2.5 min longer than the
  others on any CPU (A/B on #155). Splitting a spec into adjacent files
  does not help (its tests keep their positions), renamed files and
  `PWTEST_SHARD_WEIGHTS` drift or may vanish, so the shards are packed by
  measured time instead. The runner's CPU still varies shard times by
  about 40% (Intel Xeon 6975P vs AMD EPYC 7763).
- **Unit tests in parallel:** `bun scripts/unit-tests.ts` runs every unit
  file with `bun test --parallel` (about 26 s on CI against about 110 s
  serially), then the files that read the clock and assert a budget
  (`SERIAL_FILES`) serially, so no other file competes for the CPU.
  `tests/unit/ci/unit-tests.test.ts` fails when a unit test with a
  wall-clock budget is missing from that list. If the parallel runner
  misbehaves, set the repository variable `UNIT_SERIAL=1`
  (`gh variable set UNIT_SERIAL --body 1`) and CI runs every file serially,
  as `bun run test` does locally; delete the variable to go back. Before
  this ran in CI, a parallel shadow run matched the serial one file by file
  on 6 of 6 runs.
- **Nightly checks of the parallel run:** the nightly `unit-runs` job runs
  the unit tests fully serially and as CI runs them, and
  `scripts/compare-unit-runs.ts` compares the JUnit reports file by file; a
  file whose passed, failed or skipped count differs fails the night.
- **Stress probe:** `bun run test:stress` runs nightly (`unit-runs`), with
  `continue-on-error`. It measures transaction time, so a slow shared runner
  can miss its threshold without the code being wrong.
- **Retries:** a test that passes on retry is listed as "flaky" in the
  Playwright summary; treat that as a bug to fix, not a pass (see "Flake
  policy" below).
- **On failure:** each failing test is annotated at its file and line, the
  merged HTML report is uploaded as `playwright-report`, and each failed
  job's `test-results/` and dev-server log as `e2e-results-shard-N` or
  `e2e-results-perf`.
- **Nightly, not per PR:** `.github/workflows/nightly.yml` runs the `pwa`
  project against a production build, the Yjs soak, the quick multi- and
  single-user soaks, the load harness (both scenarios) and the two schema
  soaks (50,000 colour toggles; mixed versions) every day at 03:41
  and 08:00 UTC, or from Actions → Nightly → Run workflow. Run the layer locally before
  merging a change it covers.
- **Desktop:** `desktop-shell.yml` builds the unsigned internal installers on
  three OSes, installs them and runs the `electron` project (see "Desktop
  shell" above). It runs on every pull request, but its `Changed files` job
  builds only when the pull request is ready for review and touches one of
  the shell's paths (the list in its Decide step); the merge queue, nightly
  and manual runs always build. `Desktop shell (gate)` always runs and fails
  closed like `Playwright (Chromium)`;
  `tests/unit/ci/desktop-shell-workflow.test.ts` runs its decision and
  verdict scripts. `desktop-smoke.yml` (D-A12) and `desktop-storage-soak.yml`
  run on pull requests that touch them. Nightly calls all three.
- **Extension update PRs:** the scheduled `@docs.plus` update workflow starts
  CI on its branch itself (`gh workflow run ci.yml`), because pull requests
  opened with the workflow token start no workflows.
- **Dark web Settings dialog (W13):** `tests/unit/ci/web-settings-gate.test.ts`
  reads the source: the dialog's `import()` appears only in its three entry
  points, each as the true branch of the inline `NEXT_PUBLIC_WEB_SETTINGS`
  build gate; `window.__TINYDOCY_WEB_SETTINGS` is read only outside
  production; every inline copy of the runtime gate and of the load-failed
  line equals `webSettingsOn()` and `SETTINGS_LOAD_FAILED`. On the build
  itself, `scripts/check-editor-chunk-size.ts` fails a flag-off build that
  contains a dialog-only string (`WEB_SETTINGS_ONLY_STRINGS`, tested in
  `tests/unit/scripts/check-editor-chunk-size.test.ts`).
- **Workflow rules:** `tests/unit/ci/workflow-permissions.test.ts` checks every
  workflow file. Each workflow needs a read-only default token, explicit
  per-job permissions, `persist-credentials: false` on checkout, and actions
  pinned to commit SHAs. Every job in a workflow that runs on `pull_request`
  or `merge_group` must have explicit read-only permissions. A job that uses
  secrets (`secrets.X`, `secrets['X']`, `toJSON(secrets)`; not the job
  token) must name an environment, no workflow-level `env` or `defaults`
  may hold one (every job inherits them), and a job that uses secrets or names an
  environment installs nothing (plan P3.1): its actions come from an
  allowlist (`actions/download-artifact`, `actions/upload-artifact`; P3.2
  adds its signing actions there by name), it runs no container or service
  containers, and its shell runs none of the listed installs (Bun, Node, pip,
  system package managers, `dotnet tool`, `nuget`, `Install-Module`, piped
  `curl | sh`). It may fetch a file in one step only, checked against a
  pinned SHA-256 in that step's env. Each pattern has a self-test.
- **Desktop release:** `tests/unit/ci/release-desktop-workflow.test.ts` (Q12)
  checks that `desktop-v*` tags start only `release-desktop.yml` and web
  `v*` tags only `release.yml`, with a matcher for GitHub's tag filters; that
  the signing job alone holds secrets, in the `desktop-release` environment,
  for tag runs only; and runs the workflow's version and signing-credential
  scripts (a malformed tag fails; no credentials reads "unsigned"; set
  credentials fail closed until P3.2's steps exist). It also pins Bun
  installs without the Actions cache, the renderer manifest's hash passed
  as a job output (`sha256-manifest.ts check --expect`), artifacts
  downloaded by name, and the tag compared with the SHA of
  `refs/heads/main`. For signing (P3.2) it covers:
  - the all-or-none credential rule, with each credential missing on its own;
  - every signing step running only for its OS and only with credentials;
  - Windows in two passes: the unpacked app and the harvested NSIS
    binaries signed before the no-secrets installer build, which swaps
    them in through `desktop/build/windows-sign-hook.mjs`, installs the
    result and checks every installed binary
    (`tests/unit/desktop/shell/windows-sign-hook.test.ts` covers the hook:
    harvest, swap, and refusing a changed or unknown file);
  - only the Windows signing jobs holding an OIDC token, `sign-mac`
    read-only;
  - every Windows hand-over checked against a job-output hash: it runs the
    input checks on sample folders, and a changed tree, a missing hash, an
    extra or edited harvested binary, a changed installer, a second
    executable or another version's installer each fail;
  - the Windows signing client fetched (pinned version and SHA-256,
    Microsoft Authenticode) before `azure/login`, the only Azure action;
  - the signer variables set only on tag runs;
  - the one entitlement;
  - the update-manifest rewrite in `release`, only for files whose bytes
    changed (sums, sizes, dropped block maps; unchanged files and their
    block maps untouched; an unknown file failing);
  - on macOS only, the real signing script signing a tiny app inside a DMG
    ad hoc (about 15 s; skipped on Linux CI).

  It runs the release job's `Write SHA256SUMS` step on a
  sample folder (skipped where `sha256sum` is missing), checks that it fails
  closed on an empty folder, a subdirectory or a symbolic link, and that
  both attestations cover exactly the files it lists. `lib/desktop-release.ts` and
  `scripts/desktop-web-release.ts` (B3: `SHA256SUMS` → `lib/desktop-release.json`,
  refusing a checksum mismatch, a missing file, a link, another version's
  installer (stable never takes beta files), a partial set without
  `--allow-partial`, CRLF sums, impossible dates, dry runs and internal
  builds) have unit tests in `tests/unit/lib/` and `tests/unit/scripts/`.
  `scripts/desktop-sbom.ts` (CycloneDX from `bun.lock`) and
  `scripts/sha256-manifest.ts` (the renderer manifest) have unit tests in
  `tests/unit/scripts/`.

## Generated fixtures and the nightly streak

Large fixtures are generated from a seed at test time, never committed (test
strategy §3, Q1). `bun scripts/fixtures/generate.ts --list` names the sets
and the ones still waiting on unmerged work.

```bash
bun scripts/fixtures/generate.ts --set library-1k --seed 42 --out "$TMPDIR/fx"
bun scripts/fixtures/generate.ts --set doc-rtl,hostile --out "$TMPDIR/fx"   # seed: --seed, then SEED, then 42
bun scripts/fixtures/generate.ts --cache-key                               # actions/cache key: a hash of the generator sources
```

- The seed is printed first; `SEED=<n>` replays a run. Each set lands in
  `<out>/<set>/` with a `manifest.json` (sha256 per file; a logical summary
  for libraries, whose SQLite bytes vary run to run). A set folder that
  already holds files is refused; `--force` empties it first.
- `FIXTURES_FULL_SIZE=1 bun test tests/unit/scripts/fixtures.test.ts` also
  replays the slow full-size sets (12 MP photos, `library-1k`,
  `library-10k`); it is off by default.
- `doc-images` photos are PNGs with an `eXIf` block (no JPEG encoder is in
  the tree); a JPEG-only EXIF path is covered by the structural JPEG in
  `exif`.
- Libraries are written through the storage engine's own API. Images join
  `library-1k` with the asset store (P2.6b).
- Document generators take an optional seeded `random`
  (`generateLargeDocument(n, { random })`); callers that pass none keep
  `Math.random`.

`bun scripts/nightly-streak.ts` prints the §1.6 streak per gate as Markdown,
for the pinned streak issue (read-only `gh run list` / `gh run view`; the
owner pastes the output). A gating job counts towards a gate when its name
contains the gate's label (`T1–T8`, `T16–T18`, `T9–T15`, `T19`,
`library-soak`), and a set passes only when every job carrying its label
finished `success`; a label no job carries yet reports the gate as not
running. A new step in a gating workflow must be classified as setup
(`SETUP_STEPS` in the script) or test (`TEST_STEPS` in its unit test), or
the test fails.

## Projects, rings and the flake policy

Test and release strategy §1.6–§2.1 (Q6, Q17).

### Playwright projects

| Project | Config | What it runs | Where it gates |
|---|---|---|---|
| `chromium` | `playwright.config.ts` | every spec in `tests/e2e` but the ones below | PR, required ("Playwright (Chromium)", 4 shards) |
| `library` | same | the library UI on its Bun harness (`library-sidebar`, `library-links*`, `library-lists*`) | PR, required, sharded with `chromium` |
| `perf` | same | the typing budget and the feature budgets, one worker | PR, required (two jobs) |
| `desktop`, `local` | same | the desktop static export; the desktop renderer over the dev bridge | PR, "Desktop renderer (export and local)", not required |
| `quarantine` | same | only tests tagged `@quarantine` | PR, "Playwright quarantine (non-gating)", never fails |
| `firefox` | same | the chromium suite on Gecko, no phone specs | nightly 03:41, informational until a green week |
| `webkit` | same | the core editing list on Safari's engine | by hand (nightly once Q4 lands) |
| `pwa` | same | offline and the service worker, on a production build | nightly |
| `soak`, `yjs-soak` | same | long single- and multi-user soaks | nightly |
| `electron` | `playwright.electron.config.ts` | the packaged app | "Desktop shell (gate)", required |

Every project but `quarantine` has `grepInvert: /@quarantine/`, so a
quarantined test runs nowhere else.

### Rings

| Ring | Runs | Budget |
|---|---|---|
| PR (required) | "Lint, typecheck, unit tests, build"; "Playwright (Chromium)" (chromium + library shards, perf); "Desktop shell (gate)" | 30 min wall clock, jobs in parallel |
| PR (not required) | "Desktop renderer (export and local)"; "Playwright quarantine (non-gating)" | same run |
| Nightly (`nightly.yml`, 03:41 and 08:00 UTC) | `pwa`, soaks, load harness, schema soaks, `unit-runs`, storage soaks T1–T8, `firefox` (informational) | each job ≤ 60 min |
| Pre-release | signed artifacts on 3 OSes, N-1 → N update, ZAP, the manual list | about 3 owner-hours |

The nightly streak (above) decides the gates; it counts only gating
nightly jobs.

### Flake policy

1. **Retries.** PR Playwright keeps `--retries=1`, `electron` 1. Soaks,
   durability T-cases and property tests get 0: a failure there is
   evidence.
2. **A retried pass is a bug.** Open an issue labelled `flaky` the same day,
   with the trace and the seed.
3. **2 working days** to fix it, or to quarantine it:
   - tag the test or its describe: `test("title", { tag: "@quarantine" }, …)`
     or `test.describe("title", { tag: "@quarantine" }, …)`;
   - add an entry to `tests/quarantine.ts` (`spec`, `title`, `issue`,
     `since`, `until`).
   It then leaves every gating project and runs only in the non-gating
   `quarantine` project and CI job, whose job summary lists each entry with
   its issue, its expiry (days left, or **EXPIRED** with a warning
   annotation) and this run's outcome. Run it locally with
   `CI= bun playwright test --project=quarantine`.
   - Only specs the `quarantine` project runs can be quarantined: the
     chromium suite's. Library, perf, local, desktop, PWA and Electron
     specs would run nowhere, so the policy test refuses them; fix the
     test or mark it `test.fixme` with an issue instead.
   - The word `@quarantine` in a test's title counts as the tag
     (Playwright matches titles too), and so does the `QUARANTINE_TAG`
     constant: the policy test lists what Playwright itself selects.
   - To list or run every tagged test by hand, lift the gating filter:
     `QUARANTINE_LIST=1 CI= bun playwright test --list --grep @quarantine`
     (add `-c playwright.electron.config.ts` for Electron). A CLI
     `--grep-invert` can't do it: a project's own `grepInvert` still
     applies.
4. **At most 5 tests, at most 14 days each.** Then the test is fixed or
   deleted; a deletion goes in the CHANGELOG entry. `until` is at most 14
   days after `since`, and **an entry's dates can't be pushed forward**:
   a quarantine that runs out needs a new issue, a new entry and a review,
   not a new `until`.
5. **Never quarantined:** unit, property, contract, refusal-matrix and
   IPC-fuzz tests (`tests/unit/`), the durability soaks T1–T24
   (`tests/load/`, any title naming one), the e2e soaks, and the Electron
   quit, offline and hardening specs. A flake there may be data loss.
6. **"Fixed"** means 30 consecutive passes under `--repeat-each=30` on the
   runner type where it flaked, with the output attached to the PR.

`tests/unit/ci/quarantine.test.ts` enforces 3–5. It lists every test
Playwright selects for `@quarantine` in both configs (`QUARANTINE_LIST=1
… --list --grep @quarantine --reporter=json`) and checks: each has an entry
and each entry a tagged test, at most 5 tests (counted as tests, not
files), the 14 days, the never-quarantine list, the `quarantine` project's
scope, and the `grepInvert` on every gating project.

## Visual baselines (Linux Chromium)

Test strategy §1.8, Q9. `tests/e2e/visual-baselines.spec.ts` compares
stored screenshots, on Linux Chromium only (rendering differs by OS, fonts
and hardware, so baselines are made where they are compared). 20 images,
under the strategy's cap of 40:

- **classic**: the previous look's page (seeded `classic-kept`) on the page-engine fixture, light
  and dark, desktop (the whole viewport) and phone (the document card;
  the phone's tab title and floating bars settle late), `maxDiffPixels: 0`.
- **page matrix**: each page style at each width, light, desktop,
  `threshold: 0.2`, `maxDiffPixels: 50`.

It runs in the `chromium` shards, which are pinned to `ubuntu-24.04` (as is
the update workflow): a new runner image can move pixels, and the classic
baselines allow none. Only a checkout without the snapshot folder skips;
with it, a missing image fails. `tests/unit/ci/update-snapshots-workflow.test.ts`
checks that the folder holds exactly the 20 expected names.

The committed set was made by the workflow on `main` (run 46705969014).
**Baselines are only ever made on the runner image that compares them,
never locally or in a container.** A set made in the official Playwright
image (`mcr.microsoft.com/playwright:v1.65.0-noble`, linux/amd64) differed
from the runner's in all 20 images, by 1,900 to 7,700 pixels each, so
every comparison would have failed: inline code is set in a system
monospace font (the code font's fallback resolves through `local()`
fonts), the two images have different ones installed, and the wider text
re-wraps its line. All other text matched.
**A Playwright bump needs a baseline refresh** in the same PR (Chromium's
rendering moves with it): run the workflow on the branch.

**Updating them.** Actions → Update visual baselines → Run workflow, on
your branch (`.github/workflows/update-snapshots.yml`, read-only, no
secrets). It writes every image on ubuntu-24.04 and uploads the
`visual-baselines` artifact. Download it, commit the PNGs into
`tests/e2e/visual-baselines.spec.ts-snapshots/`, and say in the pull
request which images changed and why. Never commit images made on another
OS: `VISUAL_BASELINES_ANY_OS=1` runs the spec elsewhere only to check its
mechanics (it writes `-chromium-darwin` images).

## Golden libraries (desktop formats)

Test strategy §1.9, Q11. `tests/fixtures/libraries/<format>-<release>/`
holds one small desktop library per `format_version`, named after the
release that shipped that format, or `unreleased`: `1-unreleased` (no tag
shipped format 1), `2-v0.3.0`, `3-unreleased`, `4-unreleased`. Each holds:

- 20 documents (one trashed, one pinned), three folders (one nested),
  tags (`Café` and `cafe`, which format 2 merges), one comment thread and
  3 images: inline `data:` images at format 1, `asset:` refs with their
  files from format 2;
- `doc.tinydoc`, one document exported as a `TINYDOC2` file;
- `manifest.json`: which engine wrote it (`madeWith`), the summary as
  written, and as the current engine upgrades it.

**Which engine made them.** `2-v0.3.0` was written by v0.3.0's own storage
engine (`git worktree add` at the tag, the generator copied in and run
there), and its manifest by today's. The unreleased ones are written by
`scripts/fixtures/make-golden-library.ts` with today's engine, following a
fresh library's path (format 1 written directly, then the real steps up to
N), which is how every release has created one. The limit: a golden made by
today's engine proves the migration from what today's code writes at that
format, not from what an old build wrote.

`tests/unit/desktop/storage/golden-libraries.test.ts` (every PR) opens a
copy of each with the current engine: it must reach `FORMAT_VERSION`,
writable, with the manifest's documents, folders, tags, images and thread,
every `docs.link_key` set, and the `.tinydoc` read back with the same
content. Released goldens are **frozen**: their files' sha256 is pinned in
the test (`FROZEN_SHA256`), and every folder name must be a release or
`unreleased`.

- **A new format** needs its golden in the same PR (the test fails for any
  format up to `FORMAT_VERSION` without one):
  `bun scripts/fixtures/make-golden-library.ts --format <n>`, then
  `bun biome check --write tests/fixtures/libraries`, and commit the folder
  (`--force` replaces one).
- **When a release ships an unreleased format**, rename its folder after
  the release (or make it with that release's engine, then
  `--manifest-only <dir> --format <n> --release <tag>`), and pin its sha256.
- An unreleased golden may be regenerated; a released one never is, and
  never to make a migration pass.

## Performance trends

Test strategy Q15. The perf budgets pass or fail on one run; a slow creep
passes every time. So:

- The perf specs write JSON reports to `test-reports/` (typing budget,
  toolbar catch-up and arrow keys, Find, the page engine, the image
  encoder). On a green push to `main`, the perf jobs upload them as
  `perf-reports-perf-typing` and `perf-reports-perf-features`, kept 90
  days. Pull requests never upload them.
- `.github/workflows/perf-trend.yml` runs every Monday (or from Actions →
  Performance trends): `scripts/perf-trend.ts` downloads those reports,
  builds one series per metric and writes a table (baseline, recent median,
  change, a sparkline of the last 20 runs) to the job summary and the
  `perf-trend` artifact.
- **Drift**: the median of the last 5 runs more than 15% above the median
  before them (8 runs at least). The workflow then opens one issue labelled
  `perf-drift`, or comments on the open one. It never fails a build.

Locally: `bun scripts/perf-trend.ts collect --out /tmp/perf` (read-only
`gh`), then `bun scripts/perf-trend.ts report /tmp/perf`. A new perf spec
joins the trend by writing a report and adding an extractor in the script.

## Key Conventions

- **Rich document content** — `generateLargeDocument` produces 3-5 paragraphs + mixed structured blocks per heading section by default. Pass `{ richContent: false }` for lightweight documents. Playground content includes tables, syntax-highlighted code blocks (multi-language), and highlighted text.
- **Test editor extensions** — `create-test-editor.ts` registers `TableKit`, `CodeBlockLowlight` (lowlight with common languages), `TaskList`/`TaskItem`, `Image`, `Highlight`, `TextAlign`, and `UniqueID` alongside schema enforcement extensions.
- **User identity** — all multi-user tests inject unique `window.__HOCUS_TOKEN` per browser context. The `useYjsDocument` hook reads this and passes it to `HocuspocusProvider`.
- **Y.Doc caching** — `useYjsDocument` uses a module-level `docCache` with reference counting. Y.Doc instances persist across component unmounts (tab switches) to prevent content loss.
- **Platform-specific keys** — soak bot uses `Meta` (macOS) or `Control` (others) for keyboard shortcuts. Never use `Mod` — it is ProseMirror-only and unknown to Playwright.
- **Test isolation** — each test generates a unique `docId` with timestamp + random suffix to prevent cross-test interference on the shared Hocuspocus server. Tab state is isolated via `window.__GLOBAL_TABS_DOC` (set per test in `EditorPage.goto()`) so parallel tests use separate `global-tabs-{docId}` Yjs documents.
- **Wait for the server, then type at full speed** — `EditorPage.waitForSync()` waits for `data-server-synced` on the editor region (the editor is editable earlier, from the device copy, and a new document is seeded only after the first server sync). Tests then type without artificial waits; if typed text lands in the wrong place, look for an app bug first (the caret-after-Enter race was `content-visibility`, fixed by `CaretBlockVisible`). Use `typeInNewParagraphAtEnd(page, text)` to add text at the end of a document.
- **Toolbar dev-only hooks** — `window.__TOOLBAR_OFF` (set before load) unmounts the toolbar for the A/B typing budget; `window.__toolbarCommits` counts React Profiler commits of the toolbar's children (every React commit that re-renders them) so tests can assert the update budget. Neither exists in production builds.
- **Fixtures and undo** — `EditorPage.setContent()` is an undo step, and the Yjs undo manager merges changes less than 500 ms apart, so a test's first edit can join the fixture and its undo then wipes the fixture. A spec that undoes loads its fixture with `setMeta("addToHistory", false)`, as the app seeds a document (`selection-bubble.spec.ts`'s `openDoc`). Playwright scrolls its target into view again on a click retry (a surface still animating in), so a click on a floating surface can land after it moved: the bubble-in-row matrix uses a page too short to bring the text under the sticky row.
- **Lazy chunks** — `helpers/lazy-chunk.ts` finds a lazy surface's chunk by a string in its body (`CHUNK_MARKERS`, dev names; chunk URLs are hashed) and lets a test fail or hold it (`holdChunk()` holds it until `release()`); a surface's own CSS chunk is matched by its dev URL instead (`CSS_CHUNK_URLS`, the source path). The bubble registers no plugin: its lazy chunk drives a `BubbleController` (one per editor: a new one destroys the previous one, so dev StrictMode's second effect run replaces the first). A surface that mounts after the selection still takes paths production only hits under load, so `selection-bubble.spec.ts` holds the bubble chunk past the selection to pin that case, and holds it again to prove mounting it adds no plugin and re-creates no plugin view.
- **Assertion split** — `assert-invariants.ts` (imports `expect` from `bun:test`) for unit tests; `assert-invariants-json.ts` (pure `throw`) for Playwright tests.

## Related Documentation

- [E2E Testing Strategy Plan](../docs/plans/5-feat-e2e-testing-strategy-plan.md) — original infrastructure plan (completed)
- [Test Realism & Soak Plan](../docs/plans/6-feat-test-realism-soak-and-stress-plan.md) — soak, stress, and collaboration layers (completed)
- [E2E Testing Brainstorm](../docs/brainstorms/8-e2e-testing-strategy-brainstorm.md) — initial requirements exploration
- [Test Realism Brainstorm](../docs/brainstorms/9-test-realism-and-soak-brainstorm.md) — soak and performance requirements

Historical-doc note: some completed plans/brainstorms predate the `extensions/`
refactor and may reference legacy paths under
`components/tiptap-node/{heading-node,document-node}`.

## Markdown paste cost (specs)

`tests/unit/lib/markdown-paste-budget.test.ts` (serial: timing budgets)
times the Markdown paste decision (`markdownPasteSlice`,
`lib/markdown/parse.ts`) on every adversarial shape the #217 reviews found,
at four sizes up to the 64 KiB cap, plus 150 seeded random mixes, each
under `budget(100)` ms. It also pastes the first 64 KiB of this file and
of every spec in `docs/superpowers/specs/` and expects Markdown back, so a
long edit to a spec can fail it. A doc over the cost cap fails with its
cost and share of `MARKDOWN_PASTE_MAX_COST` (1,000,000), for example
`…desktop-architecture.md: Markdown paste cost 1012345 is 101% of
MARKDOWN_PASTE_MAX_COST`.

What fills the budget is a long inline run (one paragraph or table cell)
dense with delimiters (`` ` ``, `*`, `_`, `|`, `<`, `[`, `@` …), plus the
run's length squared over 250 (`markdownParseCost`). `*`, `_`, `~` and
`=` are each charged the whole run (a matched pair re-lexes what it
holds, so nesting reads the run again at every level); any other
delimiter is charged the rest of its run. An email local part ending in
`@` (`first.last@`) is charged its length times the rest of the run over
10: marked stops at each of its characters and reads on from each. Each
inline HTML token (`<b>`, `</span>`, `<!-->`, `<?x?>`) costs
`MARKDOWN_PASTE_TAG_COST` (700): `@tiptap/markdown` parses each with a
`DOMParser`, on the main thread. The paste worker (`decidePaste` in
`lib/markdown/paste-decision.ts`, tested in `paste-decision.test.ts`) also
counts the exact HTML tokens, table cells included, and answers plain
text past `MARKDOWN_PASTE_MAX_HTML_TOKENS` (1,000).
Many short paragraphs cost far less than one long one.

On 2026-12-01 the highest were `2026-11-15-desktop-architecture.md`
(69%), this file (67%), the details spec (66%) and
`2026-11-13-smart-toolbar-v1-contract.md` (64%). At the cap the worst
shapes parsed in Chromium in 22 ms (inline `<span>` tags in list items)
and 15–18 ms (nested emphasis pairs; 61 ms in Bun), on an Apple M5 Max,
and the specs in under 5 ms. If a spec goes over, split its longest
paragraphs or table cells; never raise the cap without timing the worst
shapes at the new cap in Chromium (see the constant's comment).

The "admitted just under the cost cap" cases keep each shape to one run
under 8,000 characters, so its length squared alone can't decline it,
and search the delimiter count up to just under the cap: the paste is
admitted, and its parse is timed. They include a long email local part,
alone, after inline HTML (the worker answers `main` and the main thread
parses it) and several through one run. Inline HTML is timed in Chromium
instead (`markdown-paste-size.spec.ts`): happy-dom's `DOMParser` is
several times slower than a browser's, so a Bun budget would not say
what a paste costs. The "admitted just under the runs cap" cases do the
same for `MARKDOWN_PASTE_MAX_RUNS` (inline runs plus blank lines): short
paragraphs, quotes, loose list and task items, email paragraphs and bare
blank lines, each grown to the largest text that still converts, timed.
Past the cap their blank lines decline them before the block pass, which
`markdown-parse.test.ts` checks by counting lexers. Headings, list items
and table rows, one run a line, fill the runs cap too: past it (or past
the cost cap) the block pass stops once the runs marked has queued cross
it, which `markdown-parse.test.ts` checks by watching how many top-level
blocks the pass built. The same file decides every Markdown file in the
repository and 300 seeded block mixes against the rule with a full pass
(they must agree), and converts lazy continuation lines.

## Clipboard fixtures (text style paste)

`tests/fixtures/clipboard/google-docs.html` and `word.html` are hand-written in
the shape of each app's clipboard HTML. They are **not** real captures, so
`text-style-paste.test.ts` and `tests/e2e/text-style-marks.spec.ts` prove that
foreign colour, size and background paste plain only for these samples. To
replace them with real captures, type `Red Large Marked Plain` in the app,
make "Red" red, "Large" 18 pt and "Marked" highlighted, copy the line, then on
macOS run
`osascript -e 'the clipboard as «class HTML»' | perl -ne 'print pack("H*", $1) if /«data HTML([0-9A-F]+)»/' > tests/fixtures/clipboard/<name>.html`.
Strip author names, e-mail addresses and `<xml>` metadata before committing.
Biome skips this folder.

## Sharing: the web `/s/` view (P4.3)

Unit (`bun test`): `tests/unit/lib/sharing/share-web-tokens.test.ts` (WebCrypto HKDF against the frozen S1c vectors), `handoff.test.ts` (Open in app and Copy link per platform, the fragment strip, the deep link desktop main accepts), `server-info-client.test.ts`, `tests/unit/platform/share-doc-session.test.ts` (the server's client contract: `share_unavailable` and `busy` retry with backoff, `view_only` rejoins read-only, end reasons and `client_outdated` stop, a server close rejoins, `document_too_large` and `schema_rejected` stop for good, and the backoff resets only after 30 s synced), `tests/unit/lib/platform/web/share-blob-store.test.ts` (P4.3+ images: token in a header, SHA-256 verified, IndexedDB cache with expiry, an LRU cap by count and bytes and deletion, 404/410/offline, and P4.4d-3's blocked 410, ended-share 410 and 429, a streamed size cap, two requests at once), `share-image-retries.test.ts` (P4.4d-3: a 404 reads not shared yet and retries on the backoff, every waiting image together on `asset_available` and a sync, a 429 keeps the reason, removed and ended are final, fetched bytes go to the view once), `tests/unit/editor-actions/schema-floor.test.ts` (the toolbar floor) and `tests/unit/components/share/share-copy.test.ts`.

E2E: `tests/e2e/share-view.spec.ts` spawns its own Hocus with `HOCUS_SHARES=on` and `HOCUS_SHARE_ORIGINS` set to the app's origin, creates shares the way a client does (secrets in the test, hashes to the server), and needs a `next dev` started with `NEXT_PUBLIC_SHARES=1` (CI's e2e env sets it). It checks: a link preview gets the generic card with `no-referrer`, `noindex` and `no-store`, and no secret; before the click nothing connects and the fragment leaves the address bar and Next's router (a `router.refresh()` doesn't write it back; a reload says to use the link again); open, click, edit, and a second browser sees the edit, with tokens never in a URL and no `global-tabs` frame; a view link is read-only; stopping the share tells the reader and the document turns read-only; an edit link on a view-only share still reads. `share-view-images.spec.ts` (P4.4d-3) adds `HOCUS_ASSETS=on`: a reader draws an uploaded image from a verified `blob:` URL, shows an image nobody uploaded as the quiet "not shared yet" label and draws it once its bytes are uploaded, sends the view token only in `Authorization` (never in a URL or the page), and never draws bytes that aren't the named image; `DESIGN_SHOTS=<dir>` takes light, dark, 1280 px and 390 px shots. P4.2e: Report opens the form, refuses a bad email, posts only `{reason, contact}` (no secret, no referrer) and opens no socket; `scripts/share-admin.ts end` run against the spawned Hocus's `DB_PATH` (it polls with `SHARE_ENDED_POLL_SECONDS=1`) shows a live reader "removed by the server operator".

P4.2e unit tests: `tests/unit/lib/sharing/share-reports.test.ts` (the report endpoint: fields allowed, the same `202` for unknown, ended and live shares, the per-share cap, origin, per-address and global limits, no contact or IP in logs, contact retention), `share-alerts.test.ts` (hourly thresholds, counts only, the webhook's https rule and failure path) and `tests/unit/scripts/share-admin.test.ts` (every command, no token hashes in output, private evidence folders, terminal escapes neutralised, restore only from a preserved takedown, no tables created where sharing never ran). `hocus-shares.test.ts` runs a report and a takedown from another process against a spawned Hocus, then restores it.

S-A2: `tests/unit/scripts/hocus-share-asset-abuse.test.ts` runs `share-admin` against a spawned Hocus with `HOCUS_ASSETS=on`: `assets` lists a share's images, `block-asset` turns its GET into 410 and a new upload of the bytes into 451 (logs keep only a prefix), `end --preserve` quarantines the images and deletes only bytes no other share links, and `restore` brings back all but the blocked image. `tests/unit/lib/sharing/share-admin-assets.test.ts` covers private review copies, block reasons and hashes, shared bytes surviving a takedown, a tampered quarantine copy never restored, an untrusted restore manifest (type and size from the bytes), newline and tab reasons refused, evidence kept in `quarantine/blocked/`, blocked bytes left out of the store total, and a takedown holding the write lock from link check to file delete (a second connection's link waits). `share-asset-block-race.test.ts` blocks a hash while its upload is still streaming (451, no file put back) and checks a throwing alert hook never fails a committed upload or skips its broadcast.

### Schema skew in a share (P4.6)

`tests/unit/extensions/schema-floor-skew.test.ts` puts a newer editor (it knows `textColor` and `fontSize`) at share floor 1 and an older editor (it doesn't) on one Y.Doc: the toolbar turns colour and size off, and commands, stored marks and pastes write neither mark (a paste keeps its text), so the older editor never freezes; bold still syncs both ways, and a change from Yjs is never filtered. The control without a floor, which freezes the older editor, is `text-style-safety.test.ts`. `tests/unit/lib/schema-names-floor.test.ts` checks the name registry, and `hocus-document-guard.test.ts` the server refusing names above a share's floor. In `share-view.spec.ts`, a page whose `/api/info` reports floor 1 can't set a text colour by toolbar or command, and bold still works.

