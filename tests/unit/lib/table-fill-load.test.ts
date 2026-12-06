/**
 * Hocus fills large ragged tables once when a document loads (#423,
 * `lib/table-fill-load.ts`), with the editor's own `fillTable`, within a
 * share of the room under the size cap, and leaves the ones the editor
 * fills (`TABLE_FILL_CLIENT_MAX_BYTES` and under) to it. Most cases here
 * pass a lower bound of 0, to fill small tables.
 */
import { describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import { Fragment, type Node as PMNode } from "@tiptap/pm/model";
import { TableMap } from "@tiptap/pm/tables";
import {
  prosemirrorJSONToYDoc,
  prosemirrorToYXmlFragment,
  yXmlFragmentToProseMirrorRootNode,
} from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { getHeadlessSchema } from "@/lib/headless/headless-schema";
import {
  fillBytes,
  fillSize,
  fillTable,
  isLargeFill,
  TABLE_FILL_CELL_BYTES,
  TABLE_FILL_CLIENT_MAX_BYTES,
  TABLE_FILL_PATCH_BYTES,
} from "@/lib/table-fill";
import {
  createLoadFill,
  createTableFillSkipLog,
  fillRaggedTables,
  TABLE_FILL_HEADROOM_SHARE,
  TABLE_FILL_ORIGIN,
  tableFillLimit,
} from "@/lib/table-fill-load";
import { boundTableSpans, spanBudget } from "@/lib/table-span";

const schema = getHeadlessSchema();
const ROOMY = 64 * 1024 * 1024;
/** Room to spare, and every fill large enough for Hocus. */
const ANY = { schema, maxDocBytes: ROOMY, minFillBytes: 0 };

const text = (value: string): JSONContent => ({ type: "text", text: value });

type CellSpec = {
  text?: string;
  colspan?: unknown;
  rowspan?: unknown;
  colwidth?: unknown;
  header?: boolean;
};

const cell = (spec: CellSpec | string = {}): JSONContent => {
  const {
    text: value = "",
    header,
    ...attrs
  } = typeof spec === "string" ? { text: spec } : spec;
  return {
    type: header ? "tableHeader" : "tableCell",
    attrs,
    content: [
      { type: "paragraph", content: value ? [text(value)] : undefined },
    ],
  };
};
const table = (...rows: (CellSpec | string)[][]): JSONContent => ({
  type: "table",
  content: rows.map((row) => ({ type: "tableRow", content: row.map(cell) })),
});
const docWith = (...blocks: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [text("Title")] },
    ...blocks,
  ],
});

/** Two cells above `rows` one-cell rows: every row but the first is short. */
const ragged = (rows: number) =>
  table(["a", "b"], ...Array.from({ length: rows }, (_, i) => [`r${i}`]));

/** A stored document, as Hocus loads it, under a server-sized client id. */
function stored(json: JSONContent): Y.Doc {
  const source = prosemirrorJSONToYDoc(schema, json, "default");
  const doc = new Y.Doc();
  doc.clientID = 3_000_000_000;
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(source));
  return doc;
}

const read = (doc: Y.Doc) =>
  yXmlFragmentToProseMirrorRootNode(doc.getXmlFragment("default"), schema);

function tables(doc: PMNode): PMNode[] {
  const out: PMNode[] = [];
  doc.descendants((node) => {
    if (node.type.name === "table") out.push(node);
  });
  return out;
}

/** `node` with each table filled as the editor fills it, inner ones first. */
function editorFill(node: PMNode): PMNode {
  if (node.isTextblock || node.isLeaf) return node;
  const children: PMNode[] = [];
  node.forEach((child) => {
    children.push(editorFill(child));
  });
  const inner = node.copy(Fragment.fromArray(children));
  if (inner.type.name !== "table") return inner;
  return fillTable(inner)?.table ?? inner;
}

/** Every update `doc` makes while `act` runs, with its origin. */
function recordUpdates(doc: Y.Doc, act: () => void) {
  const updates: { bytes: number; origin: unknown }[] = [];
  const onUpdate = (update: Uint8Array, origin: unknown) =>
    updates.push({ bytes: update.byteLength, origin });
  doc.on("update", onUpdate);
  act();
  doc.off("update", onUpdate);
  return updates;
}

/** A copy of `doc` as a window shows it: y-tiptap's projection deletes what it drops. */
function windowCopy(doc: Y.Doc): { copy: Y.Doc; shown: PMNode } {
  const copy = new Y.Doc();
  Y.applyUpdate(copy, Y.encodeStateAsUpdate(doc));
  return { copy, shown: read(copy) };
}

/**
 * Each table's spans as a window's first pass bounds them, in order,
 * read from y-tiptap's projection of a copy (projecting deletes what
 * doesn't fit, and Hocus must load the document as stored).
 */
function windowSpans(doc: Y.Doc) {
  const budget = spanBudget();
  return tables(windowCopy(doc).shown).map((t) =>
    boundTableSpans(
      t.children.map((row) => row.children.map((cell) => cell.attrs)),
      budget,
    ),
  );
}

const tail = (n: number) => Array.from({ length: n }, () => ["r"]);
const big = { text: "a", colspan: 800, rowspan: 300 };
/** B: 100 by 200 over 199 rows, a cell short in its first row. */
const tableB = () =>
  table([{ text: "b", colspan: 100, rowspan: 200 }], ...tail(199));

/**
 * A (top-level block 1) above B (the last): `change` edits them in Yjs.
 * A whole, beside its 800 by 300 cell, spends most of the span budget
 * when shown.
 */
function docOf(
  a: JSONContent,
  change?: (a: Y.XmlElement, b: Y.XmlElement, root: Y.XmlFragment) => void,
) {
  const doc = stored(docWith(a, tableB()));
  const root = doc.getXmlFragment("default");
  change?.(root.get(1) as Y.XmlElement, root.get(2) as Y.XmlElement, root);
  return doc;
}

const row = (t: Y.XmlElement, r: number) => t.get(r) as Y.XmlElement;
const yText = (value: string, attributes?: Record<string, unknown>) => {
  const t = new Y.XmlText();
  t.insert(0, value, attributes);
  return t;
};
const paragraph = () => new Y.XmlElement("paragraph");
/** A Yjs element named `name` holding `children`. */
function el(
  name: string,
  attrs: Record<string, unknown> = {},
  ...children: (Y.XmlElement | Y.XmlText)[]
): Y.XmlElement {
  const out = new Y.XmlElement(name);
  for (const [key, value] of Object.entries(attrs))
    out.setAttribute(key, value as string);
  out.insert(0, children);
  return out;
}
/** `parent`'s content replaced by `children`. */
function hold(parent: Y.XmlElement, ...children: (Y.XmlElement | Y.XmlText)[]) {
  parent.delete(0, parent.length);
  parent.insert(0, children);
}
const lastTop = (doc: Y.Doc) => {
  const root = doc.getXmlFragment("default");
  return root.get(root.length - 1) as Y.XmlElement;
};

describe("fillRaggedTables", () => {
  const SHAPES: [string, JSONContent][] = [
    ["one-cell rows under a two-cell row", ragged(5)],
    ["only the first row short", table(["a"], ["b", "c"], ["d", "e"])],
    // `fixTable` would fill it at its start (#1023); `fillTable` doesn't.
    ["only the last row short", table(["a", "b"], ["c", "d"], ["e"])],
    [
      "a hole under a rowspan",
      table([{ text: "a", rowspan: 2 }, "b", "c"], ["d"], ["e", "f", "g"]),
    ],
    [
      "column widths that disagree",
      table(
        [{ text: "a", colwidth: [100] }, "b"],
        [{ text: "c", colwidth: [200] }, "d"],
      ),
    ],
    [
      "a header row above short rows",
      table(
        [
          { text: "h1", header: true },
          { text: "h2", header: true },
        ],
        ["a"],
      ),
    ],
    ["an empty row", table(["a", "b"], [], ["c", "d"])],
  ];

  for (const [name, shape] of SHAPES) {
    it(`fills ${name} as the editor does`, () => {
      const doc = stored(docWith(shape));
      const expected = editorFill(read(doc));
      const updates = recordUpdates(doc, () =>
        expect(fillRaggedTables(doc, ANY)).toMatchObject({
          filled: { tables: 1 },
          skipped: { tables: 0 },
        }),
      );
      expect(updates.map((u) => u.origin)).toEqual([TABLE_FILL_ORIGIN]);
      const after = read(doc);
      expect(after.toJSON()).toEqual(expected.toJSON());
      for (const t of tables(after))
        expect(TableMap.get(t).problems).toBeFalsy();
    });
  }

  it("fills a nested table and the table around it, under the server's client id", () => {
    const outer = table(["a", "b"], [], ["d"]);
    const row = outer.content?.[1];
    if (row)
      row.content = [
        { type: "tableCell", content: [table(["i", "j"], ["k"])] },
      ];
    const doc = stored(docWith(outer, ragged(3)));
    const before = Y.encodeStateVector(doc);
    const expected = editorFill(read(doc));
    const outcome = fillRaggedTables(doc, ANY);
    expect(outcome).toMatchObject({ status: "done", filled: { tables: 3 } });
    expect(read(doc).toJSON()).toEqual(expected.toJSON());
    // Every new struct is the server's.
    const written = Y.decodeStateVector(Y.encodeStateVector(doc)) as Map<
      number,
      number
    >;
    const was = Y.decodeStateVector(before) as Map<number, number>;
    const grew = [...written].filter(
      ([client, clock]) => clock > (was.get(client) ?? 0),
    );
    expect(grew.map(([client]) => client)).toEqual([doc.clientID]);
  });

  it("writes cells as y-tiptap writes a filled cell", () => {
    const doc = stored(docWith(table(["a", "b"], ["c"])));
    fillRaggedTables(doc, ANY);
    const row = (doc.getXmlFragment("default").get(1) as Y.XmlElement).get(
      1,
    ) as Y.XmlElement;
    const editorCell = new Y.Doc().getXmlFragment("x");
    prosemirrorToYXmlFragment(
      schema.nodes.tableRow.create(null, [
        schema.nodes.tableCell.createAndFill() as PMNode,
      ]),
      editorCell,
    );
    // The fragment holds the row's content: the cell.
    expect(row.get(1).toString()).toBe(editorCell.get(0).toString());
  });

  it("fills once: a second load finds nothing", () => {
    const doc = stored(docWith(ragged(10)));
    expect(fillRaggedTables(doc, ANY)).toMatchObject({
      filled: { tables: 1 },
    });
    const updates = recordUpdates(doc, () =>
      expect(fillRaggedTables(doc, ANY)).toEqual({
        status: "none",
      }),
    );
    expect(updates).toHaveLength(0);
  });

  it("leaves whole tables, documents without tables, and odd shapes alone", () => {
    for (const json of [
      docWith(),
      docWith(table(["a", "b"], ["c", "d"])),
      docWith(table([{ text: "a", colspan: 2 }], ["b", "c"])),
    ]) {
      const doc = stored(json);
      const updates = recordUpdates(doc, () =>
        expect(fillRaggedTables(doc, ANY)).toEqual({
          status: "none",
        }),
      );
      expect(updates).toHaveLength(0);
    }
    // A row holding a paragraph: not a table the editor would hold.
    const odd = stored(docWith(ragged(3)));
    const tableXml = odd.getXmlFragment("default").get(1) as Y.XmlElement;
    (tableXml.get(1) as Y.XmlElement).insert(0, [
      new Y.XmlElement("paragraph"),
    ]);
    expect(fillRaggedTables(odd, ANY)).toEqual({
      status: "none",
    });
    // No editor fragment at all.
    expect(fillRaggedTables(new Y.Doc(), ANY)).toEqual({
      status: "none",
    });
  });

  it("leaves a fill past one cell per row to the editor", () => {
    // Three cells above one-cell rows: two cells a row, an inflation of
    // what the rows cost to write (and the editor's shared fill budget).
    const wide = table(["a", "b", "c"], ["d"], ["e"]);
    const doc = stored(docWith(wide));
    expect(fillRaggedTables(doc, ANY)).toEqual({
      status: "none",
    });
    const mixed = stored(docWith(wide, ragged(3)));
    expect(fillRaggedTables(mixed, ANY)).toMatchObject({
      filled: { tables: 1, cells: 3 },
    });
    const after = tables(read(mixed));
    expect(TableMap.get(after[0]).problems).toBeTruthy();
    expect(TableMap.get(after[1]).problems).toBeFalsy();
  });

  it("leaves a table whose spans the editor narrows to the editor", () => {
    // A cell wider than any table may be, above short rows.
    const doc = stored(
      docWith(table([{ text: "wide", colspan: 5_000_000 }], ["b"], ["c"])),
    );
    const before = doc.getXmlFragment("default").toString();
    expect(fillRaggedTables(doc, ANY).status).toBe("none");
    expect(doc.getXmlFragment("default").toString()).toBe(before);
    // A span stored as text: the editor reads it, and decides.
    const textSpan = stored(
      docWith(table([{ text: "a", colspan: "2" }], ["b"])),
    );
    expect(fillRaggedTables(textSpan, ANY).status).toBe("none");
  });

  it("spends the span budget on what windows show of a table it leaves (#435)", () => {
    const nested = table(
      [{ text: "n", colspan: 800, rowspan: 300 }],
      ...tail(299),
    );
    const shapes: [string, Y.Doc][] = [
      ["whole", docOf(table([big, "z"], ...tail(299)))],
      [
        "a width it can't read",
        docOf(table([{ ...big, colwidth: "x" }, "z"], ...tail(299))),
      ],
      [
        "a paragraph in a row",
        docOf(table([big, "z"], ...tail(299)), (a) =>
          row(a, 1).insert(0, [paragraph()]),
        ),
      ],
      [
        "text in a row",
        docOf(table([big, "z"], ...tail(299)), (a) =>
          row(a, 1).insert(0, [yText("t")]),
        ),
      ],
      [
        "a paragraph between rows",
        docOf(table([big, "z"], ...tail(299)), (a) =>
          a.insert(1, [paragraph()]),
        ),
      ],
      [
        "text between rows",
        docOf(table([big, "z"], ...tail(299)), (a) =>
          a.insert(1, [yText("t")]),
        ),
      ],
      [
        "a cell with no block",
        docOf(table([big, "z"], ...tail(299)), (a) =>
          (row(a, 1).get(0) as Y.XmlElement).delete(0, 1),
        ),
      ],
      [
        "text in a cell",
        docOf(table([big, "z"], ...tail(299)), (a) =>
          (row(a, 1).get(0) as Y.XmlElement).insert(0, [yText("t")]),
        ),
      ],
      [
        "the wide cell with no block",
        docOf(table([big, "z"], ...tail(299)), (a) =>
          (row(a, 0).get(0) as Y.XmlElement).delete(0, 1),
        ),
      ],
      [
        "its only row dropped",
        docOf(table([big, "z"]), (a) => row(a, 0).insert(0, [paragraph()])),
      ],
      [
        "a wide table nested in a dropped row",
        docOf(
          {
            type: "table",
            content: [
              {
                type: "tableRow",
                content: [{ type: "tableCell", content: [nested] }],
              },
              { type: "tableRow", content: [cell("y")] },
            ],
          },
          (a) => row(a, 0).insert(0, [paragraph()]),
        ),
      ],
    ];
    const outcomes = new Set<boolean>();
    for (const [name, doc] of shapes) {
      const spans = windowSpans(doc);
      const b = spans[spans.length - 1][0][0];
      const keeps = b.colspan === 100 && b.rowspan === 200;
      outcomes.add(keeps);
      const before = doc.getXmlFragment("default").get(1).toString();
      const outcome = fillRaggedTables(doc, ANY);
      // B's first row is a cell short: Hocus fills it exactly when every
      // window keeps B's spans, and touches no other table.
      expect({ name, status: outcome.status }).toEqual({
        name,
        status: keeps ? "done" : "none",
      });
      expect({
        name,
        a: doc.getXmlFragment("default").get(1).toString(),
      }).toEqual({
        name,
        a: before,
      });
    }
    expect([...outcomes].sort()).toEqual([false, true]);
  });

  it("fills B exactly when windows keep its spans and show it as stored (#450)", () => {
    const bigCell = (a: Y.XmlElement) => row(a, 0).get(0) as Y.XmlElement;
    const listItem = () => el("listItem", {}, paragraph());
    const embed = () => {
      const t = new Y.XmlText();
      t.insertEmbed(0, { image: "x" });
      return t;
    };
    /** A moved into a new `name` block that first holds `before`. */
    const wrapA =
      (name: string, ...before: Y.XmlText[]) =>
      (a: Y.XmlElement, _b: Y.XmlElement, root: Y.XmlFragment) => {
        const moved = a.clone();
        root.delete(1, 1);
        root.insert(1, [el(name, {}, ...before, moved)]);
      };
    const A = table([big, "z"], ...tail(299));
    type Change = (
      a: Y.XmlElement,
      b: Y.XmlElement,
      root: Y.XmlFragment,
    ) => void;
    /** Shapes from the issue where windows keep B and Hocus never filled it. */
    const keptB: [string, Change][] = [
      [
        "A's big cell holds only a listItem",
        (a) => hold(bigCell(a), listItem()),
      ],
      [
        "A's big cell holds a paragraph inside a paragraph",
        (a) => hold(bigCell(a), el("paragraph", {}, paragraph())),
      ],
      [
        "A's big cell holds a paragraph and a listItem",
        (a) => hold(bigCell(a), paragraph(), listItem()),
      ],
      [
        "A's big cell holds a hardBreak",
        (a) => hold(bigCell(a), el("hardBreak")),
      ],
      [
        "A's big cell holds a heading holding a paragraph",
        (a) => hold(bigCell(a), el("heading", { level: 2 }, paragraph())),
      ],
      [
        "A's big cell holds only text with a mark the schema lacks",
        (a) => hold(bigCell(a), yText("t", { mystery: true })),
      ],
      ["A inside a top-level paragraph", wrapA("paragraph")],
      [
        "A inside a blockquote that also holds stray text",
        wrapA("blockquote", yText("t")),
      ],
      [
        "an empty text in B's row, A's big cell dropped",
        (a, b) => {
          hold(bigCell(a), listItem());
          row(b, 1).insert(0, [new Y.XmlText()]);
        },
      ],
      [
        "an empty text between B's rows, A's big cell dropped",
        (a, b) => {
          hold(bigCell(a), listItem());
          b.insert(1, [new Y.XmlText()]);
        },
      ],
    ];
    /** Shapes where windows show A, so it narrows B, or drop part of B: left. */
    const other: [string, Change][] = [
      [
        "an unknown element beside A's big cell",
        (a) => row(a, 0).insert(1, [el("mystery")]),
      ],
      [
        "text with a mark the schema lacks beside A's big cell",
        (a) => row(a, 0).insert(1, [yText("t", { mystery: true })]),
      ],
      ["an embed beside A's big cell", (a) => row(a, 0).insert(1, [embed()])],
      [
        "an unknown element in A's row",
        (a) => row(a, 1).insert(0, [el("mystery")]),
      ],
      [
        "an unknown element between A's rows",
        (a) => a.insert(1, [el("mystery")]),
      ],
      [
        "an unknown element beside the big cell's paragraph",
        (a) => bigCell(a).insert(1, [el("mystery")]),
      ],
      [
        "text with a mark the schema lacks in A's row",
        (a) => row(a, 1).insert(0, [yText("t", { mystery: true })]),
      ],
      ["an embed in A's row", (a) => row(a, 1).insert(0, [embed()])],
      [
        "A's big cell holds a paragraph and text with an unknown mark",
        (a) => bigCell(a).insert(1, [yText("t", { mystery: true })]),
      ],
      [
        "an unknown element in B's row, A's big cell dropped",
        (a, b) => {
          hold(bigCell(a), listItem());
          row(b, 1).insert(0, [el("mystery")]);
        },
      ],
    ];
    /**
     * What windows and Hocus decide about B: windows fill it (B kept and
     * shown as stored), Hocus fills it, A as it was, B whole after.
     */
    const decide = ([name, change]: [string, Change]) => {
      const doc = docOf(A, change);
      const spans = windowSpans(doc);
      const b = spans[spans.length - 1][0][0];
      const keeps = b.colspan === 100 && b.rowspan === 200;
      // A window shows B as stored when projecting drops nothing of it.
      const asStored =
        lastTop(windowCopy(doc).copy).toString() === lastTop(doc).toString();
      const beforeA = doc.getXmlFragment("default").get(1).toString();
      const filled = fillRaggedTables(doc, ANY).status === "done";
      const shown = tables(windowCopy(doc).shown);
      return {
        name,
        windows: keeps && asStored,
        filled,
        aAsStored: doc.getXmlFragment("default").get(1).toString() === beforeA,
        bWhole: !filled || !TableMap.get(shown[shown.length - 1]).problems,
      };
    };
    const expected =
      (windows: boolean) =>
      ([name]: [string, Change]) => ({
        name,
        windows,
        filled: windows,
        aAsStored: true,
        bWhole: true,
      });
    expect(keptB.map(decide)).toEqual(keptB.map(expected(true)));
    expect(other.map(decide)).toEqual(other.map(expected(false)));
  });

  it("leaves a table whose short rows come from a cell windows drop (#450)", () => {
    // Cell b holds only a listItem: windows drop it, so the table is whole.
    const doc = stored(docWith(table(["a", "b"], ...tail(1000))));
    const t = doc.getXmlFragment("default").get(1) as Y.XmlElement;
    hold(row(t, 0).get(1) as Y.XmlElement, el("listItem", {}, paragraph()));
    const [shown] = tables(windowCopy(doc).shown);
    expect(TableMap.get(shown).problems).toBeFalsy();
    const bytes = Y.encodeStateAsUpdate(doc).byteLength;
    expect(fillRaggedTables(doc, { schema, maxDocBytes: ROOMY })).toEqual({
      status: "none",
    });
    expect(Y.encodeStateAsUpdate(doc).byteLength).toBe(bytes);
  });

  it("skips a fill past its share of the room under the cap, writing nothing", () => {
    const doc = stored(docWith(ragged(2000)));
    const docBytes = Y.encodeStateAsUpdate(doc).byteLength;
    const estimatedBytes = 2000 * TABLE_FILL_CELL_BYTES;
    // Room for the fill, but not twice over.
    const maxDocBytes = docBytes + estimatedBytes * 2 - 2;
    const updates = recordUpdates(doc, () =>
      expect(
        fillRaggedTables(doc, { schema, maxDocBytes, minFillBytes: 0 }),
      ).toEqual({
        status: "done",
        filled: { tables: 0, cells: 0, estimatedBytes: 0 },
        skipped: { tables: 1, cells: 2000, estimatedBytes },
        limitBytes: estimatedBytes - 1,
        docBytes,
      }),
    );
    expect(updates).toHaveLength(0);
    expect(
      fillRaggedTables(doc, {
        schema,
        maxDocBytes: maxDocBytes + 2,
        minFillBytes: 0,
      }),
    ).toMatchObject({ filled: { tables: 1 }, skipped: { tables: 0 } });
  });

  it("fills the tables that fit and skips only the one past what is left (#435)", () => {
    // A small table, one too large for the room, then another small one.
    const doc = stored(docWith(ragged(3), ragged(2000), ragged(5)));
    const docBytes = Y.encodeStateAsUpdate(doc).byteLength;
    const maxDocBytes = docBytes + 2 * 1000 * TABLE_FILL_CELL_BYTES;
    const outcome = fillRaggedTables(doc, {
      schema,
      maxDocBytes,
      minFillBytes: 0,
    });
    expect(outcome).toMatchObject({
      status: "done",
      filled: {
        tables: 2,
        cells: 8,
        estimatedBytes: 8 * TABLE_FILL_CELL_BYTES,
      },
      skipped: {
        tables: 1,
        cells: 2000,
        estimatedBytes: 2000 * TABLE_FILL_CELL_BYTES,
      },
    });
    const [small, large, last] = tables(read(doc));
    expect(TableMap.get(small).problems).toBeFalsy();
    expect(TableMap.get(large).problems).toBeTruthy();
    expect(TableMap.get(last).problems).toBeFalsy();
  });

  it("fills a table whose width a row below the first sets", () => {
    // No window writes cells into a stored ragged table any more (#423),
    // so a row wider than the rest is a ragged table like any other.
    for (const shape of [
      table(["a"], ["b", "c"], ["d", "e"], ["f", "g"]),
      table(["a", "b"], ["r0", ""], ["r1", "typed", ""], ["r2", ""]),
      ragged(20),
    ])
      expect(fillRaggedTables(stored(docWith(shape)), ANY)).toMatchObject({
        filled: { tables: 1 },
      });
  });

  it("estimates no less than it writes, at 14,000 rows and with late clocks", () => {
    for (const rows of [1, 100, 14_000]) {
      const doc = stored(docWith(ragged(rows)));
      // Clocks past 2^21 write wider numbers.
      const filler = doc.getText("filler");
      for (let i = 0; i < 40; i += 1) filler.insert(0, "x".repeat(60_000));
      let outcome: ReturnType<typeof fillRaggedTables> | undefined;
      const updates = recordUpdates(doc, () => {
        outcome = fillRaggedTables(doc, ANY);
      });
      expect(updates).toHaveLength(1);
      const [{ bytes }] = updates;
      expect(outcome).toMatchObject({ filled: { cells: rows } });
      if (outcome?.status !== "done") throw new Error("not filled");
      const { estimatedBytes } = outcome.filled;
      expect(estimatedBytes).toBeGreaterThanOrEqual(bytes);
      // Not wildly over, either.
      if (rows > 1) expect(estimatedBytes).toBeLessThan(bytes * 1.5);
    }
  });
});

describe("Hocus's load fill (createLoadFill)", () => {
  /** A load fill whose logs are recorded. */
  function recorded(fill?: typeof fillRaggedTables) {
    const infos: string[] = [];
    const events: [string, Record<string, unknown>][] = [];
    const load = createLoadFill(
      {
        info: (message) => infos.push(message),
        event: (name, payload) => events.push([name, payload]),
      },
      fill,
    );
    return { load, infos, events };
  }

  it("logs a fill, and a skip once per document", async () => {
    const { load, infos, events } = recorded();
    // 1,000 short rows: past the windows' 64 KiB, so Hocus's.
    const filled = stored(docWith(ragged(1000)));
    await load(filled, "filled", 1 << 26);
    expect(infos).toEqual([
      '[hocus] filled 1000 cell(s) in 1 ragged table(s) in "filled"',
    ]);
    for (let i = 0; i < 2; i += 1) {
      const doc = stored(docWith(ragged(1000)));
      await load(doc, "tight", Y.encodeStateAsUpdate(doc).byteLength + 1000);
    }
    expect(
      events.map(([name, payload]) => [name, payload.documentName]),
    ).toEqual([["table_fill_skipped", "tight"]]);
  });

  it("loads the document as stored when the fill throws, logged once and without content", async () => {
    const { load, infos, events } = recorded(() => {
      throw new RangeError("Index 1 out of range for <tableRow(secret)>");
    });
    const doc = stored(docWith(ragged(1000)));
    const before = doc.getXmlFragment("default").toString();
    // Every load of the document gets through; the first is logged.
    await load(doc, "broken", 1 << 26);
    await load(doc, "broken", 1 << 26);
    await load(doc, "other", 1 << 26);
    expect(doc.getXmlFragment("default").toString()).toBe(before);
    expect(infos).toEqual([]);
    expect(events).toEqual([
      [
        "table_fill_failed",
        { documentName: "broken", maxDocBytes: 1 << 26, error: "RangeError" },
      ],
      [
        "table_fill_failed",
        { documentName: "other", maxDocBytes: 1 << 26, error: "RangeError" },
      ],
    ]);
    expect(JSON.stringify(events)).not.toContain("secret");
  });

  it("loads the editor's schema once, and only for a document with a table", async () => {
    let loads = 0;
    const load = createLoadFill(
      { info: () => {}, event: () => {} },
      fillRaggedTables,
      async () => {
        loads += 1;
        return schema;
      },
    );
    await load(stored(docWith()), "no-table", 1 << 26);
    await load(new Y.Doc(), "no-fragment", 1 << 26);
    expect(loads).toBe(0);
    await load(stored(docWith(ragged(1000))), "a", 1 << 26);
    await load(stored(docWith(ragged(1000))), "b", 1 << 26);
    expect(loads).toBe(1);
  });

  it("loads the document as stored when the schema fails to load", async () => {
    const events: [string, Record<string, unknown>][] = [];
    const load = createLoadFill(
      {
        info: () => {},
        event: (name, payload) => events.push([name, payload]),
      },
      fillRaggedTables,
      () => Promise.reject(new TypeError("no module")),
    );
    const doc = stored(docWith(ragged(1000)));
    const before = doc.getXmlFragment("default").toString();
    await load(doc, "a", 1 << 26);
    expect(doc.getXmlFragment("default").toString()).toBe(before);
    expect(events).toEqual([
      [
        "table_fill_failed",
        { documentName: "a", maxDocBytes: 1 << 26, error: "TypeError" },
      ],
    ]);
  });

  it("tries the schema import again after it fails", async () => {
    let loads = 0;
    const load = createLoadFill(
      { info: () => {}, event: () => {} },
      fillRaggedTables,
      async () => {
        loads += 1;
        if (loads === 1) throw new TypeError("no module");
        return schema;
      },
    );
    await load(stored(docWith(ragged(1000))), "a", 1 << 26);
    const doc = stored(docWith(ragged(1000)));
    const before = doc.getXmlFragment("default").toString();
    await load(doc, "b", 1 << 26);
    expect(loads).toBe(2);
    expect(doc.getXmlFragment("default").toString()).not.toBe(before);
  });
});

describe("table fill skip log", () => {
  it("logs each document once, and forgets every name when full", () => {
    const log = createTableFillSkipLog(2);
    expect(log.first("a")).toBe(true);
    expect(log.first("a")).toBe(false);
    expect(log.first("b")).toBe(true);
    // Full: starts over.
    expect(log.first("c")).toBe(true);
    expect(log.first("a")).toBe(true);
    expect(log.first("c")).toBe(false);
  });
});

describe("table fill size", () => {
  it("counts cells and attribute fixes", () => {
    expect(fillBytes({ cells: 0, patched: 0 })).toBe(0);
    expect(fillBytes({ cells: 10, patched: 0 })).toBe(
      10 * TABLE_FILL_CELL_BYTES,
    );
    const fill = fillTable(
      schema.nodeFromJSON(
        table(
          [{ text: "a", colwidth: [100] }, "b"],
          [{ text: "c", colwidth: [200] }],
        ),
      ),
    );
    expect(fill).toMatchObject({ cells: 1, patched: 1 });
  });

  it("allows a share of the room left under the cap, and none past it", () => {
    expect(tableFillLimit(0, 1000)).toBe(1000 * TABLE_FILL_HEADROOM_SHARE);
    expect(tableFillLimit(600, 1000)).toBe(400 * TABLE_FILL_HEADROOM_SHARE);
    expect(tableFillLimit(1000, 1000)).toBe(0);
    expect(tableFillLimit(1500, 1000)).toBe(0);
  });
});

describe("the editor's share (#423)", () => {
  /** Rows whose fill is exactly `bytes` or the most under it. */
  const rowsFor = (bytes: number) => Math.floor(bytes / TABLE_FILL_CELL_BYTES);

  it("leaves a fill of up to TABLE_FILL_CLIENT_MAX_BYTES to the editor, and fills a larger one", () => {
    const most = rowsFor(TABLE_FILL_CLIENT_MAX_BYTES);
    const small = stored(docWith(ragged(most)));
    expect(
      fillBytes(fillSize(tables(read(small))[0]) ?? { cells: 0, patched: 0 }),
    ).toBeLessThanOrEqual(TABLE_FILL_CLIENT_MAX_BYTES);
    const updates = recordUpdates(small, () =>
      expect(fillRaggedTables(small, { schema, maxDocBytes: ROOMY })).toEqual({
        status: "none",
      }),
    );
    expect(updates).toHaveLength(0);
    const large = stored(docWith(ragged(most + 1)));
    expect(
      fillRaggedTables(large, { schema, maxDocBytes: ROOMY }),
    ).toMatchObject({
      filled: { tables: 1, cells: most + 1 },
    });
  });

  it("sizes new cells' column widths as the editor does: 682 rows left, 683 filled", () => {
    // The review's probe: 680 rows read 65,280 B in a window (it fills)
    // and 97,920 B here with the widths `fillTable` sets (Hocus filled too).
    const widths = (rows: number) =>
      table(
        [
          { text: "a", colwidth: [100] },
          { text: "b", colwidth: [200] },
        ],
        ...Array.from({ length: rows }, () => [{ text: "c", colwidth: [100] }]),
      );
    for (const rows of [680, 682]) {
      const doc = stored(docWith(widths(rows)));
      const raw = tables(read(doc))[0];
      expect(fillBytes(fillSize(raw) ?? { cells: 0, patched: 0 })).toBe(
        rows * TABLE_FILL_CELL_BYTES,
      );
      expect(fillTable(raw)).toMatchObject({ cells: rows, patched: rows });
      expect(fillRaggedTables(doc, { schema, maxDocBytes: ROOMY })).toEqual({
        status: "none",
      });
    }
    const large = stored(docWith(widths(683)));
    expect(
      fillRaggedTables(large, { schema, maxDocBytes: ROOMY }),
    ).toMatchObject({
      filled: {
        tables: 1,
        cells: 683,
        // The room counts what is written: cells and their widths.
        estimatedBytes:
          683 * TABLE_FILL_CELL_BYTES + 683 * TABLE_FILL_PATCH_BYTES,
      },
    });
  });

  it("fills only past its lower bound: T - 1 fills, T and T + 1 don't", () => {
    const shape = docWith(ragged(40));
    const bytes = 40 * TABLE_FILL_CELL_BYTES;
    const outcome = (minFillBytes: number) =>
      fillRaggedTables(stored(shape), {
        schema,
        maxDocBytes: ROOMY,
        minFillBytes,
      });
    expect(outcome(bytes - 1)).toMatchObject({ filled: { tables: 1 } });
    expect(outcome(bytes)).toEqual({ status: "none" });
    expect(outcome(bytes + 1)).toEqual({ status: "none" });
  });

  it("reads the size the editor reads: one table, never both", () => {
    // Every shape of the fill tests: the editor leaves exactly the tables
    // Hocus fills.
    for (const shape of [
      ragged(5),
      table(["a"], ["b", "c"], ["d", "e"]),
      table([{ text: "a", rowspan: 2 }, "b", "c"], ["d"], ["e", "f", "g"]),
      table(
        [{ text: "a", colwidth: [100] }, "b"],
        [{ text: "c", colwidth: [200] }, "d"],
      ),
      // New cells that take a column width: `fillTable` sets it, `fillSize`
      // leaves it out, here and in the editor.
      table(
        [
          { text: "a", colwidth: [100] },
          { text: "b", colwidth: [200] },
        ],
        ...Array.from({ length: 5 }, () => [{ text: "c", colwidth: [100] }]),
      ),
    ]) {
      const raw = tables(read(stored(docWith(shape))))[0];
      const size = fillSize(raw);
      if (!size) throw new Error("not ragged");
      const bytes = fillBytes(size);
      for (const limit of [bytes - 1, bytes, bytes + 1]) {
        const hocus = fillRaggedTables(stored(docWith(shape)), {
          schema,
          maxDocBytes: ROOMY,
          minFillBytes: limit,
        });
        const editorLeaves = isLargeFill(raw, limit);
        expect(hocus.status === "done").toBe(editorLeaves);
      }
    }
  });

  it("estimates without filling, as the fill counts", () => {
    const raw = tables(read(stored(docWith(ragged(30)))))[0];
    expect(fillSize(raw)).toEqual({ cells: 30, patched: 0, ragged: true });
    const fill = fillTable(raw);
    expect(fill && { cells: fill.cells, patched: fill.patched }).toEqual({
      cells: 30,
      patched: 0,
    });
    const whole = tables(read(stored(docWith(table(["a"], ["b"])))))[0];
    expect(fillSize(whole)).toBeNull();
    expect(isLargeFill(whole, 0)).toBe(false);
  });
});
