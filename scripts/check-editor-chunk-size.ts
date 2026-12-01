/**
 * Editor bundle gate (spec §7, contract §5.1; desktop D23): the lazy editor
 * chunk group may grow by at most `EDITOR_CHUNK_BUDGET_BYTES` gzipped over
 * the baseline measured on `58a9d22` (the `integrate/smart-toolbar-ab` tip,
 * before any smart-toolbar v1 track merged).
 *
 * The editor is a `next/dynamic` import (`components/editor-app`). Turbopack
 * emits a loader that fetches the editor's chunk group with
 * `Promise.all([...chunk paths])`; this script finds the chunk holding the
 * editor (by a string only `document-editor.tsx` contains), then the loader
 * array that lists it, and sums every file in that group, gzipped. Lazy
 * chunks the editor loads later (colour popover, Mermaid, lowlight) are
 * not in the group and do not count.
 *
 * Usage: `bun scripts/check-editor-chunk-size.ts [--dir .next]` after
 * `bun run build`. Exits 1 when over budget or when the chunk is not found.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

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
 * unconfirmed the total is 5,764 B (1,580 B, plus P2.1c's 275 B sandbox
 * DocSession line, K14, #134's 198 B status-chip boundary line,
 * P2.12's 152 B Markdown paste hook and the bubble and quick insert
 * work's 26 B, owner-approved 2026-11-22, P2.9c-2's 11 B page
 * controls, OF2's 14 B, and wave 2's 2,861 B: Q7's 34 B outline fix,
 * P2.13's 837 B over its line, P2.8b's 6 B outline guard, P2.9b's 4 B,
 * #212's 1 B status pill, P2.6b's 104 B image-store host, P2.6c's 36 B
 * inline-image watch, P2.12's 238 B surfaces, P2.10's 69 B Download,
 * #219's 490 B paste rule budget, #217's 1,028 B linear Markdown
 * tokenizers and #221's 14 B paste worker), the Tiptap 3.35.1 bump's
 * 602 B (#225), the paste rule refactor's 3 B (#226), LK3's 20 B over
 * its line, chips 3's 8 B and LK4's 14 B (below); if spike M18
 * confirms it, this becomes 5,844 B with no further approval. P4.10's
 * 420 B line (in the details spec) is added by its own PR.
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
 * - LK4 Links to This Document: +14 B with no editor code. The action's
 *   id and label are desktop-only (an inline `NEXT_PUBLIC_APP_TARGET`
 *   check), so the web build drops them; the editor's loader list names
 *   the lazy menu, word count and action-body chunks, whose content hashes
 *   changed (398,371 → 398,385 B on `feat/lk4-links-to-this`, +20,483 →
 *   +20,497 B).
 */
export const EDITOR_CHUNK_LEDGER_BYTES = 5_764;
/**
 * The fence (D23): `main` plus the ledger, so unrelated work can't spend
 * the ledger's bytes. Raising it needs an amendment to that rule.
 */
export const EDITOR_CHUNK_BUDGET_BYTES =
  EDITOR_CHUNK_MAIN_GROWTH_BYTES + EDITOR_CHUNK_LEDGER_BYTES;

/** Only `document-editor.tsx` renders this string. */
const EDITOR_MARKER = "Main content area, start typing to enter text.";
const LOADER_ARRAY = /Promise\.all\(\[([^\]]*)\]/g;
const CHUNK_PATH = /"(static\/chunks\/[^"]+)"/g;

export interface EditorChunkReport {
  files: string[];
  gzipBytes: number;
}

const gzipSize = (path: string) =>
  Bun.gzipSync(new Uint8Array(readFileSync(path))).byteLength;

/** Measures the editor chunk group of a `next build` output directory. */
export function measureEditorChunk(nextDir: string): EditorChunkReport {
  const chunksDir = join(nextDir, "static", "chunks");
  const scripts = readdirSync(chunksDir).filter((name) => name.endsWith(".js"));
  const sources = new Map(
    scripts.map((name) => [name, readFileSync(join(chunksDir, name), "utf8")]),
  );
  const editor = scripts.find((name) =>
    sources.get(name)?.includes(EDITOR_MARKER),
  );
  if (!editor) throw new Error(`No chunk contains "${EDITOR_MARKER}".`);

  const editorPath = `static/chunks/${editor}`;
  let group = [editorPath];
  for (const source of sources.values()) {
    for (const [, list] of source.matchAll(LOADER_ARRAY)) {
      const paths = [...list.matchAll(CHUNK_PATH)].map((match) => match[1]);
      if (paths.includes(editorPath)) group = paths;
    }
  }
  const gzipBytes = group.reduce(
    (total, path) => total + gzipSize(join(nextDir, path)),
    0,
  );
  return { files: group, gzipBytes };
}

function main() {
  const dirFlag = process.argv.indexOf("--dir");
  const nextDir = dirFlag === -1 ? ".next" : process.argv[dirFlag + 1];
  const { files, gzipBytes } = measureEditorChunk(nextDir);
  const growth = gzipBytes - EDITOR_CHUNK_BASELINE_BYTES;
  const bytes = (n: number) => `${n.toLocaleString("en-US")} B`;
  console.log(
    `Editor chunk group (${files.length} files): ${bytes(gzipBytes)} gz`,
  );
  for (const file of files) console.log(`  ${file}`);
  console.log(
    `Baseline ${bytes(EDITOR_CHUNK_BASELINE_BYTES)}, growth ${growth >= 0 ? "+" : ""}${bytes(growth)}, budget +${bytes(EDITOR_CHUNK_BUDGET_BYTES)} (${bytes(EDITOR_CHUNK_BUDGET_BYTES - growth)} left)`,
  );
  if (growth > EDITOR_CHUNK_BUDGET_BYTES) {
    console.error(
      "Editor chunk is over budget. Lazy-load the new surface or trim it.",
    );
    process.exit(1);
  }
}

if (import.meta.main) main();
