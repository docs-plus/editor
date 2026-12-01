/**
 * What the import worker hands the window's thread is bounded (IM1,
 * review of #359): HTML fragments in all, and the draft's expansion by
 * reference links, each at and over its cap. The crafted file from the
 * review is refused quickly, before anything is rendered. Clock budgets,
 * so this runs serially (`SERIAL_FILES`).
 */
import { expect, test } from "bun:test";

import {
  convertDocument,
  referenceExpansionBound,
} from "@/lib/import/convert-document";
import {
  MAX_DRAFT_HTML_CHARS,
  MAX_DRAFT_JSON_CHARS,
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

test("HTML fragments at and over the cap", () => {
  // A 1 MiB source can pass 2 MiB of HTML only by expansion: reference
  // links inside a paragraph with raw HTML, rendered as one fragment.
  const def = `[r]: https://example.com/${"x".repeat(900)}`;
  const doc = (uses: number) =>
    `# T\n\n${def}\n\n<b>b</b> ${"[a][r] ".repeat(uses)}\n`;
  const perUse = convertDocument("one.md", enc(doc(1)));
  if (!perUse.ok) throw new Error(perUse.failure);
  const each = perUse.draft.html[0].length;
  const fits = Math.floor(MAX_DRAFT_HTML_CHARS / each) - 5;
  const ok = convertDocument("fits.md", enc(doc(fits)));
  expect(ok.ok).toBe(true);
  if (ok.ok)
    expect(ok.draft.html[0].length).toBeLessThanOrEqual(MAX_DRAFT_HTML_CHARS);
  expect(convertDocument("over.md", enc(doc(fits + 200)))).toEqual({
    ok: false,
    failure: "too_large",
  });
});
