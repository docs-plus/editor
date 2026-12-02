/**
 * Tables too large for one task are sliced by rows (IM3; onboarding
 * §4.4, "One task per HTML fragment"): a Word table of 700 or 5,000
 * two-column rows imports as consecutive tables that each fit the
 * `MAX_HTML_FRAGMENT_*` caps, its header row repeated in each, in time
 * linear in the rows. Clock budgets, so this runs serially
 * (`SERIAL_FILES`).
 */
import { describe, expect, test } from "bun:test";

import { docxDraft } from "@/lib/import/docx";
import {
  fragmentCost,
  fragmentTooLarge,
  packFragments,
  sliceTable,
} from "@/lib/import/html-handoff";
import {
  MAX_HTML_FRAGMENT_CHARS,
  MAX_HTML_FRAGMENT_ITEMS,
} from "@/lib/import/manifest";
import { budget, fastestOf } from "@/tests/helpers/time-budget";

import { docxFixture } from "../../../helpers/docx-fixture";

const HEAD =
  "<thead><tr><th><p>Name</p></th><th><p>Value</p></th></tr></thead>";
const row = (i: number) =>
  `<tr><td><p>a${i}</p></td><td><p>b${i}</p></td></tr>`;
const rows = (n: number, from = 0) =>
  Array.from({ length: n }, (_, i) => row(from + i)).join("");
/** mammoth's shape for a Word table whose first row is a header row. */
const table = (n: number, head = HEAD) =>
  `<table>${head}<tbody>${rows(n)}</tbody></table>`;

/** Every slice within the caps, starting with `head`, rows in order. */
function expectSlices(parts: string[], n: number, head = HEAD) {
  for (const part of parts) {
    expect(fragmentTooLarge(part)).toBe(false);
    expect(part.length).toBeLessThanOrEqual(MAX_HTML_FRAGMENT_CHARS);
    expect(fragmentCost(part).items).toBeLessThanOrEqual(
      MAX_HTML_FRAGMENT_ITEMS,
    );
    expect(part).toStartWith(`<table>${head}<tbody>`);
    expect(part).toEndWith("</tbody></table>");
  }
  const found: string[] = [...(parts.join("").match(/<p>a\d+<\/p>/g) ?? [])];
  expect(found).toEqual(Array.from({ length: n }, (_, i) => `<p>a${i}</p>`));
}

describe("sliceTable", () => {
  test("a 700-row table: past the caps whole, sliced into tables within them", () => {
    const html = table(700);
    expect(fragmentTooLarge(html)).toBe(true);
    const parts = sliceTable(html);
    if (!parts) throw new Error("not sliced");
    expect(parts.length).toBe(2);
    expectSlices(parts, 700);
  });

  test("a 5,000-row table, in time linear in its rows", () => {
    const small = table(500);
    const html = table(5000);
    const parts = sliceTable(html);
    if (!parts) throw new Error("not sliced");
    // 5 tags a row, about 3,480 a slice after the header and shell.
    expect(parts.length).toBe(Math.ceil(5000 / 695));
    expectSlices(parts, 5000);
    const time = (input: string) => () => {
      const start = performance.now();
      sliceTable(input);
      return performance.now() - start;
    };
    // Ten times the rows takes about ten times as long, never a hundred.
    const one = fastestOf(time(small), 0);
    const ten = fastestOf(time(html), budget(50));
    expect(ten).toBeLessThan(budget(50));
    expect(ten).toBeLessThan(Math.max(30 * one, 5));
  });

  test("without a thead, a first row of th cells is the header", () => {
    const head = "<tr><th>Name</th><th>Value</th></tr>";
    const html = `<table>${head}${rows(900)}</table>`;
    const parts = sliceTable(html);
    if (!parts) throw new Error("not sliced");
    expectSlices(parts, 900, `<thead>${head}</thead>`);
  });

  test("without a header, nothing is repeated", () => {
    const parts = sliceTable(`<table><tbody>${rows(900)}</tbody></table>`);
    if (!parts) throw new Error("not sliced");
    expectSlices(parts, 900, "");
  });

  test("rows a rowspan joins stay in one table", () => {
    // Groups of three rows: the first row's cell spans all three.
    const group = (g: number) =>
      `<tr><td rowspan="3"><p>a${3 * g}</p></td><td><p>x</p></td></tr>` +
      `<tr><td><p>a${3 * g + 1}</p></td></tr><tr><td><p>a${3 * g + 2}</p></td></tr>`;
    const body = Array.from({ length: 400 }, (_, g) => group(g)).join("");
    const parts = sliceTable(`<table><tbody>${body}</tbody></table>`);
    if (!parts) throw new Error("not sliced");
    expect(parts.length).toBeGreaterThan(1);
    expectSlices(parts, 1200, "");
    // Each table starts at a group's first row.
    for (const part of parts)
      expect(part).toStartWith('<table><tbody><tr><td rowspan="3">');
  });

  test("one row, or one rowspan group, past the caps alone: too large", () => {
    const wide = `<tr>${"<td><p>x</p></td>".repeat(1800)}</tr>`;
    expect(sliceTable(`<table><tbody>${wide}${rows(10)}</tbody></table>`)).toBe(
      null,
    );
    const spanned = `<tr><td rowspan="2000"><p>a</p></td></tr>${rows(1999)}`;
    expect(sliceTable(`<table><tbody>${spanned}</tbody></table>`)).toBe(null);
  });

  test("a slice too deep for one task is never handed over", () => {
    // Each row is shallow by tags but nests 70 levels inside its cell.
    const deep = `<tr><td>${"<div>".repeat(70)}x${"</div>".repeat(70)}</td></tr>`;
    expect(sliceTable(`<table>${deep.repeat(40)}</table>`)).toBe(null);
  });

  test("anything but a table is not sliced", () => {
    expect(sliceTable(`<ul>${"<li>x</li>".repeat(4000)}</ul>`)).toBe(null);
    expect(sliceTable(`${table(10)}<p>after</p>`)).toBe(null);
  });
});

describe("packFragments", () => {
  test("a long table between paragraphs: its slices in place, neighbours packed", () => {
    const html = `<p>before</p>${table(1500)}<p>after</p>`;
    const packed = packFragments(html);
    if (!packed) throw new Error("too large");
    expect(packed.splitTables).toBe(1);
    for (const fragment of packed.fragments)
      expect(fragmentTooLarge(fragment)).toBe(false);
    const joined = packed.fragments.join("");
    expect(joined).toStartWith("<p>before</p><table>");
    expect(joined).toEndWith("</table><p>after</p>");
    expect(joined.match(/<p>a\d+<\/p>/g)).toHaveLength(1500);
  });

  test("another element past the caps is still too large", () => {
    expect(packFragments(`<ul>${"<li>x</li>".repeat(4000)}</ul>`)).toBe(null);
  });
});

const cell = (text: string) =>
  `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
/** A Word table whose first row repeats as a header row (`w:tblHeader`). */
const wordTable = (n: number) =>
  `<w:tbl><w:tr><w:trPr><w:tblHeader/></w:trPr>${cell("Name")}${cell("Value")}</w:tr>${Array.from({ length: n }, (_, i) => `<w:tr>${cell(`a${i}`)}${cell(`b${i}`)}</w:tr>`).join("")}</w:tbl>`;

describe("docxDraft: a Word table of thousands of rows", () => {
  for (const n of [700, 5000]) {
    test(`${n.toLocaleString("en-US")} two-column rows import as tables within the caps, the header in each`, async () => {
      const bytes = docxFixture({ body: wordTable(n) });
      const start = performance.now();
      const result = await docxDraft("Rows.docx", bytes);
      const took = performance.now() - start;
      if (!result.ok) throw new Error(result.failure);
      const { draft } = result;
      // The fixture's own small table is a second, unsliced one.
      expect(draft.notes.splitTables).toBe(1);
      const sliced = draft.html
        .join("")
        .split("<table>")
        .filter((t) => t.includes("<p>a0</p>") || /<p>a\d+<\/p>/.test(t));
      expect(sliced.length).toBeGreaterThan(1);
      for (const t of sliced)
        expect(t).toStartWith(
          "<thead><tr><th><p>Name</p></th><th><p>Value</p></th></tr></thead><tbody>",
        );
      for (const fragment of draft.html)
        expect(fragmentTooLarge(fragment)).toBe(false);
      expect(draft.html.join("").match(/<p>a\d+<\/p>/g)).toHaveLength(n);
      // mammoth's conversion is most of it; far inside the worker's 20 s.
      expect(took).toBeLessThan(budget(n === 700 ? 1500 : 5000));
    });
  }
});
