import {
  formatReleaseDate,
  type Inline,
  isSecurityRelease,
  type ReleaseNotes,
  versionAnchor,
} from "@/lib/whats-new/notes";

import "./whats-new.css";

function Runs({ runs }: { runs: Inline[] }) {
  return runs.map((run, index) => {
    const key = `${index}-${run.kind}`;
    if (run.kind === "strong") return <strong key={key}>{run.text}</strong>;
    // A plain link. In the desktop What's New window main sends a click on
    // it to the system browser (`session-hardening.ts`).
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
 * One release's notes: heading (with the version's anchor), date, channel,
 * a Security label when a bullet starts with **Security:**, the bullets and
 * the format line. Shared by Help › What's New (desktop) and `/releases`
 * (web, brand design B6), so both render the same files the same way.
 */
export function ReleaseSection({ release }: { release: ReleaseNotes }) {
  const anchor = versionAnchor(release.version);
  return (
    <section className="wn-release" aria-labelledby={anchor}>
      <h2 id={anchor} className="wn-version">
        TinyDocy {release.version}
      </h2>
      <p className="wn-meta">
        <time dateTime={release.date}>{formatReleaseDate(release.date)}</time>
        <span className="wn-channel">{release.channel}</span>
        {isSecurityRelease(release) ? (
          <span className="wn-channel wn-security">Security</span>
        ) : null}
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
  );
}
