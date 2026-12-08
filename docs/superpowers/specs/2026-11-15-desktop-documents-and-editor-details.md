# TinyDocy Desktop: documents, pages, organizing, review, sharing and editor details

- **Status:** Draft for owner review (2026-11-15). Nothing is built yet.
- **Decides:** the detail-level design of six features, and which release and PR each one belongs to.
  - document title
  - tags
  - page preferences
  - organizing and sorting
  - review
  - sharing

  It also covers the editor details that users ask for again and again.
- **Parent documents:**
  - [Plan v7](2026-11-15-desktop-local-first-design.md): releases, PRs, gates. By D6, "Local release" and "Live release" here name internal milestones of one combined v1 release.
  - [Architecture](2026-11-15-desktop-architecture.md)
  - [Desktop UX spec](2026-11-15-desktop-ux-design.md)
- **Built from:** four design studies and a staff feasibility review. Where they disagree, **this document wins** (see §11).
  - [Editor user requests](../../research/2026-11-15-editor-user-requests.md): 40 ranked requests, with evidence
  - [Title, tags and page preferences](../../research/2026-11-15-title-tags-page-preferences.md)
  - [Organize, sort and review](../../research/2026-11-15-organize-sort-review.md)
  - [Sharing details](../../research/2026-11-15-sharing-details.md)
- **Prototype:** [desktop-prototype.html](../../design/2026-11-15-desktop-prototype.html)
- **Amended by the v6 feature designs**, which win for their feature: [preferences](2026-11-16-preferences-design.md) (§4 here), [comments](2026-11-16-comments-design.md) (§1, §5, §7), [image store](2026-11-16-image-store-design.md) (§8, E6, E7), [web library](2026-11-16-web-library-design.md) (the web side of §3, §4 and §6).
- **Amended in plan v7 (owner decisions D23–D32, 2026-11-16):** §1 rule 5 is now the single editor-chunk ledger (D23). E9 and Quick Open search metadata only, never body text (D24; [search-linking design](2026-11-16-search-linking-design.md)). E4 ships menu-only, E1 adds Ctrl+H, and ⌥⌘T is menu-only off macOS (staff integration review). E5 / P2.13 adopt the [languages design](2026-11-16-languages-rtl-design.md) §4.7 extras (D26). P2.6 gains `link_key`, `kind` and `import_sources`.
- **Amended in plan v8 (owner decisions D33–D41, 2026-11-16):** §1 rule 5 gains D41's conditional phone line. §8.2 adopts the roadmap's S1 seam as the staff review tightened it: the client generates link secrets, tokens are derived with HKDF under versioned labels (`tinydocy-view` becomes `tinydocy/view/v1`), and the server sees only hashes (D40). E14 is decided by the [phones and tablets design](2026-11-16-phones-tablets-design.md) (PT-D6, M19; D36). `link_key` is `NOT NULL`, minted at insert (S16).

---

## 1. Rules that apply to every feature here

These came out of the staff feasibility review. Each one was checked against the code, or tested with Yjs.

1. **Never drop a Yjs update once it exists.**
   - **Evidence:** in a test, dropping one local update left every later update from that client stuck in `pendingStructs` after reload. That is silent data loss.
   - **Consequence:** read-only, view-only and reading mode are enforced *inside the editor*, before a change exists. They are never enforced in the batcher, the IPC layer or the store.
2. **`WriteGate`** is one small plugin, loaded eagerly in the shared editor:
   ```ts
   filterTransaction: (tr) => !tr.docChanged || isChangeOrigin(tr) || canWrite()
   ```
   - ProseMirror also filters appended transactions. That makes `WriteGate` cover the five plugins that write when a document opens:
     - `toc-id-plugin.ts:28`
     - `title-document.ts:30`
     - the trailing node
     - UniqueID's first-sync pass
     - FastTOC's `onCreate` dispatch at `fast-table-of-contents.ts:65-85`
   - `canWrite` reads a ref, the same way `schemaGuard` does. It must not depend on `setEditable`, because that runs in an effect after the editor is created.
   - `WriteGate` covers text only. Comment writes have their own `canComment()` gate under the same rule (comments design §6.2): view-only blocks both, and reading mode blocks text but allows comments.
3. **A save that fails is retried in order, never skipped.**
   - If an append IPC call or a worker write fails (disk full, I/O error, worker restart), the batch stays queued and is retried in order with backoff.
   - App health becomes **Can't save**: "TinyDocy can't save changes right now ([reason]). Keep this window open; your changes are kept in memory and will be saved when this is fixed."
   - A gap in the stored log is the same stranding bug as rule 1.
   - This adds to architecture §5.2.
4. **No new subscriptions in the editor shell, and no per-keystroke work** (AGENTS.md).
   - **Presence** gets its own coarse store. It emits only when the set of people or their status changes, never on caret moves. The toolbar never subscribes to it.
5. **One editor-chunk ledger (D23, approved at ≈1,540 B gz; ≈1,580–1,660 B with D41's conditional phone line, v8).** This replaces the 600 B allowance. It is the **single** list of everything the desktop, library and v1 feature work adds to the shared editor chunk. Every line is measured in its PR, and the PR records the real number.

   | Line | PR (owner) | Cap (gz) |
   |---|---|---|
   | No provider, `WriteGate` and the decoration host | P2.2 | 300 B (measured 294 B) |
   | Sandbox `DocSession` adapter, context and hook: `use-yjs-document` reads `DocSession` (K14's P2.1 allowance; added 2026-11-22 by coordinator decision) | P2.1c | 275 B (measured 275 B) |
   | Status chip from the composition root: `DocumentEditor` takes `statusChip` and the web root passes `CollabStatusGroup`, so the editor folder never reaches `collab-session` (architecture §3.3, the P2.2 import boundary; about 100 B of code, the rest the minifier re-ranking names in the hoisted editor module; a lazy `import()` instead cost +1.3 KB on first load) | #134 (P2.2 follow-up) | 198 B (measured 198 B) |
   | #168 security allowlist: +145 B. `https:`, `http:` and `mailto:` only (`isWebLink`), applied to commands, paste and rendering (`LinkPolicyHyperlink`), pasted titles dropped. Security exemption, coordinator-approved 2026-11-22: outside LK1's line and outside the total; the fence was not raised because it still passes (1,062 B left against 84a9458) | #168 | 170 B hard cap (measured 145 B) |
   | Comments hook | P4.9 | 150 B (measured 140 B: the `comments` layer, the `sectionMove` meta and `comment.add` without its icon). Re-measured on `main` at `84a9458`: +144 B (+16,274 B against `main`'s +16,130 B, CI). **Not yet counted:** `mountComments` (`extensions/comments/comments-loader.ts`), which nothing imports yet, so the bundler drops it. After the third review round its eager part is only the `comment.add` gate registration, `COMMENTS_DEPS` (about 190 B) and one `import()` of the lazy `comments-host.ts`; with a throwaway eager import it measured **+414 B gz** more (+16,688 B; about 390 B without the throwaway's own line), down from +617 B. That cost lands when P4.10 imports it, on the P4.10 line below. |
   | Bubble P5 comment icon: `comment.add`'s `MessageSquarePlus`, a static named import used only in a build with comments (the dark web build keeps its two module imports; with comments on the icon is +141 B, spent with P4.10's line) | Bubble P5 (#292) | 13 B (measured +13 B, clean A/B builds against `feat/comments-rail-and-panel`) |
   | P4.10 comments mount: `mountComments` (`COMMENTS_DEPS`, the gate registration and one `import()`) imported by the comments UI (owner-approved 2026-11-22) | P4.10 | 420 B (measured +414 B with a throwaway import in P4.9) |
   | Smart-quotes gate | P2.9c-1 | 150 B |
   | i18n core (`t()`, registry labels, `lang`/`dir`; also pays L3's `matchShortcut` / `visualStep` bytes, languages §3.7.1) | L1a | 400 B |
   | `dir` attribute, direction commands, Enter inherits direction, « » by script | P2.13 | 350 B (**measured 1,187 B** on `9956cdc` (#215 on `integrate/wave-1-batch`), clean builds, without « »: JS +1,119 B, about 250–300 B of it the direction actions' three icons in the eager registry (the registry is built once at load, so they can't move to the lazy Align or palette chunks without a mutable registry), CSS +68 B; the 837 B over the line raised `EDITOR_CHUNK_LEDGER_BYTES` from 2,290 B to 3,127 B, as byte budgets don't block features, owner 2026-11-22) |
   | `linkHost` pass-through | LK1 | 60 B |
   | Status pill placement map and the desktop `shell` placement (layout in desktop CSS) | #212 (desktop library gaps) | 1 B (measured +1 B) |
   | Image-store host seam: the `images` option, the host's media kit and upload in place of the sandbox's, and the paste listener taking them | P2.6b (#208) | 104 B (measured 394,550 → 394,654 B on `integrate/wave-1-batch` at `bcaf3d6`) |
   | Inline-image watch: the editor starts the host's `watch` once bound, gated by `WriteGate` and the schema guard | P2.6c (#211) | 36 B (measured 394,654 → 394,690 B over #208) |
   | `[[` trigger | LK3 | 120 B |
   | "Type / for blocks" placeholder (shipped with the bubble work) and the `hints` choice slot | OB2 | 10 B (the slot measured +6 B: +20,483 → +20,489 B over OB1 at `fa331e8`, clean builds; the sheet, its key listener and `lib/hints.ts` are outside the group) |
   | Phone keyboards: prose and code `autocorrect` / `autocapitalize` / `spellcheck` attributes (D41, v8) | M19 | 40 B |
   | Undo-gesture handler, **only if spike M18 shows native undo mutates the DOM** (D41, v8) | M19 | 80 B, conditional |
   | Markdown paste hook: the `clipboardTextParser` prop and the idle load of the lazy rule (E2) | P2.12 | 152 B (measured 152 B on `main` at `1548d5e`, 129 B at `84a9458`; **owner-approved 2026-11-22**, #179) |
   | Bubble and quick insert P1/P4: the `setStyleLift` hook, List and Quote in the `style.*` value, the phone Insert sheet's nested lazy load | P1/P4 (#183) | 26 B (measured on `main` `2764fb5`: 394,519 → 394,545 B; **owner-approved 2026-11-22**) |
   | Page controls: ⋯'s lazy chunk gains a second loader (Page width and Page… load the Page popover's chunk), so Turbopack moves the menu's loaders into a file of their own and the editor's loader list names one more chunk; no editor code changes | P2.9c-2 | 11 B (measured 394,540 → 394,551 B on `main` at `44d48d8`, clean builds; every other editor file byte-identical) |
   | `NodeViewsRenderOnce` rebuilds when any node view is missing, not only when none are, so desktop's remote media gate keeps its views through Tiptap's unmount (offline revision §7.1) | OF2 | 14 B (measured on `80316bf`: 394,540 → 394,554 B) |
   | The outline overlay also closes when focus lands outside it from nowhere: on macOS, Gecko and WebKit don't focus a clicked toolbar button, so an action that rebuilds the outline removed the focused item and the overlay stayed open (found by the `firefox` project) | Q7 (#215) | 34 B (measured on `b049b10`: 394,564 → 394,598 B, clean builds) |
   | Outline id guard: the outline skips a heading without a `data-toc-id` instead of crashing dnd-kit (found by P2.8b's import) | P2.8b | 6 B (measured: +16,652 → +16,658 B on #198 at `7ea4f44`; +16,662 → +16,667 B on `integrate/wave-1-batch` at `bcaf3d6`, +16,665 B after review round 2) |
   | Settings: no editor code; the editor's loader list names the Page popover chunk, whose content hash changed when the panel took Settings' `scope` | P2.9b (#216) | 4 B (measured 394,555 → 394,559 B over #203 at `d8c0ccf`, clean builds) |
   | P2.12 surfaces: the five `block.` and `document.` registry stubs (ids and labels; checks, runs, icons and keywords install from a lazy body, contract A23) | P2.12 | 238 B (measured 394,550 → 394,788 B against `integrate/wave-1-batch` at `bcaf3d6`, clean builds; recorded under the 2026-11-22 rule that byte budgets don't block features) |
   | P2.10 web Download: two `document.` registry stubs; the `.md` is P2.8a's export written by the open editor's own extensions with the export's renderers (`lib/headless/markdown-render.ts`), so the download chunk shares no module with the editor's group | P2.10 | 69 B (measured 394,791 → 394,860 B against `b9458f6`, clean builds) |
   | P2.10+ web Download with images: no editor code; the only change to the group is the loader stub naming the Download chunk's new hashed file (same 2,061 B raw), whose gzip size moves a few bytes either way with the hash | P2.10+ | 0 B (measured +24,782 → +24,782 B against `feat/print-loads-images` at 4a5d36e, clean builds; no line) |
   | Paste rule budget: `PasteRuleBudget` runs every extension's paste rules under a per-textblock cap (`PASTE_RULE_MAX_MATCHES_PER_BLOCK`, 100) and a per-paste cap (`PASTE_RULE_MAX_MATCHES`, 500), so a plain-text paste no longer costs matches² (12 KB took 1.8 s, 63 KB crashed the tab). A bug fix, not feature work | #219 | 490 B (measured on `main` `607cd92`: 394,540 → 395,030 B) |
   | Linear Markdown tokenizers (`extensions/markdown-linear`): task list, table and underline tokenizers, and marked's URL trim, table check and GFM paragraph rule, which read a line or two instead of the rest of the document, so Markdown paste can't freeze the tab | #217 | 1,028 B (measured: +16,652 → +17,680 B on `main` at `44d48d8`) |
   | Markdown paste worker: the eager `handlePaste` delegator that holds a paste back while the worker converts it (the worker is built outside Next.js, `scripts/build-workers.ts`) | `feat/markdown-paste-worker` | 14 B (measured: +17,680 → +17,694 B on #217) |
   | Tiptap 3.35.1: the 3.34.0 → 3.35.1 bump of every `@tiptap/*` package (y-tiptap 3.3.0 → 3.3.1), upstream code only, with the core, markdown and y-tiptap patches re-made unchanged. A dependency update, not feature work | #225 | 602 B (measured: 397,770 → 398,372 B on `main` at `c57b825`, clean builds) |
   | Paste rule refactor: no editor code; the editor's loader list names the lazy rule chunk, whose content hash changed when its replay slice moved into `replaySlice` | #226 | 3 B (measured +19,882 → +19,885 B on `main` at `c57b825`, clean builds) |
   | « » by script: the smart-quotes gate picks « » where the block's first letter is Arabic script (languages design §6.5), with the empty-block walk and the closing-mark pairing | P2.13 follow-up (#228) | 218 B (measured, clean builds) |
   | RTL heading grip: the drag grip placed on the heading's start side from its computed `direction`; the fold widget's margins logical | P2.13 follow-up (#231) | 6 B (measured, clean builds) |
   | P4.3 web share view: the toolbar floor (174 B), a share's folds kept in memory (129 B) and Turbopack's re-chunking when `/s/` loads the editor from a second lazy root (1,802 B) | `feat/p4-3-web-share-view` | 2,105 B (measured: 398,371 → 400,476 B on `main` at `f3f33b1`, clean builds) |
   | P4.6 schema skew: `minSchema` on the colour and size actions and the host `extensions` prop (the floor guard itself is in the share chunk) | `feat/p4-6-schema-skew` | 421 B (measured: 400,476 → 400,897 B over P4.3, clean builds) |
   | P4.7 presence: the collaboration caret configured with the identity (`user: getUserIdentity()`), which fixes unnamed carets; presence mounts outside the editor chunk | `feat/p4-7-presence` | 6 B (measured: 398,371 → 398,377 B on `main` at `f3f33b1`, clean builds) |
   | M22 touch organise (phones and tablets §5.2–§5.4): the outline row ⋯ trigger and its move, the per-gesture pointer sensor, the phone outline's close button and its CSS, with `NEXT_PUBLIC_TOUCH_ORGANISE=1` (+51 B with the flag off as it ships) | `feat/m22-touch-organise` | 922 B (measured: +20,483 → +21,405 B on `main` at `f3f33b1`, flag on, clean builds) |
   | Web library Export all (W7): no editor code; the editor's loader list names the lazy headless Markdown chunk, whose content hash changed when `markdownFile` became `markdownBody` plus `withFrontMatter` | #270 | 1 B (measured +20,483 → +20,484 B against `main` at `f3f33b1`, clean builds) |
   | LD1 heading sizes (`extensions/heading-scale`): the level→size map on the editor root and node decorations only for headings a section sizes differently, so long documents stop paying blocks × headings per keystroke (spike B0) | `perf/ld1-top-level-diff` | 275 B (measured: 398,371 → 398,646 B on `main` at `f3f33b1`, clean builds) |
   | LD1 first-key restyle: CaretBlockVisible sets `has-floats` on the editor root while a top-level block floats, so the blocks-after-a-float sibling rule applies only then (spike B0) | `fix/ld1-first-key-restyle` | 135 B (measured: 398,371 → 398,506 B on `main` at `f3f33b1`, clean builds) |
   | LD1 outline lookup: `collectTocItems` maps heading ids to elements in one pass over the editor's children instead of `nodeDOM` per heading (spike B0) | `feat/ld1-outline-lookup` | 85 B (measured: 398,371 → 398,456 B on `main` at `f3f33b1`, clean builds) |
   | LD1 outline rows: a per-id row store and a memoized dnd-kit tree, so a heading's change re-renders its own row instead of every row (spike B0) | `feat/ld1-outline-render` | 658 B (measured: 398,371 → 399,029 B on `main` at `f3f33b1`, clean builds) |
   | Heading sizes after a whole-heading delete: `canMapDecorations` refuses a step that removes whole top-level blocks | `fix/heading-decoration-mapping` | 3 B (measured: 398,646 → 398,649 B on #310, clean builds) |
   | Templates: the `recentTemplates` choice slot's name (onboarding §3.5 step 7); the picker, flows and starters are desktop-shell chunks | TM1 | 9 B (measured +20,489 → +20,498 B over OB2, clean builds; recorded under the 2026-11-22 rule that byte budgets don't block features) |
   | Wave 3 batch D reconciliation: the batch D rows above (Export all through Templates) and the batch's other PR lines in `scripts/check-editor-chunk-size.ts` were each measured on their own branch against `f3f33b1` and sum to 3,143 B; merged, the batch measures +1,438 B over `main` at f741112 (clean builds, 401,223 → 402,661 B gz). The total takes the measured bytes. | `integrate/wave3-d` | 1,438 B (measured) |
   | M24 Send a copy on phones (with T30's #348, #352, #362 merged): the HTML copy's page wrapper split from the schema (`lib/export/html-page.ts`), so the editor's merged module stays whole | `feat/m24-phone-share-sheet` | 34 B (measured: 402,659 → 402,693 B gz over M23, 12 files both, clean builds with no flags) |
   | DOMPurify 3.5.0: the 3.4.17 → 3.5.0 security bump (GHSA-hrxw-jjj6-2g2j), upstream code only; the editor imports DOMPurify to sanitize Mermaid SVG. A dependency update, not feature work | #427 | 535 B (measured: 407,192 → 407,727 B on `main` at `3ba2a2b`, clean builds) |
   | Separated table borders: editor tables draw each cell's right and bottom edge and the table's top and left in place of `border-collapse: collapse`, which Gecko computes in time quadratic in a rowspan's length (14,000 rows under one cell: 1.7 s before the table showed). CSS only | #431 | 43 B (measured: 407,727 → 407,770 B on `main` at `ebc2a0a`, clean builds) |
   | Concurrent first typing: the y-tiptap patch's `alignTextRuns` edits each Yjs text of a block holding several side by side in place (and empties them in place when the block is cleared), so two windows typing first into one empty paragraph keep both words; y-tiptap's sync plugin is eager. A fix, not feature work | #436 | 119 B (measured: 407,727 → 407,846 B on `main` at `ebc2a0a`, clean builds) |
   | Ragged tables filled by size: `TableSpanGuard` fills a ragged table whose fill is at most 64 KiB (`TABLE_FILL_CLIENT_MAX_BYTES`, sized by `fillSize`/`fillBytes` in `lib/table-fill.ts`) with a local edit or caret in it, and refuses local steps that change a larger one's rows, cells or spans; `table-lock.ts` turns the structure commands off in a ragged table, makes prosemirror-tables' handlers and column resizing stand aside there and draws a locked table's note. Hocus's load-time fill (`lib/table-fill-load.ts`) is not in the group | #423 | 1,907 B (measured: 408,301 → 410,208 B on `main` at `99531a3`, clean builds) |
   | Inline nodes in a block's Yjs texts: the y-tiptap patch's `alignInlineChildren` replaces #436's `alignTextRuns` and writes a textblock whose inline children don't line up with its Yjs children as in-place edits, so a hard break added in or next to one window's text keeps the other window's crossing keystrokes; y-tiptap's sync plugin is eager. A fix, not feature work | #445 | 1,085 B (measured: 410,208 → 411,293 B on `main` at `dd1bf8f`, clean builds) |
   | Linear table map: `patches/prosemirror-tables@1.8.5.patch` makes `findWidth` keep a running sum of the columns rowspans carry into each row instead of rescanning every earlier row, so an edit inside a table under a 14,000-row rowspan takes 22–28 ms instead of about 1 s (prosemirror-tables is eager: the table extension). A fix, not feature work | #431 | 21 B (measured: 410,208 → 410,229 B on `main` at `dd1bf8f`, clean builds) |
   | Caret scroll settled after a long paste: `CaretBlockVisible` runs a local scroll to another top-level block again, for a few frames, when layout moves the caret (off-screen blocks render at their real height after ProseMirror measured past their estimates), until a wheel, touch or pointer press; every look but classic estimates blocks in its own lines (`4lh`, `1lh`, `9em`, CSS) | #481 | 377 B (measured: 411,314 → 411,691 B on `main` at `44183df`, clean builds) |
   | Production's other flags, recorded by no PR: comments, presence, shares, web Settings, touch organise and the rest of `deploy/production.env` grow the group in the build production ships, which CI did not measure until #475 | #475 | 1,716 B (measured: production's flags on `main` at `92cbe06` +41,018 B against the +39,302 B fence; the default build +33,802 B; clean builds) |
   | A collaborator's inline node before the caret: the y-tiptap patch's `placeByTextOffset` keeps a restored selection end's offset in its block's text, mapped through one text edit in the same change, and its side of the inline nodes there, when a collaborator adds or deletes a hard break or smart chip in the block, and `relativePositionKept` lets Yjs break a tie only while the caret's letter survived; y-tiptap's sync plugin is eager. A fix, not feature work | #493 | 664 B (measured: production's flags 418,906 → 419,570 B on `main` at `80fec89`; the default build 411,690 → 412,333 B, 643 B; clean builds) |
   | The remote caret mapped through every edit in its block: the y-tiptap patch's `mapThroughEdit` replaces `placeByTextOffset` with a token diff of the block's text and inline nodes, so a restored selection end lands where the change's cheapest edits put it when a collaborator adds, deletes or moves a hard break or smart chip in the block, with text edited on both sides of it at once; y-tiptap's sync plugin is eager. A fix, not feature work | #496 | 828 B (measured: production's flags 420,545 → 421,373 B on `main` at `646240c`; the default build 412,651 → 413,480 B, 829 B; clean builds; the library group +2 B) |
   | **Total** | | **15,698 B, or 15,778 B with the undo handler** |

   - **Headroom:** 4,385 B real when D23 was decided (the 24,064 B budget less `main` at 19,679 B). By P2.2, `main` had shrunk to +15,284 B (08b7663), so P2.2 set the fence at +16,864 B (15,284 + 1,580) in `scripts/check-editor-chunk-size.ts`; after P2.2 1,286 B remain for the other lines. P2.1c added its 275 B line and raised the fence by exactly that, to +17,139 B (15,284 + 1,855); its bytes sit with the lazy editor chunk so that first load stays flat (−32 B). #134 added its 198 B status-chip line and raised the fence by exactly that, to +17,337 B (15,284 + 2,053); first load +1 B. LK4's Links to This Document added a 14 B line with no editor code (its id and label are desktop-only, so the web build drops them; the loader list names lazy chunks whose hashes changed; 398,371 → 398,385 B gz) and raised `EDITOR_CHUNK_LEDGER_BYTES` by exactly that, to 5,736 B.
   - **Phones (D41):** M27's hardware-keyboard listener (shortcut glyphs) stays **out** of the editor chunk.
   - **Fencing:** P2.2 lowers `EDITOR_CHUNK_BUDGET_BYTES` to the size on `main` plus the ledger total, so unrelated work can't spend these bytes. Raising it needs an amendment to this rule. While D41's conditional 80 B undo line is unconfirmed, the fence is `main` + 31,721 B (1,580 B, plus P2.1c's 275 B line, #134's 198 B line, P4.10's 420 B line, P2.12's 152 B paste-hook line and the bubble and quick insert work's 26 B line, all three owner-approved 2026-11-22, and, recorded under the 2026-11-22 rule that byte budgets don't block features, P2.9c-2's 11 B page-controls line, OF2's 14 B line, Q7's 34 B outline fix (#215), the 837 B P2.13's measured 1,187 B runs over its 350 B line (#220), P2.8b's 6 B outline guard, P2.9b's 4 B Settings line, #212's 1 B status pill, P2.6b's 104 B image-store host, P2.6c's 36 B inline-image watch, P2.12's 238 B surfaces, P2.10's 69 B Download, #219's 490 B paste rule budget, #217's 1,028 B linear Markdown tokenizers, the paste worker's 14 B (#221), the Tiptap 3.35.1 bump's 602 B (#225), the paste rule refactor's 3 B (#226), « » by script's 218 B and the RTL heading grip's 6 B (P2.13 follow-ups), the 21 B M19's measured 61 B runs over its 40 B line with its flag on, the P4.3 share view's 2,105 B, P4.6's 421 B, P4.7's 6 B and M22's 922 B touch organise, measured with its flag on, wave 3 batch D's measured 1,438 B, `integrate/wave3-d`, wave 4 batch E's measured 558 B, `integrate/wave4-e`, the menu key replay's 87 B, wave 4 flaky cleanup, the 244 B click and key selection fix (#382, #387) and `integrate/batch-c`'s measured 2,451 B (the 1,984 B table span bound, #397, the 27 B shared ICU formatter, #404, and the 431 B Home and End line keys, #401) #415's measured 1,145 B table fill the DOMPurify 3.5.0 bump's 535 B (#427), the 412 B Copy to a new document notice (#431), the separated table borders' 43 B (#437), the concurrent first typing fix's 119 B (#436), #423's measured 1,907 B ragged table fill by size and the inline-node alignment's 1,085 B (#445) and the linear table map's 21 B (#431) #481's measured 377 B caret scroll settle and the 4,170 B the library flag adds once production turns My documents on, measured with production's flags (2026-12-06), and the 5 B of X posts as link cards in My documents (#474), and the 1,716 B production's other flags added with no line, #475, and the 664 B remote inline-node caret fix, #493, and the task-list checkbox fix's 274 B, #501, and the 40 B of interface-text isolation in RTL, #468: 37 B in the default build, and the 30 B sandbox `?doc=` links, #497: 5 B in the default build, and the 631 B batch 5 paid when every Turbopack module id grew a digit, 2 B in the default build, and the Mermaid source pane fix's 39 B, #512, the same in both builds, and the 1,070 B that keep what the writer types while a slow palette open loads for its search, #476: 1,102 B in the default build, and the task boxes' contrast and keyboard access, 645 B, #506 and #503: 399 B in the default build, and batch 8's 1,100 B, the remote caret's edit mapping #520, the table column floor #519 and the sankey floor #521: 1,117 B in the default build, and #526's 131 B keeping a folded Mermaid head on one row on phones, and the 935 B that keep a caret before the same letter through a collaborator's block split or join, #523: 918 B in the default build, and the 8 B that stop a repeated list item pulling that caret, #529: 14 B in the default build). If spike M18 confirms the line, the fence rises to `main` + 31,801 B with no further approval (pre-approved by D41). `scripts/check-editor-chunk-size.ts` holds 31,301 B (2,053 B plus P2.12's 152 B, raised in #179, the bubble and quick insert work's 26 B, raised in #183, P2.9c-2's 11 B, OF2's 14 B, and the 2,861 B of wave 2's lines above, each raised by its own PR and summed when the wave was integrated, the Tiptap 3.35.1 bump's 602 B (#225), the paste rule refactor's 3 B (#226), « » by script's 218 B, the RTL heading grip's 6 B, M19's 21 B, the P4.3 share view's 2,105 B, P4.6's 421 B, P4.7's 6 B, M22's 922 B, wave 3 batch D's measured 1,438 B, wave 4 batch E's measured 558 B, the menu key replay's 87 B, the click and key selection fix's 244 B (#382, #387) and `integrate/batch-c`'s measured 2,451 B (the table span bound's 1,984 B, #397, the shared ICU formatter's 27 B, #404, and the Home and End line keys' 431 B, #401) #415's measured 1,145 B table fill the DOMPurify 3.5.0 bump's 535 B (#427), the Copy to a new document notice's 412 B (#431), the separated table borders' 43 B (#437), the concurrent first typing fix's 119 B (#436), #423's measured 1,907 B ragged table fill by size and the inline-node alignment's 1,085 B (#445) and the linear table map's 21 B (#431) #481's measured 377 B caret scroll settle and the library launch's 4,170 B and the X link card's 5 B (#474), production's other flags' 1,716 B (#475) and the remote inline-node caret fix's 664 B (#493) and the task-list checkbox fix's 274 B (#501) and the interface-text isolation's 40 B (#468) and the sandbox `?doc=` links' 30 B (#497) and batch 5's 631 B module id step, the Mermaid source pane fix's 39 B (#512), the palette's typed-ahead search's 1,070 B (#476) and the task boxes' 645 B (#506, #503) and batch 8's 1,100 B (#520, #519, #521) and the folded Mermaid head's 131 B (#526) and the block split caret's 935 B (#523) and the repeated list item's 8 B (#529)) until P4.10 raises `EDITOR_CHUNK_LEDGER_BYTES` by exactly its 420 B line in its own PR, as P2.1c and #134 did, so unrelated work can't spend those bytes first. *(P4.10 part 1, 2026-11-30: the mount is bundled only in a build with `NEXT_PUBLIC_COMMENTS=on`, so the dark web build grows 18 B and the script holds 5,740 B; the 420 B line is spent, and raised, by the PR that turns comments on, which measured +1,159 B over the dark build with the flag on.)*
   - **A PR that would go over its line** stops for a budget review. A line's unused bytes don't move to another line without an amendment.
   - **Two builds (#475):** the ledger counts the build production ships, with `deploy/production.env` applied. CI measures it in `Bundle fences (production flags)` and the default build (every dark feature off) in `Lint, typecheck, unit tests, build`; the default build's fence is the production fence less `EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES`, what production's flags add (7,216 B on `92cbe06`, 7,894 B after batch 5: the 49 B its lines differ between the builds and the 629 B module id step only the production build took, 7,862 B after #476's −32 B), so dark code can't grow the default build unrecorded either. A PR that grows the production build by P and the default build by D records a P-byte line, raises `EDITOR_CHUNK_LEDGER_BYTES` by P and `EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES` by P − D. The library fence (`scripts/check-library-chunk-size.ts`) is measured on the production-flags build only; the default build has no library.
   - **Cut order if the ledger is over:** LK3, then « » by script, then the i18n core, then P2.13 last.
   - **LK3 measures `slash-trigger` first** (with `SlashMenuHost` it must stay under 1,000 B gz, AGENTS.md) before adding its own bytes.
6. **Decoration hosts follow the `action-preview` stub pattern.** That covers comment highlights and "Updated" highlights.
   - **Amended 2026-11-22 (coordinator decision, P2.11): paint-only layers may use the CSS Custom Highlight API instead of a decoration host when they add no editor bytes.** Such a layer lives in a lazy chunk, follows the editor's `transaction` event, registers no plugin and never changes the editor's DOM, so typing, IME composition and remote updates are not redrawn because of it. Find hits (P2.11) are the first such layer: 0 B of editor chunk (−44 B measured). P2.2's decoration host is unaffected and still hosts comment and "Updated" highlights.
   - **Condition: the feature must still work where the API is missing** (Firefox before 140, Safari before 17.2). Find does: it paints no hits there, but the bar shows the count, and each move to a hit (typing the query, Enter, ⌘G, a replace) selects that hit in the editor without taking focus, so the `Selection` extension shows it as the blurred selection (`SelectionPainter`). Document changes never move that selection. A unit test stubs `CSS.highlights` to undefined.
   - **Paint cap: 25 hits per textblock (coordinator decision, 2026-11-22).** Chromium updates every live range in a text node on each edit, so the cost of typing in a crowded block grows faster than the ranges in it. A textblock with more than 25 hits paints only the 25 around the current hit; the window is centred on it and follows each step, and every hit is still counted and stepped through. Measured with `find-perf.spec.ts`, "one block with 5,000 hits", at 3× CPU throttle (where a 200 cap reproduced CI's +25 ms), two runs per cap, as the median and p95 that Find open adds to keystroke-to-paint:

     | Cap | Median | p95 |
     |---|---|---|
     | 1 | +0.1 to +0.3 ms | +10 to +15 ms |
     | **25** | **+0.9 to +1.5 ms** | **+3.5 to +5 ms** |
     | 50 | +3.9 to +4.0 ms | +10 ms |
     | 100 | +8 to +9.6 ms | +18 to +20 ms |
     | 200 | +20 to +34 ms | +38 to +40 ms |

     The budget is +4 ms median and +20 ms p95. Limiting painting to the viewport would not help, because a single dense paragraph shows hundreds of hits on one screen.
   - The eager plugin holds only a `DecorationSet` plus a meta command.
   - All logic lives in a lazy chunk, which never calls `registerPlugin`.
   - A layer can opt into `map: true`, so its decorations are mapped through document changes (`DecorationSet.map`) instead of cleared. Comments use it (comments design §8).
   - `WriteGate`, the no-provider change and these hosts share one 300 B gz line in the rule 5 ledger (D23), measured in P2.2.
7. **Preferences that change how *I* see a document never change it for collaborators.** Only the title, the content and comments (D9) live in the Y.Doc. No preference is ever written to it.

---

## 2. Document title

**The first heading is the only real title.** There is no separate title field and no rename that bypasses the heading.

### 2.1 One helper everywhere

`displayTitle(fragment)` is a pure function. It reads Yjs through `toDelta`, so the desktop batcher can use it without ProseMirror.

| Step | What it does |
|---|---|
| Hard breaks | Become spaces. Today `textContent` drops them, so words run together (`document-editor.tsx:215`). |
| Whitespace | Collapsed, then trimmed. |
| Empty title | Shows "Untitled". The *stored* title stays empty. On the web it is still written as "Untitled" for old cached clients. |
| Length cap | 200 UTF-16 code units, cut back to the last grapheme boundary (`Intl.Segmenter`), so an emoji is never split. Today `use-synced-tabs.ts:327` and `tab-api.ts:88` slice in the middle of surrogate pairs, and a Yjs round trip turns half an emoji into U+FFFD. The IPC guard `title: opt(str(200))` holds this cap. |
| Per-surface cuts | Tab 40, window title 80, sidebar row CSS ellipsis, OS recent list 60, file name 80 after cleaning. Each is a grapheme-safe ellipsis. |

**Surfaces that use it:**
- the tab and window title
- the sidebar
- Quick Open
- Open Recent
- the Dock menu and Jump List
- backup and export file names
- the share dialog
- the handoff page, which shows nothing before the click

### 2.2 When the title updates

- **On desktop, the title comes from the document itself, whoever edited it.** On the web it updates only on local edits.
  - The web rule (`isChangeOrigin`) would never retitle a document after a collaborator's edit, or after a snapshot restore through `updateYFragment`.
  - The batcher sends `title` with the append whenever `displayTitle` changes.
- **Duplicate titles are allowed.**
  - Quick Open and lists show the folder path to tell them apart.
  - File names get a short id suffix.
- **Right-to-left and mixed-direction titles** render with `dir="auto"` on every surface.

### 2.3 Renaming from the sidebar (F2)

Renaming edits the first heading.

| Where the document is | How the rename runs |
|---|---|
| Open in this window | Through its editor, as one undoable transaction. |
| Open in another window | Sent to that window, which runs it through its editor. |
| Closed | The requesting window claims it in main's registry, then runs the real `local-session.open`, which applies migrations and refuses if the document is read-only. It calls `setTitleText`, flushes, and releases. While the claim is held, opening the document from another window waits until it is released. |

`setTitleText`:
- replaces every child of the heading (hard breaks are separate elements)
- keeps `level` and the id attributes
- creates the heading if the document was never opened
- uses the new origin `rename`

Renaming a live document renames it for everyone. The rename field says: "Renames it for everyone with the link."

### 2.4 Untitled documents

- ⌘N creates a document with an empty title and puts the caret in the heading.
- An untitled document that is still empty when you close it is **kept**. Deleting things on close is surprising.
- Trash shows it as "Untitled", with its creation date.

---

## 3. Tags

**Owner decision D7: full tags in v1.** Tags are kept on this computer only, never in the Y.Doc, so collaborators don't see them.

| Feature | Details |
|---|---|
| Add and remove | A tag row under the title, Document › Tags…, ⌥⌘T on macOS (menu-only on Windows and Linux: Ctrl+Alt+T is AltGr+T on many layouts and opens a terminal on GNOME). Autocomplete from existing tags; a new name creates the tag. |
| Sidebar | A Tags section, collapsed by default, with no counts. Clicking a tag opens a list of its documents. |
| Filter | Any list view filters by tag. Several tags combine as AND. |
| Rename | F2 on a tag in the sidebar, or Tags › Rename…. The rename applies everywhere at once. |
| Merge | Renaming a tag to an existing tag's name asks: "Merge "plans" into "planning"? 12 documents will have "planning". [Merge] [Cancel]". |
| Colours | 8 fixed colours. Each colour pairs with a text label, never colour alone, and passes contrast in light and dark. Default: none. |
| Delete | "Delete tag "planning"? It will be removed from 12 documents. The documents are not deleted. [Delete tag] [Cancel]". Undo is available for 5 s. |
| In files | Written as front matter in Markdown backups and exports. Read back on import. |

**Data**
- `tags(id, name UNIQUE NOCASE, color NULL)` and `doc_tags(doc_id, tag_id)` in SQLite on desktop.
- The same stores in IndexedDB on the web.
- Limits: 40 characters per tag, 20 tags per document.

**Later:**
- tags shared with collaborators
- nested tags

**Owner PRs:**
- P2.6: the `tags` and `doc_tags` tables
- P2.7b: list filter, sidebar section, rename and merge
- P2.9b: tag row and colours
- W2 (IndexedDB stores) and W5 (the shared `components/library/` UI): the same features on the web library

## 4. Page preferences

**Owner decision D10: all page preferences in v1.** The [preferences design](2026-11-16-preferences-design.md) defines every setting (its default, scope, storage, first-paint path and PR) and wins over this section. This is the summary.

- **Defaults are app-wide and per viewer.** Desktop keeps them in main's `meta('prefs')` row. The web keeps them in `tinydocy-ui` slots, per origin, so the sandbox and the web library each have their own. They never go in the Y.Doc.
- **A document can override its width wherever a library exists:** on desktop (`doc_view(doc_id, width, place, remote_images)` in SQLite, created by P2.6) and in the web library (IndexedDB `doc_view`). **The public sandbox has app-wide width only.** Its documents are public and shared, so a per-document view key adds nothing there.
- The override is read during `local-session.open`, before the editor mounts, so there is no jump. The skeleton shows the app default.
- On a library host, the Page popover's Width sets **this document**. When it differs from the default, the popover offers **Use for all documents** and **Reset**.
- **Styles.** Four named styles set five knobs (font, text size, width, spacing, letter spacing): **Default**, Comfortable reading, Compact and High legibility. Changing a knob keeps the style and shows "· Custom" (preferences design §4.4).

| Preference | Values | Default | Where |
|---|---|---|---|
| Style | Default · Comfortable reading · Compact · High legibility | Default | Page popover, Settings › Page, palette |
| Page width | Narrow 30 em · Standard 33 em · Wide 46 em · Full (text kept to 46 em) | Standard | View › Page Width (this document), Page popover, Settings › Page (the default), palette |
| Text size | 14 · 16 · 18 · 20 · 24 · 28 · 32 px, stored in rem | 16 (owner Q1; if 15 is kept, the ladder is 13 · 15 · 17 · 19 · 22 · 26 · 30) | View › Text Size, Page popover, Settings › Page, palette. On desktop only, ⌘+ / ⌘− / ⌘0 and Ctrl+wheel change it, never page zoom. The web never captures those keys. |
| Font | Default (Arial) · Sans (Inter) · Serif (Source Serif 4) · Mono (JetBrains Mono) · Legible (Atkinson Hyperlegible Next, Q3) | Default | View › Font, Page popover (under Adjust), Settings › Page |
| Spacing | Compact · Normal · Relaxed (line height 1.45 / 1.6 / 1.8, paragraph gaps to match) | Normal | Page popover (under Adjust), Settings › Page |
| Letter spacing (Q3) | Normal · Wide · Wider (Wider = WCAG 1.4.12) | Normal | Page popover (under Adjust), Settings › Page |
| Show the outline | On / Off | On | View, Page popover, Settings › Page |
| Reading mode | On / Off, per window, never stored | Off | View › Reading Mode (⌥⌘R), Page popover, ⋯ |
| Spellcheck | On / Off, plus up to 3 languages on Windows and Linux | On, the system language | Settings › Writing; Edit › Spelling |
| Smart quotes and dashes | On / Off, never inside code (Q2) | On (today) | Settings › Writing |

**Existing sandbox browsers keep today's exact look** (the `classic` state: 15 px paragraphs, 1.15 line height, a 648 px card) until they choose a style or change a setting. New browsers, the web library and desktop get the new defaults (preferences design §5.6).

**Facts that shape the implementation:**
- The default document font stays **Arial** (`document-editor.scss:45`), now named "Default (Arial)", with `"Liberation Sans", Arimo` added for Linux. The interface uses Inter. Code keeps its own monospace stack whatever the page font.
- **Bundled fonts work offline.** Fonts are subset to Latin plus Latin Extended, and loaded only when chosen, through `font-display: swap` in a small global stylesheet. They add no weight to the editor chunk. The web build serves them from `/_next/static`.
- Focus mode and typewriter scrolling are later work.

**How preferences apply**
- **CSS only.** The prefs applier writes `data-*` attributes on `<html>` (the theme stays the `.dark` class that Tailwind needs), and CSS maps them to variables. HeadingScale emits `--hd-size` in em, so headings follow text size, and size marks are in em. No plugin rebuilds.
- **Before first paint.** One boot script applies the saved values, safe on `<html suppressHydrationWarning>`. On desktop it runs by CSP hash, with values from main's preload snapshot.
- **Skeleton.** `app-skeleton.scss:70` hard-codes 648 px, so it reads the same variables. Otherwise the page would jump.
- **Outline docking** replaces the single 950 px media query (`document-editor.tsx:160`) with one rule: the outline docks when the **main area** beside the files sidebar is at least the card width + 302 px (the 270 px outline plus a 32 px gutter). Card width is `measure × text size + 96` px, computed from preferences, never measured, so nothing changes on its own. Full never docks. `classic` keeps today's 950 px. Below the threshold the outline is the overlay, closed by default.

  | Text size → | 14 | 16 | 18 | 20 | 24 | 28 | 32 |
  |---|---|---|---|---|---|---|---|
  | Narrow (30 em) | 818 | 878 | 938 | 998 | 1118 | 1238 | 1358 |
  | Standard (33 em) | 860 | 926 | 992 | 1058 | 1190 | 1322 | 1454 |
  | Wide (46 em) | 1042 | 1134 | 1226 | 1318 | 1502 | 1686 | 1870 |
  | Full | never | | | | | | |

- **Keeping your place.** After a width change, native `overflow-anchor` keeps the reading position. There is no JS anchoring on top.
- **Off-screen block heights.** `contain-intrinsic-block-size: auto` may keep stale heights. These are measured on a 1,000-heading document in the `perf` project.
- **Nothing changes width on its own.** Width changes only when you pick it.

**The web app gets** every page preference above. The sandbox has app-wide width only; the web library adds the per-document width. The web reaches them from ⋯ › Page…, the palette and a Settings dialog (W13). Under `NEXT_PUBLIC_REMEMBER_CHOICES=0` they apply for the session only, with the line "This site doesn't save settings. They reset when you reload.", and pages fall back to `classic`.

**Page popover** (library host: desktop and the web library). The sandbox's popover has no "This document" section, and its Width sets the default.

```
┌ Page ─────────────────────────────┐
│ THIS DOCUMENT                      │
│ Width (Narrow)(Standard)(Wide)(Full)│
│ Wider than your default.           │
│ [Use for all documents] [Reset]    │
│ ────────────────────────────────── │
│ ALL DOCUMENTS                      │
│ For all documents on this computer.│
│ Style  ◉ Default                    │
│        ○ Comfortable reading       │
│        ○ Compact                   │
│        ○ High legibility           │
│ Text size  [A−]  16 px  [A+]   ⌘+  │
│ ▸ Adjust font and spacing          │
│ ────────────────────────────────── │
│ ☑ Show the outline                 │
│ ☐ Reading mode               ⌥⌘R   │
│ Page settings…                     │
└────────────────────────────────────┘
```

**Owner:** P2.9c-1 (the page engine: shared, web-visible) and P2.9c-2 (choices, fonts, styles, the popover and the per-document width), both before P2.9b. The web fixes F1 (dark `--primary` contrast), F3 (System theme on the web) and F5 (link underlines) ship alongside, and W13 is the web Settings dialog. Each changes editor styles on the web too, so each needs a design review, and the engine needs a `perf` check.

---

## 5. Editor details users always ask for

These come from the request research, filtered by the staff review. Each row names its release and PR. "Shared" means the change lands in shared editor code, so the web gets it too.

| # | Detail | Today | Release | PR |
|---|---|---|---|---|
| E1 | **Find and replace** in the document: ⌘F, ⌘G and ⌘⇧G step through matches, ⌥⌘F replaces (Ctrl+H on Windows and Linux desktop; on the web, Replace is reached from the find bar only), Esc closes. Options: match case, whole word. Hits are highlighted with a decoration (rule 6). Never counts sidebar text. *As built (P2.11):* hits are painted with the CSS Custom Highlight API (rule 6, amended 2026-11-22), with a 25-hit paint cap per textblock (rule 6); where the API is missing, Find paints nothing but shows the count and selects each hit it moves to. F3 / Shift+F3 and Ctrl+G also step on Windows and Linux; Enter / Shift+Enter step from the field; Esc selects the current hit in the text once the writer has moved to one (typed, changed an option, stepped or replaced), and otherwise leaves the caret alone. Find keys pressed in another text field or a dialog stay theirs. Without Match case it also matches Arabic ي/ك against Persian ی/ک, Persian and Arabic-Indic digits against ASCII, and ignores harakat and tatweel (search-linking §3.2 steps 2–4, offset-preserving). Whole word treats ZWNJ as part of a word. At most 10,000 hits are kept ("10,000+"); Replace all replaces every one, unless that would add more than 256 KiB of text ("Too large to replace"); the replacement is at most 1,000 characters. On for the web and the desktop app (owner decision, 2026-11-22: ⌘F / Ctrl+F, ⌘G and F3 belong to Find on the document page); `NEXT_PUBLIC_FIND=0` turns it off for any build. | Missing (the heading filter can't step or replace) | Local release, shared | **P2.11** (new) |
| E2 | **Pasted Markdown renders as formatting** when the clipboard has only plain text that parses as Markdown. ⌘⇧V still pastes plain text. A one-time hint: "Pasted as formatted text. ⌘⇧V pastes plain text." | Missing (the parser is already loaded) | Local release, shared | **P2.12** (new) |
| E3 | **Word and character count** in a status popover from ⋯ and View › Word Count. It counts the selection when there is one. Computed lazily, never on each keystroke. | Missing | Local release, shared | P2.12 |
| E4 | **Move a block** and **duplicate a block.** **Keys (v7 staff review):** the first proposal, ⌥⇧↑ / ⌥⇧↓ and ⌥⇧D, conflicts on macOS (⌥⇧↑/↓ extend the selection to the paragraph edge, and ⌥⇧D types "Î" on the US layout). It was "checked against `lib/shortcuts.ts`", but that file only formats keys and binds nothing, so the check proved nothing. **v1 call: menu-only** (Format › Move Block Up, Move Block Down, Duplicate Block). Keys can be added later, once the keymap module's duplicate-combo test (UX spec §4.6) can prove them conflict-free. | Only whole sections move | Local release, shared | P2.12 |
| E5 | **Right-to-left text:** `dir="auto"` on text blocks, plus Format › Text Direction to override (stored as a `dir` attribute; a schema bump runs through the schema rollout runbook). | **Built (P2.13, 2026-11-30):** Align ▾ › Text direction and the palette (Automatic, Left to right, Right to left) | Local release, shared | **P2.13** (new; SE review) |
| E6 | **Print and Save as PDF** through the OS print dialog, using a print stylesheet that hides the chrome, keeps headings with their content and expands folded sections. | No print styles | Local release, shared | P2.12 |
| E7 | **Export Markdown and HTML, and Copy as Markdown.** Images in Markdown export go to a folder next to the file. | Export missing on the web. *As built (P2.10):* the web's ⋯ › Document › Download ▸ saves `.tinydoc` (the shared `TINYDOC2` codec, `lib/tinydoc/format.ts`) and `.md` (P2.8a's export with front matter, written by the open editor's own extensions with the export's renderers from `lib/headless/markdown-render.ts`; a parity test keeps it byte-identical to the headless export), named by `lib/filenames.ts`. *As built (P2.8+, P2.10+):* desktop exports Markdown with a `<name>-images/` folder, a Web Page (`.html`, images as data URLs) and `.tinydoc` with its assets, and Copy as Markdown keeps `asset:` refs (Send a Copy, §8.1); a web library Download carries its images (`.tinydoc` assets; Markdown with images as a `.zip` of `<name>.md` and `<name>-images/`, as on desktop) | Local release, shared | P2.8, plus P2.10 on the web |
| E8 | **Spelling suggestions** in the editor's context menu, with Add to Dictionary. | Missing on desktop | Local release | P2.9a |
| E9 | **Quick Open ignores accents and case**, and shows the folder path. It searches metadata only (D24): titles, tags, folder names and document properties, through the shared normalizer (diacritics, Arabic→Persian letter folding (ي→ی, ك→ک), tatweel, Arabic harakat and Hebrew niqqud dropped, ZWNJ ignored, Persian/Arabic-Indic digits → ASCII; languages design §4.6). Never body text. | Missing | Local release | P2.7a |
| E10 | **Make plain-text paste easier to find:** Edit › Paste as Plain Text (⌘⇧V). | Hidden | Local release | P2.9a |
| E11 | Sticky header rows in tables | Missing | Later | — |
| E12 | Focus mode and typewriter scrolling | Missing | Later | — |
| E13 | Comments | Missing | v1, with sharing (D9) | See [comments design](2026-11-16-comments-design.md) |
| E14 | Phone keyboards: revisit `autocapitalize="off"` and `autocorrect="off"` | Web issue | **Decided (v8, D36):** prose autocorrect on and `autocapitalize="sentences"`, code opts out, scoped by build target (the web library and sandbox on touch; desktop unchanged unless decided otherwise), never per render ([phones design](2026-11-16-phones-tablets-design.md) PT-D6). *As built (M19):* behind `NEXT_PUBLIC_PROSE_AUTOCORRECT` (`off` by default until M18's device checks pass; `caps` or `on`) | M19 |

**P2.12 status (2026-11-30): engines, paste hook and surfaces built; the desktop Format menu is left to P2.9a.** Part 1 (#156) built the engines and the print stylesheet at 0 B of editor chunk (measured against `main` at `903b5c8`: every editor JS and CSS chunk identical); the paste hook landed on its own 152 B line (#179); the surfaces (`feat/p2-12-surfaces`) add the registry stubs on the ledger line below ("P2.12 surfaces").

- **E4, built (`extensions/block-move/`):** `moveBlock(editor, "up" | "down")` and `duplicateBlock(editor)`, with `canMoveBlock` / `canDuplicateBlock` for menu state. A "block" is every top-level block the selection touches (a list or table moves whole). Each run re-reads the live document and is one Yjs undo step (`stopCapturing()` before and after). The title never moves, nothing moves above it, and the title is never duplicated ("The title stays first.", "The title can't be duplicated."). Given the fold state, a folded section is one unit: a block moves past it whole, and a folded heading moves or is copied with its hidden body. A duplicated heading loses its ids, so the id plugins mint new ones. **Concurrent edits:** Yjs 13 has no move, so one side of a move is deleted and re-created, and a collaborator's typing in that side meanwhile is lost (section moves behave the same). Block move re-creates the smaller side; on a tie, the passed block, so the moved blocks keep their edits. The smaller side is re-created whole, so typing anywhere inside it (a list item, a table cell) is lost too, and typing inside the larger side is kept. Tests pin each case, nested lists and tables included.
- **E2, built (`lib/markdown/parse.ts`, shared with IM1):** `markdownPasteSlice(parser, schema, text, model)` returns a slice only when the plain text has explicit Markdown syntax (indentation alone is not) *and* parses to formatting (a bare URL is not: the link and embed rules keep it). It takes `editor.markdown` or a headless `MarkdownManager` (it lexes with its `instance` first), so it has no DOM or editor dependency. **It gives nothing an HTML paste of the same content would not** (pinned against the production extensions): inline HTML keeps only what the schema's rules keep (no script, handlers or iframes, listed embed hosts included); `![alt](url)` is the same `image` node an `<img>` HTML paste makes, from any https host, as the web already allows (`img-src https:`; desktop's remote-image handling in the image-store design applies to both paths alike); a link whose href the link extension empties (`javascript:`, `data:`) keeps its text without the link, as in an HTML paste.
  - It returns null (plain text, as before) for Markdown with a raw HTML block, because the parser reads one against the title-first schema and makes it a level-1 heading (`<div>x</div>` → heading "x", a lone `<img>` → an empty heading), and for text over 64 KiB (`MARKDOWN_PASTE_MAX_CHARS`: it runs on the main thread; it was 256 KiB until the paste size guard) or whose parse would be slow.
  - Tiptap's task list, table and underline tokenizers, `@tiptap/markdown`'s HTML parsing and marked's URL trim re-read the rest of the document at every stop (24 KB of `"*a "` took 4.6 s in Chromium); `extensions/markdown-linear` (with marked overrides for the URL trim, the table check and the GFM paragraph rule's table lookahead) and `bun patch`es of `@tiptap/markdown` and `@tiptap/core` (`parseIndentedBlocks`) make them linear (#217). What stays quadratic is marked's own emphasis, strike and link matching on unmatched delimiters, so the rule runs the (now linear) block pass with inline lexing stubbed out, reads the exact inline runs, and pastes plain text when their cost (`markdownParseCost`: per run, the length squared over 250 plus, for each delimiter, the run's length for `*`, `_`, `~` and `=`, whose matched pairs re-lex what they hold, and its distance to the run's end for any other, plus, for each run of email local-part characters ending in `@`, its length times the rest of the run over 10) exceeds `MARKDOWN_PASTE_MAX_COST` (1,000,000) or there are more than `MARKDOWN_PASTE_MAX_RUNS` (4,000) runs and blank lines, or a line nests containers deeper than `MARKDOWN_PASTE_MAX_DEPTH` (32), or its tables exceed `MARKDOWN_PASTE_MAX_TABLE_CELLS` (100,000 header cells × table lines; marked pads every row to the header's width). A seeded fuzz test (150 mixes) and every adversarial shape the reviews found stay under 100 ms in Bun at the sizes they test: evidence for those shapes, not a bound on every input (inline HTML, below, was outside it).
  - *Headroom (`chore/paste-cost-headroom`):* charging every delimiter the whole run made the architecture spec's long table cells full of `code`, links and HTML cost 98% of the cap while parsing in 4 ms; charging the delimiters that don't pair the rest of the run (what the tokenizer scans from them) brings the specs' first 64 KiB to at most 68%. Emphasis, strike and highlight delimiters keep the whole-run charge, so the nesting attacks are admitted only at their old size. Worst at the cap (Apple M5 Max): nested emphasis pairs, 18 ms in Chromium (61 ms in Bun), as on `main`; the cap itself is unchanged.
  - *Email local parts (`fix/markdown-paste-email-cost`):* marked's GFM text rule stops after every character of a local part that ends in `@`, and at each stop reads on to the `@` (as does the URL rule's email branch) and its start hooks read the rest of the run, so `"a."` × 7,600 then `@` (15 KB, cost just under the cap) took 195 ms in Chromium and 333 ms in Bun, and with inline HTML the main thread parses it; charged as its length times the rest of the run, it is admitted at 3 KB and parses in 10 ms in Chromium.
  - *Inline HTML (`fix/markdown-paste-email-cost`):* `@tiptap/markdown` reads each inline tag with a `DOMParser` and ProseMirror's DOM parser (up to about 18 µs a tag in Chromium, `<span>`), and any inline HTML makes the paste worker answer `main`, so the main thread parses it: 3,900 list items of `<b><b><b><b>` (58.5 KB, cost 205,000) froze it for 145 ms. Each `<` or `</` before a letter is now charged `MARKDOWN_PASTE_TAG_COST` (700), which admits about 1,430 tags, 22 ms in Chromium; the specs' first 64 KiB cost at most 69% (the smart-toolbar contract has the most tags, 117). Comments, declarations and processing instructions (`<!-->`, `<!a >`, `<?x?>`) are HTML tokens too and are charged alike (9,900 `<!-->` in list items, cost 250,000 before, took 177–227 ms). The worker, which lexes the whole paste anyway, also counts the exact HTML tokens, table cells included (they were never searched, so inline HTML in a cell pasted as literal text), and answers plain text past `MARKDOWN_PASTE_MAX_HTML_TOKENS` (1,000). Worst at the cap in Chromium after this: inline `<span>` tags, 22 ms to parse (the main-thread replay, inserting the items too, 30–74 ms); nested emphasis pairs, 15–18 ms.
  - *Blank lines first (`fix/markdown-paste-blank-lines`):* the blank lines alone count towards `MARKDOWN_PASTE_MAX_RUNS`, so text with more than 4,000 of them is declined before the block pass; the decision is the same, but 64 KiB of short paragraphs (`"a\n\n"`) is declined in under 1 ms instead of about 90 ms of block pass.
  - *Closing parentheses after a URL (`fix/markdown-paste-url-parens`):* marked's GFM URL trim drops one trailing `)` a pass, so `http://a.b/a` and 15,180 `)` (cost just under the cap) took 55 ms in Chromium, on the main thread with inline HTML; `extensions/markdown-linear`'s trim now counts `)` with the other trailing punctuation and hands marked only the last 32, keeping the run's first `)` when it closes the last `(` before the run (no `)` between them), as marked's `(…)` group does: 0.3 ms, +50 B of editor chunk (rule 5).
  - *Early stop (`fix/markdown-paste-early-lines`):* while the block pass runs, the guard watches the runs marked queues (`inline()`, queued normally: a lazy continuation line is appended to the last queued run, so stubbing the queue broke quotes, lists and paragraphs with one). The queued runs are a lower bound on the final ones (the queue only grows and an appended line never lowers a run's cost), so once they cross the runs or cost cap the pass stops there; the exact check still runs on the final runs after the pass. The decisions are the same as the full pass's, which a test checks on every Markdown file in the repository and 300 seeded block mixes. 64 KiB of headings is declined in 2.7 ms instead of 7.9. A list, a table or one long paragraph is still read whole first, because its tokenizer reads every line before its first run (64 KiB of list items 15 ms, table rows 24 ms, hard breaks 30 ms, under load); a lower bound from lines alone is not used, since lines inside a fence or an HTML block make no runs and a fence can end with its container, so any safe bound stops counting at the first fence-like line, and three backticks would bring an attacker back to the full pass.
  - *Off the main thread (`feat/markdown-paste-worker`, stacked on #217):* a paste that looks like Markdown is held back (`handlePaste`), decided and parsed in a Web Worker on the headless schema (`lib/markdown/paste-worker.ts`, built by `scripts/build-workers.ts` into `public/workers/`, outside Next.js so the editor group isn't re-chunked), and replayed through `view.pasteText` within 150 ms at the mapped selection, as one undo step; otherwise plain text. Inline HTML still parses on the main thread under the guard. The syntax check is linear on long lines.
  - IM1 should handle HTML blocks the same way, since `parseMarkdownFragment` has the same parser behaviour. Both take `model` (`MarkdownModel`: `Fragment` and `Slice` from `@tiptap/pm/model`) instead of importing it, so the rule can be a lazy chunk of the editor: a lazy chunk that imports a module the editor's chunk group also loads splits that group (+1,092 B gz, measured).
- **E3, built (`lib/word-count.ts`):** `countWords(doc, range?)` returns words, characters and characters without spaces for the document, or for the selection when the surface passes one. It segments with `Intl.Segmenter` (a ZWNJ stays inside a Persian word, CJK splits by dictionary, an emoji sequence is one character; engines without it count runs of non-space and code points). Block breaks separate words and are not characters. Pure and on demand: the surface calls it when it opens, never per keystroke.
- **E6, built (`styles/_print.scss`, loaded by the root layout):** hides the chrome, prints folded sections open, keeps headings with their text and unclips the scroll container. Pages without the editor (About, Privacy) print as they are. `watchPrintTheme` (`lib/print-theme.ts`, mounted by `ThemeRuntime`) removes the `dark` class on `beforeprint` and restores it on `afterprint` (a second `beforeprint` first, as Chromium sends when it rebuilds the preview, still restores it), so every token, code and highlights included, prints its light value. Electron's `webContents.print()` fires the same events. The stored preference is never touched. Folded blocks print with `display: revert`, the user-agent value. It matches each block's own display because every top-level node view's outer element is `block`: measured for paragraphs, lists, tables, images (a captioned one, whose inner figure is `display: table`, too) and Mermaid, and the media kit's layout presets all set `display: block`. The print e2e pins print against screen for those blocks; a node view with a flex or grid outer element would need its own print rule. A screen-only fold rule would not depend on that, but costs 12 B gz of editor CSS.
- **Paste hook, built (#179):** ProseMirror's `clipboardTextParser`, which receives a `plain` flag for ⌘⇧V, is the eager prop (`EDITOR_PROPS.clipboardTextParser`): it returns nothing for ⌘⇧V, or until the rule's lazy chunk has loaded (fetched in the post-sync idle callback, so desktop too), and the text then pastes as plain text. Measured +152 B gz on `main` at `1548d5e`, its own ledger line. Alternatives measured: the same as a Tiptap extension, +160 B; the rule loaded eagerly, +636 B; the rule lazy but importing `@tiptap/pm/model` itself, +1,092 B (the group split). On desktop, Edit › Paste as Plain Text (P2.9a) must reach that `plain` path: Electron's `pasteAndMatchStyle()` sends no Shift key. The slice then goes through the same `transformPasted` and `handlePaste` props as an HTML paste.
- **The one-time hint, built:** the first paste that turns into formatting says "Pasted as formatted text. ⌘⇧V pastes plain text." (Ctrl+Shift+V off macOS; ⌥⇧⌘V in Safari, whose ⌘⇧V pastes nothing while its Paste and Match Style still holds Shift; on a coarse pointer, the first sentence only) on the status pill and to screen readers. The rule's chunk fetches the hint's own chunk (`extensions/markdown-paste/paste-hint.ts`) only on such a paste. It is remembered in `tinydocy-ui` (`markdownPasteHint`, survives Forget my choices; without remembered choices, once per page).
- **The surfaces, built (contract A23):** five registry actions, `block.moveUp`, `block.moveDown`, `block.duplicate` (palette: Format) and `document.wordCount`, `document.print` (palette: View). The editor chunk holds only their ids and labels (`lib/editor-actions/document-actions.ts`); their checks, runs, icons and keywords install from `document-actions-body.ts` when a surface that lists them loads (⋯'s menu chunk, the palette, the phone sheet), so the block-move engine, `lib/word-count` and the word count's surface stay out of the editor chunk (the import-boundary test pins it for the editor and the registry).
  - **⋯:** a **Block** group after Text (Move block up, Move block down, Duplicate block, each with the engine's reason when it can't run) and a **Document** group after View (Word count, Print…). A move or duplicate says "Block moved up." / "Block moved down." / "Block duplicated." on the pill, returns focus to the text with the caret still in the block, and is one undo step.
  - **Word count:** a popover under ⋯ where the toolbar shows it (from ⋯ or the palette), else a bottom sheet. It counts once, when it opens, never on a keystroke: the document, or "12 of 340" per figure for a selection (words, characters, characters without spaces). Its own lazy chunk and React root, like the Page popover; Esc returns focus where the opener left it.
  - **Print…:** the browser's print dialog, once the menu, sheet or palette that ran it has gone. The web shows the browser's own ⌘P / Ctrl+P; the desktop build shows no key until its File menu binds one (P2.9a).
  - **Phones:** the Aa sheet gains **Block** after Align (the sheet stays open, so a block can move again) and **Document** at the end (Word count, Print; the sheet closes first).
  - **Keys:** none bound (E4 is menu-only in v1; word count has none in this spec).
  - **Left to P2.9a:** the desktop native menu's Format › Move Block Up / Down, Duplicate Block, View › Word Count and File › Print (⌘P). Each can run the same registry actions.

**Already strong. Don't rebuild:**
- offline editing
- speed on long documents
- the outline, folding and section drag
- tables
- images
- Mermaid
- dark mode
- the first heading as title
- "Continue where you left off"
- smart quotes
- the "/" menu

---

## 6. Organizing and sorting (Local release)

### 6.1 Folders

- **Nesting:** up to 4 levels. Past that: "Folders can be nested 4 levels deep."
- **Folder actions:** New Folder (⇧⌘N in the sidebar), Rename (F2), Move to…, Move to Trash.
- **Trash:** a folder and everything in it go to Trash as one unit. Undo or Restore brings them back together, into the folder they came from. If that folder is gone, they go to the Library root, with this note: "Restored to Library because its folder was deleted."
- **Drag and drop:**
  - Folders open when you hover over them while dragging (700 ms), or at once with Space.
  - Dragging several items moves all of them or none.
  - Dropping onto the same folder does nothing.
  - Dropping a folder into its own descendant is refused: "A folder can't go inside itself."
- **Keyboard alternatives** for every drag:
  - Move to…, which lists recent destinations first.
  - Move Up and Move Down (⌥⌘↑ / ⌥⌘↓), only in a Manual-sorted folder.
- **Not in v1:** folder colours, folder icons, sidebar count badges.

### 6.2 Pinned

Documents only, in your own order (`pin_key`). Pinned is shown inline under its header, like Recent.

### 6.3 Sort, view, group, filter

| Control | Options | Default | Persistence |
|---|---|---|---|
| Sort | Title · Modified · Created · Opened · Manual, ascending or descending | Title in the tree, so rows don't jump while you type. Modified in Recent. | Per folder, local |
| View | List · Preview (title plus a 2-line snippet) | List | Per folder |
| Group | None · By date (Today, Yesterday, This week, This month, Earlier) · By folder (in Recent and Live) | None (By date in Recent) | Per folder |
| Filter bar | Title text, tag (§3), Local or Live, date range | Empty | Per window, not saved |

- **Type-to-select** works in the tree and in lists.
- **Lists are virtualized.** Targets:

  | Library size | Target |
  |---|---|
  | 1,000 documents | first paint ≤ 100 ms |
  | 10,000 documents | first paint ≤ 300 ms |

- **Search** matches metadata only (D24): titles, tags, folder names and document properties, never body text. It ignores accents, case and digit shape (the shared normalizer, search-linking design §3.2).

**Data, added in P2.6:**
- `docs` gets `pin_key`, `size_bytes`, `snippet`, `trash_group` and `trashed_from`.
- `folders` gets `sort`, `view` and `group`.
- `snippet` comes from the renderer with the append, the same way as `title`. The worker never parses Yjs.

**Owner:**
- P2.7 is split into **P2.7a** (tree, Pinned, Move to…, drag and drop) and **P2.7b** (list views, sort, view, group, filter, tags filter).

---

## 7. Review

What ships when:

| Release | Review features |
|---|---|
| **Local** | **Reading mode** (⌥⌘R, per window, never stored): a read-only view with the outline. It works through `WriteGate`, so opening a document in reading mode makes no text writes and doesn't change Modified. Comments are the one exception: reviewing while reading is the point (comments design §6.2). The editor's `view.dom` gets `aria-readonly`. **Restore from a daily snapshot** (P2.9b). |
| **Live** | An **Updated** marker on live documents someone else changed since you last opened them (in the sidebar and lists). **Version history** with a preview and a whole-version restore, in a new PR P4.8. A version is saved before a large batch of someone else's offline changes is applied; it is built in the worker from the stored update rows. |
| **v1, with sharing (D9)** | **Comments**, anchored with `Y.RelativePosition` in their own `comments` Y.Map. Full design: [comments design](2026-11-16-comments-design.md). |
| **Later** | **Show changes since you last opened**: needs a stored `Y.encodeSnapshot`, not a state vector, and deleted blocks can't be placed. **Version compare**, with Restore This Section. **Suggestion mode**, after a spike: Tiptap's own extensions are paid, and Tracked Changes is experimental. |

**Server hardening, a v1 release blocker since comments ship with sharing:**
- an allowlist of Y.Doc root maps (today every root except `default` is accepted, `hocus-document-guard.ts:262-280`)
- root checks on delete sets (today delete-only frames pass, `:422`)

---

## 8. Sharing

### 8.1 One Share button, two sections

| Section | What it does | Release |
|---|---|---|
| **Send a copy** | Export Markdown, HTML or TinyDocy document. Print or save as PDF. Copy as Markdown. The macOS Share menu (Mail, Messages, AirDrop). Note in the menu: "A copy won't get your later changes." Images travel with the copy (image store §5.4). Comments are stripped by default; "Include comments" is offered for TinyDocy documents only (comments C7). *As built (P2.8+):* ⋯ › Send a Copy ▸ (the phone bar's Text format sheet in a narrow window) and the library's item menu; Share… shares the document as a web page (`.html`, images inline) from a temp folder kept an hour. No Share button yet: Invite to edit (Live) adds it. | **Local release.** The Share button exists from the start, with this section only. |
| **Invite to edit** | Makes the document live (§8.2) | Live release |

- Windows Share is deferred; it needs a native add-on in the signed app.
- There is no mailto "email a copy", because mailto can't attach files.
- The Playground can be sent as a copy, but never shared live.

### 8.2 Invite to edit (Live release)

**Consent**
- Consent happens in a **small modal window owned by main**, not a message box. A message box can't hold a name field, a terms link or inline errors.
- The document's window can't publish anything without this window.
- The size shown comes from the worker's `size_bytes` plus the document's images. The server's caps are the real check.
- If the document has comments, the window says: "Everyone with the link will see this document and its 12 comments."

**Links**
- **Two roles:** edit and view. There is no Comment role, and no expiry you can set.
- The panel shows: "Ends 30 days after the last edit (last edit: 12 Nov)."
- **The client generates the secrets (v8, S1; D40).** The 128-bit edit secret `e` and the 128-bit owner secret come from a CSPRNG: `randomBytes` in main on desktop, `crypto.getRandomValues` in the library page on the web, **never on the `/s/` handoff page**. The owner secret is generated independently and never derived from `e`. The server mints only `share_id`.
- **Derivation** (HKDF-SHA-256, empty salt, the label as `info`, 32-byte output, base64url):
  - `view = HKDF(e, "tinydocy/view/v1")` (the v5 label `tinydocy-view` is renamed before anything ships)
  - `auth_edit = HKDF(e, "tinydocy/auth/edit/v1")`
  - `auth_view = HKDF(view, "tinydocy/auth/view/v1")`
  - The server receives only `SHA-256(auth_edit)`, `SHA-256(auth_view)` and `SHA-256(owner)`; it never receives `e` or `view`. Unsalted SHA-256 is right for these high-entropy tokens. It looks a share up by `share_id` and compares with `timingSafeEqual` (plan §6).
  - Tokens are bearer tokens, sent only over TLS in a header or in the WebSocket auth message, never in a URL or a log. The fragment carries `e` (edit link) or `v` (view link), parsed by one `lib/sharing/link.ts` (S1b).
- **Label registry** (S1c): `lib/crypto/labels.ts` lists every label, with a test that labels are unique and never reused, and test vectors that Node `hkdfSync` (main) and WebCrypto `deriveBits` (web) agree on.

  | Label | Input → output | Used by |
  |---|---|---|
  | `tinydocy/view/v1` | `e` → `view` | the view link |
  | `tinydocy/auth/edit/v1` | `e` → `auth_edit` | edit connections, asset `PUT`, `missing` |
  | `tinydocy/auth/view/v1` | `view` → `auth_view` | view connections, asset `GET` |
  | (reserved) `tinydocy/sync/*`, `tinydocy/private/*` | — | device sync (D37) and private links, later (roadmap) |

- **The view secret is derived from the edit secret** (the label above).
  - Anyone holding the edit link can therefore show the view link, which matters for people who joined.
  - The server stores both hashes.
  - **Make view-only for everyone** turns off the edit hash and leaves the view secret valid.
  - **Reset link** makes new client secrets and gets a new share id: the old owner secret plus three new hashes go to `…/reset`. Both links change, and every token rotates, as intended.
- Links are shown cut short, with the secret hidden: `tiny.docs.plus/s/7f3a…`. They are copied with an explicit **Copy** button only.

**Managing the share**
- The sharer gets **Reset link…**, **Make view-only for everyone…** and **Stop sharing…**. People who joined get **Stop syncing here**.
- "Allow editing again" is cut: Reset link covers it.
- When the server has sharing turned off, Share stays visible but disabled, with the reason: "Sharing is turned off on the server right now. You can still send a copy."
- Stopping a share while offline is refused: "Connect to stop sharing. Nobody can reach your copy here, but the link still works for others."

**Handoff page**
- Nothing loads before the click, and the app is never launched automatically. Mail link scanners run scripts.
- The secret is kept **in memory only**, not in `sessionStorage`. Reopen-closed-tab and duplicated tabs would restore it, and the page shares an origin with the public sandbox.
- The link preview in chat apps is generic ("A live document on TinyDocy"). It never says edit or view.

**Presence** (new PR **P4.7**)
- An avatar row shows up to 4 people, then "+N".
- The People list says "Names aren't verified." Each person has **Go to** their cursor. Two people with the same name show as "Sam (2)".
- **Viewers are marked by the server:** P4.2b strips their cursor and sets `viewer: true` in `beforeHandleAwareness`. Today awareness has no read-only check, so viewers can broadcast cursors.
- Joins and leaves are not announced, unless the user turns that on.
- Follow mode and editing or idle statuses are later work.
- **As built (P4.7, dark until P4.4 mounts it):**
  - `lib/presence/people.ts` reads awareness. Names go through F2's receiving side (`clampRemoteName`; empty reads "Someone"), colours through `toRemoteCaretColor`, and a viewer is a state with `viewer: true`, never with a cursor. At most 200 states are read; the rest count toward "+N". You are shown with your own identity (`PresenceSource.identity`), never with what awareness says about your client id.
  - **Awareness is client-controlled**: Hocuspocus relays a state for any client id a connection names. So `viewer` is trustworthy only because the server owns it, and that ownership is built in two places (P4.7 review):
    - `share-server.ts` (P4.2b) sets `viewer: true` and strips the cursor for a view-only connection, and deletes `viewer` for the rest, on share documents.
    - `hocus-document-guard.ts` deletes `viewer` on every other document, and drops a state naming a client id that another connection on the document owns: the connection that announced it (Hocuspocus's per-connection client sets), while the document still holds a state for it. Dropped states are logged as `ws_awareness_foreign_client`, once per document per minute. Removals of such ids are dropped silently, because ordinary clients send them when they time a sleeping peer out. A reconnect overlapping its half-open old connection is accepted once the server's awareness times the old state out (30 s), not only when the old connection closes. A silent user's id can then be claimed, but only until the owner speaks again. This also stops anyone overwriting another person's caret on the live sandbox today.
  - `lib/presence/presence-store.ts` is the coarse store: it emits only when the signature (people, names, colours, roles, "has a cursor") changes, never on a caret move. It listens to awareness only while subscribed.
  - `components/presence/presence-bar.tsx` is the lazy avatar row and People list, with "Names aren't verified.", "(you)" first, **Go to** (scrolls to the caret through the sync plugin's position mapping; your own selection doesn't move) and **View only** when you hold a view link.
  - A share passes a `PresenceSource` (`{ awareness, readOnly }`). The sandbox shows presence at the end of the tab bar only with `NEXT_PUBLIC_PRESENCE=1`, or in `next dev` when a test sets `window.__TINYDOCY_PRESENCE`. It mounts from `editor-app.tsx`, outside the editor chunk, finding the editor through the DOM as Find does; the `import()` sits inside the inline `process.env` checks, so a production build without the flag drops it.
  - It fixed a bug on the way: the caret plugin's view broadcast `{ name: null }` after the editor effect's `updateUser`, so collaborators had unnamed carets. The caret is now configured with the identity (+6 B gz, the editor-chunk ledger's P4.7 line).

---

## 9. Web app (decision D8)

**Finding:** on tiny.docs.plus, clicking ✕ on a tab permanently deletes that document for every visitor, with no confirm and no undo. The name is then blocked for 90 days (`hooks/use-synced-tabs.ts:156-175`). Data loss is the top reason people leave an editor in every source the research read.

**Recommendation:** make closing a tab a soft delete, with an Undo pill (8 s). The server keeps the document for 7 days before it is tombstoned, so it can be restored from a "Recently closed" list in the ⋯ menu.

- This is a web product change, separate from the desktop plan and from P1.1.
- If approved it becomes **W1**: one PR touching the delete route, `use-synced-tabs` and a small UI, with a Deploy note.

---

## 10. New and changed PRs (plan §8)

| PR | Change |
|---|---|
| P2.2 | Also adds `WriteGate` and the decoration-host stub, measured against its 300 B gz line in the D23 ledger (§1 rule 5), and lowers `EDITOR_CHUNK_BUDGET_BYTES` to `main` plus the ledger. |
| P2.6 | New columns (§6.3), `tags` and `doc_tags` (D7), `doc_view(doc_id, width, place, remote_images)` (D10), and the save-failure path (rule 3). **v7 amendment:** `docs.link_key` (UNIQUE; **`NOT NULL`, minted at insert since v8**, seam S16), `docs.kind` (`'doc'` or `'template'`) and `import_sources(doc_id, relative_path, source_app)` (plan D-A5). |
| P2.7a / P2.7b | Split as described in §6. |
| P2.8 | Copy as Markdown, image folders in Markdown export, front matter for tags. |
| P2.9a | The Share button with the **Send a copy** section, the macOS Share menu, spelling suggestions, Paste as Plain Text. View › Text Size, Page Width, Font, Page… and Reading Mode, with ⌘+ / ⌘− / ⌘0 stepping text size (§4). |
| P2.9b | The tag row (D7), the Can't save health state, and the Settings window's six panes (General, Page, Writing, Storage, Updates, About) with the main prefs store. |
| **P2.9c-1** (new) | The page engine (§4): preference schema and stores, boot script, CSS variables, text size, width, spacing, outline docking, reading mode, spellcheck and smart-quotes settings, `classic`. Changes web styles: design review plus the `perf` check. Lands before P2.9b. |
| **P2.9c-2** (new) | Page choices and UI (§4): fonts, letter spacing, styles, the Page popover, the per-document width. Design review. |
| **P2.11** (new) | Find and replace (E1). Shared. *As built:* the logic is `extensions/find/` (no plugin), the bar is the lazy `components/find/find-bar.tsx`, and the keys live in the app shell (`components/find/find-loader.tsx`), so the editor chunk does not grow (measured −44 B gz against `main` at `903b5c8`; P2.11 has no ledger line); where Find is on, the keys add about 800 B gz to first-load JS (a web build with Find off leaves them out) and the bar is a lazy chunk of about 7 KB gz. Hits are painted with the CSS Custom Highlight API (rule 6, amended 2026-11-22); without the API, Find selects the current hit instead. The ⋯ › Find entry for phones (phones design) and Edit › Find in the native menu (P2.9a) are left to their owners. |
| **P2.12** (new) | Markdown paste, word count, block move and duplicate, print stylesheet (E2, E3, E4, E6). Shared. |
| **P2.13** (new) | Right-to-left blocks (E5), through the schema rollout runbook, with the languages design §4.7 extras (direction commands, Enter inherits direction, « » by script) on its 350 B gz ledger line (D23). Shared. SE review. Its exit includes the RTL specs on the `firefox` project (test strategy Q7). *As built (2026-11-30):* `extensions/block-direction/` adds `dir` (default `null`, never stored until set) to paragraphs and headings, which render `dir="auto"`, and to quotes, lists, items and table cells, which render it only when stored; `dir.auto` / `dir.ltr` / `dir.rtl` in Align ▾ and the palette set it on every block in the selection; `CaretBlockVisible` gives an empty block after right-to-left text that direction until its first letter. No client schema bump: an older bundle drops a stored `dir` from the block it edits and the containers around it (y-tiptap rewrites the attributes of the whole changed path: the list item, the list and any enclosing quote), keeping the text and never freezing, and Hocus's ingress checks names, not attributes (a unit test runs an old schema through `updateYFragment`). A direction set from one list item applies to every list and item around the selection, up to the outermost list. Markdown export drops `dir`. « » by script is not built (first in the cut order). `rtl-blocks.spec.ts` passes on `chromium` and `firefox`. |
| P4.2b | Viewer awareness marked by the server. **The server owns `viewer` on every state:** it sets it for read-only share connections and deletes it otherwise (on every document, not only shares), and it drops awareness entries for client ids another connection owns (`origin.connection`, the document's per-connection client sets). Built in P4.7 (`hocus-document-guard.ts`). |
| P4.4 | Consent in a modal window owned by main, links with a derived view secret, the disabled state. Images upload before the link appears (image store §5.1). |
| **P4.9–P4.12** (new) | Comments: core, UI, sharing and copies, suggested replacement ([comments design](2026-11-16-comments-design.md) §12). |
| **P4.7** (new) | Presence (§8.2). |
| **P4.8** (new) | The Updated marker, and version history with preview and whole-version restore (§7). *As built (#274, on P4.0's #276):* P4.0's format 3 holds the versions (built in the worker from the stored state, with its limits and image protection) and `docs.remote_changed_at`, which every stored `remote` update stamps. Version History… (the row menu) lists versions newest first with a read-only preview; Save Version… names one; Restore This Version first keeps the current text as an automatic version, then applies the chosen one as one forward edit with Undo (text only: other Y.Doc roots, comments included, are untouched). That save can prune the oldest automatic version, even the one being restored; the restore still applies, from the copy the dialog already read. The Updated dot shows while `remote_changed_at` is later than the last open, never on the document a window shows; closing or leaving a document stamps its open time. The pre-large-batch and pre-wipe versions are P4.0/P4.4's sync code's; no compare or diff (Later, roadmap T8). |

**Tripwire additions.** Cut these first if Gate 2 slips:
1. ~~P2.13 (right-to-left)~~ Removed from the tripwire: D26 commits right-to-left documents to v1 (call, v7).
2. Preview view and grouping in P2.7b
3. Tag colours (D7 keeps the rest of tags)
4. Block duplicate in P2.12

---

## 11. Superseded advice in the research docs

| Research doc | Superseded advice | Now |
|---|---|---|
| title-tags-page-preferences | Tags after the Live release | D7: full local tags in v1 (§3) |
| title-tags-page-preferences | Outline docking from a formula | A formula again, now on the main area beside the files sidebar: card width + 302 px, with the card width computed from width × text size (preferences design C9, §4). This replaces the fixed 1240 / 1400 / 1640 px breakpoints this spec first chose. Per-document width, fonts and spacing are back by D10 (§4). |
| title-tags-page-preferences | Title cap of 200 graphemes | 200 code units, cut back to a grapheme boundary |
| organize-sort-review | `seen_sv` for "show changes"; filtering view-only writes at the store | A stored snapshot, later; `WriteGate` in the editor |
| organize-sort-review | Show Changes in the Live release; compare with Restore This Section | Updated marker plus version history in v1; comments in v1 (D9); show changes and compare later |
| sharing-details | Secret in `sessionStorage`; view secret created separately; "Allow editing again"; presence Follow | Secret in memory only; derived view secret; Reset link instead; Follow later |
| sharing-details G5 | The server mints edit, view and owner secrets at creation | v8 (S1, D40): the client generates them; the server mints only `share_id` and stores hashes of derived tokens (§8.2) |
| desktop-ux-design §2.2 | Document body in Inter at 16 px | Default (Arial) at 16 px in rem for new users (owner Q1); existing sandbox browsers keep today's 15 px through `classic` (§4) |
| architecture §6.1 | `view_only`: "local writes filtered" | `WriteGate` (§1) |
| desktop-ux-design §8 | View › Zoom on ⌘+ / ⌘− / ⌘0 scales the whole interface | On desktop, ⌘+ / ⌘− / ⌘0 and Ctrl+wheel change document text size (§4). Interface zoom (75–200%) is in Settings › General and the palette only, with no key. The web never captures these keys. |
| this spec, first draft of §4 | Text size 13–22 px at 15; widths 552 / 648 / 864 px; Settings › Editor | Preferences design: 14–32 px at 16 in rem (owner Q1); widths 30 / 33 / 46 em; Settings › Page and Writing |

---

## 12. Owner decisions (answered 2026-11-16)

| # | Decision | Owner's answer |
|---|---|---|
| D7 | Tags | **Full tags in v1**: rename, merge and colours included (§3) |
| D8 | Web tab close | **Soft delete with Undo** (W1) |
| D9 | Comments | **Ship with sharing** ([comments design](2026-11-16-comments-design.md)) |
| D10 | Page preferences | **All of them**: fonts, spacing and a per-document width override (§4) |

Related answers from the plan:
- **D3:** the web gets a library ([web library design](2026-11-16-web-library-design.md)).
- **D4:** an image store now ([image store design](2026-11-16-image-store-design.md)).
- **D6:** one combined release.
- **D23:** the editor-chunk ledger (§1 rule 5). **D24:** metadata-only search (E9). **D25:** links between documents in v1. **D26:** English interface, translation-ready; RTL documents through P2.13. **D30:** the pre-approved cut order (plan §8.2).
- **v8:** **D36** phones and tablets fully in v1 (E14 decided). **D39** comments also in web library documents. **D40** the trimmed seams, including S1 (§8.2) and S16. **D41** the conditional phone line in §1 rule 5 and the cut-first items ahead of D30.

## 13. Calls made (recommended defaults)

**Folders and organizing**
- Folders sort by Title.
- Nesting stops at 4 levels.
- Duplicating a document leaves comments out.

**Titles and documents**
- Empty untitled documents are kept.
- The handoff page shows no title before the click.

**Sharing**
- The Share button appears in the Local release, with "Send a copy" only.
- The terms are a sentence with a link, not a checkbox.
- Only the computer that created a share can manage it.
- Stopping a share while offline is refused.
- Copies don't mention a live link.

**Review and presence**
- View-only links can read comments but not add them (comments ship with sharing, D9).
- No mentions until there are accounts.
- People are not told when they are followed (Follow is later).

**Editor**
- On desktop, the ⌘ +/−/0 keys change text size, not page zoom. The web never captures them; they stay browser zoom.
- Page and writing preferences live in Settings › Page and Settings › Writing (preferences design §4.1), not in an "Editor" pane.

---

## 14. Verification

**Prototype**
- [desktop-prototype.html](../../design/2026-11-15-desktop-prototype.html) shows every Local-release screen in §2–§8.
- Live-release screens sit behind its "Live release" toggle, and later screens behind "Later".

**Before each PR merges**
- design review with screenshots at 1440, 1100 and 820 px, in light and dark
- the keyboard checklist
- the `perf` project for anything in the shared editor
- for any PR that changes chrome, once languages L7 ships the gallery (v1.1): the `ar-XB` RTL screenshot gallery at the same widths (languages design §8.2)
