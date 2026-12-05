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
 *   `addToHistory: false` stays out of the Yjs undo history; and a block
 *   holding several Yjs texts side by side (two windows typing first into
 *   one empty paragraph, #436) has each edited in place
 *   (`alignTextRuns`) and emptied in place when the block is cleared, never
 *   rewritten into the first, merged away or deleted.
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
      "const pChildren = alignTextRuns(normalizePNodeContent(pNode), yChildren);",
      "if (pChildCnt === 0 && yChildren.every((yChild) => yChild instanceof Y.XmlText)) yChildren.forEach((ytext) => {",
    ],
    // Upstream merges a block's texts on render (`mergeNextYText`, directly
    // or deferred through `pendingTextMerges`), deleting one another window
    // still types into (#436). The patch removes the calls and the helper.
    absent: ["mergeNextYText(", "pendingTextMerges", "deferTextMerge"],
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
