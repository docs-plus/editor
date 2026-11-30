/**
 * A folder's SHA-256 manifest, in `sha256sum` format (`<hex>  <path>`,
 * sorted, `/` separators), so `sha256sum -c` reads it too.
 *
 *   bun scripts/sha256-manifest.ts write <dir> <manifest>
 *   bun scripts/sha256-manifest.ts check <dir> <manifest>
 *
 * release-desktop.yml exports the renderer once on Linux and every package
 * leg checks it before staging, so each installer carries the same bytes
 * (test strategy §2.4). `check` fails on a changed, missing or extra file.
 */
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Every file under `dir`, as sorted `/`-separated relative paths. */
export function listFiles(dir: string): string[] {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(dir, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join("/"),
    )
    .sort();
}

export const sha256File = (file: string) =>
  createHash("sha256").update(readFileSync(file)).digest("hex");

export function manifestOf(dir: string): string {
  return listFiles(dir)
    .map((file) => `${sha256File(path.join(dir, file))}  ${file}\n`)
    .join("");
}

/** `sha256sum` lines → path → hex. Rejects anything else. */
export function parseManifest(text: string): Map<string, string> {
  const entries = new Map<string, string>();
  for (const line of text.split("\n")) {
    if (line === "") continue;
    const match = line.match(/^([0-9a-f]{64}) [ *](.+)$/);
    if (!match) throw new Error(`bad manifest line: ${line}`);
    entries.set(match[2], match[1]);
  }
  return entries;
}

/** What differs between `dir` and its manifest; empty when they match. */
export function manifestProblems(dir: string, manifest: string): string[] {
  const expected = parseManifest(manifest);
  const actual = parseManifest(manifestOf(dir));
  const problems: string[] = [];
  for (const [file, hex] of expected) {
    const found = actual.get(file);
    if (found === undefined) problems.push(`missing: ${file}`);
    else if (found !== hex) problems.push(`changed: ${file}`);
  }
  for (const file of actual.keys()) {
    if (!expected.has(file)) problems.push(`extra: ${file}`);
  }
  return problems;
}

function main(): number {
  const [mode, dir, manifest] = process.argv.slice(2);
  if ((mode !== "write" && mode !== "check") || !dir || !manifest) {
    console.error(
      "usage: bun scripts/sha256-manifest.ts write|check <dir> <manifest>",
    );
    return 2;
  }
  if (mode === "write") {
    const text = manifestOf(dir);
    writeFileSync(manifest, text);
    console.log(
      `[sha256-manifest] ${parseManifest(text).size} files → ${manifest}`,
    );
    return 0;
  }
  const problems = manifestProblems(dir, readFileSync(manifest, "utf8"));
  for (const problem of problems) console.error(`[sha256-manifest] ${problem}`);
  if (problems.length > 0) return 1;
  console.log(`[sha256-manifest] ${dir} matches ${manifest}`);
  return 0;
}

if (import.meta.main) process.exit(main());
