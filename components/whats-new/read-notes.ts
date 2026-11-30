import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  compareVersions,
  parseReleaseNotes,
  type ReleaseNotes,
} from "@/lib/whats-new/notes";

/**
 * Every notes file in `desktop/whats-new/`, newest first. Build time only
 * (a server component of the static export). A file that doesn't parse
 * fails the build: the unit tests catch it first.
 */
export function readBundledNotes(
  dir = join(process.cwd(), "desktop/whats-new"),
): ReleaseNotes[] {
  const releases: ReleaseNotes[] = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".md") || file === "README.md") continue;
    const result = parseReleaseNotes(readFileSync(join(dir, file), "utf8"));
    if (!result.ok) throw new Error(`${file}: ${result.problems.join("; ")}`);
    releases.push(result.notes);
  }
  return releases.sort((a, b) => compareVersions(b.version, a.version));
}
