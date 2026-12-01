/**
 * My documents' own install manifest (phones and tablets §3.2, web library
 * §5.5, M23), so Install and Add to Home Screen name and open the library,
 * never the sandbox.
 *
 * - **Its own id**, `/library`: the sandbox's manifest `id` is frozen at
 *   `/` (an install's identity), and the two must stay two apps.
 * - **Scope and start** are where the library is served: `/library` on the
 *   sandbox's origin, `/` on `LIBRARY_HOST`. Next serves `/library` and
 *   redirects `/library/` to it, so the scope is `/library` (a `/library/`
 *   scope would leave the start URL outside it).
 * - Served at `/library.webmanifest`: a dotted path, which the proxy never
 *   routes (`proxy.ts`), so the library's own host serves it too.
 */
import type { MetadataRoute } from "next";

import { LIBRARY_PATH } from "@/lib/library/surface";
import { pwaManifestIcon } from "@/lib/pwa-icons";
import { BACKGROUND_COLOR, THEME_COLOR } from "@/lib/site-config";

export const LIBRARY_MANIFEST_PATH = "/library.webmanifest";
/** Install identity: never change, or existing installs are orphaned. */
export const LIBRARY_MANIFEST_ID = "/library";
export const LIBRARY_APP_NAME = "My documents";

export function libraryManifest(input: {
  /** The request is for the library's own origin (`LIBRARY_HOST`). */
  ownOrigin: boolean;
}): MetadataRoute.Manifest {
  const base = input.ownOrigin ? "/" : LIBRARY_PATH;
  return {
    id: LIBRARY_MANIFEST_ID,
    name: LIBRARY_APP_NAME,
    short_name: LIBRARY_APP_NAME,
    description: "Documents stored in this browser.",
    lang: "en",
    dir: "ltr",
    start_url: base,
    scope: base,
    display: "standalone",
    background_color: BACKGROUND_COLOR,
    theme_color: THEME_COLOR,
    categories: ["productivity", "utilities"],
    prefer_related_applications: false,
    // Today's icons; the B1 mark replaces them when it lands (#337).
    icons: (["any-192", "any-512", "maskable-512"] as const).map(
      pwaManifestIcon,
    ),
  };
}
