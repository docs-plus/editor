/**
 * Writes every committed brand file from `lib/brand/mark.ts` (brand
 * design §2.5, B1): the SVG masters in `brand/masters/`, the browser-tab
 * icon `app/icon.svg` and `app/favicon.ico`, and the press kit's mark files.
 *
 *   bun scripts/brand-assets.ts           write them
 *   bun scripts/brand-assets.ts --check   regenerate in memory and compare
 *                                         (tests/unit/brand/brand-assets.test.ts)
 *
 * SVGs compare byte for byte; raster containers compare frame by frame on
 * decoded pixels, so a different zlib can't fail the check on another OS.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import {
  faviconSvg,
  type MarkArt,
  markSvg,
  type PlatedPaletteName,
  type PlatedShape,
  platedMark,
  type SmallSize,
  type UnplatedPaletteName,
  unplatedMark,
} from "@/lib/brand/mark";

import { decodePng, packIco, parseIco, renderPng } from "./brand/raster";

const ROOT = resolve(import.meta.dir, "..");

export type BrandAsset = {
  /** Repository-relative path. */
  path: string;
  kind: "svg" | "ico" | "png";
  build: () => Promise<Buffer>;
};

const svg = (text: string) => async () => Buffer.from(text);

/** The browser-tab favicon frames: hand-tuned 16, and 32 from the 48 grid. */
export function faviconArt(size: 16 | 32): MarkArt {
  return size === 16 ? unplatedMark("amber", 16) : unplatedMark("amber");
}

function platedMasters(): BrandAsset[] {
  const palettes: PlatedPaletteName[] = ["amber", "dark", "sandbox"];
  const shapes: PlatedShape[] = ["square", "rounded", "maskable"];
  return palettes.flatMap((palette) =>
    shapes.map((shape) => ({
      path: `brand/masters/plated-${palette}-${shape}.svg`,
      kind: "svg" as const,
      build: svg(markSvg(platedMark(shape, palette))),
    })),
  );
}

function unplatedMasters(): BrandAsset[] {
  const palettes: UnplatedPaletteName[] = ["amber", "dark", "sandbox"];
  const sizes: Array<SmallSize | undefined> = [undefined, 16, 20, 24];
  return palettes.flatMap((palette) =>
    sizes.map((size) => ({
      path: `brand/masters/unplated-${palette}-${size ?? 48}.svg`,
      kind: "svg" as const,
      build: svg(markSvg(unplatedMark(palette, size))),
    })),
  );
}

/** The press kit's mark files (`brand/press/README.md`), 1024 px PNGs. */
function pressMarks(): BrandAsset[] {
  const marks = {
    "mark-plated": platedMark("rounded"),
    "mark-unplated": unplatedMark("amber"),
  };
  return Object.entries(marks).flatMap(([name, art]) => [
    {
      path: `brand/press/${name}.svg`,
      kind: "svg" as const,
      build: svg(markSvg(art, { size: 1024 })),
    },
    {
      path: `brand/press/${name}.png`,
      kind: "png" as const,
      build: () => renderPng(art, 1024),
    },
  ]);
}

export function brandAssets(): BrandAsset[] {
  return [
    ...platedMasters(),
    ...unplatedMasters(),
    { path: "app/icon.svg", kind: "svg", build: svg(faviconSvg()) },
    ...pressMarks(),
    {
      path: "app/favicon.ico",
      kind: "ico",
      build: async () =>
        packIco(
          await Promise.all(
            ([16, 32] as const).map((size) =>
              renderPng(faviconArt(size), size),
            ),
          ),
        ),
    },
  ];
}

function sameFrames(expected: Buffer[], actual: Buffer[]): boolean {
  if (expected.length !== actual.length) return false;
  return expected.every((png, i) => {
    const a = decodePng(png);
    const b = decodePng(actual[i] ?? Buffer.alloc(0));
    return (
      a.width === b.width && a.height === b.height && a.rgba.equals(b.rgba)
    );
  });
}

/** True when the committed file matches what the master generates. */
export function sameAsset(
  kind: BrandAsset["kind"],
  expected: Buffer,
  actual: Buffer,
): boolean {
  try {
    if (kind === "ico") return sameFrames(parseIco(expected), parseIco(actual));
    if (kind === "png") return sameFrames([expected], [actual]);
    return expected.equals(actual);
  } catch {
    return false;
  }
}

function read(path: string): Buffer | null {
  try {
    return readFileSync(join(ROOT, path));
  } catch {
    return null;
  }
}

/** Paths whose committed bytes don't match the master (empty: no drift). */
export async function staleAssets(
  assets: BrandAsset[] = brandAssets(),
): Promise<string[]> {
  const stale: string[] = [];
  for (const asset of assets) {
    const committed = read(asset.path);
    if (!committed || !sameAsset(asset.kind, await asset.build(), committed))
      stale.push(asset.path);
  }
  return stale;
}

async function main() {
  const assets = brandAssets();
  if (process.argv.includes("--check")) {
    const stale = await staleAssets(assets);
    if (stale.length) {
      console.error(
        `Brand assets differ from lib/brand/mark.ts:\n  ${stale.join("\n  ")}\nRun: bun scripts/brand-assets.ts`,
      );
      process.exit(1);
    }
    console.log(`${assets.length} brand assets match lib/brand/mark.ts`);
    return;
  }
  for (const asset of assets) {
    const target = join(ROOT, asset.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, await asset.build());
    console.log(`Wrote ${relative(ROOT, target)}`);
  }
}

if (import.meta.main) await main();
