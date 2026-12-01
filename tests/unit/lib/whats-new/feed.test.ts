/**
 * `/releases/feed.xml` (brand design §4.4, B6): an Atom feed of the desktop
 * release notes, newest first, escaped twice where it carries HTML.
 */
import { describe, expect, test } from "bun:test";

import {
  buildReleasesFeed,
  escapeXml,
  releaseHtml,
} from "@/lib/whats-new/feed";
import { parseReleaseNotes, type ReleaseNotes } from "@/lib/whats-new/notes";

function notes(source: string): ReleaseNotes {
  const result = parseReleaseNotes(source);
  if (!result.ok) throw new Error(result.problems.join("; "));
  return result.notes;
}

const BETA = notes(`# TinyDocy 1.2.0-beta.1

Released 2026-12-08 · Beta

- **Find & replace** works <everywhere>.
- Read [the "guide"](https://tiny.docs.plus/help?a=1&b=2).

Library format 2 · Document schema 0 · Client schema 3
`);

const SECURITY = notes(`# TinyDocy 1.1.1

Released 2026-12-01 · Stable

- **Security:** updates Electron for GHSA-2c3f-gh4j-m5pq.

Library format 2 · Document schema 0 · Client schema 3
`);

describe("escapeXml", () => {
  test("escapes the five XML characters", () => {
    expect(escapeXml(`<a href="x">Tom & 'Jerry'</a>`)).toBe(
      "&lt;a href=&quot;x&quot;&gt;Tom &amp; &#39;Jerry&#39;&lt;/a&gt;",
    );
  });
});

describe("releaseHtml", () => {
  test("renders bullets with escaped text, bold and links", () => {
    expect(releaseHtml(BETA)).toBe(
      '<ul><li><strong>Find &amp; replace</strong> works &lt;everywhere&gt;.</li><li>Read <a href="https://tiny.docs.plus/help?a=1&amp;b=2">the &quot;guide&quot;</a>.</li></ul><p>Library format 2 · Document schema 0 · Client schema 3</p>',
    );
  });
});

describe("buildReleasesFeed", () => {
  const xml = buildReleasesFeed([BETA, SECURITY], "https://tiny.docs.plus");

  test("is well-formed Atom with the feed's own links", () => {
    const doc = new DOMParser().parseFromString(xml, "application/xml");
    expect(doc.getElementsByTagName("parsererror")).toHaveLength(0);
    expect(xml).toStartWith('<?xml version="1.0" encoding="utf-8"?>');
    expect(xml).toContain('<feed xmlns="http://www.w3.org/2005/Atom">');
    expect(xml).toContain(
      '<link rel="self" type="application/atom+xml" href="https://tiny.docs.plus/releases/feed.xml"/>',
    );
    expect(xml).toContain("<updated>2026-12-08T00:00:00Z</updated>");
  });

  test("one entry per release, newest first, with anchors and labels", () => {
    const ids = [...xml.matchAll(/<entry>\s*<id>([^<]+)<\/id>/g)].map(
      (match) => match[1],
    );
    expect(ids).toEqual([
      "https://tiny.docs.plus/releases#1-2-0-beta-1",
      "https://tiny.docs.plus/releases#1-1-1",
    ]);
    expect(xml).toContain('<category term="beta" label="Beta"/>');
    expect(xml).toContain('<category term="security" label="Security"/>');
    expect(xml.match(/term="security"/g)).toHaveLength(1);
  });

  test("the entry's HTML is escaped into the XML, never raw", () => {
    expect(xml).not.toContain("<strong>");
    expect(xml).toContain(
      "&lt;strong&gt;Find &amp;amp; replace&lt;/strong&gt; works &amp;lt;everywhere&amp;gt;.",
    );
  });

  test("an empty feed is still valid", () => {
    const empty = buildReleasesFeed([], "https://tiny.docs.plus");
    expect(empty).toContain("<updated>1970-01-01T00:00:00Z</updated>");
    expect(empty).not.toContain("<entry>");
  });
});
