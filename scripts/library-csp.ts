/**
 * Hashes every inline script of the prerendered library page and writes
 * them to `.next/library-csp.json`, which `proxy.ts` turns into the
 * library's `script-src` (web library §5.5, W4 exit criterion "inline
 * scripts"). Runs after `next build` (`bun run build`).
 *
 * The page is static, so its inline scripts (the theme and install-prompt
 * boot scripts and Next's flight data) are fixed for a build; they change
 * between builds, which is why the hashes are computed here and not
 * written into the source. Exits 1 when the page is missing or has no
 * inline script, so a broken step never ships an empty policy silently.
 *
 * Usage: `bun scripts/library-csp.ts [--dir .next]`.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  inlineScripts,
  LIBRARY_CSP_FILE,
} from "../lib/security/library-csp-file";

/** `sha256-<base64>` of one inline script body, as CSP hashes it. */
export function scriptHash(body: string): string {
  return `sha256-${createHash("sha256").update(body, "utf8").digest("base64")}`;
}

export function libraryScriptHashes(html: string): string[] {
  return [...new Set(inlineScripts(html).map(scriptHash))];
}

function main(): void {
  const dirFlag = process.argv.indexOf("--dir");
  const nextDir = dirFlag >= 0 ? process.argv[dirFlag + 1] : ".next";
  const page = join(nextDir, "server/app/library.html");
  if (!existsSync(page)) {
    console.error(`library-csp: ${page} not found (is /library static?)`);
    process.exit(1);
  }
  const hashes = libraryScriptHashes(readFileSync(page, "utf8"));
  if (hashes.length === 0) {
    console.error("library-csp: no inline script found on the library page");
    process.exit(1);
  }
  writeFileSync(
    join(nextDir, LIBRARY_CSP_FILE),
    `${JSON.stringify({ scriptHashes: hashes }, null, 2)}\n`,
  );
  console.log(`library-csp: ${hashes.length} inline script hashes`);
}

if (import.meta.main) main();
