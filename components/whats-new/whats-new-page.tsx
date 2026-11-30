import type { ReleaseNotes } from "@/lib/whats-new/notes";

import { ReleaseSection } from "./release-section";

import "./whats-new.css";

const CHANGELOG_URL =
  "https://github.com/docs-plus/editor/blob/main/CHANGELOG.md";

/**
 * Help › What's New (test and release strategy §5.4; onboarding design
 * §1.5): the bundled release notes, newest first. A server component with
 * no client code: the What's New window has no preload and no bridge.
 */
export function WhatsNewPage({ releases }: { releases: ReleaseNotes[] }) {
  return (
    <main className="wn-page">
      <h1 className="wn-title">What&apos;s New</h1>
      {releases.length === 0 ? (
        <p className="wn-empty">
          Release notes appear here from the first beta release.
        </p>
      ) : (
        releases.map((release) => (
          <ReleaseSection key={release.version} release={release} />
        ))
      )}
      <p className="wn-footer">
        <a href={CHANGELOG_URL}>Full changelog on GitHub</a>
      </p>
    </main>
  );
}
