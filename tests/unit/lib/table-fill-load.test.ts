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
  createTableFillSkipLog,
  fillRaggedTables,
  TABLE_FILL_HEADROOM_SHARE,
  TABLE_FILL_ORIGIN,
  tableFillLimit,
} from "@/lib/table-fill-load";

const schema = getHeadlessSchema();
const ROOMY = 64 * 1024 * 1024;
/** Room to spare, and every fill large enough for Hocus. */
const ANY = { maxDocBytes: ROOMY, minFillBytes: 0 };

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

  it("skips a fill past its share of the room under the cap, writing nothing", () => {
    const doc = stored(docWith(ragged(2000)));
    const docBytes = Y.encodeStateAsUpdate(doc).byteLength;
    const estimatedBytes = 2000 * TABLE_FILL_CELL_BYTES;
    // Room for the fill, but not twice over.
    const maxDocBytes = docBytes + estimatedBytes * 2 - 2;
    const updates = recordUpdates(doc, () =>
      expect(fillRaggedTables(doc, { maxDocBytes, minFillBytes: 0 })).toEqual({
        status: "done",
        filled: { tables: 0, cells: 0, estimatedBytes: 0 },
        skipped: { tables: 1, cells: 2000, estimatedBytes },
        limitBytes: estimatedBytes - 1,
        docBytes,
      }),
    );
    expect(updates).toHaveLength(0);
    expect(
      fillRaggedTables(doc, { maxDocBytes: maxDocBytes + 2, minFillBytes: 0 }),
    ).toMatchObject({ filled: { tables: 1 }, skipped: { tables: 0 } });
  });

  it("fills the tables that fit and skips only the one past what is left (#435)", () => {
    // A small table, one too large for the room, then another small one.
    const doc = stored(docWith(ragged(3), ragged(2000), ragged(5)));
    const docBytes = Y.encodeStateAsUpdate(doc).byteLength;
    const maxDocBytes = docBytes + 2 * 1000 * TABLE_FILL_CELL_BYTES;
    const outcome = fillRaggedTables(doc, { maxDocBytes, minFillBytes: 0 });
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
      expect(fillRaggedTables(small, { maxDocBytes: ROOMY })).toEqual({
        status: "none",
      }),
    );
    expect(updates).toHaveLength(0);
    const large = stored(docWith(ragged(most + 1)));
    expect(fillRaggedTables(large, { maxDocBytes: ROOMY })).toMatchObject({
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
      expect(fillRaggedTables(doc, { maxDocBytes: ROOMY })).toEqual({
        status: "none",
      });
    }
    const large = stored(docWith(widths(683)));
    expect(fillRaggedTables(large, { maxDocBytes: ROOMY })).toMatchObject({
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
      fillRaggedTables(stored(shape), { maxDocBytes: ROOMY, minFillBytes });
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
