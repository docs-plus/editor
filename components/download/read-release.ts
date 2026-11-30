import { readFileSync } from "node:fs";
import { join } from "node:path";

import type { DesktopRelease } from "@/lib/desktop-release";

/**
 * `lib/desktop-release.json` (B3), read at build time by the static
 * `/download` page: no runtime fetch, no CSP change (brand design §4.2).
 * Null until the first release writes it, or when it doesn't have the
 * shape the page needs (the release job's PR is checked by B3's tests).
 */
export function readDesktopRelease(path?: string): DesktopRelease | null {
  const override = path ?? process.env.DESKTOP_RELEASE_PATH;
  let raw: string;
  try {
    // The default is written out so Next's file tracing sees exactly this
    // file; an override is a build-time preview and is never traced.
    raw = override
      ? readFileSync(/* turbopackIgnore: true */ override, "utf8")
      : readFileSync(
          join(process.cwd(), "lib", "desktop-release.json"),
          "utf8",
        );
  } catch {
    return null;
  }
  const release = JSON.parse(raw) as DesktopRelease;
  if (
    typeof release?.version !== "string" ||
    !Array.isArray(release.files) ||
    release.files.length === 0
  )
    return null;
  return release;
}
