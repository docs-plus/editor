/**
 * The `.tinydoc` document icon (brand design §2.3): a white page with a
 * folded top-right corner (fold = 22 % of the width) and the plated app
 * mark at 44 % of the page width, centred in the page's upper half. The
 * app icon has no fold, so the app and its files never look alike.
 * Desktop only: `scripts/brand-assets.ts` turns it into `tinydoc.icns`,
 * `tinydoc.ico` and the Linux mimetype icons.
 */
import {
  fmt,
  gradientSvg,
  markGradient,
  platedMark,
  rectSvg,
} from "@/lib/brand/mark";

const CANVAS = 1024;
/** A-series page (1 : √2), centred, as tall as the canvas allows. */
const PAGE = { x: 194, y: 62, w: 636, h: 900, r: 40 };
const FOLD = Math.round(PAGE.w * 0.22);
const MARK = PAGE.w * 0.44;

export const DOCUMENT_COLORS = {
  page: "#ffffff",
  outline: "#d4d4d4",
  fold: "#e5e5e5",
} as const;

function pagePath(): string {
  const { x, y, w, h, r } = PAGE;
  const right = x + w;
  const bottom = y + h;
  return [
    `M${x + r} ${y}`,
    `H${right - FOLD}`,
    `L${right} ${y + FOLD}`,
    `V${bottom - r}`,
    `Q${right} ${bottom} ${right - r} ${bottom}`,
    `H${x + r}`,
    `Q${x} ${bottom} ${x} ${bottom - r}`,
    `V${y + r}`,
    `Q${x} ${y} ${x + r} ${y}`,
    "Z",
  ].join("");
}

function foldPath(): string {
  const corner = PAGE.x + PAGE.w - FOLD;
  return `M${corner} ${PAGE.y}V${PAGE.y + FOLD - 24}Q${corner} ${PAGE.y + FOLD} ${corner + 24} ${PAGE.y + FOLD}H${PAGE.x + PAGE.w}Z`;
}

/**
 * The document icon as an SVG document rendered at `size` px. The
 * outline stays one device pixel wide down to 32 px (§2.3) and thins with
 * the canvas above 128 px.
 */
export function documentIconSvg(size: number): string {
  const stroke = fmt(Math.max(8, CANVAS / size));
  const mark = platedMark("rounded");
  const gradient = markGradient(mark);
  const left = PAGE.x + (PAGE.w - MARK) / 2;
  const top = PAGE.y + (PAGE.h / 2 - MARK) / 2;
  const scale = fmt(MARK / mark.canvas);
  const rects = mark.layers.map((layer) => rectSvg(layer)).join("");
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${CANVAS} ${CANVAS}">` +
    (gradient ? gradientSvg(gradient, "plate") : "") +
    `<path d="${pagePath()}" fill="${DOCUMENT_COLORS.page}" stroke="${DOCUMENT_COLORS.outline}" stroke-width="${stroke}" stroke-linejoin="round"/>` +
    `<path d="${foldPath()}" fill="${DOCUMENT_COLORS.fold}" stroke="${DOCUMENT_COLORS.outline}" stroke-width="${stroke}" stroke-linejoin="round"/>` +
    `<g transform="translate(${fmt(left)} ${fmt(top)}) scale(${scale})">${rects}</g>` +
    `</svg>\n`
  );
}
