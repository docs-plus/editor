/**
 * Desktop-only code stays out of the web build. The desktop branches
 * compare `process.env.NEXT_PUBLIC_APP_TARGET` as a literal, so the web
 * build folds them away; a module-level side effect or a moved comparison
 * would ship them to every web reader. Run after `bun run build` (CI's
 * build job):
 *
 *   bun scripts/check-web-build.ts [--dir .next] [--production-flags]
 *
 * `--production-flags` reads the flags from `deploy/production.env` (CI's
 * production-flags build, `scripts/production-flags.ts`), otherwise from
 * the environment.
 *
 * With `NEXT_PUBLIC_LIBRARY=1`, My documents also draws X posts as the link
 * card (#474), so the card may ship there, and only there: in the image
 * store host's chunk (`store-images.ts`, which only library hosts import)
 * and in a stylesheet nothing else loads. With the flag off it must be
 * absent, like every other marker.
 */
import { readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { checkFlags } from "./production-flags";

/** Strings only desktop-only code carries, each with where it lives. */
export const DESKTOP_ONLY_MARKERS: Readonly<Record<string, string>> = {
  remoteMediaLoad: "the remote media gate's plugin (remote-media-gate.ts)",
  "remote-media__load": "the remote media placeholder (remote-media-gate.ts)",
  "Connect to load": "the remote media placeholder's offline copy",
  "x-link-card__open": "the desktop X link card (x-link-card.ts)",
};

/** Desktop markers My documents ships too, with the library on. */
export const LIBRARY_HOST_MARKERS: ReadonlySet<string> = new Set([
  "x-link-card__open",
]);

/** Only the image store host (`store-images.ts`) carries this text. */
export const IMAGE_STORE_HOST_TEXT = "Couldn't save this image";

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

/**
 * The files only the library's image store host loads: its scripts, and
 * the stylesheets that no other script names.
 */
function imageStoreHostFiles(sources: Map<string, string>): Set<string> {
  const scripts = [...sources.keys()].filter((file) => file.endsWith(".js"));
  const hosts = scripts.filter((file) =>
    sources.get(file)?.includes(IMAGE_STORE_HOST_TEXT),
  );
  const allowed = new Set(hosts);
  for (const file of sources.keys()) {
    if (!file.endsWith(".css")) continue;
    const name = basename(file);
    const loaders = scripts.filter((script) =>
      sources.get(script)?.includes(name),
    );
    if (loaders.length > 0 && loaders.every((script) => allowed.has(script)))
      allowed.add(file);
  }
  return allowed;
}

/**
 * Every desktop-only marker found in a `next build`'s static output. With
 * `libraryOn`, the library's own markers are allowed in the image store
 * host's files only.
 */
export function findDesktopOnlyCode(
  nextDir: string,
  { libraryOn = false }: { libraryOn?: boolean } = {},
): MarkerHit[] {
  const sources = new Map<string, string>();
  for (const file of files(join(nextDir, "static")))
    sources.set(file, readFileSync(file, "utf8"));
  const hostFiles = libraryOn ? imageStoreHostFiles(sources) : new Set();
  const hits: MarkerHit[] = [];
  for (const [file, source] of sources) {
    for (const marker of Object.keys(DESKTOP_ONLY_MARKERS)) {
      if (!source.includes(marker)) continue;
      if (LIBRARY_HOST_MARKERS.has(marker) && hostFiles.has(file)) continue;
      hits.push({ file, marker });
    }
  }
  return hits;
}

function main() {
  const dirFlag = process.argv.indexOf("--dir");
  const nextDir = dirFlag === -1 ? ".next" : process.argv[dirFlag + 1];
  const libraryOn = checkFlags().env.NEXT_PUBLIC_LIBRARY?.trim() === "1";
  const hits = findDesktopOnlyCode(nextDir, { libraryOn });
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
