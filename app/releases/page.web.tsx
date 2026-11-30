import type { Metadata } from "next";
import { notFound } from "next/navigation";

import { SitePage } from "@/components/site-page";
import { readBundledNotes } from "@/components/whats-new/read-notes";
import { ReleaseSection } from "@/components/whats-new/release-section";
import {
  PRODUCT_PAGES,
  RELEASES_DESCRIPTION,
  RELEASES_TITLE,
  REPO_URL,
} from "@/lib/site-config";

// Read at build time from `desktop/whats-new/` (brand design §4.4, B6):
// the same files the desktop app bundles as Help › What's New.
export const dynamic = "force-static";

/**
 * Off, nothing: static `metadata` is resolved even when the page calls
 * `notFound()`, so the dark 404 would carry the product description, the
 * canonical URL and the feed link (#259 review).
 */
export function generateMetadata(): Metadata {
  if (!PRODUCT_PAGES) return {};
  return {
    title: { absolute: RELEASES_TITLE },
    description: RELEASES_DESCRIPTION,
    alternates: {
      canonical: "/releases",
      types: {
        "application/atom+xml": [
          { url: "/releases/feed.xml", title: RELEASES_TITLE },
        ],
      },
    },
  };
}

/**
 * Desktop release notes, newest first. Behind `NEXT_PUBLIC_PRODUCT_PAGES`
 * until Gate 5: off, the route is a 404.
 */
export default function ReleasesPage() {
  if (!PRODUCT_PAGES) notFound();
  const releases = readBundledNotes();
  return (
    <SitePage>
      <article>
        <h1>Release notes</h1>
        <p>
          What changed in each release of the TinyDocy desktop app, newest
          first. Follow along with the{" "}
          <a href="/releases/feed.xml" type="application/atom+xml">
            Atom feed
          </a>
          . Developers: the full{" "}
          <a href={`${REPO_URL}/blob/main/CHANGELOG.md`} rel="noopener">
            changelog
          </a>{" "}
          is on GitHub.
        </p>
        {releases.length === 0 ? (
          <p className="site-page-meta">
            Release notes appear here from the first beta release.
          </p>
        ) : (
          releases.map((release) => (
            <ReleaseSection key={release.version} release={release} />
          ))
        )}
      </article>
    </SitePage>
  );
}
