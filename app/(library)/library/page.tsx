import type { Metadata } from "next";

import { LibraryEntry } from "@/components/library-web/library-entry";
import { LibrarySkeleton } from "@/components/library-web/library-skeleton";
import { LIBRARY_PATH, LIBRARY_SURFACE_ID } from "@/lib/library/surface";
import { LIBRARY_OFF_MESSAGE } from "@/lib/platform/web/library/library-flag";
import {
  LIBRARY_APP_NAME,
  LIBRARY_ICONS,
  LIBRARY_MANIFEST_PATH,
} from "@/lib/pwa/library-manifest";

/**
 * My documents (web library §5, W4): the personal library stored in this
 * browser. The server sends only this static skeleton; `LibraryRoot`
 * opens storage in the browser (`ssr: false`), with no socket and no
 * analytics. Never indexed. Behind `NEXT_PUBLIC_LIBRARY` (§2.8): while it
 * is off the page says so and never touches storage.
 */
export const metadata: Metadata = {
  title: "My documents",
  description: "Documents stored in this browser.",
  alternates: { canonical: LIBRARY_PATH },
  robots: { index: false, follow: false },
  // The library installs as its own app (M23), never as the sandbox.
  manifest: LIBRARY_MANIFEST_PATH,
  appleWebApp: { title: LIBRARY_APP_NAME },
  icons: LIBRARY_ICONS,
  openGraph: null,
  twitter: null,
};

export default function LibraryPage() {
  return (
    <div id={LIBRARY_SURFACE_ID} className="lw-surface">
      {/* Inline, not `LIBRARY_ENABLED`: an imported constant doesn't fold,
          and a build with the library off must ship none of it. */}
      {process.env.NEXT_PUBLIC_LIBRARY === "1" ? (
        <LibraryEntry />
      ) : (
        <LibrarySkeleton>
          <p className="lw-message" role="status">
            {LIBRARY_OFF_MESSAGE}
          </p>
        </LibrarySkeleton>
      )}
    </div>
  );
}
