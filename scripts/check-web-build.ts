/**
 * Desktop-only code stays out of the web build. The desktop branches
 * compare `process.env.NEXT_PUBLIC_APP_TARGET` as a literal, so the web
 * build folds them away; a module-level side effect or a moved comparison
 * would ship them to every web reader. Run after `bun run build` (CI's
 * build job):
 *
 *   bun scripts/check-web-build.ts [--dir .next]
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** Strings only desktop-only code carries, each with where it lives. */
export const DESKTOP_ONLY_MARKERS: Readonly<Record<string, string>> = {
  remoteMediaLoad: "the remote media gate's plugin (remote-media-gate.ts)",
  "remote-media__load": "the remote media placeholder (remote-media-gate.ts)",
  "Connect to load": "the remote media placeholder's offline copy",
  "x-link-card__open": "the desktop X link card (x-link-card.ts)",
};

export interface MarkerHit {
  file: string;
  marker: string;
}

function* files(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (/\.(js|css)$/.test(entry.name)) yield path;
  }
}

/** Every desktop-only marker found in a `next build`'s static output. */
export function findDesktopOnlyCode(nextDir: string): MarkerHit[] {
  const hits: MarkerHit[] = [];
  for (const file of files(join(nextDir, "static"))) {
    const source = readFileSync(file, "utf8");
    for (const marker of Object.keys(DESKTOP_ONLY_MARKERS)) {
      if (source.includes(marker)) hits.push({ file, marker });
    }
  }
  return hits;
}

function main() {
  const dirFlag = process.argv.indexOf("--dir");
  const nextDir = dirFlag === -1 ? ".next" : process.argv[dirFlag + 1];
  const hits = findDesktopOnlyCode(nextDir);
  for (const { file, marker } of hits) {
    console.error(`${file}: "${marker}", ${DESKTOP_ONLY_MARKERS[marker]}`);
  }
  if (hits.length > 0) {
    console.error("Desktop-only code reached the web build.");
    process.exit(1);
  }
  console.log("No desktop-only code in the web build.");
}

if (import.meta.main) main();
