import { faviconArt, faviconSvg } from "@/lib/brand/mark";
import { isTabIconId, TAB_ICONS } from "@/lib/pwa-icons";
import { packIco, renderPng } from "@/scripts/brand/raster";

/**
 * Browser-tab icons by palette (`lib/pwa-icons.ts`, brand design §2.3),
 * drawn at build time from the same geometry as `app/icon.svg` and
 * `app/favicon.ico`, which `scripts/brand-assets.ts` checks for drift.
 */
export const dynamicParams = false;

/**
 * Revalidated on every use, as Next serves the root's `favicon.ico` and
 * `icon.svg`: `/favicon.ico` and `/icon.svg` are rewritten here, so a
 * year-long `s-maxage` (Next's default for a static route) would keep a
 * palette change out of proxies and browsers.
 */
export const TAB_ICON_CACHE_CONTROL = "public, max-age=0, must-revalidate";

export function generateStaticParams() {
  return Object.keys(TAB_ICONS).map((id) => ({ id }));
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { id } = await params;
  if (!isTabIconId(id)) return new Response("Not found", { status: 404 });
  const { palette, type } = TAB_ICONS[id];
  const body =
    type === "image/svg+xml"
      ? faviconSvg(palette)
      : new Uint8Array(
          packIco(
            await Promise.all(
              ([16, 32] as const).map((size) =>
                renderPng(faviconArt(size, palette), size),
              ),
            ),
          ),
        );
  return new Response(body, {
    headers: { "Content-Type": type, "Cache-Control": TAB_ICON_CACHE_CONTROL },
  });
}
