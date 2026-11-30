import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  compareVersions,
  parseReleaseNotes,
  type ReleaseNotes,
} from "@/lib/whats-new/notes";

/**
 * Every notes file in `desktop/whats-new/`, newest first. Build time only
 * (server components of the static export and `/releases`). A file that
 * doesn't parse fails the build: the unit tests catch it first.
 *
 * The paths are written out from `process.cwd()` so Next's file tracing
 * sees one folder; a path built from a parameter traces the whole project.
 */
export function readBundledNotes(): ReleaseNotes[] {
  const releases: ReleaseNotes[] = [];
  for (const file of readdirSync(join(process.cwd(), "desktop", "whats-new"))) {
    if (!file.endsWith(".md") || file === "README.md") continue;
    const result = parseReleaseNotes(
      readFileSync(join(process.cwd(), "desktop", "whats-new", file), "utf8"),
    );
    if (!result.ok) throw new Error(`${file}: ${result.problems.join("; ")}`);
    releases.push(result.notes);
  }
  return releases.sort((a, b) => compareVersions(b.version, a.version));
}
