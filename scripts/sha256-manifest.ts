/**
 * A folder's SHA-256 manifest, in `sha256sum` format (`<hex>  <path>`,
 * sorted, `/` separators), so `sha256sum -c` reads it too.
 *
 *   bun scripts/sha256-manifest.ts write <dir> <manifest>
 *   bun scripts/sha256-manifest.ts check <dir> <manifest> [--expect <hex>]
 *
 * release-desktop.yml exports the renderer once on Linux and every package
 * leg checks it before staging, so each installer carries the same bytes
 * (test strategy §2.4). `check` fails on a changed, missing or extra file.
 * `--expect` is the manifest's own SHA-256, passed from the job that wrote
 * it (a job output, outside the artifact), so a swapped artifact can't
 * bring a matching manifest along; an empty or malformed value fails.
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

/** Why the manifest's own bytes aren't the expected ones, or null. */
export function manifestHashProblem(
  manifest: string | Buffer,
  expected: string,
): string | null {
  if (!/^[0-9a-f]{64}$/.test(expected))
    return `--expect is not a SHA-256: "${expected}"`;
  const actual = createHash("sha256").update(manifest).digest("hex");
  return actual === expected
    ? null
    : `manifest is ${actual}, expected ${expected}`;
}

function main(): number {
  const [mode, dir, manifest, flag, expected] = process.argv.slice(2);
  const expecting = flag === "--expect";
  if (
    (mode !== "write" && mode !== "check") ||
    !dir ||
    !manifest ||
    (flag !== undefined && !(mode === "check" && expecting))
  ) {
    console.error(
      "usage: bun scripts/sha256-manifest.ts write <dir> <manifest> | check <dir> <manifest> [--expect <hex>]",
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
  const bytes = readFileSync(manifest);
  const text = bytes.toString("utf8");
  const hashProblem = expecting
    ? manifestHashProblem(bytes, expected ?? "")
    : null;
  const problems = [
    ...(hashProblem ? [hashProblem] : []),
    ...manifestProblems(dir, text),
  ];
  for (const problem of problems) console.error(`[sha256-manifest] ${problem}`);
  if (problems.length > 0) return 1;
  console.log(`[sha256-manifest] ${dir} matches ${manifest}`);
  return 0;
}

if (import.meta.main) process.exit(main());
