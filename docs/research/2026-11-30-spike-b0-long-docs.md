# Spike B0: long documents (open, typing, memory, compaction)

Date: 2026-11-30. Spec: [offline data-model revision](../superpowers/specs/2026-11-22-offline-data-model-revision.md) §5.3 (the B0 row in §7.1, T20 and T20b in §5.3).
Code: [`scripts/spike-b0/`](../../scripts/spike-b0/), committed and reproducible. Raw results: [`spike-evidence/b0/`](spike-evidence/b0/).

## Recommendation (T20's marks)

**Verdict: the storage side is ready for long documents; the editor isn't.**

- Loading 8 MiB from SQLite takes 3 ms, and compacting it 191 ms.
- In the editor, typing at `long-8m` takes 0.7–2 s per key: p95 1,282 ms at the end of the document and 2,012 ms in the title (a heading). T20's typing mark is a 50 ms max.
- Typing at the end stays under 50 ms p95 at 2 MiB (37 ms) and is over it by 4 MiB (105 ms). Typing in a heading is over it at 2 MiB (82 ms). So the §5.1 soft notice at 2 MiB is in the right place.

**Correction (2026-12-01).** On macOS, `ControlOrMeta+End` doesn't move the caret in Chromium, so B0's typing runs (and the profile) typed into the title, not at the end of the document as first written. The key columns of the Results tables are typing in the title. The scripts now put the caret with ⌘↑ / ⌘↓ (Ctrl+Home / Ctrl+End elsewhere), check the caret's block, and type in both places; [Typing at the end and in the title](#typing-at-the-end-and-in-the-title) has the new run.
- At the 32 MiB cap the app opens the document without crashing (T20b), but it takes 56 s to open and 16 s per key.

Per §5.3, the provisional marks become B0's medians plus 25% headroom. That makes them a regression ceiling for today's editor, not a target:

| T20 mark | Provisional | B0 median (Mac, context machine) | New mark |
|---|---|---|---|
| Open, `long-8m`, Mac | ≤ 2.0 s | 3.97 s (range 3.76–5.05 s) | **≤ 5.0 s**, provisional (context machine) until the owner's M1 run |
| Open, `long-8m`, Windows | ≤ 3.0 s | not measured | **≤ 7.5 s**, provisional (Mac × 1.5, the provisional ratio) until Windows is measured |
| Compaction, `long-8m` | ≤ 320 ms | 191 ms (31 ms encode + 160 ms `compact` with I10) | **≤ 240 ms**, provisional (context machine) until the owner's M1 run |
| Typing: max input latency ≤ 50 ms, background on/off ratio ≤ 1.10 | not provisional | at the end p95 1,282 ms, max 1,517 ms; in the title p95 1,478–2,012 ms, max 4,412–5,282 ms | unchanged: T20 fails it until LD1 (below) lands |
| T20b at the cap: opens, no OOM | not provisional | opens in 55.7 s, no crash; JS heap 1.34 GiB, renderer 2.4 GiB, main 151 MiB, storage 317 MiB peak | unchanged |

**Proposed new row: LD1, long-document editing** (the per-keystroke work that grows with the document; the diagnosis is below):
1. **Outline rebuild is quadratic.** `collectTocItems` (`extensions/table-of-contents/table-of-contents-items.ts:48`) calls `view.nodeDOM(pos)` for every heading. `nodeDOM` resolves through prosemirror-view's `descAt`, which scans the top-level children from the start. So each rebuild costs headings × blocks: 5,373 × 18,202 at `long-8m`. It runs at most every 250 ms while typing. Fix: map headings to DOM in one pass over the top-level children, and rebuild only when a step touches a heading.
2. **The outline re-renders every row.** React takes about 150 ms per key, and the profile puts most of it in the outline's rows (`SortableTocItem` 64 ms per key, their icons 13 ms). Found in LD1 (render counters in the built app, then a unit test):
   - The outline does change: B0 typed in the title, so its text changed every rebuild.
   - dnd-kit's `DndContext` hands every draggable a new `transform` object through `ActiveDraggableContext` on each of its renders. So every `TocSidebar` render re-renders every row, `memo` or not: 69,849 row renders for 10 keys at 8 MiB.
3. **Inserting a top-level block re-styles every block after it.** At `long-8m`, the first key typed in the title spent 3.8 s in one recalc of 36,438 elements. The trace shows a `PseudoClass` change on the editor root and the title re-inserted as `H1.is-caret-block`. LD1 measured each candidate removed, at runtime through CSSOM, on fresh launches:
   - the `:focus *` utility (`focus:**:text-accent-foreground` in `components/ui/dropdown-menu.tsx`): 3.4 s, no change;
   - the general-sibling rule `> :is([style*="float: left"], [style*="float: right"]) ~ *` in `document-editor.scss` (`OFF-SCREEN BLOCKS`): 0.09 s.

   The sibling combinator makes Chromium re-style the siblings after any inserted top-level block. Inserting at the end costs little; inserting near the top costs the whole document. Gating the rule on a root class that is set only while a block floats gives the same 0.08 s, since Chromium rejects the rule before it looks at siblings.
4. **Heading sizes cost blocks × headings per key.** The `forChild` time (about 141 ms per key self) is prosemirror-view's `DecorationSet.forChild`, not its view diff. On every update, the view asks the decoration set for each top-level child's decorations, and `forChild` scans the root set's whole `local` array each time (prosemirror-view 1.42.9, `dist/index.js:4345`). `extensions/heading-scale/heading-scale.ts:103` adds one `Decoration.node` per heading, 5,373 at `long-8m`, all in that root `local` array, so each update costs blocks × headings. A review micro-benchmark: 4,551 blocks / 1,343 decorations 9.6 ms; 9,101 / 2,685 61 ms; 18,202 / 5,370 370 ms; without them about 0.1 ms. Fix heading-scale (a node view, a plugin view that sets the style only on headings that changed, or a nested set) and keep the extension portable. Its header's "O(log H)" claim is wrong too.

**Decisions for the owner:**
- Whether to adopt LD1 before T20 joins the Gate 2 streak. Until it lands, T20 fails on typing by design.
- The 32 MiB hard cap. B0 shows a document at the cap is unusable, though it doesn't crash. Two options:
  - (a) Keep 32 MiB as a data-safety cap (an existing or imported document is never refused) and add a "very long document" notice at 4 MiB suggesting a split. Recommended: typing p95 is 105 ms at the end and 272 ms in a heading there.
  - (b) Lower the cap to 8 MiB until LD1 lands. That makes larger imports read-only.

## Results

### Desktop app (Electron 45.3.2, production renderer), medians of 3 rounds

From the click on the document's row. Key latency: p50 / p95 / max over all 120 keys, and the median of the per-round p95.

| Size | Open | Settle | Longest task | JS heap | DOM nodes | Renderer / main RSS | Key in the title, p50 / p95 / max | Per-round p95 |
|---|---|---|---|---|---|---|---|---|
| baseline | 117 ms | 117 ms | 58 ms | 15 MiB | 900 | 533 / 230 MiB | 2 / 11 / 18 ms | 11 ms |
| 1 MiB | 248 ms | 263 ms | 102 ms | 33 MiB | 19,934 | 584 / 229 MiB | 10 / 19 / 129 ms | 19 ms |
| 2 MiB | 439 ms | 606 ms | 255 ms | 52 MiB | 39,371 | 638 / 228 MiB | 25 / 98 / 360 ms | 65 ms |
| 4 MiB | 1.26 s | 1.85 s | 949 ms | 97 MiB | 78,439 | 745 / 197 MiB | 73 / 262 / 1,231 ms | 262 ms |
| 8 MiB | 3.97 s | 5.21 s | 3.35 s | 206 MiB | 155,396 | 963 / 234 MiB | 951 / 1,478 / 4,412 ms | 1,333 ms |
| 32 MiB (cap) | 55.7 s | 56.1 s | 50.0 s | 1,338 MiB | 595,271 | 2,449 / 151 MiB | 16,099 / 27,711 / 69,915 ms | 27,711 ms |

Open time grows faster than size: about 2.9× per doubling from 2 to 8 MiB, and 14× from 8 to 32 MiB. Above 2 MiB a key's work takes longer than the 80 ms gap between keys, so a key's latency can include the tail of the previous key's work. T20's typing run would see the same.

### Plain Chromium (Playwright Chromium 158, the web build over a local Hocus), medians of 3 rounds

From navigation start, so the app's own start-up (the baseline) is in every number. The web library caps documents at 8 MiB.

| Size | Open | Settle | Longest task | JS heap | Key in the title, p50 / p95 / max | Per-round p95 |
|---|---|---|---|---|---|---|
| baseline | 457 ms | 457 ms | 65 ms | 13 MiB | 10 / 17 / 18 ms | 17 ms |
| 1 MiB | 568 ms | 644 ms | 118 ms | 31 MiB | 13 / 22 / 103 ms | 20 ms |
| 2 MiB | 590 ms | 832 ms | 243 ms | 50 MiB | 23 / 51 / 304 ms | 42 ms |
| 4 MiB | 800 ms | 1.98 s | 831 ms | 94 MiB | 81 / 153 / 1,136 ms | 153 ms |
| 8 MiB | 2.75 s (1.33–3.63 s) | 7.55 s | 3.24 s | 202 MiB | 865 / 934 / 3,993 ms | 931 ms |

- The web build shows the same curve as the desktop. The heap is the same, so the cost is the editor's, not the transport's.
- T25's "a 2 MiB document opens ≤ 1.5 s" holds here: 0.59 s open, 0.83 s settled. That is the sandbox route; the web library's own open is W-rows' to measure.
- "Open" comes before "settle" here because the blocks reach the DOM before the outline and decorations finish.

### Typing at the end and in the title

The desktop app on `origin/main` (`f3f33b1`), the same context machine (load average 14–32), 2026-11-30, 3 rounds, 40 keys each, from keydown to the next frame:

| Size | At the end, p50 / p95 / max | In the title, p50 / p95 / max |
|---|---|---|
| 2 MiB | 28 / 37 / 70 ms | 29 / 82 / 387 ms |
| 4 MiB | 73 / 105 / 163 ms | 76 / 272 / 1,196 ms |
| 8 MiB | 702 / 1,282 / 1,517 ms | 1,009 / 2,012 / 5,282 ms |

Typing in a heading costs more because it also changes the outline (LD1 item 2) and its first key re-inserts the title (item 3).

### Storage engine (`bun:sqlite`, the app's pragmas), medians of 5 runs

| Size | File | Load | `stateOf` | Encode (renderer half) | `compact` (with I10) | Peak RSS |
|---|---|---|---|---|---|---|
| 1 MiB | 1.2 MB | 2.9 ms | 9 ms | 4.5 ms | 217 ms | 99 MiB |
| 2 MiB | 2.3 MB | 4.4 ms | 20 ms | 11 ms | 190 ms | 113 MiB |
| 4 MiB | 4.4 MB | 2.2 ms | 34 ms | 30 ms | 167 ms | 119 MiB |
| 8 MiB | 8.7 MB | 3.3 ms | 60 ms | 31 ms | 160 ms | 137 MiB |
| 32 MiB (cap) | 33.0 MB | 9.2 ms | 261 ms | 141 ms | 552 ms | 317 MiB |

- Up to 8 MiB, `compact` is dominated by the commit's F_FULLFSYNC, not by the bytes, which is why it doesn't grow with size.
- At the cap, the I10 check and the merge show: 552 ms. That is fine, since compaction runs only after 2 s idle (§5.1).
- Writing 200 typing rows took 190–750 ms (about 1–3.5 ms per fsynced commit), depending on the disk's load.

## Where a keystroke's time goes (8 MiB, desktop app)

[`profile.ts`](../../scripts/spike-b0/profile.ts) output: [`profile-8m-macos.txt`](spike-evidence/b0/profile-8m-macos.txt). These are per key, over 10 keys after a warm-up. Minified names were mapped to their sources by reading the chunk at the profiled column.

| Work | ms per key | Source |
|---|---|---|
| `DecorationSet.forChild`, under the view's `updateChildren` | ~146 | heading-scale's 5,373 node decorations scanned for each of 18,202 top-level children (LD1 item 4) |
| React commits (`renderRoot`/`beginWork`/`commitRoot`) | ~150 | the outline's rows (`SortableTocItem` 64 ms, row icons 13 ms); the trigger is unknown (LD1 item 2) |
| Outline rebuild (`collectTocItems`: `descendants` + `nodeDOM` → `descAt`) | 70–110 | quadratic; at most every 250 ms, spread over the keys |
| Native style and layout (`(program)`) | ~120 | — |
| GC | ~23 | — |
| **Busy per key** | **≈ 530** | out of ≈ 780 ms of wall time per key |

- **The first key in the title** costs one more style recalc: 3.8 s for 36,438 elements. The trace shows a `PseudoClass` change on the editor root and the title re-inserted as `H1.is-caret-block`. LD1 item 3 traces it to the general-sibling rule.
- The trace also shows the content-visibility reattach of every block (`Removed from layout` / `Added to layout`, 10,731 paragraphs).

## Reproduce

```bash
bun run build:desktop && bun run build:desktop-app -- --flavor test
bun scripts/spike-b0/electron.ts --sizes 1,2,4,8,32 --runs 3 --out electron.json   # about 1 hour (32 MiB types slowly)
bun scripts/spike-b0/storage.ts --sizes 1,2,4,8,32 --runs 5 --out storage.json
NEXT_PUBLIC_HOCUS_URL=ws://127.0.0.1:4591 bun run build
bun scripts/spike-b0/web.ts --sizes 1,2,4,8 --runs 3 --out chromium.json             # B0_PORT moves 4590/4591
bun scripts/spike-b0/profile.ts 8
```

`B0_DEBUG=1` prints every key's latency; `B0_SHOW=1` shows the Electron windows. A production desktop export can't carry the dev bridge (`next.config.ts` refuses it), so plain Chromium runs the web build.

## Pending

- **Reference Mac and Windows** (§5.3): pending owner hardware. Run `electron.ts` and `storage.ts` on the owner's M1 and on a Windows laptop with Defender on, then replace the context numbers and the provisional Windows mark.
- **T20 proper:** the background on/off ratio with `chrome-control`, the cap refusal and deletion at `long-32m`, and the `long-8m`/`long-32m` fixtures in `scripts/fixtures/` (§5.3 "New fixtures"). `generateLongDocument` is ready to back them.
- **The machine was loaded.** Load average was 18–27 from about 12 parallel sessions. Rounds of one size agree within 10–30% (ranges above), well inside the gaps that matter here (orders of magnitude).

## The question

Before T20's marks are fixed (§5.3): how long do 1, 2, 4, 8 and 32 MiB documents take to open, to type into and to compact, and how much memory do they use?

## Documents

`generateLongDocument(targetBytes)` ([`long-document.ts`](../../scripts/spike-b0/long-document.ts)) builds Yjs state on the real editor schema, seeded, at T20's `long-8m` density at every size. That density is 5,000 headings, 2,000 links and 300 threads per 8 MiB, so each MiB carries 625 headings, 250 links and 37.5 threads.

- **Headings:** every one has a `data-toc-id`, as a saved document does. Levels 2–4.
- **Links:** `hyperlink` marks to `tinydocy:doc/<link_key>#<id>` (75%) or `tinydocy:here#<id>`.
- **Sections:** two paragraphs (about 900 characters, some bold or italic), with a bullet list every 5th section, a code block every 9th and a quote every 13th.
- **Comment threads:** in the `comments` root, with item-based anchors (comments design §4.1).
- **Size:** each build lands within ±3% of its target. "32 MiB" aims 4% under the 32 MiB cap (`DOC_CAP_BYTES`), so the append isn't refused; the real size is reported.

| Size | State | Headings | Links | Threads | Top-level blocks |
|---|---|---|---|---|---|
| baseline | 16 KB | 11 | 4 | 1 | 35 |
| 1 MiB | 1.00 MiB | 673 | 269 | 40 | 2,279 |
| 2 MiB | 2.01 MiB | 1,344 | 537 | 81 | 4,551 |
| 4 MiB | 4.03 MiB | 2,687 | 1,074 | 161 | 9,101 |
| 8 MiB | 8.10 MiB | 5,373 | 2,149 | 322 | 18,202 |
| 32 MiB (cap) | 31.23 MiB | 20,631 | 8,252 | 1,238 | 69,896 |

## Method

**Desktop app** ([`electron.ts`](../../scripts/spike-b0/electron.ts)): the primary arm, because T20 is a desktop benchmark.
- What runs: the staged Electron app (`bun run build:desktop && bun run build:desktop-app -- --flavor test`). That is the production desktop renderer on Electron's Chromium, the storage worker on `node:sqlite`, and real IPC.
- Library: seeded before launch with each document as one compacted snapshot, as a saved document is. Each trial launches the app on a fresh copy of it.
- Trial: wait for the Recent list, click the document's row, and measure in the page from the click:
  - **open:** every top-level block is in the editor DOM (polled each frame);
  - **settle:** the end of the last long task, once none has run for 1.5 s (outline, decorations, comment anchors, the derive queue);
  - **longest task** during the open;
  - **heap:** the JS heap after a forced GC, plus the DOM node count, and the resident memory of main (which holds the storage worker) and of the renderer (`app.getAppMetrics()`);
  - **typing:** 40 keys, 80 ms apart, measured from keydown to the next frame (`requestAnimationFrame`, then a message). Reported as p50, p95 and max over every key, and as the median of the per-round p95. The first runs typed in the title (see the correction); the scripts now type at the end of the document and then in the title, and check where the caret is.
- Rounds: 3, with the sizes interleaved in each round.
- Windows stay hidden (`TINYDOCY_HIDDEN=1`). Frames still run (the baseline's keys take 2–11 ms), but there is no vsync wait, so the latencies leave out up to one frame of compositor time.

**Storage** ([`storage.ts`](../../scripts/spike-b0/storage.ts)): the same engine on `bun:sqlite`, with the app's defaults (WAL, `synchronous=FULL`, F_FULLFSYNC). Medians of 5 runs. It measures:
- **write:** the state as one `restore` append, then 200 typing rows;
- **load:** `Library.load` after reopening the library;
- **`stateOf`:** the merged state, which export and backups read;
- **encode:** `Y.encodeStateAsUpdate` of the open document, the renderer half of `batcher.compact` (here on JavaScriptCore, not V8);
- **compact:** `Library.compact`, which includes the I10 dominance check;
- **peak RSS** of the process.

**Diagnosis** ([`profile.ts`](../../scripts/spike-b0/profile.ts)): at 8 MiB, a V8 CPU profile over 10 keys after a warm-up, and a timeline trace with style-invalidation tracking over the first key after focus.

**Machine:** Apple M5 Max, 18 cores, 48 GiB, macOS 27.2.1, Electron 45.3.2 (Chromium 156), Bun 1.4.5. The machine was shared with about 12 parallel sessions (load average 18–27). That is context, not a verdict machine: the reference Mac and Windows rows are pending (below).
