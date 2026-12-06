import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * `patches/prosemirror-tables@1.8.5.patch` makes `findWidth` (every
 * `TableMap` of a table with a rowspan) linear in its rows instead of
 * quadratic: about 1 s per edit inside a table under a 14,000-row rowspan
 * (#431). prosemirror-tables comes in through `@tiptap/pm` (`^1.8.5`), so a
 * lockfile refresh can move it, and `bun install` then leaves the patch
 * behind. Any move must drop the patch (if upstream fixed it: reported as
 * ProseMirror/prosemirror-tables#347) or re-make it with
 * `bun patch prosemirror-tables`, then update this test.
 */
const root = join(import.meta.dir, "..", "..", "..");
const PATCHED = "prosemirror-tables@1.8.5";
/** Present only in the patched dist: the running sum of carried spans. */
const MARKERS = ["let carried = 0;", "const ending = new Map();"];

const readJson = (path: string) =>
  JSON.parse(readFileSync(join(root, path), "utf8")) as Record<string, unknown>;

describe("prosemirror-tables patch", () => {
  it("is installed at the exact version the patch was made for", () => {
    const pkg = readJson("package.json") as {
      patchedDependencies: Record<string, string>;
    };
    expect(pkg.patchedDependencies[PATCHED]).toBe(`patches/${PATCHED}.patch`);
    expect(
      readJson("node_modules/prosemirror-tables/package.json").version,
    ).toBe("1.8.5");
  });

  it("is applied to both builds of the installed dist", () => {
    for (const file of ["index.js", "index.cjs"]) {
      const source = readFileSync(
        join(root, "node_modules/prosemirror-tables/dist", file),
        "utf8",
      );
      for (const marker of MARKERS)
        expect({ file, marker, applied: source.includes(marker) }).toEqual({
          file,
          marker,
          applied: true,
        });
    }
  });
});
