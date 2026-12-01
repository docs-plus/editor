import type { MetadataRoute } from "next";

import { PRODUCT_PAGES, SITE_INDEXABLE, SITE_URL } from "@/lib/site-config";

const PAGES: ReadonlyArray<{
  path: string;
  changeFrequency: "weekly" | "monthly" | "yearly";
  priority: number;
}> = [
  { path: "/", changeFrequency: "weekly", priority: 1 },
  { path: "/about", changeFrequency: "monthly", priority: 0.8 },
  { path: "/privacy", changeFrequency: "yearly", priority: 0.3 },
  { path: "/licenses", changeFrequency: "yearly", priority: 0.1 },
];

/** Behind `NEXT_PUBLIC_PRODUCT_PAGES` (brand design §4.6). */
const PRODUCT: typeof PAGES = [
  { path: "/download", changeFrequency: "weekly", priority: 0.9 },
  { path: "/releases", changeFrequency: "weekly", priority: 0.5 },
];

export default function sitemap(): MetadataRoute.Sitemap {
  if (!SITE_INDEXABLE) return [];
  return [...PAGES, ...(PRODUCT_PAGES ? PRODUCT : [])].map(
    ({ path, changeFrequency, priority }) => ({
      url: `${SITE_URL}${path === "/" ? "" : path}`,
      changeFrequency,
      priority,
    }),
  );
}
