/**
 * Table spans stay bounded per table (#397): a `colspan="5000000"` froze
 * the tab for 13 s (prosemirror-tables maps `width × height`, `fixTables`
 * fills every short row out to the width, and the table view draws a
 * `<col>` per column). `boundTableSpans` caps a table's width at 1,000
 * columns, each rowspan at the rows left and the map at 10,000 entries
 * (or the table's own cells' area). Parse bounds paste and import;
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
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import {
  exportRequest,
  renderPreview,
} from "@/components/desktop/file-actions";
import { buildDocumentEditorExtensions } from "@/components/document-editor/document-editor-config";
import { documentToHtml } from "@/lib/export/html-export";
import { getHeadlessSchema, jsonToYDoc } from "@/lib/headless/headless-schema";
import { exportMarkdown } from "@/lib/headless/markdown-export";
import { unmergeTable } from "@/lib/headless/markdown-render";
import {
  boundTableSpans,
  boundTablesInJSON,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWSPAN,
  normalizeSpan,
  TABLE_SPAN_AREA_BUDGET,
} from "@/lib/table-span";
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

/** The table maps within the bounds, with no overlapping cells. */
function expectBounded(table: PMNode) {
  const map = TableMap.get(table);
  expect(map.width).toBeLessThanOrEqual(MAX_TABLE_COLUMNS);
  expect(map.width * map.height).toBeLessThanOrEqual(TABLE_SPAN_AREA_BUDGET);
  expect((map.problems ?? []).filter((p) => p.type !== "missing")).toEqual([]);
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
      expect(cells).toBeLessThanOrEqual(TABLE_SPAN_AREA_BUDGET);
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

  it("a stored wide cell above short rows fills out to a bounded table when writable", async () => {
    const ydoc = seeded(docWith(SHAPES[1].json()));
    await open(ydoc);
    const state = editor?.state;
    if (!state) throw new Error("no editor");
    const table = firstTable(state.doc);
    expectBounded(table);
    // `fixTables` filled the short rows: no more cells than map entries.
    expect(spans(table as never).length).toBeLessThanOrEqual(
      TABLE_SPAN_AREA_BUDGET,
    );
    expect(TableMap.get(table).problems).toBeFalsy();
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
});
