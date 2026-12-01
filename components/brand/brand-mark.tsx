import {
  markDataUri,
  type PlatedPaletteName,
  type PlatedShape,
  platedMark,
} from "@/lib/brand/mark";

export { BRAND_ACCENT } from "@/lib/brand/mark";

/**
 * The plated mark for next/og ImageResponse (Satori), drawn from
 * `lib/brand/mark.ts` as an SVG image so its shape never depends on a
 * font. `square` and `maskable` are opaque edge to edge; `rounded` has
 * transparent corners.
 */
export function BrandMark({
  size,
  variant = "rounded",
  palette = "amber",
}: {
  size: number;
  variant?: PlatedShape;
  palette?: PlatedPaletteName;
}) {
  return (
    <img
      src={markDataUri(platedMark(variant, palette), size)}
      width={size}
      height={size}
      alt=""
    />
  );
}
