import { readFileSync } from "node:fs";
import { join } from "node:path";

import { ImageResponse } from "next/og";

import { BRAND_ACCENT, BrandMark } from "@/components/brand";
import {
  DOWNLOAD_HEADLINE,
  PRODUCT_PLATFORMS,
  SITE_NAME,
} from "@/lib/site-config";

export const DOWNLOAD_OG_SIZE = { width: 1200, height: 630 } as const;
export const DOWNLOAD_OG_ALT = `${SITE_NAME} by docs.plus: ${DOWNLOAD_HEADLINE} ${PRODUCT_PLATFORMS}.`;

/** Paper (brand design §4.6), the amber-50 the site's palette already has. */
const PAPER = "#fffbeb";
const INK = "#18181b";
const MUTED = "#52525b";

/**
 * Inter subsets for Satori, which can't use `next/font` (§3.1). Paths are
 * written out so Next's file tracing sees exactly these files.
 */
function interFonts() {
  const font = (file: string) =>
    readFileSync(join(process.cwd(), "lib", "og", "fonts", file));
  return [
    { name: "Inter", data: font("inter-400.woff"), weight: 400 as const },
    { name: "Inter", data: font("inter-600.woff"), weight: 600 as const },
    { name: "Inter", data: font("inter-700.woff"), weight: 700 as const },
  ];
}

/**
 * The `/download` share image (brand design §4.6, B7): paper background,
 * the plated mark at 120 px, the lockup with "by docs.plus" (§3.1: gap
 * 0.5 × the mark, wordmark cap height 0.5 × the mark, so 82 px Inter, whose
 * cap height is about 0.73 em; descriptor at 60 %), the product
 * headline and the platforms line. OB4 serves it from
 * `app/download/opengraph-image.tsx`
 * (`export { DOWNLOAD_OG_SIZE as size, DOWNLOAD_OG_ALT as alt }`,
 * `contentType = "image/png"`, `default = downloadOgImage`). The mark is
 * `BrandMark`, so B1's new mark reaches this image with no change here.
 */
export function downloadOgImage(): ImageResponse {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: 80,
        background: PAPER,
        color: INK,
        fontFamily: "Inter",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 60 }}>
        <BrandMark size={120} />
        <div style={{ display: "flex", alignItems: "baseline", gap: 18 }}>
          <div
            style={{ fontSize: 82, fontWeight: 600, letterSpacing: "-0.01em" }}
          >
            {SITE_NAME}
          </div>
          <div style={{ fontSize: 49, fontWeight: 400, color: MUTED }}>
            by docs.plus
          </div>
        </div>
      </div>
      <div
        style={{
          fontSize: 76,
          fontWeight: 700,
          lineHeight: 1.1,
          letterSpacing: "-0.02em",
          maxWidth: 980,
        }}
      >
        {DOWNLOAD_HEADLINE}
      </div>
      <div style={{ fontSize: 32, fontWeight: 600, color: BRAND_ACCENT }}>
        {PRODUCT_PLATFORMS}
      </div>
    </div>,
    { ...DOWNLOAD_OG_SIZE, fonts: interFonts() },
  );
}
