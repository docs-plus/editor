/**
 * Writes every committed brand file from `lib/brand/mark.ts` (brand
 * design §2.5, B1 and B2): the SVG masters in `brand/masters/`, the
 * browser-tab icon `app/icon.svg` and `app/favicon.ico`, the press kit's
 * mark files, and the desktop app's icons in `desktop/build/resources/`
 * (macOS `.icns`, Windows `.ico`, Linux PNGs, and the `.tinydoc` document
 * icons with their shared-mime-info entry).
 *
 *   bun scripts/brand-assets.ts           write them
 *   bun scripts/brand-assets.ts --check   regenerate in memory and compare
 *                                         (tests/unit/brand/brand-assets.test.ts)
 *
 * SVGs compare byte for byte; raster containers compare frame by frame on
 * decoded pixels, so a different zlib can't fail the check on another OS.
 */
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

import { documentIconSvg } from "@/lib/brand/document-icon";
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

import {
  decodePng,
  ICNS_TYPES,
  type IcnsChunk,
  icnsFromPngs,
  packIco,
  parseIcns,
  parseIco,
  renderPng,
  renderSvgPng,
} from "./brand/raster";

const ROOT = resolve(import.meta.dir, "..");

export type BrandAsset = {
  /** Repository-relative path. */
  path: string;
  kind: "text" | "ico" | "icns" | "png";
  build: () => Promise<Buffer>;
};

const svg = (text: string) => async () => Buffer.from(text);

/** The browser-tab favicon frames: hand-tuned 16, and 32 from the 48 grid. */
export function faviconArt(size: 16 | 32): MarkArt {
  return size === 16 ? unplatedMark("amber", 16) : unplatedMark("amber");
}

function platedMasters(): BrandAsset[] {
  const palettes: PlatedPaletteName[] = ["amber", "dark", "sandbox"];
  const shapes: PlatedShape[] = ["square", "rounded", "maskable", "macos"];
  return palettes.flatMap((palette) =>
    shapes.map((shape) => ({
      path: `brand/masters/plated-${palette}-${shape}.svg`,
      kind: "text" as const,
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
      kind: "text" as const,
      build: svg(markSvg(unplatedMark(palette, size))),
    })),
  );
}

/**
 * Icon Composer layers (§2.3): square, unmasked 1024 SVGs, one per group.
 * The `.icon` bundle is built from them by hand (Icon Composer is a GUI).
 */
function iconComposerLayers(): BrandAsset[] {
  const square = platedMark("square");
  const groups = {
    background: ["plate"],
    page: ["page"],
    title: ["title"],
    lines: ["line"],
  } as const;
  return Object.entries(groups).map(([group, names]) => ({
    path: `brand/masters/layer-${group}.svg`,
    kind: "text" as const,
    build: svg(
      markSvg({
        canvas: square.canvas,
        layers: square.layers.filter((layer) =>
          (names as readonly string[]).includes(layer.name),
        ),
      }),
    ),
  }));
}

/** Windows and Linux use the unplated mark, hand-tuned at 16, 20 and 24. */
function unplatedArt(size: number): MarkArt {
  return size === 16 || size === 20 || size === 24
    ? unplatedMark("amber", size)
    : unplatedMark("amber");
}

const RESOURCES = "desktop/build/resources";
const ICNS_SIZES = [...new Set(ICNS_TYPES.map(({ size }) => size))];
/** Windows 11's scale table (§2.4); 16–24 are the hand-tuned frames. */
const WINDOWS_APP_SIZES = [
  16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256,
];
const WINDOWS_DOCUMENT_SIZES = [16, 20, 24, 32, 48, 64, 256];
const LINUX_APP_SIZES = [16, 24, 32, 48, 64, 128, 256, 512];
const LINUX_DOCUMENT_SIZES = [16, 24, 32, 48, 64, 128, 256];

async function icns(render: (size: number) => Promise<Buffer>) {
  const pngs = new Map<number, Buffer>();
  for (const size of ICNS_SIZES) pngs.set(size, await render(size));
  return icnsFromPngs(pngs);
}

async function ico(
  sizes: readonly number[],
  render: (size: number) => Promise<Buffer>,
) {
  return packIco(await Promise.all(sizes.map(render)));
}

const renderDocument = (size: number) =>
  renderSvgPng(documentIconSvg(size), size);

/** `.tinydoc` on Linux: no `<icon>`, so the theme's `application-x-tinydoc` is used. */
export const TINYDOC_MIME_XML = `<?xml version="1.0" encoding="utf-8"?>
<mime-info xmlns="http://www.freedesktop.org/standards/shared-mime-info">
  <mime-type type="application/x-tinydoc">
    <comment>TinyDocy document</comment>
    <glob pattern="*.tinydoc"/>
  </mime-type>
</mime-info>
`;

function desktopIcons(): BrandAsset[] {
  return [
    {
      path: `${RESOURCES}/icon.icns`,
      kind: "icns",
      build: () => icns((size) => renderPng(platedMark("macos"), size)),
    },
    {
      path: `${RESOURCES}/icon.ico`,
      kind: "ico",
      build: () =>
        ico(WINDOWS_APP_SIZES, (size) => renderPng(unplatedArt(size), size)),
    },
    ...LINUX_APP_SIZES.map((size) => ({
      path: `${RESOURCES}/icons/${size}x${size}.png`,
      kind: "png" as const,
      build: () => renderPng(unplatedArt(size), size),
    })),
    {
      path: `${RESOURCES}/tinydoc.icns`,
      kind: "icns",
      build: () => icns(renderDocument),
    },
    {
      path: `${RESOURCES}/tinydoc.ico`,
      kind: "ico",
      build: () => ico(WINDOWS_DOCUMENT_SIZES, renderDocument),
    },
    ...LINUX_DOCUMENT_SIZES.map((size) => ({
      path: `${RESOURCES}/linux/hicolor/${size}x${size}/mimetypes/application-x-tinydoc.png`,
      kind: "png" as const,
      build: () => renderDocument(size),
    })),
    {
      path: `${RESOURCES}/linux/hicolor/scalable/mimetypes/application-x-tinydoc.svg`,
      kind: "text",
      build: svg(documentIconSvg(256)),
    },
    {
      path: `${RESOURCES}/linux/tinydocy-mime.xml`,
      kind: "text",
      build: svg(TINYDOC_MIME_XML),
    },
    {
      // The scalable app icon (§2.4). electron-builder reads only NxN.png
      // from icons/, so the deb's hicolor input installs it.
      path: `${RESOURCES}/linux/hicolor/scalable/apps/tinydocy.svg`,
      kind: "text",
      build: svg(markSvg(unplatedMark("amber"))),
    },
    {
      path: "brand/masters/document.svg",
      kind: "text",
      build: svg(documentIconSvg(1024)),
    },
  ];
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
      kind: "text" as const,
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
    ...iconComposerLayers(),
    { path: "app/icon.svg", kind: "text", build: svg(faviconSvg()) },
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
    ...desktopIcons(),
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

function sameIcns(expected: IcnsChunk[], actual: IcnsChunk[]): boolean {
  return (
    expected.map((chunk) => chunk.type).join() ===
      actual.map((chunk) => chunk.type).join() &&
    sameFrames(
      expected.map((chunk) => chunk.data),
      actual.map((chunk) => chunk.data),
    )
  );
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
    if (kind === "icns")
      return sameIcns(parseIcns(expected), parseIcns(actual));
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

/**
 * Folders only this script writes: a file there that it no longer
 * generates (a renamed or dropped master) is an orphan.
 */
export const GENERATED_DIRS = ["brand/masters", RESOURCES] as const;

/** Committed files in `GENERATED_DIRS` that no asset generates. */
export function orphanFiles(assets: BrandAsset[] = brandAssets()): string[] {
  const generated = new Set(assets.map((asset) => asset.path));
  return GENERATED_DIRS.flatMap((dir) => {
    let files: string[];
    try {
      files = readdirSync(join(ROOT, dir), {
        recursive: true,
        encoding: "utf8",
      });
    } catch {
      return [];
    }
    return files
      .map((file) => `${dir}/${file.split("\\").join("/")}`)
      .filter((path) => !generated.has(path) && read(path) !== null)
      .filter((path) => !path.endsWith("/.DS_Store"))
      .sort();
  });
}

/**
 * Paths that don't match the master (empty: no drift): generated files
 * whose committed bytes differ or are missing, and orphans.
 */
export async function staleAssets(
  assets: BrandAsset[] = brandAssets(),
): Promise<string[]> {
  const stale: string[] = [];
  for (const asset of assets) {
    const committed = read(asset.path);
    if (!committed || !sameAsset(asset.kind, await asset.build(), committed))
      stale.push(asset.path);
  }
  return [
    ...stale,
    ...orphanFiles(assets).map((path) => `${path} (not generated)`),
  ];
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
  for (const orphan of orphanFiles(assets)) {
    rmSync(join(ROOT, orphan));
    console.log(`Removed ${orphan} (not generated)`);
  }
}

if (import.meta.main) await main();
