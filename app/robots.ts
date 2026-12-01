import type { MetadataRoute } from "next";

import { SITE_INDEXABLE, SITE_URL } from "@/lib/site-config";

export default function robots(): MetadataRoute.Robots {
  if (!SITE_INDEXABLE) {
    return { rules: { userAgent: "*", disallow: "/" } };
  }
  return {
    // My documents is never indexed (web library §5.5).
    rules: { userAgent: "*", allow: "/", disallow: ["/api/", "/library"] },
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
