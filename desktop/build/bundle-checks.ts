/**
 * Pure checks `build.ts` runs before staging (kept apart so unit tests can
 * import them without running a build).
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import type { BundledDictionary } from "../main/dictionaries";

/**
 * Test-hook names that must never reach a release bundle (SEC-006): the
 * release flavor defines `__TINYDOCY_TEST_HOOKS__` false, which folds
 * `desktop/main/test-hooks.ts` to `null`, so none of these strings remain.
 */
export const TEST_HOOK_MARKERS = [
  "TINYDOCY_USER_DATA",
  "TINYDOCY_DIAGNOSTICS_STDOUT",
  "TINYDOCY_EXTERNAL_OPEN",
  "TINYDOCY_QUIT_AFTER_READY",
  "TINYDOCY_HIDDEN",
  "TINYDOCY_RATE_WINDOW_MS",
  "TINYDOCY_REMOTE_IMAGES_ALLOW_HOST",
  "TINYDOCY_UPDATE_TEST_FEED",
  "TINYDOCY_UPDATE_TEST_KEY",
  "TINYDOCY_UPDATE_MANUAL_ONLY",
  "TINYDOCY_UPDATE_TEST_PUBLISHER",
  "TINYDOCY_UPDATE_TEST_MAC_TEAM_ID",
  "TINYDOCY_ONBOARDING",
  "TINYDOCY_TEST_SECRETS",
  "TINYDOCY_SHARE_LINK_HOST",
  "test-sealed:",
  "TINYDOCY_NOTES_VERSIONS_TEST",
  "__tinydocyDiagnostics",
  "TINYDOCY_TEST_STRANDED_THREAD",
  "TINYDOCY_TEST_SLOW_BEFORE_EXIT_MS",
  "TINYDOCY_TEST_LOCAL_CRASH_DUMPS",
  "WITH RECURSIVE c(x)",
  "__tinydocyJoinHold",
  "TINYDOCY_TEST_LIBRARY_DOWN",
  "__tinydocyLibraryUp",
] as const;

/** The test-hook markers `code` still contains. */
export function testHookMarkersIn(code: string): string[] {
  return TEST_HOOK_MARKERS.filter((marker) => code.includes(marker));
}

/**
 * Every symbolic link under `dir`, relative to it (SEC-009). The protocol
 * handler would follow a link out of the renderer folder, so a renderer
 * that contains one is refused before it is copied. Links are reported,
 * never followed.
 */
export function symlinksUnder(dir: string): string[] {
  const found: string[] = [];
  const walk = (current: string) => {
    for (const name of readdirSync(current)) {
      const path = join(current, name);
      const stat = lstatSync(path);
      if (stat.isSymbolicLink())
        found.push(relative(dir, path).split("\\").join("/"));
      else if (stat.isDirectory()) walk(path);
    }
  };
  walk(dir);
  return found.sort();
}

/**
 * #100: every bundled Hunspell dictionary is present in `dir` with the
 * pinned size and SHA-256 (`desktop/resources/dictionaries/SOURCE.md`).
 */
export function dictionaryProblems(
  dir: string,
  dictionaries: readonly BundledDictionary[],
): string[] {
  const problems: string[] = [];
  for (const { file, bytes, sha256 } of dictionaries) {
    const path = join(dir, file);
    if (!existsSync(path)) {
      problems.push(`dictionary ${file} is missing`);
      continue;
    }
    const data = readFileSync(path);
    if (data.length !== bytes)
      problems.push(`dictionary ${file} is ${data.length} bytes, not ${bytes}`);
    else if (createHash("sha256").update(data).digest("hex") !== sha256)
      problems.push(`dictionary ${file} does not match its pinned SHA-256`);
  }
  return problems;
}
