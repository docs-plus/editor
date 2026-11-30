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
/**
 * `from "x"`, `import "x"`, `import("x")` or `` import(`x`) ``, and Sass
 * `@use "x"`, `@forward "x"` and `url("x")`. A space or `(` must follow the
 * keyword, so prose such as "`from`/`to`" in a comment is not a specifier.
 */
const SPECIFIER =
  /(?:\bfrom|\bimport|@use|@forward|\burl)(?:\s+|\s*\(\s*)["'`]([^"'`]+)["'`]/g;

const specifiers = (source: string) =>
  [...source.matchAll(SPECIFIER)].map(([, spec]) => spec);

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

  it("reads every import form, scripts and Sass", () => {
    expect(
      specifiers(`
        import type { A } from "./a";
        import "./side-effect";
        export { b } from '../shared';
        const c = import("./c");
        const d = import(\`./d\`);
        @use "../../styles/tokens";
        @forward 'mixins';
        mask: url("./grip.svg");
        // steps (\`pos\`) and mark steps (\`from\`/\`to\`)
      `),
    ).toEqual([
      "./a",
      "./side-effect",
      "../shared",
      "./c",
      "./d",
      "../../styles/tokens",
      "mixins",
      "./grip.svg",
    ]);
  });

  it("flags app aliases and modules outside the boundary", () => {
    const file = "extensions/heading-fold/heading-fold.ts";
    expect(escapes(file, "@/extensions/shared")).toBe("@/extensions/shared");
    expect(escapes(file, "../../lib/utils")).toBe("../../lib/utils");
    expect(escapes(file, "../shared")).toBeNull();
    expect(escapes(file, "@tiptap/pm/state")).toBeNull();
  });

  it("finds the extension sources", () => {
    expect(files.length).toBeGreaterThan(15);
  });

  it("imports only relative paths inside the boundary and peer packages", () => {
    const outside: string[] = [];
    for (const file of files) {
      const source = readFileSync(path.join(ROOT, file), "utf8");
      for (const spec of specifiers(source)) {
        const escaped = escapes(file, spec);
        if (escaped) outside.push(`${file}: ${escaped}`);
      }
    }
    expect(outside).toEqual([]);
  });
});
