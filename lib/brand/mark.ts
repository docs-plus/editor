/**
 * The TinyDocy mark, concept A "Title page" (brand design §2.3, D34): a
 * portrait page with a heavy title bar and two body lines. This module is
 * the one geometry every use is drawn from: `BrandMark` (Satori: Apple
 * icon, PWA icons, OG images), `TinyDocyMark` (`lib/icons.tsx`, in-app),
 * and `scripts/brand-assets.ts`, which writes `app/icon.svg`,
 * `app/favicon.ico` and `brand/masters/` and checks them for drift.
 *
 * Plain data and string building only; imports nothing, so the scripts,
 * the server routes and the client share it without pulling in React.
 */

/** A rounded rectangle on a variant's canvas. */
export type MarkRect = {
  x: number;
  y: number;
  w: number;
  h: number;
  r: number;
};

/** A CSS-style linear gradient (`angle` in degrees, 0 = upwards). */
export type MarkGradient = { from: string; to: string; angle: number };

export type MarkPaint = string | MarkGradient;

export type MarkLayer = MarkRect & {
  /** `plate`, `page`, `title` or `line` (Icon Composer groups, §2.3). */
  name: "plate" | "page" | "title" | "line";
  fill: MarkPaint;
  opacity?: number;
};

export type MarkArt = {
  /** Square canvas edge, in the variant's own units. */
  canvas: number;
  layers: readonly MarkLayer[];
};

// ── Palette (§2.3; Tailwind v4 amber, neutral and zinc ramps) ──────────

export const BRAND_COLORS = {
  paper: "#fffbeb", // amber-50
  amber500: "#fe9a00",
  amber600: "#e17100",
  brand: "#bb4d00", // amber-700, light --primary
  amber800: "#973c00",
  amber900: "#7b3306",
  line: "#d4d4d4", // neutral-300
  lineDark: "#a3a3a3", // neutral-400
  neutral50: "#fafafa",
  neutral900: "#171717",
  zinc400: "#a1a1aa",
  zinc600: "#52525b",
  zinc700: "#3f3f46",
  zinc800: "#27272a",
} as const;

/** Accent used by the share images' text and borders. */
export const BRAND_ACCENT = BRAND_COLORS.brand;

const C = BRAND_COLORS;
const PLATE_ANGLE = 120;

type PlatedPalette = {
  plate: MarkGradient;
  page: string;
  pageOpacity?: number;
  title: string;
  line: string;
};

type UnplatedPalette = {
  page: string;
  title: string;
  line: string;
  lineOpacity: number;
};

export const PLATED_PALETTES = {
  /** Default: the desktop app, Apple icon, PWA icons, share images. */
  amber: {
    plate: { from: C.amber600, to: C.brand, angle: PLATE_ANGLE },
    page: C.paper,
    title: C.brand,
    line: C.line,
  },
  /** macOS dark appearance (Icon Composer annotation). */
  dark: {
    plate: { from: C.amber800, to: C.amber900, angle: PLATE_ANGLE },
    page: C.neutral50,
    pageOpacity: 0.92,
    title: C.amber600,
    line: C.lineDark,
  },
  /** Public sandbox, from the `NEXT_PUBLIC_LIBRARY` launch (v8, `SANDBOX_PALETTE`). */
  sandbox: {
    plate: { from: C.zinc700, to: C.zinc800, angle: PLATE_ANGLE },
    page: C.neutral50,
    title: C.amber500,
    line: C.line,
  },
} as const satisfies Record<string, PlatedPalette>;

export const UNPLATED_PALETTES = {
  amber: { page: C.brand, title: C.paper, line: C.paper, lineOpacity: 0.55 },
  /** The favicon under `prefers-color-scheme: dark`. */
  dark: {
    page: C.amber500,
    title: C.neutral900,
    line: C.neutral900,
    lineOpacity: 0.55,
  },
  sandbox: {
    page: C.zinc600,
    title: C.paper,
    line: C.paper,
    lineOpacity: 0.55,
  },
  /**
   * The sandbox favicon under `prefers-color-scheme: dark`: zinc-600 all
   * but vanishes on a dark tab strip, so the page lightens the way the
   * amber one does (design review at the launch, §2.3).
   */
  sandboxDark: {
    page: C.zinc400,
    title: C.neutral900,
    line: C.neutral900,
    lineOpacity: 0.55,
  },
} as const satisfies Record<string, UnplatedPalette>;

/** The palettes a browser-tab icon comes in: amber, or the sandbox's grey. */
export type FaviconPaletteName = "amber" | "sandbox";

/** Each favicon palette's `prefers-color-scheme: dark` swap. */
const FAVICON_DARK = {
  amber: "dark",
  sandbox: "sandboxDark",
} as const satisfies Record<FaviconPaletteName, UnplatedPaletteName>;

export type PlatedPaletteName = keyof typeof PLATED_PALETTES;
export type UnplatedPaletteName = keyof typeof UNPLATED_PALETTES;

// ── Geometry ───────────────────────────────────────────────────────────

type PageGeometry = {
  page: MarkRect;
  title: MarkRect;
  lines: readonly MarkRect[];
};

/**
 * Plated master on a 1024 canvas. The page (1 : 1.415) is centred on
 * (512, 512); its lower third stays empty.
 */
export const PLATED_1024: PageGeometry = {
  page: { x: 300, y: 212, w: 424, h: 600, r: 44 },
  title: { x: 360, y: 276, w: 304, h: 88, r: 44 },
  lines: [
    { x: 360, y: 412, w: 304, h: 40, r: 20 },
    { x: 360, y: 492, w: 200, h: 40, r: 20 },
  ],
};

/** Unplated mark on Microsoft's 48 × 48 grid (Windows, Linux, favicon). */
export const UNPLATED_48: PageGeometry = {
  page: { x: 8, y: 2, w: 32, h: 44, r: 2 },
  title: { x: 13, y: 8, w: 22, h: 6, r: 1 },
  lines: [
    { x: 13, y: 18, w: 22, h: 3, r: 1.5 },
    { x: 13, y: 24, w: 14, h: 3, r: 1.5 },
  ],
};

/**
 * Hand-tuned small sizes, in real pixels: no lines, the title bar on whole
 * pixels so it stays a crisp band.
 */
export const UNPLATED_SMALL = {
  16: {
    page: { x: 3, y: 1, w: 10, h: 14, r: 1 },
    title: { x: 5, y: 3, w: 6, h: 2, r: 0.5 },
    lines: [],
  },
  20: {
    page: { x: 4, y: 1, w: 12, h: 18, r: 1 },
    title: { x: 6, y: 3, w: 8, h: 3, r: 0.5 },
    lines: [],
  },
  24: {
    page: { x: 4, y: 1, w: 16, h: 22, r: 1 },
    title: { x: 7, y: 4, w: 10, h: 3, r: 0.5 },
    lines: [],
  },
} as const satisfies Record<number, PageGeometry>;

export type SmallSize = keyof typeof UNPLATED_SMALL;

function scaleRect(rect: MarkRect, k: number, about: number): MarkRect {
  return {
    x: about + (rect.x - about) * k,
    y: about + (rect.y - about) * k,
    w: rect.w * k,
    h: rect.h * k,
    r: rect.r * k,
  };
}

function scaleGeometry(g: PageGeometry, k: number, about: number) {
  return {
    page: scaleRect(g.page, k, about),
    title: scaleRect(g.title, k, about),
    lines: g.lines.map((line) => scaleRect(line, k, about)),
  };
}

function pageLayers(
  g: PageGeometry,
  paint: { page: string; title: string; line: string },
  opacity: { page?: number; line?: number } = {},
): MarkLayer[] {
  return [
    { name: "page", ...g.page, fill: paint.page, opacity: opacity.page },
    { name: "title", ...g.title, fill: paint.title },
    ...g.lines.map(
      (line): MarkLayer => ({
        name: "line",
        ...line,
        fill: paint.line,
        opacity: opacity.line,
      }),
    ),
  ];
}

export type PlatedShape = "square" | "rounded" | "maskable" | "macos";

/**
 * Each plated shape's plate (inset and corner radius on the 1024 canvas)
 * and the page's scale about the centre.
 * - `rounded`: radius 0.2 × edge, like the "T" it replaced.
 * - `maskable`: the page is 226 px wide on a 512 canvas, so its corners
 *   stay inside the r = 0.4 × 512 safe circle (web.dev).
 * - `macos`: Apple's template, an 824 px rounded square with a 100 px
 *   margin; macOS before Icon Composer draws no shape of its own.
 */
const PLATED_SHAPES = {
  square: { inset: 0, radius: 0, scale: 1 },
  rounded: { inset: 0, radius: 204.8, scale: 1 },
  maskable: { inset: 0, radius: 0, scale: 452 / PLATED_1024.page.w },
  macos: { inset: 100, radius: 185.4, scale: 824 / 1024 },
} as const satisfies Record<
  PlatedShape,
  { inset: number; radius: number; scale: number }
>;

/**
 * The plated mark on a 1024 canvas: `square` is opaque edge to edge
 * (Apple touch icon, Icon Composer), `rounded` has transparent corners
 * (PWA `any`, share images, in-app), `maskable` is full bleed with the
 * page enlarged to the maskable safe zone, `macos` is the desktop app's
 * `.icns` art (Apple's 824 px template).
 */
export function platedMark(
  shape: PlatedShape = "rounded",
  paletteName: PlatedPaletteName = "amber",
): MarkArt {
  const palette: PlatedPalette = PLATED_PALETTES[paletteName];
  const canvas = 1024;
  const { inset, radius, scale } = PLATED_SHAPES[shape];
  const plate: MarkLayer = {
    name: "plate",
    x: inset,
    y: inset,
    w: canvas - 2 * inset,
    h: canvas - 2 * inset,
    r: radius,
    fill: palette.plate,
  };
  return {
    canvas,
    layers: [
      plate,
      ...pageLayers(scaleGeometry(PLATED_1024, scale, canvas / 2), palette, {
        page: palette.pageOpacity,
      }),
    ],
  };
}

/**
 * The unplated mark: the 48 grid, or a hand-tuned small size drawn on its
 * own pixel canvas.
 */
export function unplatedMark(
  paletteName: UnplatedPaletteName = "amber",
  small?: SmallSize,
): MarkArt {
  const palette: UnplatedPalette = UNPLATED_PALETTES[paletteName];
  return {
    canvas: small ?? 48,
    layers: pageLayers(small ? UNPLATED_SMALL[small] : UNPLATED_48, palette, {
      line: palette.lineOpacity,
    }),
  };
}

// ── SVG ────────────────────────────────────────────────────────────────

/** Short, stable number text: at most three decimals, no trailing zeros. */
export function fmt(n: number): string {
  return String(Math.round(n * 1000) / 1000);
}

/**
 * Gradient end points in objectBoundingBox units for a CSS angle on a
 * square box, so the SVG matches `linear-gradient(<angle>deg, …)`.
 */
export function gradientVector(angle: number) {
  const rad = (angle * Math.PI) / 180;
  const dx = Math.sin(rad);
  const dy = -Math.cos(rad);
  const half = (Math.abs(dx) + Math.abs(dy)) / 2;
  return {
    x1: fmt(0.5 - dx * half),
    y1: fmt(0.5 - dy * half),
    x2: fmt(0.5 + dx * half),
    y2: fmt(0.5 + dy * half),
  };
}

/** Attributes of a layer's `<rect>`, shared by the string and JSX renderers. */
export function rectAttributes(layer: MarkLayer, gradientId: string) {
  return {
    x: fmt(layer.x),
    y: fmt(layer.y),
    width: fmt(layer.w),
    height: fmt(layer.h),
    rx: layer.r ? fmt(layer.r) : undefined,
    fill: typeof layer.fill === "string" ? layer.fill : `url(#${gradientId})`,
    opacity: layer.opacity === undefined ? undefined : fmt(layer.opacity),
  };
}

/** The one gradient a mark may use (the plate's), or null. */
export function markGradient(art: MarkArt): MarkGradient | null {
  for (const layer of art.layers) {
    if (typeof layer.fill !== "string") return layer.fill;
  }
  return null;
}

function attrs(values: Record<string, string | undefined>): string {
  return Object.entries(values)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => ` ${key}="${value}"`)
    .join("");
}

/** `<defs>` with the plate's gradient under `id`. */
export function gradientSvg(gradient: MarkGradient, id: string): string {
  return (
    `<defs><linearGradient${attrs({ id, ...gradientVector(gradient.angle) })}>` +
    `<stop offset="0" stop-color="${gradient.from}"/>` +
    `<stop offset="1" stop-color="${gradient.to}"/>` +
    `</linearGradient></defs>`
  );
}

const GRADIENT_ID = "plate";

/** One layer as an SVG `<rect/>`; `named` adds its `data-layer`. */
export function rectSvg(
  layer: MarkLayer,
  gradientId: string = GRADIENT_ID,
  named = false,
): string {
  return `<rect${attrs({
    "data-layer": named ? layer.name : undefined,
    ...rectAttributes(layer, gradientId),
  })}/>`;
}

/**
 * A standalone SVG document for a mark. `size` sets width and height
 * (defaults to the canvas); `style` adds a `<style>` block whose rules
 * target the `data-layer` attributes (the favicon's dark mode).
 */
export function markSvg(
  art: MarkArt,
  options: { size?: number; style?: string } = {},
): string {
  const size = fmt(options.size ?? art.canvas);
  const gradient = markGradient(art);
  const body = art.layers
    .map((layer) => rectSvg(layer, GRADIENT_ID, Boolean(options.style)))
    .join("");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${art.canvas} ${art.canvas}">` +
    (options.style ? `<style>${options.style}</style>` : "") +
    (gradient ? gradientSvg(gradient, GRADIENT_ID) : "") +
    body +
    `</svg>\n`
  );
}

/** `data:` URI of a mark, for Satori's `<img>` (server-side only). */
export function markDataUri(art: MarkArt, size?: number): string {
  return `data:image/svg+xml;base64,${btoa(markSvg(art, { size }))}`;
}

/**
 * The browser-tab icon (`app/icon.svg`, and the sandbox's grey one from
 * the `NEXT_PUBLIC_LIBRARY` launch): the unplated mark, with the page and
 * title swapped to the dark palette under `prefers-color-scheme: dark`
 * (§2.3).
 */
export function faviconSvg(paletteName: FaviconPaletteName = "amber"): string {
  const dark = UNPLATED_PALETTES[FAVICON_DARK[paletteName]];
  return markSvg(unplatedMark(paletteName), {
    style:
      `@media (prefers-color-scheme: dark){` +
      `[data-layer=page]{fill:${dark.page}}` +
      `[data-layer=title],[data-layer=line]{fill:${dark.title}}}`,
  });
}

/** The `favicon.ico` frames: hand-tuned 16, and 32 from the 48 grid. */
export function faviconArt(
  size: 16 | 32,
  paletteName: FaviconPaletteName = "amber",
): MarkArt {
  return size === 16
    ? unplatedMark(paletteName, 16)
    : unplatedMark(paletteName);
}
