/**
 * Ragged tables (rows short of cells, as a collaborator's raw Yjs write
 * leaves them), #415 and #423.
 *
 * prosemirror-tables' `fixTables` fills a ragged table with a step per
 * short row: 14 s at 14,000 rows. `TableSpanGuard` fills one the way
 * `fixTable` would (`fillTable`), at each row's end, as one replace step,
 * cached per raw table. It fills only with a local change in the table,
 * or the caret placed in it, so the fill reaches Yjs with that change and
 * ProseMirror never shows cells Yjs lacks (#423: a shown fill mapped
 * positions past it wrong, and windows wrote it with their next edit, two
 * at once). A table whose fill is past `maxFillBytes` is never filled in a
 * window: it shows as stored, its layout locked (`table-lock.ts`), until
 * Hocus fills it on a later load (`lib/table-fill-load.ts`).
 */
import { afterEach, describe, expect, it, spyOn } from "bun:test";

import { Editor, type JSONContent } from "@tiptap/core";
import { Fragment, type Node as PMNode, Slice } from "@tiptap/pm/model";
import {
  EditorState,
  NodeSelection,
  Plugin,
  TextSelection,
} from "@tiptap/pm/state";
import {
  CellSelection,
  columnResizingPluginKey,
  fixTables,
  fixTablesKey,
} from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";
import {
  absolutePositionToRelativePosition,
  type ProsemirrorBinding,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
  yUndoPluginKey,
} from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { pasteCells } from "@/extensions/table-span/table-lock";
import { isLockedTable } from "@/extensions/table-span/table-span-guard";
import { getHeadlessSchema } from "@/lib/headless/headless-schema";
import { addMessages, setUiLocale } from "@/lib/i18n/t-core";
import {
  fillBytes,
  fillSize,
  fillTable,
  isRagged,
  TABLE_FILL_CELL_BYTES,
  TABLE_FILL_CLIENT_MAX_BYTES,
  TABLE_FILL_PATCH_BYTES,
} from "@/lib/table-fill";
import { fillRaggedTables } from "@/lib/table-fill-load";
import {
  type CellSpec,
  cell,
  docWith,
  extensionsFor,
  firstTable,
  paragraph,
  ragged,
  random,
  schema,
  seeded,
  table,
} from "@/tests/helpers/table-fill-editor";
import { budget } from "@/tests/helpers/time-budget";

const HEADLESS = getHeadlessSchema();

/** Each row's cell count, as `doc`'s first table holds it. */
const rowWidths = (doc: PMNode) =>
  firstTable(doc).children.map((row) => row.childCount);

/** Each row's cell count, as Yjs holds the first table. */
const yRowWidths = (ydoc: Y.Doc) => {
  const tableXml = ydoc
    .getXmlFragment("default")
    .toArray()
    .find((el) => (el as Y.XmlElement).nodeName === "table") as Y.XmlElement;
  return tableXml.toArray().map((row) => (row as Y.XmlElement).length);
};

const whole = (widths: number[]) => widths.every((n) => n === widths[0]);

/**
 * `json`'s first table as prosemirror-tables' `fixTables` leaves it, but
 * with each row's new cells at its end: `fixTables` puts them at the
 * start of the last short row when it is the only one or right after the
 * first (prosemirror-tables #1023), and `fillTable` never does. Every raw
 * cell holds text, so a row starting with an empty cell was filled at its
 * start.
 */
function fixedByProsemirrorTables(json: JSONContent): PMNode {
  const state = EditorState.create({ doc: schema().nodeFromJSON(json) });
  const tr = fixTables(state);
  const raw = firstTable(state.doc);
  const fixed = firstTable(tr ? state.apply(tr).doc : state.doc);
  const rows = fixed.children.map((row, i) => {
    const add = row.childCount - raw.child(i).childCount;
    if (add === 0 || row.child(0).textContent !== "") return row;
    const cells = row.children;
    return row.copy(
      Fragment.fromArray([...cells.slice(add), ...cells.slice(0, add)]),
    );
  });
  return fixed.copy(Fragment.fromArray(rows));
}

describe("fillTable", () => {
  const SHAPES: [string, JSONContent][] = [
    ["one-cell rows under a two-cell row", ragged(5)],
    ["only the first row short", table(["a"], ["b", "c"], ["d", "e"])],
    ["only the last row short", table(["a", "b"], ["c", "d"], ["e"])],
    [
      "the first two rows short",
      table(["a"], ["b"], ["c", "d", "e"], ["f", "g", "h"]),
    ],
    [
      "a hole under a rowspan",
      table([{ text: "a", rowspan: 2 }, "b", "c"], ["d"], ["e", "f", "g"]),
    ],
    [
      "a colspan colliding with a rowspan",
      table([{ text: "a", rowspan: 2 }, "b"], [{ text: "c", colspan: 3 }]),
    ],
    [
      "a rowspan past the last row",
      table([{ text: "a", rowspan: 5 }, "b"], ["c"]),
    ],
    [
      "column widths that disagree",
      table(
        [{ text: "a", colwidth: [100] }, "b"],
        [{ text: "c", colwidth: [200] }],
      ),
    ],
    [
      "header rows",
      table(
        [
          { text: "h", header: true },
          { text: "i", header: true },
        ],
        [{ text: "j", header: true }],
      ),
    ],
  ];

  for (const [name, json] of SHAPES) {
    it(`${name}: fills as fixTables does, at each row's end, as sized`, () => {
      const raw = schema().nodeFromJSON(json);
      const fill = fillTable(raw);
      if (!fill) throw new Error("expected a fill");
      expect(fill.table.toJSON()).toEqual(
        fixedByProsemirrorTables(docWith(json)).toJSON(),
      );
      expect(fillSize(raw)).toEqual({
        cells: fill.cells,
        patched: fill.patched,
        ragged: true,
      });
    });
  }

  it("random ragged tables with spans fill as fixTables does, at each row's end, as sized", () => {
    const pick = random(415);
    let filled = 0;
    for (let n = 0; n < 300; n += 1) {
      const rows = Array.from({ length: 1 + pick(6) }, () =>
        Array.from({ length: 1 + pick(4) }, (): CellSpec => {
          const spec: CellSpec = { text: "x" };
          if (pick(5) === 0) spec.colspan = 1 + pick(3);
          if (pick(5) === 0) spec.rowspan = 1 + pick(3);
          return spec;
        }),
      );
      const json = table(...rows);
      const raw = schema().nodeFromJSON(json);
      const fill = fillTable(raw);
      const expected = fixedByProsemirrorTables(docWith(json));
      expect((fill?.table ?? raw).toJSON()).toEqual(expected.toJSON());
      expect(fillSize(raw)).toEqual(
        fill && { cells: fill.cells, patched: fill.patched, ragged: true },
      );
      if (fill) filled += 1;
    }
    expect(filled).toBeGreaterThan(100);
  });

  it("leaves a whole table alone", () => {
    const raw = schema().nodeFromJSON(table(["a", "b"]));
    expect(fillTable(raw)).toBeNull();
    expect(fillSize(raw)).toBeNull();
  });

  it("sizes a fill by cells and fixes, without building it", () => {
    const raw = schema().nodeFromJSON(ragged(30));
    expect(fillSize(raw)).toEqual({ cells: 30, patched: 0, ragged: true });
    expect(fillBytes({ cells: 30, patched: 2 })).toBe(
      30 * TABLE_FILL_CELL_BYTES + 2 * 48,
    );
  });

  it("sets a new cell's column width in the same fill, so one fill leaves the table whole", () => {
    // Column 4's width shows on the middle row only once it has a cell
    // there: `fixTables` sets it a pass later.
    const raw = schema().nodeFromJSON(
      table(
        ["a", "b", "c", { text: "d", colspan: 2, colwidth: [0, 112] }],
        ["e", "f", "g", "h"],
        ["i", "j", { text: "k", colspan: 2 }, { text: "l", colwidth: [112] }],
      ),
    );
    expect(fillSize(raw)).toEqual({ cells: 1, patched: 0, ragged: true });
    const fill = fillTable(raw);
    if (!fill) throw new Error("expected a fill");
    expect(fillSize(fill.table)).toBeNull();
    expect(fill.table.child(1).lastChild?.attrs.colwidth).toEqual([112]);
    expect([fill.cells, fill.patched]).toEqual([1, 1]);
  });

  it("counts column widths that disagree as a fill, not as a ragged shape", () => {
    const raw = schema().nodeFromJSON(
      table([{ text: "a", colwidth: [100] }, "b"], ["c", "d"]),
    );
    expect(fillSize(raw)).toEqual({ cells: 0, patched: 1, ragged: false });
    expect(isRagged(raw)).toBe(false);
    expect(isRagged(schema().nodeFromJSON(ragged(2)))).toBe(true);
  });

  it("refills only a row that changed", () => {
    const raw = schema().nodeFromJSON(ragged(50));
    const fill = fillTable(raw);
    if (!fill) throw new Error("expected a fill");
    // Another raw table that shares all but row 7, as y-tiptap hands back
    // one whose cell changed.
    const row = schema().nodeFromJSON({
      type: "tableRow",
      content: [cell("changed")],
    });
    const next = fillTable(raw.copy(raw.content.replaceChild(7, row)));
    if (!next) throw new Error("expected a fill");
    for (let i = 0; i < raw.childCount; i += 1)
      if (i !== 7) expect(next.table.child(i)).toBe(fill.table.child(i));
    expect(next.table.child(7).childCount).toBe(2);
  });
});

describe("TableSpanGuard and ragged tables (#415, #423)", () => {
  const editors: Editor[] = [];
  afterEach(() => {
    for (const editor of editors.splice(0)) editor.destroy();
  });

  type Opened = { editor: Editor; updates: Uint8Array[]; ydoc: Y.Doc };

  /**
   * Opens the app's editor on `ydoc` (fill limit `maxFillBytes`); returns
   * it and the updates it makes.
   */
  async function open(
    ydoc: Y.Doc,
    {
      canWrite = () => true,
      maxFillBytes = TABLE_FILL_CLIENT_MAX_BYTES,
      editable = true,
    }: {
      canWrite?: () => boolean;
      maxFillBytes?: number;
      editable?: boolean;
    } = {},
  ): Promise<Opened> {
    const updates: Uint8Array[] = [];
    ydoc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "remote") updates.push(update);
    });
    const element = document.createElement("div");
    document.body.append(element);
    const editor = new Editor({
      element,
      editable,
      extensions: extensionsFor(ydoc, canWrite, undefined, maxFillBytes),
    });
    editors.push(editor);
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { editor, updates, ydoc };
  }

  /** A collaborator's copy of `ydoc`; `sync` sends its changes to `to`. */
  function collaborator(ydoc: Y.Doc) {
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(ydoc));
    const fragment = remote.getXmlFragment("default");
    return {
      doc: remote,
      fragment,
      title: (fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText,
      sync(...to: Y.Doc[]) {
        for (const doc of to.length ? to : [ydoc])
          Y.applyUpdate(
            doc,
            Y.encodeStateAsUpdate(remote, Y.encodeStateVector(doc)),
            "remote",
          );
      },
    };
  }

  /** Every fix prosemirror-tables appends from now on. */
  function tableFixes(editor: Editor) {
    let fixes = 0;
    editor.on("transaction", ({ appendedTransactions }) => {
      fixes += appendedTransactions.filter((tr) =>
        tr.getMeta(fixTablesKey),
      ).length;
    });
    return () => fixes;
  }

  const undoDepth = (editor: Editor) =>
    yUndoPluginKey.getState(editor.state)?.undoManager.undoStack.length;

  /** Where the text `value` starts, plus `offset`. */
  function at(editor: Editor, value: string, offset = 0) {
    let pos = -1;
    editor.state.doc.descendants((node, p) => {
      if (node.isText && node.text === value) pos = p + offset;
    });
    if (pos < 0) throw new Error(`no ${value}`);
    return pos;
  }

  /** Types `value` at the caret, as a keystroke does. */
  const type = (editor: Editor, value: string) =>
    editor.view.dispatch(editor.state.tr.insertText(value));

  /** What a window opened fresh on `ydoc` shows. */
  async function fresh(ydoc: Y.Doc, maxFillBytes?: number) {
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(ydoc));
    return (await open(copy, { maxFillBytes })).editor.state.doc;
  }

  const bindingOf = (editor: Editor) =>
    ySyncPluginKey.getState(editor.state)?.binding as ProsemirrorBinding;

  /** `pos` from `from` through a relative position to `to`. */
  function across(from: Editor, to: Editor, pos: number): number | null {
    const source = bindingOf(from);
    const target = bindingOf(to);
    const rel = absolutePositionToRelativePosition(
      pos,
      source.type,
      source.mapping,
    );
    return relativePositionToAbsolutePosition(
      target.doc,
      target.type,
      rel,
      target.mapping,
    );
  }

  /** A position in every text block of `editor`'s document. */
  function textPositions(editor: Editor): number[] {
    const out: number[] = [];
    editor.state.doc.descendants((node, pos) => {
      if (node.isTextblock) out.push(pos + 1 + Math.min(1, node.content.size));
    });
    return out;
  }

  describe("a short table (its fill at most the limit)", () => {
    it("opens as stored, and stays so across remote changes: no fill shown, written or fixed", async () => {
      const ydoc = seeded(docWith(ragged(200), paragraph("tail")));
      const { editor, updates } = await open(ydoc);
      const fixes = tableFixes(editor);
      expect(
        rowWidths(editor.state.doc)
          .slice(1)
          .every((n) => n === 1),
      ).toBe(true);
      const remote = collaborator(ydoc);
      for (let i = 0; i < 3; i += 1) {
        remote.title.insert(0, "a");
        remote.sync();
      }
      expect(editor.state.doc.child(0).textContent).toBe("aaaTitle");
      expect(
        rowWidths(editor.state.doc)
          .slice(1)
          .every((n) => n === 1),
      ).toBe(true);
      expect(fixes()).toBe(0);
      expect(updates).toHaveLength(0);
      expect(undoDepth(editor)).toBe(0);
      // A window shows what Yjs holds: positions in every block agree.
      for (const pos of textPositions(editor))
        expect([pos, across(editor, editor, pos)]).toEqual([pos, pos]);
    });

    it("typing in it fills it in the same step, writes the fill with the keystroke, and undoes with it", async () => {
      const ydoc = seeded(docWith(ragged(20)));
      const { editor, updates } = await open(ydoc);
      const fixes = tableFixes(editor);
      editor.commands.setTextSelection(at(editor, "r5", 2));
      // The caret in the table filled it, out of undo.
      expect(whole(rowWidths(editor.state.doc))).toBe(true);
      expect(whole(yRowWidths(ydoc))).toBe(true);
      expect(undoDepth(editor)).toBe(0);
      const written = updates.length;
      expect(written).toBe(1);
      type(editor, "x");
      expect(editor.state.doc.textContent).toContain("r5x");
      expect(updates).toHaveLength(written + 1);
      expect(fixes()).toBe(0);
      expect(editor.commands.undo()).toBe(true);
      expect(editor.state.doc.textContent).not.toContain("r5x");
      expect(whole(yRowWidths(ydoc))).toBe(true);
    });

    it("an edit in it with no caret placed first fills it and joins that edit's undo step", async () => {
      const ydoc = seeded(docWith(ragged(20)));
      const { editor } = await open(ydoc);
      const pos = at(editor, "r5", 2);
      editor.view.dispatch(editor.state.tr.insertText("x", pos));
      expect(whole(rowWidths(editor.state.doc))).toBe(true);
      expect(whole(yRowWidths(ydoc))).toBe(true);
      expect(undoDepth(editor)).toBe(1);
      editor.commands.undo();
      expect(
        yRowWidths(ydoc)
          .slice(1)
          .every((n) => n === 1),
      ).toBe(true);
      expect(
        rowWidths(editor.state.doc)
          .slice(1)
          .every((n) => n === 1),
      ).toBe(true);
    });

    it("an edit elsewhere writes the edit, not a fill", async () => {
      const ydoc = seeded(docWith(paragraph("below"), ragged(1000)));
      const { editor, updates } = await open(ydoc, {
        maxFillBytes: 1000 * TABLE_FILL_CELL_BYTES,
      });
      editor.commands.setTextSelection(at(editor, "below", 2));
      type(editor, "x");
      expect(updates).toHaveLength(1);
      expect(updates[0].byteLength).toBeLessThan(200);
      expect(
        yRowWidths(ydoc)
          .slice(1)
          .every((n) => n === 1),
      ).toBe(true);
    });

    it("a read-only window fills nothing, with the caret or an edit", async () => {
      const ydoc = seeded(docWith(ragged(20)));
      const { editor, updates } = await open(ydoc, { canWrite: () => false });
      editor.commands.setTextSelection(at(editor, "r5", 2));
      editor.view.dispatch(editor.state.tr.insertText("x"));
      expect(
        rowWidths(editor.state.doc)
          .slice(1)
          .every((n) => n === 1),
      ).toBe(true);
      expect(updates).toHaveLength(0);
    });

    it("a fill written by one window reaches another as is: both show what a fresh window does", async () => {
      const base = seeded(docWith(ragged(10), paragraph("tail")));
      const docs = [new Y.Doc(), new Y.Doc()];
      for (const doc of docs) Y.applyUpdate(doc, Y.encodeStateAsUpdate(base));
      const [a, b] = [await open(docs[0]), await open(docs[1])];
      a.editor.commands.setTextSelection(at(a.editor, "r3", 1));
      type(a.editor, "x");
      Y.applyUpdate(docs[1], Y.encodeStateAsUpdate(docs[0]), "remote");
      expect(b.editor.state.doc.toJSON()).toEqual(a.editor.state.doc.toJSON());
      expect((await fresh(docs[1])).toJSON()).toEqual(
        b.editor.state.doc.toJSON(),
      );
      for (const pos of textPositions(a.editor))
        expect(across(a.editor, b.editor, pos)).toBe(pos);
    });

    it("a pasted short table fills in the same step and undoes with it", async () => {
      const ydoc = seeded(docWith(paragraph("here")));
      const { editor } = await open(ydoc);
      editor.commands.setTextSelection(at(editor, "here", 4));
      const pasted = editor.schema.nodeFromJSON(ragged(3));
      editor.view.dispatch(editor.state.tr.replaceSelectionWith(pasted));
      expect(whole(rowWidths(editor.state.doc))).toBe(true);
      expect(whole(yRowWidths(ydoc))).toBe(true);
      expect(undoDepth(editor)).toBe(1);
      editor.commands.undo();
      expect(editor.state.doc.textContent).not.toContain("r0");
    });

    it("fills at the limit, and leaves a fill one byte past it as stored", async () => {
      const json = docWith(ragged(40));
      const bytes = 40 * TABLE_FILL_CELL_BYTES;
      for (const [maxFillBytes, fills] of [
        [bytes - 1, false],
        [bytes, true],
        [bytes + 1, true],
      ] as const) {
        const ydoc = seeded(json);
        const { editor } = await open(ydoc, { maxFillBytes });
        editor.commands.setTextSelection(at(editor, "r5", 2));
        type(editor, "x");
        expect(whole(yRowWidths(ydoc))).toBe(fills);
        expect(whole(rowWidths(editor.state.doc))).toBe(fills);
      }
    });

    it("by default fills 682 short rows' cells (64 KiB), and not 683", async () => {
      expect(TABLE_FILL_CLIENT_MAX_BYTES).toBe(65_536);
      for (const [rows, fills] of [
        [682, true],
        [683, false],
      ] as const) {
        const ydoc = seeded(docWith(ragged(rows)));
        const { editor } = await open(ydoc);
        editor.commands.setTextSelection(at(editor, "r5", 2));
        type(editor, "x");
        expect(whole(yRowWidths(ydoc))).toBe(fills);
      }
    });

    it("sizes a fill whose new cells take column widths as Hocus does: 682 rows the editor's, 683 Hocus's", async () => {
      // Two widths above one-cell rows of the first's width: each row's
      // new cell takes the second width, which `fillTable` writes (one
      // patch a row) and `fillSize` leaves out, in the window and in Hocus.
      const widths = (rows: number) =>
        table(
          [
            { text: "a", colwidth: [100] },
            { text: "b", colwidth: [200] },
          ],
          ...Array.from({ length: rows }, (_, i) => [
            { text: `r${i}`, colwidth: [100] },
          ]),
        );
      for (const [rows, fills] of [
        [682, true],
        [683, false],
      ] as const) {
        const ydoc = seeded(docWith(widths(rows)));
        const { editor } = await open(ydoc);
        expect(fillSize(firstTable(editor.state.doc))).toEqual({
          cells: rows,
          patched: 0,
          ragged: true,
        });
        editor.commands.setTextSelection(at(editor, "r5", 2));
        type(editor, "x");
        expect(whole(yRowWidths(ydoc))).toBe(fills);
        expect(isLockedTable(editor.state, firstTable(editor.state.doc))).toBe(
          !fills,
        );
        // Hocus fills exactly the table the window left.
        const loaded = new Y.Doc();
        Y.applyUpdate(loaded, Y.encodeStateAsUpdate(ydoc));
        expect(
          fillRaggedTables(loaded, {
            schema: HEADLESS,
            maxDocBytes: 64 * 1024 * 1024,
          }).status,
        ).toBe(fills ? "none" : "done");
      }
    });
  });

  describe("a locked table (its fill past the limit)", () => {
    /** Two cells above 40 one-cell rows, under a limit of 10 cells. */
    const LIMIT = 10 * TABLE_FILL_CELL_BYTES;
    const lockedDoc = () =>
      seeded(docWith(paragraph("above"), ragged(40), paragraph("below")));

    it("stays as stored when typed in, above, below or with the caret in it: Yjs gains no cell", async () => {
      const ydoc = lockedDoc();
      const { editor, updates } = await open(ydoc, { maxFillBytes: LIMIT });
      const fixes = tableFixes(editor);
      const stored = yRowWidths(ydoc);
      editor.commands.setTextSelection(at(editor, "r5", 2));
      type(editor, "x");
      editor.commands.setTextSelection(at(editor, "below", 5));
      type(editor, "y");
      editor.commands.setTextSelection(at(editor, "above", 0));
      type(editor, "z");
      expect(updates).toHaveLength(3);
      for (const update of updates) expect(update.byteLength).toBeLessThan(200);
      expect(yRowWidths(ydoc)).toEqual(stored);
      expect(rowWidths(editor.state.doc)).toEqual(stored);
      expect(editor.state.doc.textContent).toContain("r5x");
      expect(fixes()).toBe(0);
      expect((await fresh(ydoc, LIMIT)).toJSON()).toEqual(
        editor.state.doc.toJSON(),
      );
    });

    it("disables every structure command, and the toolbar's actions with them", async () => {
      const { editor } = await open(lockedDoc(), { maxFillBytes: LIMIT });
      editor.commands.setTextSelection(at(editor, "r5", 2));
      const can = editor.can();
      for (const command of [
        "addColumnBefore",
        "addColumnAfter",
        "deleteColumn",
        "addRowBefore",
        "addRowAfter",
        "deleteRow",
        "mergeCells",
        "splitCell",
        "toggleHeaderColumn",
        "toggleHeaderRow",
        "toggleHeaderCell",
        "mergeOrSplit",
      ] as const)
        expect([command, can[command]()]).toEqual([command, false]);
      expect(can.setCellAttribute("colwidth", [100])).toBe(false);
      const cellPos = at(editor, "r5") - 2;
      expect(
        can.setCellSelection({ anchorCell: cellPos, headCell: cellPos }),
      ).toBe(false);
      // Text, the table as a whole and moving between cells still work.
      expect(can.deleteTable()).toBe(true);
      expect(can.goToNextCell()).toBe(true);
      // The same commands in a whole table work.
      const { editor: other } = await open(
        seeded(docWith(table(["a", "b"], ["c", "d"]))),
        { maxFillBytes: LIMIT },
      );
      other.commands.setTextSelection(at(other, "c", 1));
      expect(other.can().addRowAfter()).toBe(true);
    });

    it("refuses a local change to its rows, cells or layout, and takes text, cell attributes and a whole-table delete", async () => {
      const ydoc = lockedDoc();
      const { editor } = await open(ydoc, { maxFillBytes: LIMIT });
      const stored = yRowWidths(ydoc);
      const { doc, schema: s } = editor.state;
      const tbl = firstTable(doc);
      let tablePos = -1;
      doc.forEach((node, offset) => {
        if (node === tbl) tablePos = offset;
      });
      const rowStart = (r: number) => {
        let pos = tablePos + 1;
        for (let i = 0; i < r; i += 1) pos += tbl.child(i).nodeSize;
        return pos;
      };
      const cellAt = rowStart(3) + 1;
      const refused = [
        // A cell into a short row.
        () =>
          editor.state.tr.insert(
            rowStart(3) + tbl.child(3).nodeSize - 1,
            s.nodes.tableCell.createAndFill() as PMNode,
          ),
        // A row deleted.
        () =>
          editor.state.tr.delete(
            rowStart(3),
            rowStart(3) + tbl.child(3).nodeSize,
          ),
        // A width, as column resizing sets it.
        () =>
          editor.state.tr.setNodeMarkup(cellAt, undefined, {
            ...tbl.child(3).child(0).attrs,
            colwidth: [120],
          }),
        () => editor.state.tr.setNodeAttribute(cellAt, "colspan", 2),
        // A cell made a header cell.
        () => editor.state.tr.setNodeMarkup(cellAt, s.nodes.tableHeader),
        // A cell split: Enter at depth 2 in its paragraph.
        () => editor.state.tr.split(at(editor, "r5", 1), 2),
        // A range from one cell into the next row.
        () => editor.state.tr.delete(at(editor, "r5", 1), at(editor, "r6", 1)),
        // From the paragraph above into the table.
        () =>
          editor.state.tr.delete(at(editor, "above", 2), at(editor, "r0", 1)),
      ];
      for (const [i, make] of refused.entries()) {
        const before = editor.state.doc;
        editor.view.dispatch(make());
        expect([i, editor.state.doc === before]).toEqual([i, true]);
      }
      expect(yRowWidths(ydoc)).toEqual(stored);

      // Text in a cell, a paragraph split inside it, a cell's direction.
      editor.view.dispatch(
        editor.state.tr.insertText("x", at(editor, "r5", 2)),
      );
      editor.view.dispatch(editor.state.tr.split(at(editor, "r6", 1)));
      const r8 = at(editor, "r7") - 2;
      editor.view.dispatch(
        editor.state.tr.setNodeMarkup(r8, undefined, {
          ...firstTable(editor.state.doc).child(8).child(0).attrs,
          dir: "rtl",
        }),
      );
      expect(editor.state.doc.textContent).toContain("r5x");
      expect(firstTable(editor.state.doc).child(8).child(0).attrs.dir).toBe(
        "rtl",
      );
      expect(yRowWidths(ydoc)).toEqual(stored);
      // The whole table can go.
      editor.view.dispatch(
        editor.state.tr.delete(tablePos, tablePos + tbl.nodeSize),
      );
      expect(editor.state.doc.textContent).not.toContain("r5");
    });

    it("leaves a table alone whose column widths alone disagree, past the limit: no lock, no note", async () => {
      // 30 cells under a column width: a fill of 30 widths, past 10 cells.
      const rows: (CellSpec | string)[][] = [
        [{ text: "w", colwidth: [100] }, "x"],
      ];
      for (let i = 0; i < 30; i += 1) rows.push([`c${i}`, `d${i}`]);
      const ydoc = seeded(docWith(table(...rows), paragraph("tail")));
      const { editor } = await open(ydoc, { maxFillBytes: LIMIT });
      expect(
        fillBytes(
          fillSize(firstTable(editor.state.doc)) ?? { cells: 0, patched: 0 },
        ),
      ).toBeGreaterThan(LIMIT);
      expect(isLockedTable(editor.state, firstTable(editor.state.doc))).toBe(
        false,
      );
      expect(editor.view.dom.querySelector(".table-locked-note")).toBeNull();
      editor.commands.setTextSelection(at(editor, "c5", 1));
      expect(editor.can().addRowAfter()).toBe(true);
      // No window sets widths past the limit (prosemirror-tables would, a
      // step per cell): they stay as stored, for Hocus to set on load.
      type(editor, "y");
      expect(
        fillBytes(
          fillSize(firstTable(editor.state.doc)) ?? { cells: 0, patched: 0 },
        ),
      ).toBe(30 * TABLE_FILL_PATCH_BYTES);
      expect(editor.state.doc.textContent).toContain("cy5");
    });

    it("types at once in a table whose column widths alone disagree, past the limit (3,000 rows)", async () => {
      // A header's width over 3,000 one-cell rows without one: 3,000
      // width fixes, 144 KB, past the editor's 64 KiB. prosemirror-tables'
      // `fixTables` set them a step per cell on each keystroke there: 52 s.
      const rows: (CellSpec | string)[][] = [
        [{ text: "h", header: true, colwidth: [100] }],
      ];
      for (let i = 0; i < 3000; i += 1) rows.push([`r${i}`]);
      const ydoc = seeded(docWith(table(...rows), paragraph("tail")));
      const { editor, updates } = await open(ydoc);
      const size = fillSize(firstTable(editor.state.doc));
      expect(size).toEqual({ cells: 0, patched: 3000, ragged: false });
      const times: number[] = [];
      editor.commands.setTextSelection(at(editor, "r2999", 1));
      for (const key of ["x", "y", "z"]) {
        const start = performance.now();
        type(editor, key);
        times.push(performance.now() - start);
      }
      console.log(
        `3,000 rows, widths only: keystrokes ${times.map((t) => t.toFixed(1)).join(", ")} ms`,
      );
      expect(Math.min(...times)).toBeLessThan(budget(250));
      expect(editor.state.doc.textContent).toContain("rxyz2999");
      // The widths stay as stored: no window writes them past the limit.
      expect(fillSize(firstTable(editor.state.doc))).toEqual(size);
      expect(Math.max(...updates.map((u) => u.byteLength))).toBeLessThan(500);
      expect(isLockedTable(editor.state, firstTable(editor.state.doc))).toBe(
        false,
      );
    });

    it("shows a note, which goes once Hocus fills the table", async () => {
      const ydoc = lockedDoc();
      const { editor } = await open(ydoc, { maxFillBytes: LIMIT });
      const notes = () =>
        [...editor.view.dom.querySelectorAll(".table-locked-note")].map(
          (note) => [note.getAttribute("role"), note.textContent],
        );
      expect(notes()).toEqual([
        [
          "note",
          "This table is incomplete, so its layout can't be changed here.",
        ],
      ]);
      const note = editor.view.dom.querySelector(".table-locked-note");
      expect(note?.getAttribute("contenteditable")).toBe("false");
      expect(note?.nextElementSibling?.tagName).toBe("TABLE");
      // Typing keeps it; the note is never in the document.
      editor.commands.setTextSelection(at(editor, "r5", 2));
      type(editor, "x");
      expect(notes()).toHaveLength(1);
      expect(editor.state.doc.textContent).not.toContain("incomplete");

      // Hocus fills it on a later load; the update reaches this window.
      const loaded = new Y.Doc();
      Y.applyUpdate(loaded, Y.encodeStateAsUpdate(ydoc));
      const before = Y.encodeStateVector(loaded);
      fillRaggedTables(loaded, {
        schema: HEADLESS,
        maxDocBytes: 1 << 26,
        minFillBytes: LIMIT,
      });
      Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(loaded, before), "remote");
      expect(whole(rowWidths(editor.state.doc))).toBe(true);
      expect(notes()).toEqual([]);
      editor.commands.setTextSelection(at(editor, "r6", 2));
      expect(editor.can().addRowAfter()).toBe(true);
      // No note on a short table this window fills, or a whole one.
      const { editor: small } = await open(seeded(docWith(ragged(3))), {
        maxFillBytes: LIMIT,
      });
      expect(small.view.dom.querySelector(".table-locked-note")).toBeNull();
    });

    it("shows the note in a window opened read-only too", async () => {
      // Tiptap draws the table view whatever the window can do; only
      // column resizing needs an editable window.
      const { editor } = await open(lockedDoc(), {
        maxFillBytes: LIMIT,
        editable: false,
      });
      expect(editor.isEditable).toBe(false);
      expect(
        editor.view.dom.querySelector(".table-locked-note")?.textContent,
      ).toContain("This table is incomplete");
    });

    it("shows the note in the catalog's words once it loads", async () => {
      const { editor } = await open(lockedDoc(), { maxFillBytes: LIMIT });
      const note = () =>
        editor.view.dom.querySelector(".table-locked-note")?.textContent;
      expect(note()).toContain("This table is incomplete");
      setUiLocale("fr");
      try {
        addMessages({ "core.table.locked": "Tableau incomplet." });
        // The next update in the table draws the loaded catalog's text.
        editor.commands.setTextSelection(at(editor, "r5", 2));
        type(editor, "x");
        expect(note()).toBe("Tableau incomplet.");
      } finally {
        setUiLocale("en");
      }
    });

    it("pastes cells as their text, and a table into a cell as a table of its own", async () => {
      const ydoc = lockedDoc();
      const { editor } = await open(ydoc, { maxFillBytes: LIMIT });
      const stored = yRowWidths(ydoc);
      editor.commands.setTextSelection(at(editor, "r5", 2));
      const cells = editor.schema.nodeFromJSON({
        type: "tableRow",
        content: [cell("p"), cell("q")],
      });
      const slice = new Slice(Fragment.from(cells), 1, 1);
      const handled = editor.view.someProp("handlePaste", (f) =>
        f(editor.view, new Event("paste") as ClipboardEvent, slice),
      );
      expect(handled).toBe(true);
      expect(editor.state.doc.textContent).toContain("r5p q");
      expect(yRowWidths(ydoc)).toEqual(stored);
    });
  });

  describe("prosemirror-tables' paste of cells (1.8.5 throws on some spans)", () => {
    /** A stand-in for `tableEditing` whose paste does `paste`. */
    const plugin = (paste: (view: EditorView) => boolean) =>
      new Plugin({ props: { handlePaste: (view) => paste(view) } });
    const slice = Slice.empty;
    const event = {} as ClipboardEvent;

    it("falls back to the plain paste when it throws: quietly on its placement errors, with a warning on others", async () => {
      const { editor } = await open(seeded(docWith(paragraph("tail"))));
      const warn = spyOn(console, "warn").mockImplementation(() => {});
      try {
        for (const error of [
          new RangeError("No cell with offset 12 found"),
          new Error("No table found"),
          new RangeError("Index 1 out of range for <tableRow(tableCell)>"),
        ]) {
          const placing = plugin(() => {
            throw error;
          });
          expect(pasteCells(placing, editor.view, event, slice)).toBe(false);
        }
        expect(warn).not.toHaveBeenCalled();
        const other = plugin(() => {
          throw new TypeError("boom");
        });
        expect(pasteCells(other, editor.view, event, slice)).toBe(false);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0][1])).toContain("boom");
      } finally {
        warn.mockRestore();
      }
    });

    it("pastes nothing again when the paste went in before it threw", async () => {
      const { editor } = await open(seeded(docWith(paragraph("tail"))));
      const late = plugin((view) => {
        view.dispatch(view.state.tr.insertText("pasted", 1));
        throw new RangeError("No cell with offset 3 found");
      });
      expect(pasteCells(late, editor.view, event, slice)).toBe(true);
      expect(editor.state.doc.textContent).toContain("pasted");
    });
  });

  describe("prosemirror-tables stands aside in a ragged table", () => {
    const SHAPES = [
      ragged(3),
      table(["a", "b", "c"], ["d"], ["e", "f"]),
      table([{ text: "a", rowspan: 2 }, "b"], [{ text: "c", colspan: 2 }]),
      table([{ text: "a", rowspan: 3 }, "b"], ["c"], ["d", "e", "f"]),
    ];

    /** Each cell's position in `editor`'s first table. */
    function cellPositions(editor: Editor): number[] {
      const start = firstPos(editor) + 1;
      const out: number[] = [];
      firstTable(editor.state.doc).descendants((node, pos) => {
        const role = node.type.spec.tableRole;
        if (role === "cell" || role === "header_cell") out.push(start + pos);
        return role !== "cell" && role !== "header_cell";
      });
      return out;
    }

    function pressEverywhere(editor: Editor) {
      for (const cellPos of cellPositions(editor))
        for (const key of ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"])
          for (const shiftKey of [false, true]) {
            editor.commands.setTextSelection(cellPos + 2);
            const event = new KeyboardEvent("keydown", { key, shiftKey });
            expect(() =>
              editor.view.someProp("handleKeyDown", (f) =>
                f(editor.view, event),
              ),
            ).not.toThrow();
            expect(editor.state.selection).not.toBeInstanceOf(CellSelection);
            expect(() =>
              editor.view.someProp("handleTripleClick", (f) =>
                f(editor.view, cellPos + 2, new MouseEvent("mousedown")),
              ),
            ).not.toThrow();
            expect(editor.state.selection).not.toBeInstanceOf(CellSelection);
          }
    }

    it("for keys and triple clicks, where its map selects rows as cells", async () => {
      for (const json of SHAPES) {
        // Read-only: the table stays ragged with the caret in it.
        const { editor } = await open(seeded(docWith(json)), {
          canWrite: () => false,
        });
        pressEverywhere(editor);
        // A cell selected as a node is left as it is, not made a cell
        // selection over the map.
        const [first] = cellPositions(editor);
        editor.view.dispatch(
          editor.state.tr.setSelection(
            NodeSelection.create(editor.state.doc, first),
          ),
        );
        expect(editor.state.selection).toBeInstanceOf(NodeSelection);
      }
      // Locked, writable: the same.
      const { editor } = await open(seeded(docWith(ragged(40))), {
        maxFillBytes: 10 * TABLE_FILL_CELL_BYTES,
      });
      pressEverywhere(editor);
      expect(
        rowWidths(editor.state.doc)
          .slice(1)
          .every((n) => n === 1),
      ).toBe(true);
    });

    it("unguarded, its shift-arrow selects a row as a cell (the control)", async () => {
      const doc = schema().nodeFromJSON(docWith(ragged(3)));
      const { EditorView } = await import("@tiptap/pm/view");
      const { tableEditing } = await import("@tiptap/pm/tables");
      let state = EditorState.create({ doc, plugins: [tableEditing()] });
      // The first row's second cell, above the short rows.
      let b = -1;
      doc.descendants((node, pos) => {
        if (node.isText && node.text === "b") b = pos;
      });
      state = state.apply(state.tr.setSelection(TextSelection.create(doc, b)));
      const view = new EditorView(document.createElement("div"), { state });
      view.someProp("handleKeyDown", (f) =>
        f(
          view,
          new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true }),
        ),
      );
      const sel = view.state.selection;
      expect(sel).toBeInstanceOf(CellSelection);
      const kinds: string[] = [];
      (sel as CellSelection).forEachCell((node) => kinds.push(node.type.name));
      expect(kinds).toContain("tableRow");
      view.destroy();
    });

    it("for column resizing over a locked table", async () => {
      const ydoc = seeded(docWith(ragged(40)));
      const { editor } = await open(ydoc, {
        maxFillBytes: 10 * TABLE_FILL_CELL_BYTES,
      });
      const td = editor.view.dom.querySelector("td");
      if (!td) throw new Error("no cell");
      const event = new MouseEvent("mousemove", { clientX: 1, clientY: 1 });
      Object.defineProperty(event, "target", { value: td });
      for (const type of ["mousemove", "mousedown"]) {
        const handled = editor.view.someProp("handleDOMEvents", (handlers) =>
          handlers[type as "mousemove"]?.(editor.view, event),
        );
        expect(handled).toBeFalsy();
      }
      expect(columnResizingPluginKey.getState(editor.state)?.activeHandle).toBe(
        -1,
      );
    });

    it("and a cell selection in a whole table still works", async () => {
      const { editor } = await open(
        seeded(docWith(table(["a", "b"], ["c", "d"]))),
      );
      const a = at(editor, "a") - 2;
      const d = at(editor, "d") - 2;
      editor.view.dispatch(
        editor.state.tr.setSelection(
          CellSelection.create(editor.state.doc, a, d),
        ),
      );
      expect(editor.state.selection).toBeInstanceOf(CellSelection);
      expect(editor.can().mergeCells()).toBe(true);
    });

    it("and a cell selection left over a locked table becomes a caret in its head cell", async () => {
      // As prosemirror-tables' paste of cells over a rowspan can leave one.
      const { editor } = await open(seeded(docWith(ragged(40))), {
        maxFillBytes: 10 * TABLE_FILL_CELL_BYTES,
      });
      const a = at(editor, "a") - 2;
      const b = at(editor, "b") - 2;
      editor.view.dispatch(
        editor.state.tr.setSelection(
          CellSelection.create(editor.state.doc, a, b),
        ),
      );
      const { selection } = editor.state;
      expect(selection).toBeInstanceOf(TextSelection);
      expect(selection.$from.parent.textContent).toBe("b");
      expect(rowWidths(editor.state.doc)[1]).toBe(1);
    });
  });

  /** Where the first table starts. */
  function firstPos(editor: Editor): number {
    let pos = -1;
    editor.state.doc.forEach((node, offset) => {
      if (pos < 0 && node.type.name === "table") pos = offset;
    });
    return pos;
  }

  /**
   * A remote keystroke over 8,000 short rows (a locked table) costs one
   * cached pass, and a local keystroke in a cell no fill and no step per
   * row: prosemirror-tables' step per short row took 4.5 s here.
   */
  it("a keystroke over 8,000 short rows, remote or in a cell, takes no step per row", async () => {
    const ydoc = seeded(docWith(ragged(8000)));
    const { editor, updates } = await open(ydoc);
    const remote = collaborator(ydoc);
    const time = (change: () => void, sync = true) => {
      const times: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        const start = performance.now();
        change();
        if (sync) remote.sync();
        times.push(performance.now() - start);
      }
      return times.sort((x, y) => x - y)[2];
    };
    const title = time(() => remote.title.insert(0, "a"));
    const rowXml = (remote.fragment.get(1) as Y.XmlElement).get(
      4000,
    ) as Y.XmlElement;
    const cellText = (
      (rowXml.get(0) as Y.XmlElement).get(0) as Y.XmlElement
    ).get(0) as Y.XmlText;
    const inTable = time(() => cellText.insert(0, "b"));
    editor.commands.setTextSelection(at(editor, "r100", 1));
    const local = time(() => type(editor, "c"), false);
    console.info(
      `8,000 short rows: remote keystroke median ${title.toFixed(1)} ms in the title, ${inTable.toFixed(1)} ms in a cell; local ${local.toFixed(1)} ms in a cell`,
    );
    expect(title).toBeLessThan(budget(250));
    expect(inTable).toBeLessThan(budget(400));
    expect(local).toBeLessThan(budget(400));
    expect(
      rowWidths(editor.state.doc)
        .slice(1)
        .every((n) => n === 1),
    ).toBe(true);
    expect(
      yRowWidths(ydoc)
        .slice(1)
        .every((n) => n === 1),
    ).toBe(true);
    for (const update of updates) expect(update.byteLength).toBeLessThan(200);
  });

  it("a table Hocus filled on load opens whole, with nothing to fill or write", async () => {
    const ydoc = seeded(docWith(ragged(30)));
    fillRaggedTables(ydoc, {
      schema: HEADLESS,
      maxDocBytes: 1 << 26,
      minFillBytes: 0,
    });
    const { editor, updates } = await open(ydoc);
    const fixes = tableFixes(editor);
    expect(whole(rowWidths(editor.state.doc))).toBe(true);
    editor.commands.setTextSelection(at(editor, "r5", 2));
    type(editor, "x");
    expect(updates).toHaveLength(1);
    expect(fixes()).toBe(0);
  });

  it("undo after a caret anywhere in a ragged table and edits throws nothing", async () => {
    const ydoc = seeded(
      docWith(paragraph("above"), ragged(40), ragged(3), paragraph("below")),
    );
    const { editor } = await open(ydoc, {
      maxFillBytes: 10 * TABLE_FILL_CELL_BYTES,
    });
    const um = yUndoPluginKey.getState(editor.state)?.undoManager;
    for (const [value, offset] of [
      ["r5", 1],
      ["r39", 2],
      ["below", 3],
      ["r1", 0],
    ] as const) {
      // The small table's r1 is the last match: it fills there.
      editor.commands.setTextSelection(at(editor, value, offset));
      type(editor, "k");
      um?.stopCapturing();
    }
    expect(() => {
      while (editor.commands.undo());
      while (editor.commands.redo());
    }).not.toThrow();
    expect(editor.state.doc.textContent).toContain("rk5");
  });
});
