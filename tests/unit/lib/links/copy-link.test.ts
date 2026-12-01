import { describe, expect, it } from "bun:test";

import { hereLinksOut, linkHtml } from "@/lib/links/copy-link";

/** Copy Link to Document and `here#` links copied out (LK2). */
const KEY = "0123456789abcdef0123456789abcdef";
const TOC = "00000000-0000-4000-8000-000000000002";

describe("linkHtml", () => {
  it("escapes the href and the text", () => {
    expect(linkHtml(`tinydocy:doc/${KEY}`, `<b>"Q4" & co</b>`)).toBe(
      `<a href="tinydocy:doc/${KEY}">&lt;b&gt;&quot;Q4&quot; &amp; co&lt;/b&gt;</a>`,
    );
  });
});

describe("hereLinksOut", () => {
  it("points here# links at the document's key", () => {
    const html = `<p>See <a href="tinydocy:here#${TOC}">Risks</a> and <a href='tinydocy:here#${TOC}'>again</a></p>`;
    expect(hereLinksOut(html, KEY)).toBe(
      `<p>See <a href="tinydocy:doc/${KEY}#${TOC}">Risks</a> and <a href='tinydocy:doc/${KEY}#${TOC}'>again</a></p>`,
    );
  });

  it("leaves other links, malformed here links and text alone", () => {
    const html = `<a href="https://example.com">x</a> tinydocy:here#${TOC} <a href="tinydocy:here#nope">y</a> <a href="tinydocy:doc/${KEY}">z</a>`;
    expect(hereLinksOut(html, KEY)).toBe(html);
  });
});
