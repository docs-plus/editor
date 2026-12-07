import { describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The Tiptap packages carry three patches (`patchedDependencies`):
 *
 * - `@tiptap/core`: `parseIndentedBlocks` finds the next non-blank line
 *   once instead of copying the rest of the lines for every blank one
 *   (linear Markdown paste, `lib/markdown`).
 * - `@tiptap/markdown`: `parseHTMLToken` builds one schema per manager
 *   instead of one per inline HTML token.
 * - `@tiptap/y-tiptap`: a transaction appended to one with
 *   `addToHistory: false` stays out of the Yjs undo history; and a
 *   textblock whose inline children don't line up one to one with its Yjs
 *   children (several Yjs texts side by side after two windows typed first
 *   into one empty paragraph, #436, or an inline node added in or next to
 *   a text, #445) is written as in-place edits (`alignInlineChildren`): a
 *   text is never rewritten into another, merged away or deleted, a new
 *   inline node goes between the texts, and one inside a text splits only
 *   that text, moving its shorter side; and a caret or selection end
 *   whose text block had a collaborator add, delete or move (by a text
 *   edit before it) an inline node (a hard break, a smart chip) is mapped
 *   through the block's change (`mapThroughEdit`, #470, #496): through the
 *   edits, in as many places as the change has, that add and remove the
 *   fewest letters and then the fewest nodes; upstream's recovery put it
 *   back at its old offset in the block, one place early per node before
 *   it. Where repeated letters let several places fit, the text's own
 *   reading, Yjs's offset while its anchor survived
 *   (`relativePositionKept`) and upstream's recovery go first. A
 *   selection's ends share one budget of table cells (`MAX_EDIT_CELLS`);
 *   past it, upstream's recovery places them. A caret whose text block a
 *   collaborator split or joined (Enter or a paste of paragraphs before
 *   it, Backspace at a block's start, #523), where Yjs leaves it at the
 *   split or loses it, is mapped the same way through the text blocks the
 *   change made around it, a block boundary counting as one more token
 *   (`blockSplitOrJoined`, `blocksAround`); a block upstream's recovery
 *   finds outside those that no change touched only has the same text
 *   (`unchangedElsewhere`). A change that only adds or only removes
 *   tokens costs no table cells.
 *
 * `bun update` never moves a patched package ("kept … (patched)") and
 * exits 0, so a Tiptap bump would silently leave it behind. Each bump
 * re-makes the patches with `bun patch` on the new version (or drops one
 * upstream fixed).
 */
const root = join(import.meta.dir, "..", "..", "..");
const readJson = (path: string) =>
  JSON.parse(readFileSync(join(root, path), "utf8")) as Record<string, unknown>;

const pkg = readJson("package.json") as {
  dependencies: Record<string, string>;
  patchedDependencies: Record<string, string>;
};

/** Present only in the patched dist (both builds), one per change. */
const MARKERS: Record<
  string,
  { files: string[]; markers: string[]; absent?: string[] }
> = {
  "@tiptap/core": {
    files: ["dist/index.js", "dist/index.cjs"],
    markers: ["const nextNonEmpty = nextNonBlank[i];"],
  },
  "@tiptap/markdown": {
    files: ["dist/index.js", "dist/index.cjs"],
    markers: [
      "if (!this.htmlSchema) this.htmlSchema = getSchema(this.baseExtensions);",
    ],
  },
  "@tiptap/y-tiptap": {
    files: ["dist/index.js", "dist/index.cjs"],
    markers: [
      'tr.getMeta("appendedTransaction")?.getMeta("addToHistory") !== false',
      "if (alignInlineChildren(y, yDomFragment, pNode, pChildren, yChildren, meta)) return;",
      "const moveBefore = split && a - starts[left] < starts[left] + ySegs[left].length - yEnd;",
      "const offset = mapThroughEdit(moved.prev, moved.next, moved.$old.parentOffset, moved.$new.parentOffset, kept(), $expected === null ? -1 : $expected.parentOffset, budget);",
      "const least = editCost(edit, 0, n, 0, m);",
      "if (cells > edit.budget.cells) {",
      "const budget = { cells: MAX_EDIT_CELLS };",
      "anchor = recoverSelectionEndpoint(tr.doc, oldDoc, relSel.absAnchor, anchor, () => relativePositionKept(binding.doc, relSel.anchor), budget);",
      "const collapsed = relSel.absAnchor === relSel.absHead && anchor === head;",
      "head = collapsed ? anchor : recoverSelectionEndpoint(tr.doc, oldDoc, relSel.absHead, head, () => relativePositionKept(binding.doc, relSel.head), budget);",
      "if ($expected === null || $expected.start() === moved.$new.start()) {",
      "const split = blockSplitOrJoined(newDoc, oldDoc, oldAbs, resolved);",
      "const offset = mapThroughEdit(around.prev, around.next, around.at, around.y, kept(), recovered, budget);",
      "if (offset > 0) tokens[offset - 1] = BLOCK_BREAK;",
      "if (lost && oldKept.has(found.node)) for (const dir of [-1, 1]) {",
      "if (recovered < 0 && expected !== null && unchangedElsewhere(newDoc, oldDoc, split.$old, expected)) expected = null;",
      "for (let i = 0; i < oldDoc.childCount; i++) if (oldDoc.child(i) === node) return true;",
      "if (from === to || nextFrom === nextTo) {",
    ],
    // Upstream merges a block's texts on render (`mergeNextYText`, directly
    // or deferred through `pendingTextMerges`), deleting one another window
    // still types into (#436). The patch removes the calls and the helper.
    // #441's first take (`alignTextRuns`) is replaced by
    // `alignInlineChildren`, and #493's one-edit mapping
    // (`mapTextOffset`, `placeByTextOffset`) by `mapThroughEdit` (#496).
    absent: [
      "mergeNextYText(",
      "pendingTextMerges",
      "deferTextMerge",
      "alignTextRuns",
      "mapTextOffset",
      "placeByTextOffset",
    ],
  },
};

const nameOf = (key: string) => key.slice(0, key.lastIndexOf("@"));
const versionOf = (key: string) => key.slice(key.lastIndexOf("@") + 1);

const tiptapPatches = Object.keys(pkg.patchedDependencies).filter((key) =>
  key.startsWith("@tiptap/"),
);

describe("Tiptap patches", () => {
  it("covers every patched Tiptap package", () => {
    expect(tiptapPatches.map(nameOf).sort()).toEqual(
      Object.keys(MARKERS).sort(),
    );
  });

  for (const key of tiptapPatches) {
    const name = nameOf(key);
    const version = versionOf(key);

    it(`${key}: the range, the install and the patch file agree`, () => {
      // The range starts at the patched version, so a bump has to move
      // the patch with it.
      expect(pkg.dependencies[name]).toBe(`^${version}`);
      expect(pkg.patchedDependencies[key]).toBe(
        `patches/${name.replace("/", "%2F")}@${version}.patch`,
      );
      expect(existsSync(join(root, pkg.patchedDependencies[key]))).toBe(true);
      expect(readJson(`node_modules/${name}/package.json`).version).toBe(
        version,
      );
    });

    it(`${key}: is applied to both builds`, () => {
      const { files, markers } = MARKERS[name];
      for (const file of files) {
        const source = readFileSync(
          join(root, "node_modules", name, file),
          "utf8",
        );
        for (const marker of markers) {
          // The CJS build calls core through `(0, _tiptap_core.getSchema)`
          // and names the yjs namespace `yjs`.
          expect({
            file,
            marker,
            applied:
              source.includes(marker) ||
              source.includes(
                marker
                  .replace("getSchema(", "(0, _tiptap_core.getSchema)(")
                  .replace(" instanceof Y.", " instanceof yjs."),
              ),
          }).toEqual({ file, marker, applied: true });
        }
        for (const marker of MARKERS[name].absent ?? []) {
          expect({ file, marker, present: source.includes(marker) }).toEqual({
            file,
            marker,
            present: false,
          });
        }
      }
    });
  }

  it("leaves no Tiptap package behind: all but y-tiptap share one version", () => {
    const scope = join(root, "node_modules", "@tiptap");
    const versions = new Set(
      readdirSync(scope)
        .filter((dir) => dir !== "y-tiptap")
        .map(
          (dir) =>
            readJson(`node_modules/@tiptap/${dir}/package.json`)
              .version as string,
        ),
    );
    expect([...versions]).toEqual([
      versionOf(
        tiptapPatches.find((key) => key.startsWith("@tiptap/core@")) ?? "",
      ),
    ]);
  });
});
