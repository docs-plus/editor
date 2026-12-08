/**
 * Editor bundle gate (spec §7, contract §5.1; desktop D23): the lazy editor
 * chunk group may grow by at most `EDITOR_CHUNK_BUDGET_BYTES` gzipped over
 * the baseline measured on `58a9d22` (the `integrate/smart-toolbar-ab` tip,
 * before any smart-toolbar v1 track merged).
 *
 * The editor is a `next/dynamic` import (`components/editor-app`). Turbopack
 * emits a loader that fetches the editor's chunk group with
 * `Promise.all([...chunk paths])`; this script finds the chunk holding the
 * editor (by a string only `document-editor.tsx` contains), then the
 * sandbox's loader array that lists it (searched in the home page's entry
 * chunks only, so another route's loader is never picked; it throws rather
 * than guess), and sums every file in that group, gzipped. Lazy
 * chunks the editor loads later (colour popover, Mermaid, lowlight) are
 * not in the group and do not count.
 *
 * CI measures two builds (#475): the default one, every dark feature off,
 * and one with production's flags (`deploy/production.env`, as
 * `scripts/deploy.sh` builds). The ledger below counts the build production
 * ships; the default build's fence is that less
 * `EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES`, so neither can grow unrecorded.
 *
 * Usage: `bun scripts/check-editor-chunk-size.ts [--dir .next]` after
 * `bun run build`, or with `--production-flags` after a build with
 * production's flags (`scripts/production-flags.ts` says how). Exits 1 when
 * over budget or when the chunk is not found.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { checkFlags, PRODUCTION_FLAGS_FILE } from "./production-flags";

/** Gzipped bytes of the editor chunk group at `58a9d22`. */
export const EDITOR_CHUNK_BASELINE_BYTES = 377_888;
/**
 * Growth on `main` (08b7663) when P2.2 set the fence: the smart toolbar v1
 * and everything merged before the desktop work. Its old 23.5 KB budget
 * (contract A12) is replaced by the fence below.
 */
export const EDITOR_CHUNK_MAIN_GROWTH_BYTES = 15_284;
/**
 * The D23 editor-chunk ledger (desktop details spec §1 rule 5): every line
 * the desktop, library and v1 feature work may add to this chunk, each
 * measured in its PR. While D41's conditional 80 B undo line is
 * unconfirmed the total is 14,199 B (1,580 B, plus P2.1c's 275 B sandbox
 * DocSession line, K14, #134's 198 B status-chip boundary line,
 * P2.12's 152 B Markdown paste hook and the bubble and quick insert
 * work's 26 B, owner-approved 2026-11-22, P2.9c-2's 11 B page
 * controls, OF2's 14 B, and wave 2's 2,861 B: Q7's 34 B outline fix,
 * P2.13's 837 B over its line, P2.8b's 6 B outline guard, P2.9b's 4 B,
 * #212's 1 B status pill, P2.6b's 104 B image-store host, P2.6c's 36 B
 * inline-image watch, P2.12's 238 B surfaces, P2.10's 69 B Download,
 * #219's 490 B paste rule budget, #217's 1,028 B linear Markdown
 * tokenizers and #221's 14 B paste worker), the Tiptap 3.35.1 bump's
 * 602 B (#225), the paste rule refactor's 3 B (#226), « » by script's
 * 218 B, the RTL heading grip's 6 B, M19's 21 B over its line, the
 * P4.3 share view's 2,105 B, P4.6's 421 B, P4.7's 6 B and M22's touch
 * organise 922 B, then wave 3 batch D's measured 1,438 B (its PRs'
 * lines below sum to 3,143 B; see the `integrate/wave3-d` reconciliation
 * line), then wave 4 batch E's measured 558 B (its PRs' lines below sum
 * to 490 B; see the `integrate/wave4-e` reconciliation line), and the
 * menu key replay's 87 B (wave 4 flaky cleanup), and the click and key
 * selection fix's 244 B (#382, #387), and `integrate/batch-c`'s measured
 * 2,451 B (the table span bound's 1,984 B (#397), the shared ICU
 * formatter's 27 B (#404) and the line keys' 431 B (#401) below sum to
 * 2,442 B; see the `integrate/batch-c` reconciliation line), for
 * 14,199 B; if spike M18 confirms it, this becomes 14,279 B
 * with no further approval. P4.10's
 * 420 B line (in the details spec) is spent by the PR that turns comments
 * on (`NEXT_PUBLIC_COMMENTS=on`): a build without the flag drops the
 * mount, so P4.10 itself adds only its 18 B line below.
 *
 * Lines (gz): P2.2 no-provider + `WriteGate` + decoration host 300 (294
 * measured), P2.1c sandbox `DocSession` 275, #134 status-chip boundary
 * 198, P2.12 Markdown paste hook 152 (owner-approved 2026-11-22), P4.9
 * comments hook 150, P2.9c-1 smart-quotes gate 150, L1a i18n core 400
 * (`t()`, registry labels, `lang`/`dir`; languages design §3.7.1), P2.13
 * `dir` + direction commands + Enter + « » 350, LK1 60, LK3 120, OB2 10,
 * M19 phone keyboards 40 (+80 conditional), bubble and quick insert
 * P1/P4 26 (owner-approved 2026-11-22: the `setStyleLift` hook, List and
 * Quote in the `style.*` value, the Insert sheet's nested lazy load;
 * measured 2764fb5 394,519 → 394,545 B, #183), P2.9c-2 page controls 11
 * (⋯'s chunk gains a second lazy load, so its loaders move to a file of
 * their own and the editor's loader list names one more chunk; measured
 * 44d48d8 394,540 → 394,551 B, clean builds), OF2 `NodeViewsRenderOnce`
 * rebuilds when any node view is missing, not only when none are, so the
 * desktop media gate can keep its views through Tiptap's unmount 14
 * (measured 80316bf 394,540 → 394,554 B), Q7 (#215) outline overlay
 * focus fix 34 (the overlay closes when focus lands outside it from
 * nowhere, as after a macOS click on a toolbar button that rebuilds the
 * outline; measured b049b10 394,564 → 394,598 B, clean builds), P2.9b
 * Settings 4 (no editor
 * code: the editor's loader list names the Page popover chunk, whose
 * content hash changed when the panel took Settings' `scope`; measured
 * 394,555 → 394,559 B over #203 at d8c0ccf, clean builds), P2.6b image-store host 104
 * (the `images` option: the host's media kit and upload in place of the
 * sandbox's, and the paste listener taking them; measured on bcaf3d6,
 * integrate/wave-1-batch, 394,550 → 394,654 B), P2.6c inline-image
 * watch 36 (the editor starts the host's `watch` once bound, gated by
 * WriteGate and the schema guard; 394,654 → 394,690 B),
 * P2.12 surfaces 238 (the
 * five `block.` / `document.` registry stubs, ids and labels only, their
 * bodies lazy; measured against `integrate/wave-1-batch` bcaf3d6
 * 394,550 → 394,788 B, clean builds), P2.10 web Download 69 (two
 * `document.` stubs; the `.md` is written by the open editor with the
 * export's renderers, so the download chunk shares no module with this
 * group; measured against b9458f6 394,791 → 394,860 B, clean builds; the
 * desktop build has no Download),
 * paste rule budget 490
 * (#219, `PasteRuleBudget`: every paste rule under a per-block and a
 * per-paste match cap, the quadratic plain-text paste fix; measured 607cd92
 * 394,540 → 395,030 B).
 *
 * #168 security allowlist: +145 B (84a9458 → +16,130 B; #168 → +16,275 B).
 * A security exemption, coordinator-approved 2026-11-22, outside the
 * total above; the fence still passes, so it was not raised.
 *
 * P2.8b outline id guard: 6 B (the outline skips a heading without a
 * `data-toc-id` instead of crashing dnd-kit; clean builds +16,652 →
 * +16,658 B on #198 at 7ea4f44, +16,662 → +16,667 B on
 * integrate/wave-1-batch at bcaf3d6, +16,665 B after review round 2).
 *
 * #217 linear Markdown tokenizers: +1,028 B (task list, table and
 * underline tokenizers, marked's URL trim, table check and GFM paragraph
 * rule, all linear, so the paste rule can't freeze the tab; clean builds
 * +16,652 → +17,680 B on main at 44d48d8).
 *
 * Markdown paste worker: +14 B (the eager `handlePaste` delegator that
 * holds a paste back while the worker converts it; the worker itself is
 * built outside Next.js; clean builds +17,680 → +17,694 B on #217).
 *
 * Tiptap 3.35.1: +602 B (`deps/tiptap-3.35`, the 3.34.0 → 3.35.1 bump of
 * every `@tiptap/*` package and y-tiptap 3.3.0 → 3.3.1, with the core,
 * markdown and y-tiptap patches re-made unchanged; upstream code only,
 * no TinyDocy change; clean builds 397,770 → 398,372 B on main at
 * c57b825, +19,882 → +20,484 B).
 *
 * P4.10 comments UI, part 1: +18 B (`DocumentEditor`'s `comments` and
 * `readOnlyReason` props and the `useState` that keeps the first; the mount itself is a `require`
 * behind a build-time constant, so a build without
 * `NEXT_PUBLIC_COMMENTS=on` never bundles it; clean builds +20,483 →
 * +20,501 B on main at f3f33b1). With the flag on the editor group
 * measured +21,642 B (+1,159 B over the dark build: `mountComments`,
 * the comment intents, ⌥⌘M and the lazy layer's loader), which the PR
 * that turns comments on records against the 420 B D23 line.
 *
 * P4.10 comments UI, part 3: +192 B (five `comment.` registry stubs
 * offered where comments are mounted: Comments, Next comment, Previous
 * comment, and Hide Comments or Show Comments by the pane's
 * `data-comments-hidden`, with their `comments.panel`, `comments.step`
 * and `comments.hide` intents and catalog labels; clean builds +20,501 →
 * +20,693 B on the stacked branches over main at f3f33b1).
 *
 * Spent so far, as measured in each PR (gzipped, against `main` then):
 * - LK1 `linkHost` pass-through: −3 B of its 60 B line (1e535b4 →
 *   +16,527 B; LK1 → +16,524 B; `DocumentEditor` spreads its props).
 * - P2.13 right-to-left blocks: 1,187 B against its 350 B line (9956cdc
 *   → +16,710 B; P2.13 → +17,897 B, clean builds): the `dir` attribute,
 *   `textDir`, the empty-block caret rule, three direction actions with
 *   their icons in the eager registry and `<bdi>` outline titles (JS
 *   +1,119 B), and logical CSS (+68 B). The 837 B over the line is added
 *   here (byte budgets don't block features, owner 2026-11-22): 2,290
 *   (with Q7's 34 B) + 837 = 3,127 on #220's own branch.
 * - The status pill's placement map and `shell` placement (#212, desktop
 *   library gaps): +1 B (+16,662 B → +16,663 B, clean A/B builds).
 * - LK2 smart chips (C3): 17 B of LK1's 60 B line (14 B net with LK1's
 *   −3 B): only the `linkHost.extensions` destructure and spread are
 *   eager; the node, view, card and CSS are the host's chunk (+20,622 →
 *   +20,639 B over LK5, clean builds).
 * - LK2 chips 2 (inserting chips, C8's `DOC_SCHEMA` step): +0 B
 *   (+20,639 → +20,639 B over chips 1, clean builds; earlier, over an
 *   older base, the Download chunk's hash cost 2 B). No ledger change.
 * - LK2 chips 3 (C10 chip colour): +8 B, the `chipColor` slot in
 *   `remembered-choice`'s `CHOICE_SLOTS`, which the editor chunk carries
 *   (+20,639 → +20,647 B over chips 2, clean builds). Raised the ledger
 *   by 8 B.
 * - LK3 `[[` link trigger: 140 B against its 120 B line (the second
 *   trigger string and `kind` in `slash-trigger.ts`, plus #268's review
 *   fixes: the remote-step `from`, the inline-code check on the first "[",
 *   reopening "/" from a closed "[[" query; its menu is the link host's
 *   lazy chunk; +20,483 → +20,623 B over #256, clean builds). The 20 B
 *   over the line is added here (byte budgets don't block features,
 *   owner 2026-11-22). `slash-trigger.ts` alone, minified and gzipped with
 *   Tiptap external: 854 B on `main`, 983 B with LK3. With
 *   `SlashMenuHost`, measured in #268's review: 1,251 B on `main` (over
 *   the 1,000 B rule already) and 1,346 B with LK3.
 * - LK5 single-document export (document links as text, `here#` links
 *   as `#slug`): −1 B with no editor code; the editor's loader list names
 *   the Download chunk, whose content hash changed (`markdown-render.ts`
 *   reads `lib/links/scheme.ts` and `slugs.ts`; +20,623 → +20,622 B over
 *   LK3, clean builds). No ledger change.
 * - Paste rule refactor (`replaySlice`): +3 B with no editor code; the
 *   editor's loader list names the lazy rule chunk, whose content hash
 *   changed (+19,882 → +19,885 B on main at c57b825, clean A/B builds).
 * - « » by script in the smart-quotes gate (P2.13 follow-up, languages
 *   design §6.5): +218 B against its ≈60 B estimate, added here (byte
 *   budgets don't block features, owner 2026-11-22): the Arabic-script
 *   test, the closing mark that matches the open one, the empty-block
 *   walk shared with the caret rule, and Typography's `"` rule builders
 *   no longer inlined (+20,483 → +20,701 B on main at f3f33b1, clean
 *   A/B builds).
 * - The heading drag grip on the start side of right-to-left headings
 *   (P2.13 follow-up): +6 B, one `direction` read per hover frame and
 *   the fold widget's logical margins (+20,701 → +20,707 B over « » by
 *   script, clean A/B builds).
 * - M19 phone keyboards: 61 B against its 40 B line with
 *   `NEXT_PUBLIC_PROSE_AUTOCORRECT=on` (the root's `sentences`, the code
 *   opt-out attributes on inline code and code blocks, and the fold
 *   animation's composition check), +11 B with the flag off as it ships
 *   (clean builds on main at f3f33b1: +20,483 → +20,494 B off, +20,544 B
 *   on). The 21 B over the line is added here, so turning the flag on
 *   never trips the fence. D41's 80 B undo line stays unspent until M18.
 * - P4.3 web share view: +2,105 B (main f3f33b1 398,371 → 400,476 B,
 *   clean builds). 129 B keeps a share's folds in memory (`HeadingFold`'s
 *   `storageKeyPrefix: null` and the share-name check); 174 B is the
 *   toolbar floor (`Action.minSchema`, the
 *   `Ctx.schemaFloor` gate in `availability()`, the `SchemaFloor`
 *   extension; main plus those files alone measured 398,545 B); the other
 *   1,802 B is Turbopack's chunking: `/s/` loads the editor from a second
 *   lazy root (the same `sandbox-document-editor` module, which saved
 *   616 B over a module of its own), so the shared code splits into more,
 *   smaller chunks. No sandbox code runs differently.
 * - P4.6 schema skew: +421 B (400,476 → 400,897 B over the P4.3 branch,
 *   clean builds): `minSchema` on the colour and size actions with the
 *   name registry they read, and the `extensions` prop that lets the `/s/`
 *   view pass its `SchemaFloor` (whose guard plugin lives in the share
 *   chunk, not the editor's).
 * - P4.7 presence: +6 B, the collaboration caret configured with the
 *   identity (`user: getUserIdentity()`), which fixes unnamed carets;
 *   presence itself mounts outside the editor chunk and a build without
 *   `NEXT_PUBLIC_PRESENCE=1` drops it (398,371 → 398,377 B gz on main at
 *   f3f33b1, clean builds).
 * - M22 touch organise (phones and tablets §5.2–§5.4): 922 B with
 *   `NEXT_PUBLIC_TOUCH_ORGANISE=1` (the outline row ⋯ trigger and its
 *   move, the per-gesture pointer sensor, the phone outline's close button
 *   and its CSS, about 360 B of it), +51 B with the flag off as it ships
 *   (the rest is compiled out: inline flag reads and `$touch-organise` in
 *   Sass). Clean builds on main at f3f33b1: +20,483 → +20,534 B off,
 *   +21,405 B on. The 922 B are added here, so turning the flag on never
 *   trips the fence.
 * - Web library Export all (#270): +1 B with no editor code; the editor's
 *   loader list names the lazy headless Markdown chunk, whose content hash
 *   changed when `markdownFile` became `markdownBody` plus
 *   `withFrontMatter` (+20,483 → +20,484 B against main at f3f33b1,
 *   clean builds).
 * - Bubble P5, the comment icon: +13 B in the dark web build (+20,499 →
 *   +20,512 B against `feat/comments-rail-and-panel`, clean A/B builds):
 *   a static named import under the `NEXT_PUBLIC_COMMENTS` constant drops
 *   the icon but keeps its two module imports. With comments on, the icon
 *   is +141 B (399,537 → 399,678 B), spent with P4.10's line when comments
 *   turn on; a `require` of the icon barrel there kept every icon
 *   (+6,136 B), so never `require` it.
 * - LD1 heading sizes (HeadingScale on the editor root, exceptions only):
 *   +275 B (398,371 → 398,646 B on main at f3f33b1, clean builds).
 * - LD1 first-key restyle (`has-floats` root class, CaretBlockVisible):
 *   +135 B (398,371 → 398,506 B on main at f3f33b1, clean builds).
 * - LD1 outline lookup (one pass over the editor's children):
 *   +85 B (398,371 → 398,456 B on main at f3f33b1, clean builds).
 * - LD1 outline rows (per-id row store, memoized dnd-kit tree):
 *   +658 B (398,371 → 399,029 B on main at f3f33b1, clean builds).
 *
 * W4 library route: +24 B (the heading filter keeps `history.state`,
 * where the library keeps its open document, and `DocumentNotice` leaves
 * `open_elsewhere` to the lease banner; clean builds with the library off,
 * as production builds: 398,371 → 398,395 B on main at f3f33b1). With
 * `NEXT_PUBLIC_LIBRARY=1` the library becomes the editor's second
 * importer and the group grows about 680 B more (the sandbox wrapper
 * moves into a file of its own); the PR that turns the flag on in
 * production records that line.
 * - LK4 Links to This Document: +14 B with no editor code. The action's
 *   id and label are desktop-only (an inline `NEXT_PUBLIC_APP_TARGET`
 *   check), so the web build drops them; the editor's loader list names
 *   the lazy menu, word count and action-body chunks, whose content hashes
 *   changed (398,371 → 398,385 B on `feat/lk4-links-to-this`, +20,483 →
 *   +20,497 B).
 * - L2a toolbar strings (languages L2): 2,038 B, of which L1a's 400 B
 *   line pays for `t-core`, the registry lookups (`actionLabel`,
 *   `reasonText`, `optionLabel`, `registeredLabel`) and their render
 *   sites, and 1,638 B over the line is added here: 62 `core` messages
 *   (key and English at each call; where the English already ships as
 *   registry data the boundary reads it instead) and the getters that
 *   translate the row's tables at render. About 650 B of it is a Turbopack
 *   chunk boundary: a shared chunk joins the group here and leaves it
 *   again with L2b (−931 B there), so the whole sweep is +797 B. Clean
 *   builds +20,483 B (feat/l2-foundation) → +22,521 B (feat/l2-toolbar).
 *   5,722 + 1,638 = 7,360.
 * - canMapDecorations refuses whole top-level block deletes: +3 B
 *   (398,646 → 398,649 B on #310, clean builds).
 * - URL parenthesis trim (`fix/markdown-paste-url-parens`): +50 B, the
 *   linear URL trim in `extensions/markdown-linear` counting `)` and
 *   keeping a `(…)` group whole (+20,484 → +20,534 B on
 *   `fix/markdown-paste-blank-lines` at 216e16d, clean A/B builds).
 * - TM1 templates: +9 B, the `recentTemplates` slot's name in the eager
 *   `CHOICE_SLOTS` (+20,489 → +20,498 B over OB2, clean builds); the
 *   templates themselves load with the desktop shell. 5,722 + 9 = 5,731.
 * - L2b editor strings (languages L2): −931 B, so no line: the shell's,
 *   continue chip's, status strip's and image states' `core` messages add
 *   bytes, and the shared chunk that joined the group with L2a leaves it
 *   again. Clean builds +22,521 → +21,590 B (feat/l2-editor).
 * - integrate/wave3-d reconciliation: −1,705 B. Batch D's lines above,
 *   each measured on its own branch against `f3f33b1`, sum to 3,143 B
 *   (9,421 → 12,564 B), but the merged batch measures +1,438 B over
 *   `main` at f741112 (clean builds: +23,335 → +24,773 B, 401,223 →
 *   402,661 B gz), so the ledger takes 9,421 + 1,438 = 10,859 B. Of the
 *   difference, 841 B is L2: the sweep nets +797 B once L2b's −931 B
 *   chunk-boundary give-back lands, against L2a's 1,638 B line. The other
 *   864 B is lines that don't add up when stacked: each PR's A/B counted
 *   the same Turbopack chunk boundaries and renamed loader entries (LD1's
 *   four lines, comments part 3, the chips) on its own branch. Included:
 *   this branch's i18n follow-up (strings other tracks added in swept
 *   folders, moved into `t()`).
 * - P4.4d-3 (feat/p4-4d-3-web-share-images): +11 B. `DocumentNotice`
 *   stays quiet for a view-only share, whose bar already says View only.
 *   Clean builds without and with the change: +24,773 → +24,784 B.
 * - P2.10+ web Download with images (`feat/web-download-images`): no
 *   line. Its only change to the group is the loader stub naming the
 *   Download chunk's new hashed file (same 2,061 B raw); the gzip size of
 *   that name moves by a few bytes either way with the hash. Clean builds
 *   against `feat/print-loads-images` at 4a5d36e: +24,782 → +24,782 B
 *   (an earlier head measured +4 B against 2daaa09, the same churn).
 * - W13 web Settings dialog, dark: +10 B with `NEXT_PUBLIC_WEB_SETTINGS`
 *   off as it ships (main f741112 401,223 → 401,233 B, clean builds). The
 *   dialog, its entry points and the status card's identity listener
 *   compile out; what stays is the "Delete offline copies" fix (the
 *   `BroadcastChannel` listener that makes every tab save its open
 *   documents' copies again, and `flush(force)`), and the `settingsPane`
 *   slot name in `CHOICE_SLOTS`.
 * - M24 Send a copy on phones, with T30's #348, #352 and #362 merged in:
 *   +34 B (clean builds with no flags, as CI: 402,659 → 402,693 B gz over
 *   M23, 12 files both). The HTML copy's page wrapper (`html-page.ts`)
 *   holds no schema, so the editor's merged module stays whole; the 34 B
 *   come with the merged branches' shared modules.
 * - Submenu chevrons (`fix/bubble-submenu-chevron`, bubble design §17):
 *   +1 B. The side tracking lives in `components/ui/dropdown-menu.tsx`,
 *   outside the editor group; the byte is chunk bookkeeping (clean builds
 *   on main at f741112: +23,335 → +23,336 B).
 * - ⌘⇧F heading filter key (`fix/heading-filter-key-code`): +145 B, a
 *   window listener like Find's: `isHeadingFilterKey` (the F key by
 *   `event.code` off Latin layouts) and `isHeadingFilterTarget` (Find's
 *   field and dialog gate, repeated: importing `find-keys.ts` would split
 *   the group), and the filter field closing on the key (clean builds on
 *   fix/bubble-submenu-chevron at 4825735: +23,336 → +23,481 B).
 * - RTL submenus (`fix/rtl-submenu-direction`): +201 B. The shared menu
 *   root (`dropdown-menu-trigger.tsx`, eager) wraps Base UI's
 *   `DirectionProvider`, set from the trigger's direction as the menu
 *   opens (or the page's when opened from code); the bubble's own
 *   provider, which was lazy, goes (clean builds on
 *   fix/bubble-submenu-chevron at 4825735: +23,336 → +23,537 B).
 * - L1a `lazyWithMessages` (languages §3.7, `feat/l1a-lazy-messages`):
 *   +88 B, over L1a's 400 B line (L2a spent it). The helper in
 *   `lib/i18n/lazy-messages.ts` and its wrap of the editor's surface
 *   loaders (colour, Insert, identity dialog, bubble, menu bodies, "/"
 *   menu, palette, with `actions` and `reasons` where rows are registry
 *   actions); the loader map and catalogs stay behind `import()`. The
 *   English `core` catalog now ships as a lazy chunk holding
 *   `EDITOR_MARKER` too, so the editor chunk is the largest one with it.
 *   Clean builds on feat/l2-chrome at 81c08bc: +21,280 → +21,368 B.
 *   7,360 + 88 = 7,448.
 * - integrate/wave4-e reconciliation: +68 B. Batch E's lines above
 *   (P4.4d-3 11, W13 10, M24 34, submenu chevrons 1, ⌘⇧F 145, RTL
 *   submenus 201, L1a `lazyWithMessages` 88), each measured on its own
 *   branch, sum to 490 B (10,859 → 11,349 B), but the merged batch
 *   measures +558 B over `main` at b070217 (clean builds, no flags:
 *   +24,773 → +25,331 B, 402,661 → 403,219 B gz), so the ledger takes
 *   10,859 + 558 = 11,417 B, this branch's integration fixes included.
 *   P2.10+ and #375 add no line (loader-name churn only).
 * - integrate/wave4-f1 reconciliation: +0 B. Batch F part 1 (the import
 *   stack #359, #363, #367, #371; #383; #381 was dropped from the
 *   batch) records no line and
 *   measures the same as `main` at a38a606 (clean builds, no flags: both
 *   403,219 B gz, +25,331 B); mammoth and the import engine stay in the
 *   import worker and lazy chunks. The ledger stays 11,417 B.
 * - integrate/wave4-f2 reconciliation: +0 B. Batch F part 2 (#349,
 *   #354, #376, #381's click fix) records no line and measures the same
 *   as its base `integrate/wave4-f1` at 056e507 (clean builds, no flags:
 *   both 403,267 B gz, +25,379 B); the comments validator is server-only
 *   and the share view's comments mount from the lazy comments chunk.
 *   The ledger stays 11,417 B.
 * - Menu key replay (`test/flaky-cleanup-wave4`): +87 B. Keys held on a
 *   menu trigger while the menu chunk loads (`lazy-menu.tsx`, eager) are
 *   replayed once focus is in the open menu, not two frames after the
 *   open (on a busy page the first key landed on the trigger and was
 *   lost), and only ever into that menu: none if it never takes focus,
 *   and none after focus leaves it (review: never into the editor).
 *   Clean builds, no flags, on `main` at 7f9ad1f: +25,379 → +25,454 B
 *   (each side measured twice; the first half alone was +49 B). Review:
 *   replaying only into the menu it found, not any open menu, +12 B
 *   (403,342 → 403,354 B gz). 11,417 + 87 = 11,504.
 * - Clicks and keys on the moved selection (#382, #387,
 *   `fix/remote-caret-click-382`): +244 B. `AdoptPendingSelection`
 *   (eager: it wraps every dispatch and handles every key) lets
 *   ProseMirror read a pending DOM selection before a decoration-only
 *   transaction redraws over it and before a key acts on it. Clean
 *   builds, no flags, on `main` at ed9f1b6: +25,466 → +25,710 B
 *   (403,354 → 403,598 B gz). 11,504 + 244 = 11,748.
 * - One shared ICU formatter (#404, `perf/shared-i18n-format-404`):
 *   +27 B. The engine (`lib/i18n/message-format.ts`) is one lazy chunk
 *   the palette, "/" menu and word count share; the palette and "/" hosts
 *   (eager) wait for its `loadFormatter()` before their first render.
 *   Clean builds, no flags, on `main` at 37e9b8d: +25,709 → +25,736 B
 *   (403,597 → 403,624 B gz). A top-level `await` in `format.ts` instead
 *   needed no host change but measured +812 B: Turbopack hoists the
 *   editor chunk's modules differently once the graph has an async
 *   module. 11,748 + 27 = 11,775.
 * - Table span bound (#397, `fix/table-span-clamp-397`): +1,984 B.
 *   `SpanSafeTableCell`/`SpanSafeTableHeader` replace TableKit's cells
 *   (each `<table>`'s spans bounded on parse) and `TableSpanGuard`
 *   (eager: it must bound a stored or remote table before the table
 *   plugin maps it) joins the editor, both through `boundTableSpans`
 *   (`lib/table-span.ts`), which shares one budget across a pass's
 *   tables past each table's own allowance; the guard charges the tables
 *   it leaves alone (a cost cached per node) so a later pass can't widen
 *   them, rebuilds the changed ones in one replace step, and gives a raw
 *   table that meets the same budget its last bound back (y-tiptap hands
 *   a narrowed table back raw on each remote change).
 *   `boundTablesInJSON` (exports, previews) sits in
 *   `lib/table-span-json.ts` so the group never holds it (a marker
 *   string in it lands only in lazy chunks). Clean
 *   builds, no flags, on `main` at 37e9b8d: +25,709 → +27,693 B
 *   (403,597 → 405,581 B gz). 11,748 + 1,984 = 13,732.
 * - Home and End on the visual line (#401, `fix/shift-home-title-401`):
 *   +431 B. `LineBoundaryKeys` (eager: a keymap) runs Home, End and their
 *   Shift forms through `Selection.modify(…, "lineboundary")`, since macOS
 *   selects to the document's start or end; keeps the anchor on Shift and
 *   scrolls the caret into view. Clean builds, no flags, on `main` at
 *   37e9b8d: +25,709 → +26,140 B. 11,748 + 431 = 12,179.
 * - `integrate/batch-c` (#407, #408, #409, #410, #411, #412): the #404,
 *   #397 and #401 lines above sum to 2,442 B; together they measure
 *   2,451 B. Clean builds, no flags, on `main` at 37e9b8d: +25,709 →
 *   +28,160 B (403,597 → 406,048 B gz). 11,748 + 2,451 = 14,199.
 * - Ragged tables fill once (#415, `fix/table-fill-once-415`): +1,145 B.
 *   `TableSpanGuard` (eager: it must run before the table plugin) fills
 *   short rows the way prosemirror-tables' `fixTable` does, in its one
 *   replace step (`extensions/table-span/table-fill.ts`, now
 *   `lib/table-fill.ts`), caches each raw
 *   table's whole fix and each raw row's fill, maps the selection through
 *   the inserted cells and keeps a remote change's caret with the deepest
 *   unchanged node around it (not after undo or redo). Clean builds, no
 *   flags, on `main` at 13dfbed: +28,160 → +29,305 B (406,048 → 407,193 B
 *   gz). 14,199 + 1,145 = 15,344.
 * - DOMPurify 3.5.0 (#427, `fix/audit-dompurify-cross-spawn`): +535 B.
 *   Upstream code only, the 3.4.17 → 3.5.0 security bump (GHSA-hrxw-jjj6-
 *   2g2j); the editor imports DOMPurify for Mermaid SVG. Clean builds, no
 *   flags, on `main` at 3ba2a2b: +29,304 → +29,839 B (407,192 → 407,727 B
 *   gz). 15,344 + 535 = 15,879.
 * - Copy to a new document (#431, `t3/document-size-recovery-copy`):
 *   +412 B. The size notice's button, its status line (Still saving,
 *   offline, failed and tab-limit messages) and the `onCopyToNewDocument`
 *   prop; it reuses the Copy icon already in the group, and the copy
 *   itself (`lib/tab-copy.ts`) is a lazy chunk of the tab bar's. Clean
 *   builds, no flags, on `main` at ebc2a0a: +29,839 → +30,251 B (407,727
 *   → 408,139 B gz). 15,879 + 412 = 16,291.
 * - Separated table borders (#437, `t3/firefox-large-table-render`):
 *   +43 B. CSS only: editor tables draw each cell's right and bottom edge
 *   and the table's top and left in place of `border-collapse: collapse`,
 *   which Gecko computes in time quadratic in a rowspan's length (14,000
 *   rows under one cell: 1.7 s before the table showed). Clean builds, no
 *   flags, on `main` at ebc2a0a: +29,839 → +29,882 B (407,727 → 407,770 B
 *   gz). On `main` at 45748a8, after #433's 412 B: 16,291 + 43 = 16,334.
 * - Concurrent first typing (#436, `t3/fix-concurrent-empty-paragraph-
 *   typing`): +119 B. The y-tiptap patch's `alignTextRuns` (y-tiptap is
 *   eager: the sync plugin) edits each Yjs text of a block holding several
 *   side by side in place instead of rewriting the first and deleting the
 *   rest, empties them in place when the block is cleared, and drops
 *   `mergeNextYText` and its deferral. Clean builds, no flags, on `main`
 *   at ebc2a0a: +29,839 → +29,958 B (407,727 → 407,846 B gz). On `main`
 *   at 12ebc50, after #433's 412 B and #437's 43 B: 16,334 + 119 = 16,453.
 * - Ragged tables filled by size (#423, `t3/fix-ragged-table-fill-server`):
 *   +1,907 B. `TableSpanGuard` fills a ragged table whose fill is at most
 *   64 KiB with a local edit or caret in it (`fillSize`, `fillBytes`,
 *   `lib/table-fill.ts`) and refuses local steps that change a larger,
 *   locked one's rows, cells or spans (+633 B over the guard and fill on
 *   `main`). `table-lock.ts` (eager: commands and plugins) turns the
 *   structure commands off in a ragged table, wraps prosemirror-tables'
 *   key, click, paste and fix-up handlers and column resizing to stand
 *   aside there, turns a cell selection left over one into a caret, and
 *   draws the locked table's note (`LockedTableView`), about 1 KB; it
 *   also keeps `fixTables` off a large width-only fix, names the paste
 *   errors it falls back on and re-reads the note's words (+155 B), and
 *   `lib/table-fill.ts` takes a table mapper, Hocus's linear one (+55 B).
 *   The load-time fill (`lib/table-fill-load.ts`, `lib/table-fill-map.ts`)
 *   is Hocus's, not in the group. Clean builds, no flags, on `main` at
 *   99531a3 (after #436): +30,413 → +32,320 B (408,301 → 410,208 B gz).
 *   16,453 + 1,907 = 18,360.
 * - Inline nodes in a block's Yjs texts (#445, `t3/fix-inline-run-
 *   alignment`): +1,085 B. The y-tiptap patch's `alignInlineChildren`
 *   (y-tiptap is eager: the sync plugin) replaces #436's `alignTextRuns`:
 *   a textblock whose inline children don't line up with its Yjs children
 *   is written as in-place edits, a new inline node goes between the
 *   texts or splits only the text it lands in, and a deleted one leaves
 *   both texts in place. Clean builds, no flags, on `main` at dd1bf8f:
 *   +32,320 → +33,405 B (410,208 → 411,293 B gz). 18,360 + 1,085 =
 *   19,445.
 * - Linear table map (#431, `t3/table-findwidth-linear`): +21 B.
 *   `patches/prosemirror-tables@1.8.5.patch` (prosemirror-tables is eager:
 *   the table extension) makes `findWidth` keep a running sum of the
 *   columns rowspans carry into each row instead of rescanning every
 *   earlier row: an edit inside a table under a 14,000-row rowspan took
 *   about 1 s. Clean builds, no flags, on `main` at dd1bf8f: +32,320 →
 *   +32,341 B (410,208 → 410,229 B gz). Sits on #445's line
 *   (`integrate/2026-12-06-batch`): 19,445 + 21 = 19,466.
 * - Caret scroll settled after a long paste (#481,
 *   `t3/fix-caret-scroll-offscreen-blocks`): +377 B. `CaretBlockVisible`
 *   (eager) counts the local scrolls that take the caret to another
 *   top-level block and, for a few frames after one, runs the scroll again
 *   when layout moves the caret, until a wheel, touch or pointer press
 *   (`lib/scroll-takeover.ts`, shared with `lib/heading-navigation.ts`);
 *   the off-screen block estimates in every look but classic are in the
 *   page's own lines (`4lh`, `1lh`, `9em`, CSS). Clean builds, no flags,
 *   on `main` at c2eb0be: +32,320 → +32,697 B (410,208 → 410,585 B gz);
 *   again on `main` at 44183df (after `integrate/2026-12-06-batch`):
 *   +33,426 → +33,803 B (411,314 → 411,691 B gz). 19,466 + 377 = 19,843.
 * - My documents on in production (`NEXT_PUBLIC_LIBRARY=1` in the
 *   tracked production flags, W4's flag-on line): +4,170 B. No library code
 *   enters the group: the library route becomes the editor's second
 *   importer, so Turbopack cuts the group into 17 chunks instead of 12
 *   (the rest is per-chunk gzip overhead); the design's estimate was about
 *   680 B. Clean builds with production's flags, the library off then on,
 *   on this branch rebased onto `main` at 44183df: +36,473 → +40,643 B
 *   (414,361 → 418,531 B gz). CI's flag-off build doesn't carry it. With
 *   production's flags the group was already over the fence before this
 *   line (by 1,723 B: comments, presence and the other flags production
 *   turned on recorded none). 19,466 + 4,170 = 23,636; sits on #481's
 *   line (`integrate/2026-12-06-batch-3`): 19,843 + 4,170 = 24,013.
 * - X posts as link cards in My documents (#474): +5 B. The card moved
 *   behind a `require` in the kit's desktop branch, so the web build keeps
 *   none of it; the image store host's lazy chunk, which only library
 *   documents load, carries it. Clean builds with production's flags, on
 *   #460 rebased onto `main` at 44183df: +40,643 → +40,648 B (418,531 →
 *   418,536 B gz); CI's flag-off build is unchanged (+33,426 B).
 *   23,636 + 5 = 23,641; in `integrate/2026-12-06-batch-3`: 24,013 + 5 =
 *   24,018.
 * - Production's other flags, recorded by no PR (#475): +1,716 B. Comments,
 *   presence, shares, web Settings, touch organise and the rest of
 *   `deploy/production.env` grow the group in the build production ships;
 *   CI measured only the default build, so the PRs that turned them on
 *   recorded no line (#460 found 1,723 B over on `main` at 44183df). Clean
 *   builds on `main` at 92cbe06: default +33,802 B (411,690 B gz),
 *   production's flags +41,018 B (418,906 B gz), against a +39,302 B fence.
 *   24,018 + 1,716 = 25,734. From here CI measures both builds.
 * - A collaborator's inline node before the caret (#470, #493): +664 B
 *   with production's flags, +643 B in the default build. The y-tiptap
 *   patch's `placeByTextOffset` keeps a restored selection end's offset in
 *   its block's text, mapped through one text edit in the same change,
 *   when a collaborator adds or deletes a hard break or chip in the block,
 *   and `relativePositionKept` lets Yjs break a tie only while the caret's
 *   letter survived (y-tiptap's sync plugin is eager). Clean builds on
 *   `main` at 80fec89, without and with the hunk: production's flags
 *   +41,018 → +41,682 B (418,906 → 419,570 B gz), default +33,802 →
 *   +34,445 B (411,690 → 412,333 B gz). 25,734 + 664 = 26,398.
 * - Sandbox `?doc=` links (#497): +30 B (P), +5 B (D). The sandbox
 *   passes the editor a link host with `navigate` only, and its editor
 *   module re-exports `goToHeading` (already in the group) for the
 *   shell's heading jump; the parser (`lib/sandbox-doc-link.ts`), the
 *   hook (in `editor-app.tsx`), the tab switch and the landing mark the
 *   Continue chip reads live in the shell's first-load chunk, which now
 *   also holds `lib/scroll-takeover.ts`. Clean builds on `main` at 80fec89
 *   (the same on 1207a20): default +33,802 → +33,807 B (411,690 → 411,695
 *   B gz), production's flags +41,018 → +41,048 B (418,906 → 418,936 B
 *   gz). 25,734 + 30 = 25,764.
 *   Module id width: Turbopack widens every module id by a digit (5 → 6
 *   here) once the build's module count passes a threshold, about +620 B
 *   gz on this group alone. With the hook in a module of its own, this
 *   PR on 80fec89 passed it (+653 B, not +30); `main` with this PR sits
 *   one module below it, so the next PR that adds a module will pay that
 *   step. It is a one-time cost of the build's size, not of that PR's
 *   code: record it as its own line.
 * - Task-list checkboxes drawn on the label (#501): +274 B. CSS only:
 *   Tiptap's node view hides the label's span, so the box and tick moved
 *   to the label's `::before` and `::after`, centred on the first line;
 *   only the invisible input over the box takes the pointer (24 px on
 *   touch), a read-only editor shows no pointer, and keyboard focus draws
 *   a ring; forced colours, increased contrast and print get their own
 *   rules (#500). Clean builds on `main` at 80fec89: default +33,802 →
 *   +34,076 B (411,690 → 411,964 B gz), production's flags +41,018 →
 *   +41,292 B (418,906 → 419,180 B gz); P = D, so
 *   `EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES` stays. 25,734 + 274 = 26,008.
 * - English interface text isolated in RTL (#468): +32 B (+29 B in the
 *   default build). `isolateText` (one `<bdi>` per run of text) in the
 *   eager tooltip and button primitives, and the presence count's `<bdi>`.
 *   Clean builds, `main` at 1207a20 then the branch: production's flags
 *   418,906 → 418,938 B gz, default 411,690 → 411,719 B gz.
 *   25,734 + 32 = 25,766.
 * - The placeholder's isolate marks kept out of the accessibility tree
 *   (#495 review): +8 B in both builds (CSS alternative text). CI's builds
 *   of 323e1f3 on `main` at 80fec89: production's flags 418,938 → 418,946
 *   B gz, default 411,719 → 411,727 B gz. 25,766 + 8 = 25,774.
 * - Batch 5 (`integrate/2026-12-06-batch-5`: #493, #497, #501, #495 on
 *   `main` at 5d5864d): the four lines above, each measured on its own
 *   against 25,734, sum to +1,008 B (P) and +959 B (D). Together they pass the module-count point #497 found:
 *   every Turbopack module id in the production-flags build is 6 digits
 *   (5 on `main`), +631 B gz on this group with no code of its own. The
 *   default build, with fewer modules, stays at 5 digits (+2 B beyond the
 *   lines, rounding). Clean builds of the batch: production's flags
 *   +42,657 B (420,545 B gz), default +34,763 B (412,651 B gz), against
 *   `main`'s +41,018 and +33,802 B. 25,734 + 1,008 + 631 = 27,373.
 * - Mermaid source pane (#512, #508): +39 B in both builds (the code-block
 *   box skips the Mermaid source `pre`, CSS). Clean builds against `main`
 *   at 646240c: production's flags 420,545 → 420,584 B gz, default
 *   412,651 → 412,690 B gz. 27,373 + 39 = 27,412.
 * - Typing while a slow palette open loads (#476,
 *   `t3/fix-palette-slow-load-focus`): +1,070 B. `CommandPaletteHost`
 *   (eager) holds what the writer types after Alt+/ while the palette's
 *   chunks load, until the palette's first frame puts it in the search
 *   (never the document). Esc drops the open; any other local input (a
 *   caret move, a modified key, IME, a paste, an undo or redo, a mark
 *   toggled at the caret, focus moving to another field, a tab switch) or
 *   a failed load drops it and inserts what was held back in the
 *   document, never over a selection and never dropped. Clean builds on
 *   `main` at 646240c (past the module id step, so no width jump):
 *   production's flags +42,657 → +43,727 B (420,545 → 421,615 B gz),
 *   P = 1,070; default +34,763 → +35,865 B (412,651 → 413,753 B gz),
 *   D = 1,102. 27,412 + 1,070 = 28,482.
 * - Task boxes: contrast and keyboard (#506, #503): +667 B (+415 B in the
 *   default build). The open box's 3:1 border and print outline (CSS),
 *   `KeyboardTaskItem` (Tiptap's task item with the box out of the Tab
 *   order, its keys kept from ProseMirror by `stopEvent`, Space and
 *   Escape on the box, Mod-Alt-Enter in the task's text), the toggle
 *   helper and the registry's `list.toggleTask` with its English strings.
 *   Clean builds on `main` at 646240c: production's flags 420,545 →
 *   421,212 B gz, default 412,651 → 413,066 B gz. Landed in batch 7 on
 *   batch 6, where clean builds measure it at +645 B (production's flags,
 *   421,654 → 422,299 B gz) and +399 B (default, 413,792 → 414,191 B gz):
 *   gzip shares more with batch 6's code. 28,482 + 645 = 29,127.
 * - The remote caret mapped through every edit in its block (#496): +828 B
 *   with production's flags, +829 B in the default build. The y-tiptap
 *   patch's `mapThroughEdit` replaces `placeByTextOffset`: a token diff of
 *   the block's text and inline nodes that keeps the caret where the
 *   cheapest edits put it, on both sides of it at once, within one budget
 *   of table cells per restored selection. y-tiptap's sync
 *   plugin is eager. A fix, not feature work. Clean builds on `main` at
 *   646240c: production's flags 420,545 → 421,373 B gz, default 412,651 →
 *   413,480 B gz. 27,373 + 828 = 28,201.
 * - Table column floor (#505, #519): +218 B (+237 B in the default
 *   build). The table view's `setColumnFloor` (counts the first row's
 *   columns with and without a stored width into two custom properties),
 *   the table's `width: max(100%, …)` floor under a container query on
 *   the wrapper (page columns under 29em of their text only), the wrapper's sideways
 *   scroll and the print reset. Clean builds on `main` at 646240c, then
 *   the branch: production's flags 420,545 → 420,763 B gz, default
 *   412,651 → 412,888 B gz. 27,373 + 218 = 27,591.
 * - Sankey width floor (#507): +60 B in both builds. CSS only: the
 *   Mermaid preview scrolls sideways and a sankey's host keeps at least
 *   420 px (`:has(> svg.pele-sankey)`), with a print reset. Clean builds
 *   on `main` at 646240c, then the branch: production's flags 420,545 →
 *   420,605 B gz, default 412,651 → 412,711 B gz; P = D, so
 *   `EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES` stays. 27,373 + 60 = 27,433.
 * - Batch 8 (#520, #519, #521 on batch 7 at b14d9f9): the three lines
 *   above, each measured alone on 646240c, sum to +1,106 B (P) and +1,126 B
 *   (D); together on batch 7 clean builds measure +1,100 B (production's
 *   flags, 422,299 → 423,399 B gz) and +1,117 B (default, 414,191 →
 *   415,308 B gz), which the ledger records. 29,127 + 1,100 = 30,227.
 * - Mermaid head on one row at phone width (#526, #515): +131 B in both
 *   builds (CSS: the head's
 *   shrinkable column and container, the summary's ellipsis and its place
 *   at the head's start, its hit area across the first column, icon-only actions on a narrow
 *   head). Clean
 *   builds on `main` at aa6d3a7, then the branch: production's flags
 *   423,397 → 423,528 B gz, default 415,305 → 415,436 B gz. 30,227 + 131
 *   = 30,358.
 * - The remote caret through a collaborator's block split or join
 *   (#523): +935 B with production's flags, +918 B in the default build.
 *   The y-tiptap patch's `blockSplitOrJoined` and `blocksAround` map a
 *   caret whose block a collaborator split (Enter, a paste of paragraphs)
 *   or joined through the runs of text blocks the change replaced and
 *   made, with `mapThroughEdit`; a duplicate paragraph upstream's
 *   recovery finds is dropped (`unchangedElsewhere`). y-tiptap's sync
 *   plugin is eager. A fix, not feature work. Clean builds on `main` at
 *   aa6d3a7 with #526, then the branch: production's flags 423,528 →
 *   424,463 B gz, default 415,436 → 416,354 B gz. 30,358 + 935 = 31,293.
 * - A repeated list item no longer pulls the remote caret after a split
 *   of the caret's item (#529): +8 B with production's flags, +14 B in
 *   the default build. `unchangedElsewhere` compares the text block
 *   upstream's recovery found with the old document's text blocks by
 *   identity (one `descendants` walk) instead of the top-level block, so
 *   another item of a split list is a duplicate too. A fix, not feature
 *   work. Clean builds on `main` at 1b08ad9, then the branch: production's
 *   flags 424,463 → 424,471 B gz, default 416,354 → 416,368 B gz.
 *   31,293 + 8 = 31,301.
 * - The `server_busy` notice (#534, the 8 MiB cap and the server's memory
 *   budget): +61 B with production's flags, +62 B in the default build.
 *   `DocumentNotice` gains the `server_busy` case with its English string
 *   and the reason in its Reload set; the collab-session branch that stops
 *   syncing on it loads with the page, outside this group. Clean builds on
 *   `main` at 9f0973c, then the branch: production's flags 424,471 →
 *   424,532 B gz, default 416,368 → 416,430 B gz. 31,301 + 61 = 31,362.
 */
export const EDITOR_CHUNK_LEDGER_BYTES = 31_362;

/**
 * The fence (D23): `main` plus the ledger, so unrelated work can't spend
 * the ledger's bytes. Raising it needs an amendment to that rule.
 */
export const EDITOR_CHUNK_BUDGET_BYTES =
  EDITOR_CHUNK_MAIN_GROWTH_BYTES + EDITOR_CHUNK_LEDGER_BYTES;

/**
 * What production's flags add to the group over the default build (#475):
 * the default build's fence is the fence above less these bytes. Clean
 * builds on `main` at 92cbe06: +41,018 − +33,802 = 7,216 B (the library as
 * the editor's second importer, comments, touch organise, phone keyboards
 * and the rest of `deploy/production.env`). #493's line grows the
 * production build 664 B and the default build 643 B: 21 B. Sandbox
 * `?doc=` links (#497): P 30 − D 5 = 25 B. Task-list checkboxes (#501):
 * P = D, 0 B. #468 (#495): +40 − +37 = 3 B. Batch 5's module id step:
 * +631 − +2 = 629 B. 7,216 + 21 + 25 + 0 + 3 + 629 = 7,894. #476's
 * typed-ahead palette search: 1,070 − 1,102 = −32 B (7,862). Task boxes
 * (#506, #503), measured in batch 7: P 645 − D 399 = 246 B. 7,862 + 246 =
 * 8,108. Batch 8 (the remote caret's edit mapping #520, the table column
 * floor #519, the sankey floor #521), measured together: P 1,100 − D 1,117
 * = −17 B. 8,108 − 17 = 8,091. The Mermaid head (#526): P = D, 0 B.
 * The remote caret through a block split or join (#523): P 935 − D 918 = 17 B.
 * 8,091 + 17 = 8,108.
 * A repeated list item after a split (#529): P 8 − D 14 = −6 B.
 * 8,108 − 6 = 8,102.
 * The `server_busy` notice (#534): P 61 − D 62 = −1 B. 8,102 − 1 = 8,101.
 *
 * A PR that grows the production build by P and the default build by D (CI
 * prints both) raises `EDITOR_CHUNK_LEDGER_BYTES` by P, with its ledger
 * line, and this by P − D. A change to `deploy/production.env` alone is
 * all P.
 */
export const EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES = 8_101;

/** The fence for a build: production's flags, or the default build. */
export function editorChunkBudget(production: boolean): number {
  return production
    ? EDITOR_CHUNK_BUDGET_BYTES
    : EDITOR_CHUNK_BUDGET_BYTES - EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES;
}

/** Only `document-editor.tsx` renders this string. */
const EDITOR_MARKER = "Main content area, start typing to enter text.";
const LOADER_ARRAY = /Promise\.all\(\[([^\]]*)\]/g;
const CHUNK_PATH = /"(static\/chunks\/[^"]+)"/g;
/** The home route's key in a client reference manifest. */
const HOME_ENTRY = /"\[project\]\/app\/page":\[([^\]]*)\]/;

export interface EditorChunkReport {
  files: string[];
  gzipBytes: number;
}

const gzipSize = (path: string) =>
  Bun.gzipSync(new Uint8Array(readFileSync(path))).byteLength;

/**
 * The home page's entry chunks, from its client reference manifest
 * (`entryJSFiles`): the sandbox's editor loader is among them. Other routes
 * that load the editor (the `/s/` share view, P4.3) have loaders of their
 * own, whose groups aren't the sandbox's first load. Throws when the
 * manifest or the home entry is missing: the check fails closed.
 */
export function homeEntryChunks(nextDir: string): Set<string> {
  const path = join(
    nextDir,
    "server",
    "app",
    "page_client-reference-manifest.js",
  );
  let manifest: string;
  try {
    manifest = readFileSync(path, "utf8");
  } catch {
    throw new Error(`No client reference manifest at ${path}.`);
  }
  const start = manifest.indexOf('"entryJSFiles"');
  const list =
    start === -1 ? undefined : HOME_ENTRY.exec(manifest.slice(start))?.[1];
  if (!list) throw new Error(`No home page entry chunks in ${path}.`);
  return new Set(
    [...list.matchAll(CHUNK_PATH)].map((match) =>
      match[1].slice("static/chunks/".length),
    ),
  );
}

/**
 * Measures the sandbox's editor chunk group of a `next build` output
 * directory: the loader in the home page's entry chunks that lists the
 * editor's chunk. Throws when no such loader exists, or when two disagree,
 * so a changed build layout can never measure the wrong group and pass.
 */
export function measureEditorChunk(nextDir: string): EditorChunkReport {
  const chunksDir = join(nextDir, "static", "chunks");
  const scripts = readdirSync(chunksDir).filter((name) => name.endsWith(".js"));
  const sources = new Map(
    scripts.map((name) => [name, readFileSync(join(chunksDir, name), "utf8")]),
  );
  // The English `core` catalog holds the marker too: a small lazy chunk
  // that `lazyWithMessages` never fetches in English. The editor's own
  // chunk is by far the largest that holds it.
  const editor = scripts
    .filter((name) => sources.get(name)?.includes(EDITOR_MARKER))
    .sort(
      (a, b) => (sources.get(b)?.length ?? 0) - (sources.get(a)?.length ?? 0),
    )[0];
  if (!editor) throw new Error(`No chunk contains "${EDITOR_MARKER}".`);

  const editorPath = `static/chunks/${editor}`;
  const groups = new Set<string>();
  for (const name of homeEntryChunks(nextDir)) {
    for (const [, list] of (sources.get(name) ?? "").matchAll(LOADER_ARRAY)) {
      const paths = [...list.matchAll(CHUNK_PATH)].map((match) => match[1]);
      if (paths.includes(editorPath)) groups.add(JSON.stringify(paths));
    }
  }
  if (groups.size === 0)
    throw new Error(
      `No loader in the home page's entry chunks lists ${editorPath}.`,
    );
  if (groups.size > 1)
    throw new Error(
      `${groups.size} different loaders in the home page list ${editorPath}.`,
    );
  const group = JSON.parse([...groups][0]) as string[];
  const gzipBytes = group.reduce(
    (total, path) => total + gzipSize(join(nextDir, path)),
    0,
  );
  return { files: group, gzipBytes };
}

/**
 * Strings only the web Settings dialog (W13) ships: its host, its
 * stylesheet, its dev hook and its own copy. A build without
 * `NEXT_PUBLIC_WEB_SETTINGS=1` (CI's default build) must contain
 * none of them, so the dialog stays dark (as the library's
 * `LIBRARY_ONLY_STRINGS`).
 */
export const WEB_SETTINGS_ONLY_STRINGS = [
  "data-settings-host",
  "wst-dialog",
  "__TINYDOCY_WEB_SETTINGS",
  "Settings couldn't open",
  // General › Your name's web hint (the Page popover shares the
  // "doesn't save settings" line, so that one isn't dialog-only).
  "Shown next to your cursor to people editing the same document.",
] as const;

/** Every dialog-only string found under `nextDir/static`, with its file. */
export function webSettingsLeaks(nextDir: string): string[] {
  const root = join(nextDir, "static");
  const leaks: string[] = [];
  const files = readdirSync(root, { recursive: true, encoding: "utf8" });
  for (const file of files) {
    if (!/\.(js|css|html)$/.test(file)) continue;
    const source = readFileSync(join(root, file), "utf8");
    for (const text of WEB_SETTINGS_ONLY_STRINGS)
      if (source.includes(text)) leaks.push(`${file}: "${text}"`);
  }
  return leaks;
}

/**
 * Whether the build matches its flags' web Settings switch: dark when off,
 * and present when on. The second half is what tells a build made without
 * the flags apart from one made with them, so `--production-flags` can't
 * pass on a default build (the budgets differ by what the flags add).
 */
export function webSettingsMismatch(
  settingsOn: boolean,
  leaks: readonly string[],
): string | null {
  if (!settingsOn && leaks.length > 0)
    return "Web Settings dialog code in a build with NEXT_PUBLIC_WEB_SETTINGS off:";
  if (settingsOn && leaks.length === 0)
    return [
      "These flags turn NEXT_PUBLIC_WEB_SETTINGS on, but the build has none of the",
      "dialog: it wasn't built with them. Copy the flags into .env.production.local",
      "before `bun run build` (see scripts/production-flags.ts).",
    ].join("\n");
  return null;
}

function main() {
  const dirFlag = process.argv.indexOf("--dir");
  const nextDir = dirFlag === -1 ? ".next" : process.argv[dirFlag + 1];
  const { production, env } = checkFlags();
  console.log(
    production
      ? `Build: production's flags (${PRODUCTION_FLAGS_FILE})`
      : "Build: default (code defaults, no production flags)",
  );
  const settingsOn = env.NEXT_PUBLIC_WEB_SETTINGS?.trim() === "1";
  const leaks = webSettingsLeaks(nextDir);
  const mismatch = webSettingsMismatch(settingsOn, leaks);
  if (mismatch) {
    console.error(mismatch);
    for (const leak of leaks) console.error(`  ${leak}`);
    process.exit(1);
  }
  console.log(
    settingsOn
      ? "Web Settings dialog: in the build, as its flag says."
      : "Web Settings dialog: dark (no dialog string in the build).",
  );
  const { files, gzipBytes } = measureEditorChunk(nextDir);
  const growth = gzipBytes - EDITOR_CHUNK_BASELINE_BYTES;
  const budget = editorChunkBudget(production);
  const bytes = (n: number) => `${n.toLocaleString("en-US")} B`;
  console.log(
    `Editor chunk group (${files.length} files): ${bytes(gzipBytes)} gz`,
  );
  for (const file of files) console.log(`  ${file}`);
  console.log(
    `Baseline ${bytes(EDITOR_CHUNK_BASELINE_BYTES)}, growth ${growth >= 0 ? "+" : ""}${bytes(growth)}, budget +${bytes(budget)} (${bytes(budget - growth)} left)`,
  );
  if (growth > budget) {
    console.error(
      [
        `Editor chunk is ${bytes(growth - budget)} over budget. Lazy-load what is cheap to keep lazy, or record`,
        "a ledger line (details spec §1 rule 5). The growth printed above is the total since",
        "the baseline; what to record is your PR's change. Build main and your branch clean,",
        "both with and without production's flags (CI's `Bundle fences (production flags)`",
        "job prints the flag-on size). With P the flag-on change and D the default one,",
        "raise EDITOR_CHUNK_LEDGER_BYTES by P and EDITOR_CHUNK_PRODUCTION_FLAGS_BYTES by P − D.",
      ].join("\n"),
    );
    process.exit(1);
  }
}

if (import.meta.main) main();
