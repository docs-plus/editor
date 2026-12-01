import {
  DOWNLOAD_OG_ALT,
  DOWNLOAD_OG_SIZE,
  downloadOgImage,
} from "@/lib/og/download-og-image";
import { PRODUCT_PAGES } from "@/lib/site-config";

// The `/download` share image (brand design §4.6, B7's renderer).
export const alt = DOWNLOAD_OG_ALT;
export const size = DOWNLOAD_OG_SIZE;
export const contentType = "image/png";
export const dynamic = "force-static";

export default function OpengraphImage(): Response {
  if (!PRODUCT_PAGES) return new Response(null, { status: 404 });
  return downloadOgImage();
}
