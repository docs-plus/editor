/**
 * The Atom feed of the desktop release notes (`/releases/feed.xml`, brand
 * design §4.4, B6): lets people follow releases without an account or a
 * newsletter. Built from the same `desktop/whats-new/*.md` files as the
 * `/releases` page and the app's What's New. Pure, so the unit tests pin
 * the XML and its escaping.
 */
import {
  formatReleaseDate,
  type Inline,
  isSecurityRelease,
  type ReleaseNotes,
  versionAnchor,
} from "./notes";

const XML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escapes text for XML (and HTML) content and attribute values. */
export function escapeXml(text: string): string {
  return text.replace(/[&<>"']/g, (char) => XML_ESCAPES[char] ?? char);
}

function runsHtml(runs: Inline[]): string {
  return runs
    .map((run) => {
      if (run.kind === "strong")
        return `<strong>${escapeXml(run.text)}</strong>`;
      if (run.kind === "link")
        return `<a href="${escapeXml(run.href)}">${escapeXml(run.text)}</a>`;
      return escapeXml(run.text);
    })
    .join("");
}

/** One release as HTML (the entry's content, escaped again into the XML). */
export function releaseHtml(release: ReleaseNotes): string {
  const items = release.bullets
    .map((runs) => `<li>${runsHtml(runs)}</li>`)
    .join("");
  return `<ul>${items}</ul><p>${escapeXml(release.formats)}</p>`;
}

const EPOCH = "1970-01-01T00:00:00Z";

/** The feed, newest first (`releases` arrive sorted). */
export function buildReleasesFeed(
  releases: readonly ReleaseNotes[],
  siteUrl: string,
): string {
  const page = `${siteUrl}/releases`;
  const updated = releases[0] ? `${releases[0].date}T00:00:00Z` : EPOCH;
  const entries = releases.map((release) => {
    const url = `${page}#${versionAnchor(release.version)}`;
    const security = isSecurityRelease(release)
      ? '\n    <category term="security" label="Security"/>'
      : "";
    return `  <entry>
    <id>${escapeXml(url)}</id>
    <title>TinyDocy ${escapeXml(release.version)}</title>
    <link rel="alternate" type="text/html" href="${escapeXml(url)}"/>
    <updated>${release.date}T00:00:00Z</updated>
    <published>${release.date}T00:00:00Z</published>
    <category term="${release.channel.toLowerCase()}" label="${release.channel}"/>${security}
    <summary>${escapeXml(`TinyDocy ${release.version}, released ${formatReleaseDate(release.date)}.`)}</summary>
    <content type="html">${escapeXml(releaseHtml(release))}</content>
  </entry>`;
  });
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <id>${escapeXml(page)}</id>`,
    "  <title>TinyDocy release notes</title>",
    "  <subtitle>Release notes for the TinyDocy desktop app.</subtitle>",
    `  <link rel="self" type="application/atom+xml" href="${escapeXml(`${page}/feed.xml`)}"/>`,
    `  <link rel="alternate" type="text/html" href="${escapeXml(page)}"/>`,
    `  <updated>${updated}</updated>`,
    "  <author><name>docs.plus</name><uri>https://docs.plus</uri></author>",
    ...entries,
    "</feed>",
    "",
  ].join("\n");
}
