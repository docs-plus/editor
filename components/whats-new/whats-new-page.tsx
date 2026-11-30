import {
  formatReleaseDate,
  type Inline,
  type ReleaseNotes,
  versionAnchor,
} from "@/lib/whats-new/notes";

import "./whats-new.css";

const CHANGELOG_URL =
  "https://github.com/docs-plus/editor/blob/main/CHANGELOG.md";

function Runs({ runs }: { runs: Inline[] }) {
  return runs.map((run, index) => {
    const key = `${index}-${run.kind}`;
    if (run.kind === "strong") return <strong key={key}>{run.text}</strong>;
    // A plain link: main sends a click on it to the system browser
    // (`session-hardening.ts`), and the window itself never navigates.
    if (run.kind === "link")
      return (
        <a key={key} href={run.href}>
          {run.text}
        </a>
      );
    return <span key={key}>{run.text}</span>;
  });
}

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
          <section
            key={release.version}
            className="wn-release"
            aria-labelledby={versionAnchor(release.version)}
          >
            <h2 id={versionAnchor(release.version)} className="wn-version">
              TinyDocy {release.version}
            </h2>
            <p className="wn-meta">
              <time dateTime={release.date}>
                {formatReleaseDate(release.date)}
              </time>
              <span className="wn-channel">{release.channel}</span>
            </p>
            <ul className="wn-list">
              {release.bullets.map((runs) => (
                <li key={runs.map((run) => run.text).join("")}>
                  <Runs runs={runs} />
                </li>
              ))}
            </ul>
            <p className="wn-formats">{release.formats}</p>
          </section>
        ))
      )}
      <p className="wn-footer">
        <a href={CHANGELOG_URL}>Full changelog on GitHub</a>
      </p>
    </main>
  );
}
