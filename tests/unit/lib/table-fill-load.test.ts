/**
 * Hocus fills ragged tables once when a document loads (#423,
 * `lib/table-fill-load.ts`), with the editor's own `fillTable`, within a
 * share of the room under the size cap.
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
import { fillTable } from "@/lib/table-fill";
import {
  fillBytes,
  fillRaggedTables,
  TABLE_FILL_CELL_BYTES,
  TABLE_FILL_HEADROOM_SHARE,
  TABLE_FILL_ORIGIN,
  tableFillLimit,
} from "@/lib/table-fill-load";

const schema = getHeadlessSchema();
const ROOMY = 64 * 1024 * 1024;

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

describe("fillRaggedTables", () => {
  const SHAPES: [string, JSONContent][] = [
    ["one-cell rows under a two-cell row", ragged(5)],
    ["only the first row short", table(["a"], ["b", "c"], ["d", "e"])],
    // `fixTable` fills the last short row at its start (#1023).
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
        expect(fillRaggedTables(doc, { maxDocBytes: ROOMY }).status).toBe(
          "filled",
        ),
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
    const outcome = fillRaggedTables(doc, { maxDocBytes: ROOMY });
    expect(outcome).toMatchObject({ status: "filled", tables: 3 });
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
    fillRaggedTables(doc, { maxDocBytes: ROOMY });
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
    expect(fillRaggedTables(doc, { maxDocBytes: ROOMY }).status).toBe("filled");
    const updates = recordUpdates(doc, () =>
      expect(fillRaggedTables(doc, { maxDocBytes: ROOMY })).toEqual({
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
        expect(fillRaggedTables(doc, { maxDocBytes: ROOMY })).toEqual({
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
    expect(fillRaggedTables(odd, { maxDocBytes: ROOMY })).toEqual({
      status: "none",
    });
    // No editor fragment at all.
    expect(fillRaggedTables(new Y.Doc(), { maxDocBytes: ROOMY })).toEqual({
      status: "none",
    });
  });

  it("leaves a fill past one cell per row to the editor", () => {
    // Three cells above one-cell rows: two cells a row, an inflation of
    // what the rows cost to write (and the editor's shared fill budget).
    const wide = table(["a", "b", "c"], ["d"], ["e"]);
    const doc = stored(docWith(wide));
    expect(fillRaggedTables(doc, { maxDocBytes: ROOMY })).toEqual({
      status: "none",
    });
    const mixed = stored(docWith(wide, ragged(3)));
    expect(fillRaggedTables(mixed, { maxDocBytes: ROOMY })).toMatchObject({
      status: "filled",
      tables: 1,
      cells: 3,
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
    expect(fillRaggedTables(doc, { maxDocBytes: ROOMY }).status).toBe("none");
    expect(doc.getXmlFragment("default").toString()).toBe(before);
    // A span stored as text: the editor reads it, and decides.
    const textSpan = stored(
      docWith(table([{ text: "a", colspan: "2" }], ["b"])),
    );
    expect(fillRaggedTables(textSpan, { maxDocBytes: ROOMY }).status).toBe(
      "none",
    );
  });

  it("skips a fill past its share of the room under the cap, writing nothing", () => {
    const doc = stored(docWith(ragged(2000)));
    const docBytes = Y.encodeStateAsUpdate(doc).byteLength;
    const estimatedBytes = 2000 * TABLE_FILL_CELL_BYTES;
    // Room for the fill, but not twice over.
    const maxDocBytes = docBytes + estimatedBytes * 2 - 2;
    const updates = recordUpdates(doc, () =>
      expect(fillRaggedTables(doc, { maxDocBytes })).toEqual({
        status: "skipped",
        tables: 1,
        cells: 2000,
        estimatedBytes,
        limitBytes: estimatedBytes - 1,
        docBytes,
      }),
    );
    expect(updates).toHaveLength(0);
    expect(fillRaggedTables(doc, { maxDocBytes: maxDocBytes + 2 }).status).toBe(
      "filled",
    );
  });

  it("estimates no less than it writes, at 14,000 rows and with late clocks", () => {
    for (const rows of [1, 100, 14_000]) {
      const doc = stored(docWith(ragged(rows)));
      // Clocks past 2^21 write wider numbers.
      const filler = doc.getText("filler");
      for (let i = 0; i < 40; i += 1) filler.insert(0, "x".repeat(60_000));
      let outcome: ReturnType<typeof fillRaggedTables> | undefined;
      const updates = recordUpdates(doc, () => {
        outcome = fillRaggedTables(doc, { maxDocBytes: ROOMY });
      });
      expect(updates).toHaveLength(1);
      const [{ bytes }] = updates;
      expect(outcome).toMatchObject({ status: "filled", cells: rows });
      if (outcome?.status !== "filled") throw new Error("not filled");
      expect(outcome.estimatedBytes).toBeGreaterThanOrEqual(bytes);
      // Not wildly over, either.
      if (rows > 1) expect(outcome.estimatedBytes).toBeLessThan(bytes * 1.5);
    }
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
