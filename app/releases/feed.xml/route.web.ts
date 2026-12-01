import { readBundledNotes } from "@/components/whats-new/read-notes";
import { PRODUCT_PAGES, SITE_URL } from "@/lib/site-config";
import { buildReleasesFeed } from "@/lib/whats-new/feed";

// Built once at build time from `desktop/whats-new/` (brand design §4.4).
export const dynamic = "force-static";

/** The Atom feed of `/releases`; a 404 while the product pages are off. */
export function GET(): Response {
  if (!PRODUCT_PAGES)
    return new Response("Not found", {
      status: 404,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  return new Response(buildReleasesFeed(readBundledNotes(), SITE_URL), {
    headers: {
      "Content-Type": "application/atom+xml; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
}
