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
  DraftTooLargeError,
  fragmentCost,
  fragmentTooLarge,
  handOffHtml,
  MAX_HTML_FRAGMENTS,
  packFragments,
  sliceTable,
} from "@/lib/import/html-handoff";
import {
  MAX_DRAFT_HTML_CHARS,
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

/**
 * Every slice within the caps, starting with `head` (or `start`), rows in
 * order.
 */
function expectSlices(
  parts: string[],
  n: number,
  head = HEAD,
  [start, end] = [`<table>${head}<tbody>`, "</tbody></table>"],
) {
  for (const part of parts) {
    expect(fragmentTooLarge(part)).toBe(false);
    expect(part.length).toBeLessThanOrEqual(MAX_HTML_FRAGMENT_CHARS);
    expect(fragmentCost(part).items).toBeLessThanOrEqual(
      MAX_HTML_FRAGMENT_ITEMS,
    );
    expect(part).toStartWith(start);
    expect(part).toEndWith(end);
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

describe("sliceTable: rowspan, row groups and stray content", () => {
  /** Tables whose rows come in groups of `size`, the first row's cell spanning them. */
  const spanned = (attr: string, size: number, groups: number) =>
    Array.from(
      { length: groups },
      (_, g) =>
        `<tr><td ${attr}><p>a${size * g}</p></td><td><p>x</p></td></tr>${Array.from(
          { length: size - 1 },
          (_, k) => `<tr><td><p>a${size * g + k + 1}</p></td></tr>`,
        ).join("")}`,
    ).join("");

  for (const attr of [
    'rowspan=" 3"',
    'rowspan="+3"',
    "rowspan=3",
    'ROWSPAN="3 rows"',
    'rowspan="&#51;"',
  ])
    test(`${attr} is read as the HTML table model reads it`, () => {
      const parts = sliceTable(
        `<table><tbody>${spanned(attr, 3, 400)}</tbody></table>`,
      );
      if (!parts) throw new Error("not sliced");
      expect(parts.length).toBeGreaterThan(1);
      expectSlices(parts, 1200, "");
      for (const part of parts)
        expect(part).toStartWith(`<table><tbody><tr><td ${attr}>`);
    });

  test("rowspan inside another attribute's value is not a rowspan", () => {
    const row = (i: number) =>
      `<tr><td title="a rowspan=5000"><p>a${i}</p></td></tr>`;
    const body = Array.from({ length: 1500 }, (_, i) => row(i)).join("");
    const parts = sliceTable(`<table><tbody>${body}</tbody></table>`);
    if (!parts) throw new Error("not sliced");
    expectSlices(parts, 1500, "");
  });

  test('rowspan="0" joins the rest of its row group, never the next one', () => {
    // The first tbody's first cell spans all 10 of its rows; the second
    // tbody's rows are free to slice.
    const first = `<tr><td rowspan="0"><p>a0</p></td></tr>${rows(9, 1)}`;
    const html = `<table><tbody>${first}</tbody><tbody class="b">${rows(1500, 10)}</tbody></table>`;
    const parts = sliceTable(html);
    if (!parts) throw new Error("not sliced");
    expectSlices(parts, 1510, "", ["<table><tbody", "</tbody></table>"]);
    expect(parts[0]).toContain(`${rows(9, 1)}</tbody><tbody class="b">`);
    // One rowspan="0" over a whole long group can't be sliced.
    expect(
      sliceTable(
        `<table><tbody><tr><td rowspan="0">x</td></tr>${rows(1500)}</tbody></table>`,
      ),
    ).toBe(null);
  });

  test("a rowspan stops at the end of its own tbody; each group keeps its tag", () => {
    // The last row of the first tbody claims 50 rows: past its group, so
    // the second group still slices from its first row.
    const html = `<table><tbody>${rows(699)}<tr><td rowspan="50"><p>a699</p></td></tr></tbody><tbody class="b">${rows(800, 700)}</tbody><tfoot>${rows(5, 1500)}</tfoot></table>`;
    const parts = sliceTable(html);
    if (!parts) throw new Error("not sliced");
    expectSlices(parts, 1505, "", ["<table><tbody", "</table>"]);
    const joined = parts.join("");
    expect(joined).toContain(
      '<tr><td rowspan="50"><p>a699</p></td></tr></tbody>',
    );
    expect(joined.split('<tbody class="b">').length - 1).toBeGreaterThan(1);
    expect(joined).toEndWith(`${rows(5, 1500)}</tfoot></table>`);
    // Every row-group tag a slice opens, it closes.
    for (const part of parts)
      expect(part.split("<tbody").length).toBe(part.split("</tbody>").length);
  });

  test("text, elements and loose cells the parser moves are kept, never dropped", () => {
    const html = `<table>stray text<tbody><p>loose paragraph</p>${rows(800)}<td><p>loose</p></td><td><p>cells</p></td></tbody>${rows(800, 800)}<div>after</div> tail <tfoot>${rows(1, 1600)}</tfoot> end</table>`;
    const parts = sliceTable(html);
    if (!parts) throw new Error("not sliced");
    // What the parser fosters out of the table comes first, on its own.
    expect(parts[0]).toBe(
      "stray text<p>loose paragraph</p><div>after</div> tail  end",
    );
    const tables = parts.slice(1);
    expectSlices(tables, 1601, "", ["<table><tbody>", "</table>"]);
    const joined = tables.join("");
    // Loose cells become one row, as the parser wraps them.
    expect(joined).toContain(
      "<tr><td><p>loose</p></td><td><p>cells</p></td></tr>",
    );
  });

  test("text between loose cells is fostered once, never also kept in their row", () => {
    const html = `<table><tbody><td>A</td> JUNK <td>B</td>${rows(9000)}</tbody></table>`;
    const parts = sliceTable(html);
    if (!parts) throw new Error("not sliced");
    expect(parts[0]).toBe(" JUNK ");
    expect(parts.join("").split("JUNK").length - 1).toBe(1);
    expect(parts[1]).toStartWith("<table><tbody><tr><td>A</td><td>B</td></tr>");
    expectSlices(parts.slice(1), 9000, "", [
      "<table><tbody>",
      "</tbody></table>",
    ]);
  });

  test("fostered content past the caps makes the table too large", () => {
    const stray = `<p>${"s".repeat(MAX_HTML_FRAGMENT_CHARS)}</p>`;
    expect(
      sliceTable(`<table><tbody>${stray}${rows(900)}</tbody></table>`),
    ).toBe(null);
    expect(packFragments(`<table>${stray}${rows(900)}</table>`)).toEqual({
      ok: false,
      reason: "too_large",
    });
  });

  test("<td/> opens a cell, as HTML reads it: its text stays in the cell, once", () => {
    const html = `<table><tbody><td/>X1<td>B</td>${rows(9000)}</tbody></table>`;
    const parts = sliceTable(html);
    if (!parts) throw new Error("not sliced");
    expect(parts.join("").split("X1").length - 1).toBe(1);
    // Nothing fostered: the first slice is a table whose first row holds both cells.
    expect(parts[0]).toStartWith("<table><tbody><tr><td/>X1<td>B</td></tr>");
    expectSlices(parts, 9000, "", ["<table><tbody>", "</tbody></table>"]);
  });

  test("cells, rows and row groups without end tags end where the parser ends them", () => {
    // Rows with no end tags and a self-closed SVG path in each, then a
    // first tbody the second one closes. (`fragmentCost`'s depth counts
    // each unclosed element and each `<path/>`, so a long table of them
    // is refused before this.)
    const svg = '<svg><path d="M0 0"/></svg>';
    const bare = (i: number) => `<tr><td><p>a${i}</p><td>${svg}`;
    const closed = (i: number) => `<tr><td><p>a${i}</p></td><td>x</td></tr>`;
    const range = (from: number, to: number, row: (i: number) => string) =>
      Array.from({ length: to - from }, (_, i) => row(from + i)).join("");
    const html = `<table><tbody>${range(0, 5, bare)}${range(5, 900, closed)}<tbody class="b">${range(900, 1800, closed)}</tbody></table>`;
    const parts = sliceTable(html);
    if (!parts) throw new Error("not sliced");
    expectSlices(parts, 1800, "", ["<table><tbody", "</tbody></table>"]);
    const joined = parts.join("");
    expect(joined).toStartWith(`<table><tbody>${bare(0)}</tr>${bare(1)}</tr>`);
    expect(joined).toContain(`${bare(4)}</tr>${closed(5)}`);
    expect(joined).toContain(`${closed(899)}</tbody><tbody class="b">`);
    expect(joined.split(svg).length - 1).toBe(5);
  });

  test("slices after the first are filled against their own size, not the first's", () => {
    // A 60 KB caption stays with the first table only.
    const caption = `<caption>${"c".repeat(60_000)}</caption>`;
    const long = (i: number) =>
      `<tr><td><p>a${i}</p>${"x".repeat(1000)}</td></tr>`;
    const body = Array.from({ length: 600 }, (_, i) => long(i)).join("");
    const parts = sliceTable(`<table>${caption}<tbody>${body}</tbody></table>`);
    if (!parts) throw new Error("not sliced");
    expect(parts[0]).toContain(caption);
    for (const part of parts.slice(1, -1)) {
      expect(part).not.toContain("<caption>");
      expect(part.length).toBeGreaterThan(MAX_HTML_FRAGMENT_CHARS - 1100);
    }
  });
});

describe("sliceTable and packFragments: a repeated header never multiplies the HTML", () => {
  /** A header row of `chars` characters of text. */
  const bigHead = (chars: number) =>
    `<thead><tr><th><p>${"h".repeat(chars)}</p></th></tr></thead>`;
  const tiny = (n: number) => "<tr><td>x</td></tr>".repeat(n);
  const total = (parts: string[]) =>
    parts.reduce((sum, part) => sum + part.length, 0);

  test("a 130 KB header over 100,000 tiny rows: sliced without it, within the 2 MiB cap", () => {
    const head = bigHead(130_900);
    const html = `<table>${head}<tbody>${tiny(100_000)}</tbody></table>`;
    expect(html.length).toBeLessThan(MAX_DRAFT_HTML_CHARS);
    const start = performance.now();
    const packed = packFragments(html);
    const took = performance.now() - start;
    if (!packed.ok) throw new Error(packed.reason);
    // Once, in the first table: repeating it would be 59 × 130 KB.
    expect(packed.fragments.join("").split(head).length - 1).toBe(1);
    expect(total(packed.fragments)).toBeLessThanOrEqual(MAX_DRAFT_HTML_CHARS);
    expect(total(packed.fragments)).toBeLessThan(html.length * 1.01);
    for (const fragment of packed.fragments)
      expect(fragmentTooLarge(fragment)).toBe(false);
    expect(packed.fragments.join("").match(/<td>x<\/td>/g)).toHaveLength(
      100_000,
    );
    expect(took).toBeLessThan(budget(1000));
  });

  test("a header of a quarter of the caps is repeated while the slices stay within the budget, else dropped", () => {
    const head = bigHead(30_000);
    expect(head.length).toBeLessThanOrEqual(MAX_HTML_FRAGMENT_CHARS / 4);
    const small = `<table>${head}<tbody>${tiny(10_000)}</tbody></table>`;
    const repeated = sliceTable(small);
    if (!repeated) throw new Error("not sliced");
    for (const part of repeated) expect(part).toStartWith(`<table>${head}`);
    // 1.9 MB of rows: the header in every slice would pass 2 MiB.
    const large = `<table>${head}<tbody>${tiny(100_000)}</tbody></table>`;
    const once = sliceTable(large);
    if (!once) throw new Error("not sliced");
    expect(once.join("").split(head).length - 1).toBe(1);
    expect(total(once)).toBeLessThanOrEqual(MAX_DRAFT_HTML_CHARS);
  });

  test("slicing stops as soon as the slices pass the budget", () => {
    const html = table(5000);
    const times = (budgetChars: number) => () => {
      const start = performance.now();
      expect(sliceTable(html, budgetChars)).toBe(null);
      return performance.now() - start;
    };
    expect(sliceTable(html, html.length * 2)).not.toBe(null);
    // A budget of one slice refuses after building one, not seven.
    expect(fastestOf(times(MAX_HTML_FRAGMENT_CHARS), 0)).toBeLessThan(
      budget(50),
    );
  });

  test("handOffHtml: the same table as raw HTML in Markdown is handed over within the 2 MiB cap", () => {
    const head = bigHead(130_900);
    const markdown = `Intro\n\n<table>${head}<tbody>${tiny(90_000)}</tbody></table>\n\nAfter\n`;
    const start = performance.now();
    const handed = handOffHtml(markdown);
    const took = performance.now() - start;
    expect(handed.splitTables).toBe(1);
    expect(handed.html.join("").split(head).length - 1).toBe(1);
    expect(total(handed.html)).toBeLessThanOrEqual(MAX_DRAFT_HTML_CHARS);
    expect(handed.html.length).toBeLessThanOrEqual(MAX_HTML_FRAGMENTS);
    expect(took).toBeLessThan(budget(1500));
    // With 400 KB of HTML before it, repeating a 30 KB header would pass
    // what is left of the cap: it is sliced again without it.
    const repeated = bigHead(30_000);
    const near = `${"<p>pad</p>".repeat(40_000)}\n\n<table>${repeated}<tbody>${"<tr><td>xxxxxxxxxx</td></tr>".repeat(55_000)}</tbody></table>\n`;
    const once = handOffHtml(near);
    expect(once.html.join("").split(repeated).length - 1).toBe(1);
    expect(total(once.html)).toBeLessThanOrEqual(MAX_DRAFT_HTML_CHARS);
    // Past the cap in all: refused.
    expect(() =>
      handOffHtml(`${"<p>pad</p>".repeat(50_000)}\n\n${near}`),
    ).toThrow(DraftTooLargeError);
  });

  test("packFragments refuses past its character or fragment limit", () => {
    const html = `<p>before</p>${table(5000)}`;
    expect(packFragments(html, { chars: 100_000, fragments: 100 })).toEqual({
      ok: false,
      reason: "too_large",
    });
    expect(
      packFragments(html, { chars: html.length * 2, fragments: 2 }),
    ).toEqual({ ok: false, reason: "too_many" });
    expect(
      packFragments(html, { chars: html.length * 2, fragments: 100 }).ok,
    ).toBe(true);
  });
});

describe("comments: each costs only its own length", () => {
  test("a comment ends where the HTML tokenizer ends it", () => {
    // Each `<p>` after the comment's end is counted; one inside it isn't.
    expect(fragmentCost("<!--><p>").items).toBe(1);
    expect(fragmentCost("<!---><p>").items).toBe(1);
    expect(fragmentCost("<!----><p>").items).toBe(1);
    expect(fragmentCost("<!-- x ---><p>").items).toBe(1);
    expect(fragmentCost("<!-- x --!><p>").items).toBe(1);
    expect(fragmentCost("<!-- x --!-><b> --><p>").items).toBe(1);
    expect(fragmentCost("<!-- x -- ><b> -!><b> --><p>").items).toBe(1);
    expect(fragmentCost("<!-- <b> never ends").items).toBe(0);
  });

  test("100,000 comments: fragmentCost, sliceTable and packFragments stay linear", () => {
    const comments = "<!---->".repeat(100_000);
    const between = `<table><tbody>${"<tr><td>x</td></tr><!-- c -->".repeat(60_000)}</tbody></table>`;
    const after = `<table><tbody>${rows(1500)}${comments}</tbody></table>`;
    // Before: 7.7 s, 6.9 s and 31.7 s (each comment scanned to the end).
    const time = (run: () => unknown) => () => {
      const start = performance.now();
      run();
      return performance.now() - start;
    };
    expect(
      fastestOf(
        time(() => fragmentCost(comments)),
        budget(100),
      ),
    ).toBeLessThan(budget(100));
    const sliced = sliceTable(between);
    if (!sliced) throw new Error("not sliced");
    expect(sliced.join("").match(/<td>x<\/td>/g)).toHaveLength(60_000);
    expect(
      fastestOf(
        time(() => sliceTable(between)),
        budget(500),
      ),
    ).toBeLessThan(budget(500));
    expect(packFragments(after).ok).toBe(true);
    expect(
      fastestOf(
        time(() => packFragments(after)),
        budget(200),
      ),
    ).toBeLessThan(budget(200));
  });
});

describe("packFragments: header repeats are dropped for the whole pack, once", () => {
  test("eight tables with 30 KB headers that fit only without repeats import", () => {
    const head = `<thead><tr><th><p>${"h".repeat(30_000)}</p></th></tr></thead>`;
    const one = `<table>${head}<tbody>${"<tr><td>xxxxxxxxxxxxxxxxxx</td></tr>".repeat(5200)}</tbody></table>`;
    const html = one.repeat(8);
    expect(html.length).toBeLessThan(MAX_DRAFT_HTML_CHARS);
    const packed = packFragments(html);
    if (!packed.ok) throw new Error(packed.reason);
    expect(packed.splitTables).toBe(8);
    const joined = packed.fragments.join("");
    // Each header once, in its own table's first slice.
    expect(joined.split(head).length - 1).toBe(8);
    expect(joined.length).toBeLessThanOrEqual(MAX_DRAFT_HTML_CHARS);
    for (const fragment of packed.fragments)
      expect(fragmentTooLarge(fragment)).toBe(false);
    // One such table alone keeps its header in every slice.
    const alone = packFragments(one);
    if (!alone.ok) throw new Error(alone.reason);
    expect(alone.fragments.join("").split(head).length - 1).toBeGreaterThan(1);
  });

  test("a 30 KiB header and a 110 KiB rowspan group: sliced once more without repeats (#405)", () => {
    const head = `<thead><tr><th><p>${"h".repeat(30 * 1024)}</p></th></tr></thead>`;
    expect(head.length).toBeLessThanOrEqual(MAX_HTML_FRAGMENT_CHARS / 4);
    const half = 55 * 1024;
    const group = `<tr><td rowspan="2"><p>${"x".repeat(half)}</p></td><td>a</td></tr><tr><td><p>${"y".repeat(half)}</p></td></tr>`;
    // Fits a slice alone, not with the header repeated above it.
    expect(group.length).toBeLessThan(MAX_HTML_FRAGMENT_CHARS - 100);
    expect(head.length + group.length).toBeGreaterThan(MAX_HTML_FRAGMENT_CHARS);
    const html = `<table>${head}<tbody>${rows(3)}${group}${rows(3, 3)}</tbody></table>`;

    const check = (parts: string[]) => {
      const joined = parts.join("");
      expect(joined.split(head).length - 1).toBe(1);
      expect(joined.split(group).length - 1).toBe(1);
      expect([...(joined.match(/<p>a\d+<\/p>/g) ?? [])]).toEqual(
        Array.from({ length: 6 }, (_, i) => `<p>a${i}</p>`),
      );
      for (const part of parts) expect(fragmentTooLarge(part)).toBe(false);
    };
    const packed = packFragments(html);
    if (!packed.ok) throw new Error(packed.reason);
    expect(packed.splitTables).toBe(1);
    check(packed.fragments);
    const sliced = sliceTable(html);
    if (!sliced) throw new Error("not sliced");
    check(sliced);

    // The header always heads the first table: there it can't make room.
    const firstTable = `<table>${head}<tbody>${group}${rows(3)}</tbody></table>`;
    expect(sliceTable(firstTable)).toBe(null);
    expect(packFragments(firstTable)).toEqual({
      ok: false,
      reason: "too_large",
    });
  });

  test("a pack past its fragment limit with repeats is tried again without them", () => {
    const head = `<thead><tr><th><p>${"h".repeat(30_000)}</p></th></tr></thead>`;
    // Long rows, so slices are bound by characters, not tags.
    const row = `<tr><td>${"x".repeat(200)}</td></tr>`;
    const html = `<table>${head}<tbody>${row.repeat(3000)}</tbody></table>`;
    const chars = MAX_DRAFT_HTML_CHARS;
    const repeated = packFragments(html, { chars, fragments: 100 });
    if (!repeated.ok) throw new Error(repeated.reason);
    expect(repeated.fragments.join("").split(head).length - 1).toBeGreaterThan(
      1,
    );
    // One fragment fewer than that: it fits only with the header once.
    const fewer = packFragments(html, {
      chars,
      fragments: repeated.fragments.length - 1,
    });
    if (!fewer.ok) throw new Error(fewer.reason);
    expect(fewer.fragments.join("").split(head).length - 1).toBe(1);
    expect(fewer.fragments.join("").split(row).length - 1).toBe(3000);
  });
});

describe("handOffHtml: markup that never ends inside a long table refuses, never drops rows", () => {
  const mdRows = (n: number, from = 0) =>
    Array.from(
      { length: n },
      (_, i) => `<tr><td>a${from + i}</td><td>b${from + i}</td></tr>`,
    ).join("\n");
  /** The `a<n>` cells each fragment parses into, in order. */
  const parsedRows = (html: string[]) =>
    html.flatMap((fragment) =>
      [
        ...new DOMParser()
          .parseFromString(fragment, "text/html")
          .querySelectorAll("td"),
      ]
        .map((td) => td.textContent ?? "")
        .filter((text) => /^a\d+$/.test(text)),
    );
  const all = Array.from({ length: 3000 }, (_, i) => `a${i}`);
  /** A clean refusal, or every row parsed: never a silent loss. */
  const expectRefusedOrWhole = (markdown: string) => {
    let handed: ReturnType<typeof handOffHtml>;
    try {
      handed = handOffHtml(markdown);
    } catch (error) {
      expect(error).toBeInstanceOf(DraftTooLargeError);
      return "refused";
    }
    expect(handed.splitTables).toBe(1);
    expect(parsedRows(handed.html)).toEqual(all);
    return "whole";
  };

  // Each opens after the last row and runs past `</table>`: the parser
  // would read every later slice into it. The review's file kept 1,834
  // of 3,000 rows.
  for (const [name, open] of [
    ["an unclosed comment", "<!-- todo"],
    ["an unclosed <textarea>", "<textarea>"],
    ["a <plaintext>", "<plaintext>"],
    ["a <style> left open", "<style>"],
    ["an unclosed quoted attribute", '<tr><td title="x>'],
  ])
    test(`${name} after 3,000 rows: refused`, () => {
      expect(
        expectRefusedOrWhole(`<table>\n${mdRows(3000)}\n${open}\n</table>\n`),
      ).toBe("refused");
    });

  test("an unclosed CDATA section in an SVG cell: refused", () => {
    const svg = "<tr><td><svg><![CDATA[ x > </svg></td></tr>";
    expect(
      expectRefusedOrWhole(`<table>\n${mdRows(3000)}\n${svg}\n</table>\n`),
    ).toBe("refused");
  });

  test('a stray </tr x=">"> between rows: every row kept', () => {
    // The `>` in its quoted value doesn't end it, and with no row open it
    // closes nothing (it used to end the table, and split it at the `>`).
    const markdown = `<table>\n${mdRows(1500)}\n</tr x=">">\n${mdRows(1500, 1500)}\n</table>\n`;
    expect(expectRefusedOrWhole(markdown)).toBe("whole");
  });

  test("a comment that ends, between rows: every row kept", () => {
    const markdown = `<table>\n${mdRows(1500)}\n<!-- a <tr> note -->\n${mdRows(1500, 1500)}\n</table>\n`;
    expect(expectRefusedOrWhole(markdown)).toBe("whole");
  });

  test("markup before a sliced table never shares its first slice's fragment", () => {
    // `<select/>` stays open in HTML; joined with the first slice it would
    // swallow its table tags.
    const packed = packFragments(`<p>x</p><select/>${table(1500)}`);
    if (!packed.ok) throw new Error(packed.reason);
    expect(packed.fragments[0]).toBe("<p>x</p><select/>");
    for (const fragment of packed.fragments.slice(1))
      expect(fragment).toStartWith("<table>");
    expect(packed.fragments.join("").match(/<p>a\d+<\/p>/g)).toHaveLength(1500);
  });
});

describe("packFragments", () => {
  test("a long table between paragraphs: its slices in place, each a fragment of its own", () => {
    const html = `<p>before</p>${table(1500)}<p>after</p>`;
    const packed = packFragments(html);
    if (!packed.ok) throw new Error(packed.reason);
    expect(packed.splitTables).toBe(1);
    for (const fragment of packed.fragments)
      expect(fragmentTooLarge(fragment)).toBe(false);
    const joined = packed.fragments.join("");
    expect(joined).toStartWith("<p>before</p><table>");
    expect(joined).toEndWith("</table><p>after</p>");
    expect(joined.match(/<p>a\d+<\/p>/g)).toHaveLength(1500);
  });

  test("another element past the caps is still too large", () => {
    expect(packFragments(`<ul>${"<li>x</li>".repeat(4000)}</ul>`)).toEqual({
      ok: false,
      reason: "too_large",
    });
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

/** Letters that don't compress past the zip reader's 200× ratio check. */
function noise(n: number): string {
  let text = "";
  let x = 7;
  for (let i = 0; i < n; i += 1) {
    x = (x * 1103515245 + 12345) & 0x7fffffff;
    text += String.fromCharCode(97 + (x % 26));
  }
  return text;
}

test("docxDraft: a 130 KB Word header row over 65,000 tiny rows imports without repeating it, within the caps", async () => {
  // The review of #395's crafted file: repeating its header in every
  // slice made 501 MB of HTML from a 2 MB conversion.
  const header = noise(130_000);
  const body = `<w:tbl><w:tr><w:trPr><w:tblHeader/></w:trPr>${cell(header)}</w:tr>${"<w:tr><w:tc><w:p/></w:tc></w:tr>".repeat(65_000)}</w:tbl>`;
  const start = performance.now();
  const result = await docxDraft("Header.docx", docxFixture({ body }));
  const took = performance.now() - start;
  if (!result.ok) throw new Error(result.failure);
  const { html } = result.draft;
  const joined = html.join("");
  expect(joined.split(header).length - 1).toBe(1);
  expect(joined.length).toBeLessThanOrEqual(MAX_DRAFT_HTML_CHARS);
  expect(html.length).toBeLessThanOrEqual(MAX_HTML_FRAGMENTS);
  for (const fragment of html) expect(fragmentTooLarge(fragment)).toBe(false);
  expect(result.draft.notes.splitTables).toBe(1);
  // mammoth's conversion is most of it (0.8 s here).
  expect(took).toBeLessThan(budget(5000));
});
