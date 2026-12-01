import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { DownloadPage } from "@/components/download/download-page";
import { readDesktopRelease } from "@/components/download/read-release";
import {
  DOWNLOAD_DESCRIPTION,
  DOWNLOAD_TITLE,
  PRODUCT_PAGES,
} from "@/lib/site-config";

// Read at build time from `lib/desktop-release.json` (B3): a static page,
// no runtime fetch (brand design §4.2).
export const dynamic = "force-static";

export const metadata: Metadata = {
  title: { absolute: DOWNLOAD_TITLE },
  description: DOWNLOAD_DESCRIPTION,
  alternates: { canonical: "/download" },
};

/**
 * The desktop app's download page (OB4 = Q16). Behind
 * `NEXT_PUBLIC_PRODUCT_PAGES` until Gate 5: off, the route is a 404. The
 * `.web.tsx` extension keeps it out of the desktop export.
 */
export default function Download() {
  if (!PRODUCT_PAGES) notFound();
  return <DownloadPage release={readDesktopRelease()} />;
}
