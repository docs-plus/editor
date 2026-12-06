/**
 * Table spans stay bounded per table (#397): a `colspan="5000000"` froze
 * the tab for 13 s (prosemirror-tables maps `width × height`, `fixTables`
 * fills every short row out to the width, and the table view draws a
 * `<col>` per column). `boundTableSpans` caps a table's width at 1,000
 * columns and each rowspan at the rows left, and every table of one pass
 * shares two budgets: 10,000 cells of `fixTables` fill and 250,000 map
 * entries added by spans. Honest merged tables come back unchanged.
 * Parse bounds paste and import;
 * `TableSpanGuard` bounds what arrives through Yjs or `setContent`,
 * without writing to Yjs from a remote change or a read-only window; HTML
 * export, previews and Markdown export bound stored JSON. Values over the
 * cap are kept modest, so a regression fails in seconds instead of
 * hanging the run.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { Editor, getSchema, type JSONContent } from "@tiptap/core";
import {
  DOMParser as PMDOMParser,
  type Node as PMNode,
} from "@tiptap/pm/model";
import { TableMap } from "@tiptap/pm/tables";
import { prosemirrorJSONToYDoc, yUndoPluginKey } from "@tiptap/y-tiptap";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import {
  exportRequest,
  renderPreview,
} from "@/components/desktop/file-actions";
import { buildDocumentEditorExtensions } from "@/components/document-editor/document-editor-config";
import { isLockedTable } from "@/extensions/table-span/table-span-guard";
import { documentToHtml } from "@/lib/export/html-export";
import { getHeadlessSchema, jsonToYDoc } from "@/lib/headless/headless-schema";
import { exportMarkdown } from "@/lib/headless/markdown-export";
import { unmergeTable } from "@/lib/headless/markdown-render";
import {
  boundTableSpans,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWSPAN,
  normalizeSpan,
  spanAllowance,
  spanBudget,
  TABLE_FILL_BUDGET,
  TABLE_SPAN_MAP_BUDGET,
} from "@/lib/table-span";
import { boundTablesInJSON } from "@/lib/table-span-json";
import { budget, fastestOf } from "@/tests/helpers/time-budget";

const HUGE = 20_000;
/** Over the rowspan cap; rows past the table's end cost nothing to map. */
const HUGE_ROWS = 70_000;

const text = (value: string): JSONContent => ({ type: "text", text: value });
const cell = (
  type: "tableCell" | "tableHeader",
  attrs: Record<string, unknown>,
  value = "x",
): JSONContent => ({
  type,
  attrs,
  content: [{ type: "paragraph", content: [text(value)] }],
});
const table = (...rows: JSONContent[][]): JSONContent => ({
  type: "table",
  content: rows.map((content) => ({ type: "tableRow", content })),
});
const docWith = (...blocks: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [text("Title")] },
    ...blocks,
  ],
});

/** Every cell's `[colspan, rowspan]`, in document order. */
function spans(doc: {
  descendants(f: (n: { type: { name: string }; attrs: never }) => void): void;
}) {
  const out: unknown[][] = [];
  doc.descendants((node) => {
    const { type, attrs } = node as unknown as {
      type: { name: string };
      attrs: Record<string, unknown>;
    };
    if (type.name === "tableCell" || type.name === "tableHeader")
      out.push([attrs.colspan, attrs.rowspan]);
  });
  return out;
}

describe("normalizeSpan", () => {
  it("keeps spans in range and reads numeric strings", () => {
    expect(normalizeSpan(3, MAX_TABLE_COLUMNS)).toBe(3);
    expect(normalizeSpan("7", MAX_TABLE_COLUMNS)).toBe(7);
    expect(normalizeSpan(2.9, MAX_TABLE_COLUMNS)).toBe(2);
  });

  it("caps at the HTML table model's limits", () => {
    expect(MAX_TABLE_COLUMNS).toBe(1000);
    expect(MAX_TABLE_ROWSPAN).toBe(65534);
    expect(normalizeSpan(5_000_000, MAX_TABLE_COLUMNS)).toBe(1000);
    expect(normalizeSpan("5000000", MAX_TABLE_ROWSPAN)).toBe(65534);
    expect(normalizeSpan(Number.POSITIVE_INFINITY, MAX_TABLE_COLUMNS)).toBe(1);
  });

  it("reads anything that isn't a positive number as 1", () => {
    for (const value of [null, undefined, 0, -4, Number.NaN, "", "wide", {}])
      expect(normalizeSpan(value, MAX_TABLE_COLUMNS)).toBe(1);
  });
});

const WIDE = 1000;
const filled = <T>(n: number, make: () => T): T[] =>
  Array.from({ length: n }, make);

/**
 * The review's three probes (#407), each a few KB that a per-cell clamp
 * let grow a table to 100,000 columns, 100,001 filled cells or a
 * 5,000,000-entry map, as JSON and as HTML.
 */
const SHAPES: { name: string; json: () => JSONContent; html: () => string }[] =
  [
    {
      name: "a row of 100 cells with colspan 1,000",
      json: () =>
        table(filled(100, () => cell("tableCell", { colspan: WIDE }))),
      html: () =>
        `<table><tr>${`<td colspan="${WIDE}">x</td>`.repeat(100)}</tr></table>`,
    },
    {
      name: "a colspan-1,000 cell above 100 one-cell rows",
      json: () =>
        table(
          [cell("tableCell", { colspan: WIDE })],
          ...filled(100, () => [cell("tableCell", {})]),
        ),
      html: () =>
        `<table><tr><td colspan="${WIDE}">x</td></tr>${"<tr><td>y</td></tr>".repeat(100)}</table>`,
    },
    {
      name: "colspan 1,000 × rowspan 5,000 over empty rows",
      json: () =>
        table(
          [cell("tableCell", { colspan: WIDE, rowspan: 5000 })],
          ...filled(5000, () => []),
        ),
      html: () =>
        `<table><tr><td colspan="${WIDE}" rowspan="5000">x</td></tr>${"<tr></tr>".repeat(5000)}</table>`,
    },
  ];

/** The first table in `doc`. */
function firstTable(doc: PMNode): PMNode {
  let found: PMNode | undefined;
  doc.descendants((node) => {
    if (found) return false;
    if (node.type.spec.tableRole === "table") found = node;
    return !found;
  });
  if (!found) throw new Error("no table");
  return found;
}

/**
 * Every table in `node` (itself included), summed: the map entries
 * `fixTables` would fill, the entries spans add beyond each cell's own
 * one, the cells, the tables' own allowances (`spanAllowance`), and the
 * widest table.
 */
function tableStats(node: PMNode) {
  const stats = {
    fill: 0,
    spanMap: 0,
    cells: 0,
    width: 0,
    tables: 0,
    allowance: { fill: 0, map: 0 },
  };
  const visit = (n: PMNode) => {
    if (n.type.spec.tableRole !== "table") return true;
    const map = TableMap.get(n);
    let cells = 0;
    n.forEach((row) => {
      cells += row.childCount;
    });
    const missing = map.map.filter((pos) => pos === 0).length;
    stats.fill += missing;
    stats.spanMap += map.map.length - missing - cells;
    stats.cells += cells;
    const own = spanAllowance(n.childCount, cells);
    stats.allowance.fill += own.fill;
    stats.allowance.map += own.map;
    stats.width = Math.max(stats.width, map.width);
    stats.tables += 1;
    expect((map.problems ?? []).filter((p) => p.type !== "missing")).toEqual(
      [],
    );
    return true;
  };
  visit(node);
  node.descendants(visit);
  return stats;
}

/**
 * Every table in `node` maps within one pass's bounds (the budgets plus
 * each table's own allowance), without overlaps.
 */
function expectBounded(node: PMNode) {
  const stats = tableStats(node);
  expect(stats.width).toBeLessThanOrEqual(MAX_TABLE_COLUMNS);
  expect(stats.fill).toBeLessThanOrEqual(
    TABLE_FILL_BUDGET + stats.allowance.fill,
  );
  expect(stats.spanMap).toBeLessThanOrEqual(
    TABLE_SPAN_MAP_BUDGET + stats.allowance.map,
  );
  return stats;
}

const headlessParse = (html: string) => {
  const container = document.createElement("div");
  // Title first, so the table isn't read as the title.
  container.innerHTML = `<h1>Spans</h1>${html}`;
  return PMDOMParser.fromSchema(getHeadlessSchema()).parse(container);
};

const spansOf = (rows: Record<string, unknown>[][]) =>
  boundTableSpans(rows).map((row) =>
    row.map(({ colspan, rowspan }) => [colspan, rowspan]),
  );

describe("boundTableSpans", () => {
  it("leaves a well-formed table alone", () => {
    expect(
      spansOf([[{ colspan: 2, rowspan: 2 }, {}], [{}], [{}, { colspan: 2 }]]),
    ).toEqual([
      [
        [2, 2],
        [1, 1],
      ],
      [[1, 1]],
      [
        [1, 1],
        [2, 1],
      ],
    ]);
  });

  it("gives a colspan only the columns left in its row", () => {
    expect(spansOf([[{ colspan: 5000 }, { colspan: 5000 }, {}]])).toEqual([
      [
        [MAX_TABLE_COLUMNS - 2, 1],
        [1, 1],
        [1, 1],
      ],
    ]);
  });

  it("ends a rowspan at the last row", () => {
    expect(spansOf([[{ rowspan: HUGE_ROWS }, {}], [{}], [{}]])).toEqual([
      [
        [1, 3],
        [1, 1],
      ],
      [[1, 1]],
      [[1, 1]],
    ]);
  });

  it("stops a colspan at a column a rowspan covers", () => {
    expect(spansOf([[{}, { rowspan: 2 }], [{ colspan: 5 }]])).toEqual([
      [
        [1, 1],
        [1, 2],
      ],
      [[1, 1]],
    ]);
  });

  it("drops rowspans that would push a row past the width", () => {
    expect(spansOf([[{ colspan: HUGE, rowspan: 2 }], [{}]])).toEqual([
      [[MAX_TABLE_COLUMNS, 1]],
      [[1, 1]],
    ]);
  });

  it("always fits the table's own cells", () => {
    const row = filled(5000, () => ({ colspan: WIDE }));
    expect(boundTableSpans([row])[0].every((s) => s.colspan === 1)).toBe(true);
  });

  for (const shape of SHAPES) {
    it(`bounds ${shape.name} at once`, () => {
      const json = shape.json();
      const limit = budget(50);
      const ms = fastestOf(() => {
        const start = performance.now();
        boundTablesInJSON(json);
        return performance.now() - start;
      }, limit);
      expect(ms).toBeLessThan(limit);
      expectBounded(getHeadlessSchema().nodeFromJSON(boundTablesInJSON(json)));
    });
  }
});

describe("boundTablesInJSON", () => {
  it("returns the same object when every span is in range", () => {
    const doc = docWith(
      table(
        [cell("tableCell", { colspan: 2 })],
        [cell("tableCell", {}), cell("tableCell", {})],
      ),
    );
    expect(boundTablesInJSON(doc)).toBe(doc);
  });

  it("bounds a table nested in a cell", () => {
    const inner = table([cell("tableCell", { colspan: HUGE })]);
    const outer = table([{ type: "tableCell", attrs: {}, content: [inner] }]);
    const bounded = boundTablesInJSON(docWith(outer));
    const innerCell =
      bounded.content?.[1]?.content?.[0]?.content?.[0]?.content?.[0]
        ?.content?.[0]?.content?.[0];
    expect(innerCell?.attrs?.colspan).toBe(MAX_TABLE_COLUMNS);
  });
});

describe("parse (paste and import)", () => {
  it("bounds colspan and rowspan on td and th", () => {
    const schema = getHeadlessSchema();
    const html =
      '<table><tr><th colspan="5000000">h</th></tr><tr><td colspan="5000000" rowspan="5000000">x</td></tr><tr><td colspan="0" rowspan="abc">y</td></tr></table>';
    const container = document.createElement("div");
    container.innerHTML = html;
    const parsed = PMDOMParser.fromSchema(schema).parseSlice(container).content;
    // The rowspan would push the last row's cell past 1,000 columns.
    expect(spans(parsed as never)).toEqual([
      [1000, 1],
      [1000, 1],
      [1, 1],
    ]);
  });

  it("the editor's schema bounds the same way", () => {
    const schema = getSchema(
      buildDocumentEditorExtensions({
        documentId: "table-span",
        ydoc: new Y.Doc(),
        awareness: {} as Awareness,
        getProvider: () => null,
        canWrite: () => true,
        onFoldChange() {},
        onFilterChange() {},
        onTocUpdate() {},
      }),
    );
    const container = document.createElement("div");
    container.innerHTML =
      '<table><tr><td colspan="5000000" rowspan="70000">x</td></tr></table>';
    const parsed = PMDOMParser.fromSchema(schema).parseSlice(container).content;
    expect(spans(parsed as never)).toEqual([[1000, 1]]);
  });

  for (const shape of SHAPES) {
    it(`bounds ${shape.name} as a whole table, at once`, () => {
      const html = shape.html();
      const limit = budget(150);
      const ms = fastestOf(() => {
        const start = performance.now();
        headlessParse(html);
        return performance.now() - start;
      }, limit);
      expect(ms).toBeLessThan(limit);
      expectBounded(firstTable(headlessParse(html)));
    });
  }

  it("cells outside their table's rows read the table once and span nothing", () => {
    // A DOM the HTML parser didn't fix up: cells in a <div> in a row. Each
    // read the whole table again, quadratically (4,000 took 8 s).
    const container = document.createElement("div");
    container.innerHTML = `<h1>Spans</h1><table><tbody>${'<tr><td colspan="2">x</td></tr>'.repeat(4000)}<tr><td>y</td></tr></tbody></table>`;
    const stray = document.createElement("div");
    for (let i = 0; i < 4000; i += 1) {
      const td = document.createElement("td");
      td.setAttribute("colspan", `${WIDE}`);
      td.textContent = "z";
      stray.append(td);
    }
    container.querySelectorAll("tr")[4000].append(stray);
    const limit = budget(1000);
    const start = performance.now();
    const parsed = PMDOMParser.fromSchema(getHeadlessSchema()).parse(container);
    expect(performance.now() - start).toBeLessThan(limit);
    expect(spans(parsed as never).filter(([c]) => c === WIDE)).toEqual([]);
  });

  /** The colspans of every cell `container` parses to. */
  const parsedColspans = (container: Element) =>
    spans(
      PMDOMParser.fromSchema(getHeadlessSchema()).parse(container) as never,
    ).map(([colspan]) => colspan);

  it("a cell drawn again since the last parse keeps its spans", async () => {
    // A live document: ProseMirror redraws a cell whose attributes change,
    // inside the same <table>. The fourth review's probe read it as 1.
    const container = document.createElement("div");
    container.innerHTML =
      '<h1>Spans</h1><table><tr><td colspan="2">m</td><td>c</td></tr><tr><td>a</td><td>b</td><td>d</td></tr></table>';
    expect(parsedColspans(container)).toEqual([2, 1, 1, 1, 1]);
    const redraw = () => {
      const old = container.querySelector("td") as Element;
      const td = document.createElement("td");
      td.setAttribute("colspan", "2");
      td.textContent = "m";
      old.replaceWith(td);
    };
    // In the same task, and in a later one.
    redraw();
    expect(parsedColspans(container)).toEqual([2, 1, 1, 1, 1]);
    await Promise.resolve();
    redraw();
    expect(parsedColspans(container)).toEqual([2, 1, 1, 1, 1]);
  });

  it("a later parse bounds a table that changed shape afresh", async () => {
    const container = document.createElement("div");
    container.innerHTML = `<h1>Spans</h1><table>${'<tr><td rowspan="3">r</td><td>x</td></tr>'}${"<tr><td>y</td></tr>".repeat(2)}</table>`;
    const parseSpans = () =>
      spans(
        PMDOMParser.fromSchema(getHeadlessSchema()).parse(container) as never,
      );
    expect(parseSpans()[0]).toEqual([1, 3]);
    await Promise.resolve();
    // Two rows go; the same <td> is now in a one-row table.
    for (const tr of [...container.querySelectorAll("tr")].slice(1))
      tr.remove();
    expect(parseSpans()).toEqual([
      [1, 1],
      [1, 1],
    ]);
  });
});

describe("exports and previews read stored spans bounded", () => {
  const huge = () => SHAPES[0].json();

  it("HTML export draws at most 1,000 columns", () => {
    const html = documentToHtml(docWith(huge()), "Spans");
    expect(html.match(/<col\b/g)?.length ?? 0).toBeLessThanOrEqual(
      MAX_TABLE_COLUMNS,
    );
    expect(html).not.toContain(`colspan="${WIDE}"`);
  });

  it("the desktop's export reads the Y.Doc bounded", async () => {
    const request = await exportRequest(
      "spans",
      jsonToYDoc(docWith(huge())),
      "html",
      { title: "Spans", tags: [], createdAt: null, modifiedAt: null },
    );
    const html = new TextDecoder().decode(request.data);
    expect(html.match(/<col\b/g)?.length ?? 0).toBeLessThanOrEqual(
      MAX_TABLE_COLUMNS,
    );
  });

  it("the desktop's previews draw at most 1,000 columns", () => {
    for (const shape of SHAPES) {
      const container = document.createElement("div");
      renderPreview(docWith(shape.json()), container);
      expect(container.querySelectorAll("col").length).toBeLessThanOrEqual(
        MAX_TABLE_COLUMNS,
      );
    }
  });

  it("Markdown export unmerges into a bounded grid", () => {
    for (const shape of SHAPES) {
      const out = unmergeTable(shape.json());
      const cells = (out.content ?? []).reduce(
        (sum, row) => sum + (row.content?.length ?? 0),
        0,
      );
      expect(cells).toBeLessThanOrEqual(
        TABLE_FILL_BUDGET + TABLE_SPAN_MAP_BUDGET,
      );
    }
    const markdown = exportMarkdown(jsonToYDoc(docWith(huge())), {
      tags: [],
      createdAt: null,
      modifiedAt: null,
    });
    expect(
      markdown
        .split("\n")
        .find((l) => l.startsWith("|"))
        ?.split("|").length,
    ).toBeLessThanOrEqual(MAX_TABLE_COLUMNS + 2);
  });
});

/** A table to build as JSON or HTML: rows of cells, a cell maybe holding a table. */
type CellSpec = { colspan?: number; rowspan?: number; inner?: TableSpec };
type TableSpec = CellSpec[][];

const specAttrs = ({ colspan, rowspan }: CellSpec) => ({
  ...(colspan ? { colspan } : {}),
  ...(rowspan ? { rowspan } : {}),
});

function specJSON(spec: TableSpec): JSONContent {
  return table(
    ...spec.map((row) =>
      row.map((c) =>
        c.inner
          ? {
              type: "tableCell",
              attrs: specAttrs(c),
              content: [specJSON(c.inner)],
            }
          : cell("tableCell", specAttrs(c)),
      ),
    ),
  );
}

function specHTML(spec: TableSpec): string {
  const td = (c: CellSpec) =>
    `<td${c.colspan ? ` colspan="${c.colspan}"` : ""}${c.rowspan ? ` rowspan="${c.rowspan}"` : ""}>${c.inner ? specHTML(c.inner) : "x"}</td>`;
  return `<table>${spec.map((row) => `<tr>${row.map(td).join("")}</tr>`).join("")}</table>`;
}

/** Each cell's `[colspan, rowspan]` as `spec` writes them, nested tables after their cell. */
function specSpans(spec: TableSpec): number[][] {
  return spec.flatMap((row) =>
    row.flatMap((c) => [
      [c.colspan ?? 1, c.rowspan ?? 1],
      ...(c.inner ? specSpans(c.inner) : []),
    ]),
  );
}

/**
 * The second review's unit (#407): a colspan-1,000 cell above 9 one-cell
 * rows, which `fixTables` fills out with 8,991 cells. Within one table's
 * budget, so only a budget shared by the pass stops many of them.
 */
const fillTable = (inner?: TableSpec): TableSpec => [
  [{ colspan: WIDE, inner }],
  ...filled(9, () => [{}]),
];

const MANY: { name: string; tables: () => TableSpec[] }[] = [
  { name: "100 tables", tables: () => filled(100, () => fillTable()) },
  {
    name: "15 inner tables in one table's cells",
    tables: () => [[filled(15, () => ({ inner: fillTable() }))]],
  },
  {
    name: "15 tables nested in each other",
    tables: () => {
      let spec = fillTable();
      for (let i = 1; i < 15; i += 1) spec = fillTable(spec);
      return [spec];
    },
  },
];

/**
 * A Gantt chart: a header row of months (4 columns each) and a merged
 * 4-column bar on every task row, so every row has a merge and reaches
 * the table's `1 + 4 × months` columns.
 */
const gantt = (rows: number, months: number): TableSpec => {
  const days = 4 * months;
  return [
    [{}, ...filled(months, () => ({ colspan: 4 }))],
    ...Array.from({ length: rows - 1 }, (_, r) => {
      const start = (r * 3) % (days - 3);
      return [
        {},
        ...filled(start, () => ({})),
        { colspan: 4 },
        ...filled(days - start - 4, () => ({})),
      ];
    }),
  ];
};

/** A sheet with one merged pair on every row. */
const sheet = (rows: number, columns: number): TableSpec =>
  Array.from({ length: rows }, (_, r) => {
    const at = r % (columns - 1);
    return [
      ...filled(at, () => ({})),
      { colspan: 2 },
      ...filled(columns - at - 2, () => ({})),
    ];
  });

/**
 * Honest merged tables, each wider than the old 10,000-entry area bound
 * allowed for its rows, with a merge and a rowspan; and one with every
 * kind of merge.
 */
const HONEST: { name: string; spec: () => TableSpec }[] = [
  { name: "a 200 × 53 Gantt chart", spec: () => gantt(200, 13) },
  { name: "a 101 × 101 Gantt chart", spec: () => gantt(101, 25) },
  { name: "a 30 × 401 Gantt chart", spec: () => gantt(30, 100) },
  {
    name: "a 150 × 80 sheet with a merged pair per row",
    spec: () => sheet(150, 80),
  },
  {
    name: "a 120 × 90 sheet with a 3 × 3 merge per 3 rows",
    spec: () =>
      Array.from({ length: 120 }, (_, r) =>
        r % 3 === 0
          ? [{ colspan: 3, rowspan: 3 }, ...filled(87, () => ({}))]
          : filled(87, () => ({})),
      ),
  },
];

const docOf = (...specs: TableSpec[]) => docWith(...specs.map(specJSON));
const allSpans = (...specs: TableSpec[]) => specs.flatMap(specSpans);

describe("one budget per pass", () => {
  it("a budget is spent across calls, past each table's allowance", () => {
    const budget = spanBudget();
    const raw = () => fillTable().map((row) => row.map(specAttrs));
    // Ten rows of one cell each: ten fill cells and 40 map entries free.
    const own = spanAllowance(10, 10);
    expect(boundTableSpans(raw(), budget)[0][0].colspan).toBe(WIDE);
    expect(budget.fill).toBe(TABLE_FILL_BUDGET - (8991 - own.fill));
    // What is left holds a 103-column table, then less, then the widest
    // that fits the table's own allowance: two columns, nine fill cells.
    const widths = filled(
      5,
      () => boundTableSpans(raw(), budget)[0][0].colspan,
    );
    expect(widths).toEqual([103, 13, 3, 2, 2]);
    expect(budget.fill).toBeGreaterThanOrEqual(0);
    const left = { ...budget };
    expect(boundTableSpans(raw(), budget)[0][0].colspan).toBe(2);
    expect(budget).toEqual(left);
  });

  it("a table without spans spends nothing", () => {
    const budget = spanBudget();
    boundTableSpans(
      filled(200, () => filled(50, () => ({}))),
      budget,
    );
    expect(budget).toEqual(spanBudget());
  });

  it("the 5,000-row, 1,000-column map is caught by the span map budget", () => {
    const budget = spanBudget();
    const [[top]] = boundTableSpans(
      [[{ colspan: WIDE, rowspan: 5000 }], ...filled(5000, () => [])],
      budget,
    );
    expect(top.colspan * top.rowspan).toBeLessThanOrEqual(
      TABLE_SPAN_MAP_BUDGET,
    );
  });

  it("bounding a pass's tables again, one at a time, changes nothing", () => {
    // Seeded pseudo-random tables, so a failure reproduces.
    let seed = 397;
    const rand = (n: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed % n;
    };
    for (let round = 0; round < 40; round += 1) {
      const tables = filled(1 + rand(6), () =>
        filled(1 + rand(40), () =>
          filled(rand(6), () => ({
            colspan: rand(3) ? 1 + rand(4) : 1 + rand(2000),
            rowspan: rand(4) ? 1 : 1 + rand(60),
          })),
        ),
      );
      const budget = spanBudget();
      const once = tables.map((t) => boundTableSpans(t, budget));
      for (const bounded of once)
        expect(boundTableSpans(bounded)).toEqual(bounded);
    }
  });

  for (const shape of MANY) {
    it(`${shape.name} spend one budget, as JSON and as HTML, at once`, () => {
      const json = docOf(...shape.tables());
      const html = shape.tables().map(specHTML).join("");
      const limit = budget(150);
      const ms = fastestOf(() => {
        const start = performance.now();
        boundTablesInJSON(json);
        headlessParse(html);
        return performance.now() - start;
      }, limit);
      expect(ms).toBeLessThan(limit);
      const fromJSON = expectBounded(
        getHeadlessSchema().nodeFromJSON(boundTablesInJSON(json)),
      );
      const fromHTML = expectBounded(headlessParse(html));
      expect(fromHTML.tables).toBe(fromJSON.tables);
      expect(fromHTML.fill).toBe(fromJSON.fill);
    });
  }

  it("two pastes don't share a budget", () => {
    const html = specHTML(fillTable());
    expect(tableStats(headlessParse(html)).fill).toBe(8991);
    expect(tableStats(headlessParse(html)).fill).toBe(8991);
  });

  it("exports spend one budget", () => {
    const json = docOf(...MANY[0].tables());
    const html = documentToHtml(json, "Spans");
    // Unbounded: 100 tables × 1,000 columns.
    expect(html.match(/<col\b/g)?.length ?? 0).toBeLessThan(1500);
    const markdown = exportMarkdown(jsonToYDoc(json), {
      tags: [],
      createdAt: null,
      modifiedAt: null,
    });
    // Each table on a full grid, under an empty header row Markdown
    // adds: about 1,100,000 cells unbounded, about 13,000 bounded.
    const cells = markdown
      .split("\n")
      .filter((line) => line.startsWith("|") && !line.startsWith("| -"))
      .reduce((sum, line) => sum + line.split("|").length - 2, 0);
    expect(cells).toBeLessThan(20_000);
  });
});

describe("honest merged tables come back unchanged", () => {
  for (const shape of HONEST) {
    it(`${shape.name}: parse, JSON and exports`, () => {
      const spec = shape.spec();
      const expected = specSpans(spec);
      // Old bound: the widest row's cell count, below this table's width.
      expect(Math.max(...spec.map((row) => row.length))).toBeLessThan(
        Math.max(
          ...spec.map((row) => row.reduce((w, c) => w + (c.colspan ?? 1), 0)),
        ),
      );
      const parsed = headlessParse(specHTML(spec));
      expect(spans(parsed as never)).toEqual(expected);
      expect(tableStats(parsed).fill).toBe(0);

      const json = docOf(spec);
      expect(boundTablesInJSON(json)).toBe(json);
      const html = documentToHtml(json, "Honest");
      expect(html.match(/colspan="(\d+)"/g)?.length ?? 0).toBe(
        expected.filter(([c]) => c > 1).length,
      );
      const grid = unmergeTable(specJSON(spec));
      const width = TableMap.get(parsed.child(1)).width;
      expect(
        (grid.content ?? []).every((row) => row.content?.length === width),
      ).toBe(true);
    });
  }

  it("all of them in one document fit one budget", () => {
    const specs = HONEST.map((shape) => shape.spec());
    const json = docOf(...specs);
    expect(boundTablesInJSON(json)).toBe(json);
    expect(spans(headlessParse(specs.map(specHTML).join("")) as never)).toEqual(
      allSpans(...specs),
    );
  });
});

describe("TableSpanGuard", () => {
  let editor: Editor | undefined;
  let awareness: Awareness | undefined;
  afterEach(() => {
    editor?.destroy();
    awareness?.destroy();
    editor = undefined;
    awareness = undefined;
  });

  const extensionsFor = (ydoc: Y.Doc, canWrite: () => boolean) =>
    buildDocumentEditorExtensions({
      documentId: "table-span",
      ydoc,
      awareness: awareness ?? new Awareness(ydoc),
      getProvider: () => null,
      canWrite,
      onFoldChange() {},
      onFilterChange() {},
      onTocUpdate() {},
    });

  const seeded = (content: JSONContent) =>
    prosemirrorJSONToYDoc(
      getSchema(extensionsFor(new Y.Doc(), () => true)),
      content,
      "default",
    );

  /** Opens the app's editor on `ydoc`; returns the Yjs updates it makes. */
  async function open(ydoc: Y.Doc, canWrite = () => true) {
    const updates: Uint8Array[] = [];
    ydoc.on("update", (update: Uint8Array) => updates.push(update));
    awareness = new Awareness(ydoc);
    editor = new Editor({
      element: document.createElement("div"),
      extensions: extensionsFor(ydoc, canWrite),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    return updates;
  }

  const cellXml = (ydoc: Y.Doc) =>
    ydoc
      .getXmlFragment("default")
      .toString()
      .match(/<tablecell[^>]*>/g);

  const HUGE_DOC = docWith(
    table(
      [cell("tableHeader", { colspan: HUGE }, "h")],
      [cell("tableCell", { colspan: HUGE, rowspan: HUGE_ROWS })],
    ),
  );

  it("a document that already holds a huge span opens clamped, read-only, writing nothing", async () => {
    const ydoc = seeded(HUGE_DOC);
    const before = ydoc.getXmlFragment("default").toString();
    const updates = await open(ydoc, () => false);
    // The rowspan ends at the table's last row.
    expect(spans(editor?.state.doc as never)).toEqual([
      [1000, 1],
      [1000, 1],
    ]);
    // Rendered: one `<col>` per clamped column, not 20,000.
    expect(editor?.view.dom.querySelectorAll("col").length).toBe(1000);
    expect(updates).toHaveLength(0);
    expect(ydoc.getXmlFragment("default").toString()).toBe(before);
  });

  it("a collaborator's huge span is clamped here and healed by the next local edit", async () => {
    const ydoc = seeded(docWith(table([cell("tableCell", {})])));
    const updates = await open(ydoc);
    const before = updates.length;

    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(ydoc));
    const fragment = remote.getXmlFragment("default");
    const tableXml = fragment.get(1) as Y.XmlElement;
    const rowXml = tableXml.get(0) as Y.XmlElement;
    (rowXml.get(0) as Y.XmlElement).setAttribute(
      "colspan",
      HUGE as unknown as string,
    );
    Y.applyUpdate(
      ydoc,
      Y.encodeStateAsUpdate(remote, Y.encodeStateVector(ydoc)),
    );

    expect(spans(editor?.state.doc as never)).toEqual([[1000, 1]]);
    // Shown clamped without writing back from the remote change.
    expect(updates.length).toBe(before + 1);
    expect(cellXml(ydoc)?.[0]).toContain(`colspan="${HUGE}"`);

    editor?.commands.insertContentAt(1, "My ");
    expect(cellXml(ydoc)?.[0]).toContain('colspan="1000"');
  });

  for (const shape of SHAPES) {
    it(`${shape.name}, stored, opens bounded and at once, read-only, writing nothing`, async () => {
      const ydoc = seeded(docWith(shape.json()));
      const start = performance.now();
      const updates = await open(ydoc, () => false);
      expect(performance.now() - start).toBeLessThan(budget(1000));
      const state = editor?.state;
      if (!state) throw new Error("no editor");
      expectBounded(firstTable(state.doc));
      expect(
        editor?.view.dom.querySelectorAll("col").length,
      ).toBeLessThanOrEqual(MAX_TABLE_COLUMNS);
      expect(updates).toHaveLength(0);
    });
  }

  it("a stored wide cell above short rows opens bounded, as stored and locked, when writable (#423)", async () => {
    const ydoc = seeded(docWith(SHAPES[1].json()));
    await open(ydoc);
    const state = editor?.state;
    if (!state) throw new Error("no editor");
    const table = firstTable(state.doc);
    expectBounded(table);
    // Its fill (999 cells a row) is past the editor's share: never filled
    // here, its layout locked until Hocus fills it on a later load.
    expect(table.childCount).toBe(101);
    expect(spans(table as never)).toHaveLength(101);
    expect(isLockedTable(state, table)).toBe(true);
    expect(TableMap.get(table).problems?.length).toBeGreaterThan(0);
    expect(cellXml(ydoc)).toHaveLength(101);
  });

  it("a clamp after a local change stays in that change's undo step", async () => {
    const ydoc = seeded(docWith());
    await open(ydoc);
    // y-tiptap keeps a whole dispatch out of undo when its last change is
    // marked `addToHistory: false`, so the clamp must not be.
    const marks: unknown[] = [];
    editor?.on("transaction", ({ appendedTransactions }) => {
      for (const tr of appendedTransactions)
        if (tr.docChanged) marks.push(tr.getMeta("addToHistory"));
    });
    editor?.commands.insertContentAt(
      editor.state.doc.content.size,
      table([cell("tableCell", { colspan: HUGE })]),
    );
    expect(spans(editor?.state.doc as never)).toEqual([[1000, 1]]);
    expect(marks.length).toBeGreaterThan(0);
    expect(marks).not.toContain(false);
    editor?.commands.undo();
    expect(spans(editor?.state.doc as never)).toEqual([]);
  });

  it("setContent with a huge span is clamped and saved clamped", async () => {
    const ydoc = seeded(docWith());
    await open(ydoc);
    editor?.commands.setContent(HUGE_DOC);
    // The table plugin then trims the rowspan to the table's two rows.
    expect(spans(editor?.state.doc as never)).toEqual([
      [1000, 1],
      [1000, 1],
    ]);
    expect(ydoc.getXmlFragment("default").toString()).not.toContain(`${HUGE}`);
  });

  it("a numeric string span becomes its number", async () => {
    const ydoc = seeded(docWith());
    await open(ydoc);
    editor?.commands.setContent(
      docWith(
        table(
          [cell("tableCell", { colspan: "2" })],
          [cell("tableCell", {}), cell("tableCell", {})],
        ),
      ),
    );
    expect(spans(editor?.state.doc as never)).toEqual([
      [2, 1],
      [1, 1],
      [1, 1],
    ]);
  });

  it("ordinary spans are left alone", async () => {
    const ydoc = seeded(
      docWith(
        table(
          [
            cell("tableCell", { colspan: 2, rowspan: 2 }),
            cell("tableCell", {}),
          ],
          [cell("tableCell", {})],
        ),
      ),
    );
    const updates = await open(ydoc);
    expect(spans(editor?.state.doc as never)).toEqual([
      [2, 2],
      [1, 1],
      [1, 1],
    ]);
    expect(updates).toHaveLength(0);
  });

  for (const shape of MANY) {
    it(`${shape.name}, stored, open within one budget, read-only and writable`, async () => {
      const tables = shape.tables();
      const ydoc = seeded(docOf(...tables));
      const start = performance.now();
      const updates = await open(ydoc, () => false);
      expect(performance.now() - start).toBeLessThan(budget(1500));
      const state = editor?.state;
      if (!state) throw new Error("no editor");
      expectBounded(state.doc);
      expect(updates).toHaveLength(0);
      editor?.destroy();
      awareness?.destroy();

      // Writable: `fixTables` adds at most the fill budget's cells, plus
      // each table's own allowance.
      const writable = seeded(docOf(...tables));
      const opened = performance.now();
      await open(writable);
      expect(performance.now() - opened).toBeLessThan(budget(3000));
      const after = editor?.state;
      if (!after) throw new Error("no editor");
      const sourceCells = allSpans(...tables).length;
      const stats = tableStats(after.doc);
      expect(stats.cells).toBeLessThanOrEqual(
        sourceCells + TABLE_FILL_BUDGET + stats.allowance.fill,
      );
    });
  }

  for (const shape of HONEST) {
    it(`${shape.name}, stored, opens unchanged and writes nothing, even after an edit`, async () => {
      const spec = shape.spec();
      const ydoc = seeded(docOf(spec));
      const tableXml = () =>
        ydoc
          .getXmlFragment("default")
          .toString()
          .match(/<table>.*<\/table>/)?.[0];
      const before = tableXml();
      const updates = await open(ydoc);
      expect(spans(editor?.state.doc as never)).toEqual(specSpans(spec));
      expect(updates).toHaveLength(0);
      // A keystroke writes the keystroke, not the table.
      editor?.commands.insertContentAt(1, "My ");
      expect(ydoc.getXmlFragment("default").toString()).toContain("My Title");
      expect(tableXml()).toBe(before);
    });
  }

  it("a read-only window re-bounds stored tables on each remote change, cheaply", async () => {
    // y-tiptap's cache holds each table as Yjs has it, so every remote
    // change replaces the bounded tables and the guard bounds them again.
    const ydoc = seeded(docOf(...filled(50, () => fillTable())));
    await open(ydoc, () => false);
    let rebounds = 0;
    editor?.on("transaction", ({ appendedTransactions }) => {
      rebounds += appendedTransactions.filter((tr) => tr.docChanged).length;
    });
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(ydoc));
    const title = (remote.getXmlFragment("default").get(0) as Y.XmlElement).get(
      0,
    ) as Y.XmlText;
    const times: number[] = [];
    for (let i = 0; i < 10; i += 1) {
      const sv = Y.encodeStateVector(ydoc);
      title.insert(0, "a");
      const update = Y.encodeStateAsUpdate(remote, sv);
      const start = performance.now();
      Y.applyUpdate(ydoc, update);
      times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    const median = times[5];
    console.info(
      `remote change, 50 bounded tables, read-only: median ${median.toFixed(1)} ms, ${rebounds} re-bounds`,
    );
    expect(median).toBeLessThan(budget(150));
    expectBounded(editor?.state.doc as PMNode);
  });
});

describe("TableSpanGuard, third review (#407)", () => {
  let editor: Editor | undefined;
  afterEach(() => {
    editor?.destroy();
    editor = undefined;
  });

  const extensionsFor = (ydoc: Y.Doc, canWrite: () => boolean) =>
    buildDocumentEditorExtensions({
      documentId: "table-span",
      ydoc,
      awareness: new Awareness(ydoc),
      getProvider: () => null,
      canWrite,
      onFoldChange() {},
      onFilterChange() {},
      onTocUpdate() {},
    });
  const schema = () => getSchema(extensionsFor(new Y.Doc(), () => true));
  const seeded = (content: JSONContent) =>
    prosemirrorJSONToYDoc(schema(), content, "default");

  async function open(ydoc: Y.Doc, canWrite = () => true) {
    const updates: Uint8Array[] = [];
    ydoc.on("update", (update: Uint8Array) => updates.push(update));
    editor = new Editor({
      element: document.createElement("div"),
      extensions: extensionsFor(ydoc, canWrite),
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    return updates;
  }

  /** A collaborator's copy of `ydoc`, whose changes `sync` applies to it. */
  function collaborator(ydoc: Y.Doc) {
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(ydoc));
    return {
      fragment: remote.getXmlFragment("default"),
      sync() {
        const update = Y.encodeStateAsUpdate(remote, Y.encodeStateVector(ydoc));
        Y.applyUpdate(ydoc, update);
      },
    };
  }

  /** `blocks` as Yjs elements, ready to insert into another document. */
  const yBlocks = (...blocks: JSONContent[]) => {
    const fragment = seeded(docWith(...blocks)).getXmlFragment("default");
    return fragment
      .toArray()
      .slice(1)
      .map((el) => (el as Y.XmlElement).clone());
  };

  /** The last table, as Yjs holds it. */
  const sheetXml = (ydoc: Y.Doc) =>
    ydoc
      .getXmlFragment("default")
      .toArray()
      .filter((el) => (el as Y.XmlElement).nodeName === "table")
      .at(-1)
      ?.toString();

  it("a stored table of 5,000 colspan-1,000 rows opens and takes remote changes at once, read-only", async () => {
    // Every cell narrows; one `setNodeMarkup` per cell took 3.1 s to open
    // and 2.4 s per remote keystroke in Chromium.
    const rows = 5000;
    const ydoc = seeded(
      docWith(
        table(...filled(rows, () => [cell("tableCell", { colspan: WIDE })])),
      ),
    );
    const start = performance.now();
    const updates = await open(ydoc, () => false);
    const openMs = performance.now() - start;
    const doc = editor?.state.doc as PMNode;
    const stats = expectBounded(doc);
    expect(stats.width).toBeLessThan(WIDE);
    expect(updates).toHaveLength(0);

    const remote = collaborator(ydoc);
    const title = (remote.fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
    const times: number[] = [];
    // Only the collaborator's own updates reach Yjs.
    for (let i = 0; i < 5; i += 1) {
      title.insert(0, "a");
      const t = performance.now();
      remote.sync();
      times.push(performance.now() - t);
    }
    times.sort((a, b) => a - b);
    console.info(
      `5,000 narrowed rows, read-only: open ${openMs.toFixed(0)} ms, remote change median ${times[2].toFixed(1)} ms`,
    );
    expect(openMs).toBeLessThan(budget(1500));
    expect(times[2]).toBeLessThan(budget(250));
    expect(editor?.state.doc.child(0).textContent).toBe("aaaaaTitle");
    expect(tableStats(editor?.state.doc as PMNode).width).toBe(stats.width);
    expect(updates).toHaveLength(5);
  });

  it("the clamp is one step and keeps the caret where it was", async () => {
    const ydoc = seeded(
      docWith(
        table(
          [cell("tableCell", { colspan: HUGE }, "abc")],
          [cell("tableCell", {}, "def")],
        ),
      ),
    );
    await open(ydoc);
    const doc = () => editor?.state.doc as PMNode;
    // Inside "abc", between "b" and "c".
    let at = -1;
    doc().descendants((node, pos) => {
      if (node.isText && node.text === "abc") at = pos + 2;
    });
    editor?.commands.setTextSelection(at);
    const steps: number[] = [];
    editor?.on("transaction", ({ appendedTransactions }) => {
      for (const tr of appendedTransactions)
        if (tr.docChanged) steps.push(tr.steps.length);
    });

    // Each remote change hands back the table as Yjs holds it, raw.
    const remote = collaborator(ydoc);
    const title = (remote.fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
    title.insert(0, "a");
    remote.sync();
    expect(steps[0]).toBe(1);
    expect(spans(doc() as never)[0]).toEqual([1000, 1]);
    expect(editor?.state.selection.from).toBe(at + 1);
    editor?.commands.insertContent("X");
    expect(doc().textContent).toContain("abXc");

    // A local paste that is clamped keeps the caret after it, and undo
    // takes paste and clamp back together.
    yUndoPluginKey
      .getState(editor?.state as never)
      ?.undoManager.stopCapturing();
    const before = doc().toJSON();
    editor?.commands.setTextSelection(doc().content.size - 1);
    editor?.commands.insertContent(
      `<table><tr><td colspan="${HUGE}">pasted</td></tr></table><p>after</p>`,
    );
    const selection = editor?.state.selection;
    expect(selection?.$from.parent.textContent).toBe("after");
    editor?.commands.undo();
    expect(doc().toJSON()).toEqual(before);
  });

  /**
   * The third review's probe: an honest 150 × 80 sheet below 300 one-row
   * colspan-1,000 tables, which spend the span map budget between them.
   * Each table charges the budget only past its own allowance, so the
   * sheet never draws on it and every client shows the same document,
   * whatever arrived first.
   */
  it("an honest sheet below 300 hostile tables is the same for every client, whatever arrived first", async () => {
    const hostile = () =>
      filled(300, () => table([cell("tableCell", { colspan: WIDE })]));
    const honest = () => specJSON(sheet(150, 80));
    const expectedSheet = specSpans(sheet(150, 80));
    // Past the title, whose id each client makes up.
    const body = () => editor?.getJSON().content?.slice(1);
    const sheetSpans = () => {
      let last: PMNode | undefined;
      editor?.state.doc.forEach((node) => {
        if (node.type.name === "table") last = node;
      });
      return spans(last as never);
    };

    // A: the sheet, then a collaborator inserts the 300 tables above it.
    const a = seeded(docWith(honest()));
    await open(a);
    const toA = collaborator(a);
    toA.fragment.insert(1, yBlocks(...hostile()));
    toA.sync();
    expect(sheetSpans()).toEqual(expectedSheet);
    const fromA = body();
    editor?.destroy();

    // B: a fresh client loads the same state, in document order.
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    const before = sheetXml(b);
    await open(b);
    expect(sheetSpans()).toEqual(expectedSheet);
    expect(body()).toEqual(fromA);
    // B's next keystroke writes the keystroke, not a narrowed sheet.
    editor?.commands.insertContentAt(1, "My ");
    expect(b.getXmlFragment("default").toString()).toContain("My Title");
    expect(sheetXml(b)).toBe(before);
    editor?.destroy();

    // C: the 300 tables first, then the sheet arrives below them.
    const c = seeded(docWith(...hostile()));
    await open(c);
    const toC = collaborator(c);
    toC.fragment.insert(toC.fragment.length, yBlocks(honest()));
    toC.sync();
    expect(sheetSpans()).toEqual(expectedSheet);
    expect(body()).toEqual(fromA);
    expectBounded(editor?.state.doc as PMNode);
  }, 30_000);

  /**
   * The fourth review's probe, smaller: one cell of colspan 999 and a
   * rowspan over every row. It narrows, and y-tiptap hands it back raw on
   * each remote change; a new bounded node each time made
   * prosemirror-tables map it again, quadratic in rows under a rowspan
   * (2.6 s per remote change at 19,500 rows).
   */
  it("a narrowed table under a rowspan is the same node after each remote change", async () => {
    const rows = 8000;
    const ydoc = seeded(
      docWith(
        table(
          [
            cell("tableCell", { colspan: 999, rowspan: rows }),
            cell("tableCell", {}),
          ],
          ...filled(rows - 1, () => [cell("tableCell", {}, "y")]),
        ),
      ),
    );
    const updates = await open(ydoc, () => false);
    const bounded = firstTable(editor?.state.doc as PMNode);
    expect(tableStats(bounded).width).toBeLessThan(1000);

    const remote = collaborator(ydoc);
    const title = (remote.fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
    const times: number[] = [];
    for (let i = 0; i < 5; i += 1) {
      title.insert(0, "a");
      const t = performance.now();
      remote.sync();
      times.push(performance.now() - t);
      expect(firstTable(editor?.state.doc as PMNode)).toBe(bounded);
    }
    times.sort((a, b) => a - b);
    console.info(
      `${rows} rows under a narrowed rowspan, read-only: remote change median ${times[2].toFixed(1)} ms`,
    );
    expect(times[2]).toBeLessThan(budget(100));
    expect(editor?.state.doc.child(0).textContent).toBe("aaaaaTitle");
    expect(updates).toHaveLength(5);
  });

  /**
   * A table's last bound is reused only for the budget it met. 300
   * one-row colspan-1,000 tables spend the span map budget between them:
   * about 250 keep 1,000 columns and the rest narrow, so y-tiptap hands
   * those back raw on each remote change.
   */
  it("a reused bound still shares the budget with tables that arrive above and below it", async () => {
    const hostile = (n: number) =>
      filled(n, () => table([cell("tableCell", { colspan: WIDE })]));
    const tables = () => {
      const out: PMNode[] = [];
      editor?.state.doc.forEach((node) => {
        if (node.type.name === "table") out.push(node);
      });
      return out;
    };
    const body = () => editor?.getJSON().content?.slice(1);

    for (const at of ["above", "below"] as const) {
      const a = seeded(docWith(...hostile(300)));
      await open(a, () => false);
      const narrowed = tables().findIndex(
        (node) => TableMap.get(node).width < WIDE,
      );
      expect(narrowed).toBeGreaterThan(200);
      const first = tables()[narrowed];
      const toA = collaborator(a);
      toA.fragment.insert(
        at === "above" ? 1 : toA.fragment.length,
        yBlocks(...hostile(1)),
      );
      toA.sync();
      // Another remote change: the bounds are reused as they stand.
      const title = (toA.fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
      title.insert(0, "a");
      toA.sync();
      expectBounded(editor?.state.doc as PMNode);
      if (at === "above") {
        // The new table met what was left first: the first narrowed one
        // meets less than it did, so it is bounded again, narrower.
        const now = tables()[narrowed + 1];
        expect(TableMap.get(now).width).toBeLessThan(TableMap.get(first).width);
      } else {
        // It met the same budget: the same node, and the same document a
        // client loading it all at once shows.
        expect(tables()[narrowed]).toBe(first);
        const fromA = body();
        editor?.destroy();
        const fresh = new Y.Doc();
        Y.applyUpdate(fresh, Y.encodeStateAsUpdate(a));
        await open(fresh, () => false);
        expect(body()).toEqual(fromA);
      }
      editor?.destroy();
      editor = undefined;
    }
  }, 30_000);
});
