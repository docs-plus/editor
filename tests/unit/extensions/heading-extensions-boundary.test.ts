import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "../../..");

/**
 * The heading stack (AGENTS.md): fold, filter, drag and scale, plus the
 * `shared` helpers they import. Copied together, these folders must build
 * in any Tiptap app, so their files (types included) import only each
 * other, by relative path, and these packages.
 */
const BOUNDARY = [
  "extensions/heading-drag",
  "extensions/heading-filter",
  "extensions/heading-fold",
  "extensions/heading-scale",
  "extensions/shared",
];
const PACKAGES = [
  /^@tiptap\/core$/,
  /^@tiptap\/pm\/[a-z]+$/,
  /^@floating-ui\/dom$/,
];
const SOURCE = /\.(ts|tsx|scss)$/;
/** `from "x"`, `import "x"`, `import("x")` and Sass `url("x")`. */
const SPECIFIER = /(?:\bfrom|\bimport|\burl)\s*\(?\s*["']([^"']+)["']/g;

function filesIn(dir: string): string[] {
  return readdirSync(path.join(ROOT, dir), {
    recursive: true,
    withFileTypes: true,
  })
    .filter((entry) => entry.isFile() && SOURCE.test(entry.name))
    .map((entry) =>
      path.relative(ROOT, path.join(entry.parentPath, entry.name)),
    );
}

function escapes(file: string, spec: string): string | null {
  if (!spec.startsWith(".")) {
    return PACKAGES.some((pkg) => pkg.test(spec)) ? null : spec;
  }
  const target = path.relative(
    ROOT,
    path.resolve(ROOT, path.dirname(file), spec),
  );
  return BOUNDARY.some((dir) => target === dir || target.startsWith(`${dir}/`))
    ? null
    : spec;
}

describe("heading extensions stay portable", () => {
  const files = BOUNDARY.flatMap(filesIn);

  it("finds the extension sources", () => {
    expect(files.length).toBeGreaterThan(15);
  });

  it("imports only relative paths inside the boundary and peer packages", () => {
    const outside: string[] = [];
    for (const file of files) {
      const source = readFileSync(path.join(ROOT, file), "utf8");
      for (const [, spec] of source.matchAll(SPECIFIER)) {
        const escaped = escapes(file, spec);
        if (escaped) outside.push(`${file}: ${escaped}`);
      }
    }
    expect(outside).toEqual([]);
  });
});
