/**
 * What the import worker hands the window's thread is bounded (IM1,
 * reviews of #359): HTML fragments in all and each one's parse cost, and
 * the draft's expansion by reference links, each at and over its cap. The crafted file from the
 * review is refused quickly, before anything is rendered. Clock budgets,
 * so this runs serially (`SERIAL_FILES`).
 */
import { describe, expect, test } from "bun:test";

import {
  convertDocument,
  jsonExceeds,
  referenceExpansionBound,
} from "@/lib/import/convert-document";
import { fragmentCost, fragmentTooLarge } from "@/lib/import/html-handoff";
import {
  MAX_DRAFT_HTML_CHARS,
  MAX_DRAFT_JSON_CHARS,
  MAX_HTML_ELEMENT_ATTRIBUTES,
  MAX_HTML_FRAGMENT_CHARS,
  MAX_HTML_FRAGMENT_DEPTH,
  MAX_HTML_FRAGMENT_ITEMS,
} from "@/lib/import/manifest";
import { budget } from "@/tests/helpers/time-budget";

const enc = (text: string) => new TextEncoder().encode(text);

test("the review's file: one long definition used 150,000 times, refused fast", () => {
  const text = `[r]: https://example.com/${"x".repeat(1000)}\n\n<b>bold</b> ${"[a][r]".repeat(150_000)}\n`;
  expect(enc(text).byteLength).toBeLessThanOrEqual(1024 * 1024);
  const start = performance.now();
  expect(convertDocument("evil.md", enc(text))).toEqual({
    ok: false,
    failure: "too_large",
  });
  expect(performance.now() - start).toBeLessThan(budget(500));
});

// The second review's files: 140,000 uses of a 400 KB destination, with
// definitions a line-by-line scan missed. Each is refused as too large
// (not `corrupt` after running out of memory), quickly.
const dest = `https://example.com/${"x".repeat(400_000)}`;
const FORMS: Record<string, [definition: string, use: string]> = {
  "destination on the next line": [`[r]:\n<${dest}>`, "[r]"],
  "definition inside a quote": [`> [r]: ${dest}`, "[r]"],
  "definition inside a list item": [`- [r]: ${dest}`, "[r]"],
  "escaped ] in the label": [`[a\\]b]: ${dest}`, "[a\\]b]"],
  // Titles reach the HTML hand-off (`<a title>`), so they count too.
  "a long title": [
    `[r]: <https://example.com/> "${"t".repeat(200_000)}"`,
    "[r]",
  ],
};
for (const [form, [definition, use]] of Object.entries(FORMS)) {
  test(`reference expansion: ${form}`, () => {
    const uses = Math.floor(
      (1000 * 1024 - definition.length) / (use.length + 1),
    );
    const text = `${definition}\n\n${`${use} `.repeat(Math.min(uses, 140_000))}\n`;
    expect(enc(text).byteLength).toBeLessThanOrEqual(1024 * 1024);
    expect(referenceExpansionBound(text)).toBeGreaterThan(MAX_DRAFT_JSON_CHARS);
    const start = performance.now();
    expect(convertDocument("evil.md", enc(text))).toEqual({
      ok: false,
      failure: "too_large",
    });
    expect(performance.now() - start).toBeLessThan(budget(500));
  });
}

test("the size walk stops early on a shared string", () => {
  const big = "x".repeat(400_000);
  const doc = {
    type: "doc",
    content: Array.from({ length: 140_000 }, () => ({
      type: "text",
      text: "a",
      marks: [{ type: "hyperlink", attrs: { href: big } }],
    })),
  };
  const start = performance.now();
  expect(jsonExceeds(doc, MAX_DRAFT_JSON_CHARS)).toBe(true);
  expect(performance.now() - start).toBeLessThan(budget(100));
  const small = { type: "doc", content: [{ type: "text", text: "hello" }] };
  expect(jsonExceeds(small, JSON.stringify(small).length)).toBe(false);
  expect(jsonExceeds(small, 10)).toBe(true);
});

test("reference expansion at and over the cap", () => {
  const def = `[r]: https://example.com/${"x".repeat(3000)}`;
  const uses = (n: number) => `${def}\n\n${"[a][r] ".repeat(n)}\n`;
  // Each use has two `]`, so the bound counts it twice.
  const under = Math.floor(MAX_DRAFT_JSON_CHARS / (2 * 3030)) - 10;
  expect(referenceExpansionBound(uses(under))).toBeLessThan(
    MAX_DRAFT_JSON_CHARS,
  );
  expect(convertDocument("ok.md", enc(uses(1000))).ok).toBe(true);
  expect(convertDocument("over.md", enc(uses(under + 200)))).toEqual({
    ok: false,
    failure: "too_large",
  });
});

test("HTML fragments at and over the total cap", () => {
  // A 1 MiB source can pass 2 MiB of HTML only by expansion: reference
  // links inside paragraphs with raw HTML, each paragraph one fragment
  // under the one-fragment cap.
  const def = `[r]: https://example.com/${"x".repeat(900)}`;
  const para = `<b>b</b> ${"[a][r] ".repeat(100)}`;
  const doc = (paras: number) =>
    `# T\n\n${def}\n\n${Array(paras).fill(para).join("\n\n")}\n`;
  const one = convertDocument("one.md", enc(doc(1)));
  if (!one.ok) throw new Error(one.failure);
  const each = one.draft.html[0].length;
  expect(each).toBeLessThan(MAX_HTML_FRAGMENT_CHARS);
  const fits = Math.floor(MAX_DRAFT_HTML_CHARS / each);
  const ok = convertDocument("fits.md", enc(doc(fits)));
  if (!ok.ok) throw new Error(ok.failure);
  expect(ok.draft.html).toHaveLength(fits);
  expect(convertDocument("over.md", enc(doc(fits + 1)))).toEqual({
    ok: false,
    failure: "too_large",
  });
});

describe("one fragment at and over its caps", () => {
  // Each is one HTML block (one line), so one fragment.
  const block = (html: string) => enc(`# T\n\n${html}\n`);
  const cases: Record<string, (n: number) => string> = {
    characters: (n) => `<div>${"x".repeat(n - 11)}</div>`, // the element alone,
    "tags and attributes": (n) => `<div>${"<b>x</b>".repeat(n - 1)}</div>`,
    "attributes on one element": (n) =>
      `<div ${Array.from({ length: n }, (_, i) => `a${i}=1`).join(" ")}>x</div>`,
    depth: (n) => `${"<div>".repeat(n)}x${"</div>".repeat(n)}`,
  };
  const caps: Record<string, number> = {
    characters: MAX_HTML_FRAGMENT_CHARS,
    "tags and attributes": MAX_HTML_FRAGMENT_ITEMS,
    "attributes on one element": MAX_HTML_ELEMENT_ATTRIBUTES,
    depth: MAX_HTML_FRAGMENT_DEPTH,
  };
  for (const [name, make] of Object.entries(cases)) {
    test(name, () => {
      const at = convertDocument("at.md", block(make(caps[name])));
      if (!at.ok) throw new Error(at.failure);
      expect(at.draft.html).toHaveLength(1);
      expect(fragmentTooLarge(at.draft.html[0].trim())).toBe(false);
      expect(convertDocument("over.md", block(make(caps[name] + 1)))).toEqual({
        ok: false,
        failure: "too_large",
      });
    });
  }
});

test("a block past the caps is split between its top-level elements, in order", () => {
  // One HTML block (one line) of paragraphs: more tags than one fragment
  // takes, but no single element past the caps.
  const paragraphs = MAX_HTML_FRAGMENT_ITEMS * 2;
  const html = Array.from(
    { length: paragraphs },
    (_, i) => `<p>p${i}</p>`,
  ).join("");
  const result = convertDocument(
    "split.md",
    enc(`# T\n\n<div></div>${html}\n`),
  );
  if (!result.ok) throw new Error(result.failure);
  const { html: fragments } = result.draft;
  expect(fragments.length).toBeGreaterThan(1);
  for (const fragment of fragments)
    expect(fragmentTooLarge(fragment)).toBe(false);
  const joined = fragments.join("");
  expect(joined.match(/<p>p\d+<\/p>/g)).toHaveLength(paragraphs);
  expect(joined.indexOf("<p>p0</p>")).toBeLessThan(
    joined.indexOf(`<p>p${paragraphs - 1}</p>`),
  );
});

test("the fragment cost is one linear pass on hostile tags", () => {
  // Unclosed tags, unterminated quotes and a `<` per character.
  const inputs = [
    `<p ${"a ".repeat(500_000)}`,
    `<p a="${"<b>".repeat(300_000)}`,
    "<".repeat(1_000_000),
    "<a".repeat(500_000),
    "</a".repeat(300_000),
  ];
  for (const html of inputs) {
    const start = performance.now();
    fragmentCost(html);
    expect(performance.now() - start).toBeLessThan(budget(100));
  }
});
