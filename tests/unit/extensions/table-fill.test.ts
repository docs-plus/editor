/**
 * Short rows are filled out once, in one step (#415). prosemirror-tables'
 * `fixTables` fills a ragged table with a step per short row, and y-tiptap
 * hands the raw table back, as Yjs holds it, on every remote change until
 * this window's next local edit writes the fill, so each collaborator
 * keystroke refilled it: 14 s at 14,000 rows. `TableSpanGuard` now fills a
 * changed table the way `fixTable` would (`fillTable`), as one replace step,
 * cached per raw table, so a remote keystroke gets the same filled node
 * back. It writes nothing to Yjs from a remote change, and the window's
 * later edits write only the rows they change (#423): the fill of 14,000
 * rows passed the size cap, and two windows whose first edits crossed
 * both wrote it, doubling the cells.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { Editor, getSchema, type JSONContent } from "@tiptap/core";
import { isChangeOrigin } from "@tiptap/extension-collaboration";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { EditorState } from "@tiptap/pm/state";
import { fixTables, fixTablesKey, TableMap } from "@tiptap/pm/tables";
import { prosemirrorJSONToYDoc, yUndoPluginKey } from "@tiptap/y-tiptap";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { buildDocumentEditorExtensions } from "@/components/document-editor/document-editor-config";
import { fillTable } from "@/lib/table-fill";
import { fillRaggedTables } from "@/lib/table-fill-load";
import { budget } from "@/tests/helpers/time-budget";

const text = (value: string): JSONContent => ({ type: "text", text: value });

type CellSpec = {
  text?: string;
  colspan?: number;
  rowspan?: number;
  colwidth?: number[];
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

const extensionsFor = (
  ydoc: Y.Doc,
  canWrite: () => boolean = () => true,
  awareness = new Awareness(ydoc),
) =>
  buildDocumentEditorExtensions({
    documentId: "table-fill",
    ydoc,
    awareness,
    getProvider: () => null,
    canWrite,
    onFoldChange() {},
    onFilterChange() {},
    onTocUpdate() {},
  });

let cachedSchema: Schema | undefined;
const schema = () => {
  cachedSchema ??= getSchema(extensionsFor(new Y.Doc()));
  return cachedSchema;
};

const seeded = (content: JSONContent) =>
  prosemirrorJSONToYDoc(schema(), content, "default");

function firstTable(doc: PMNode): PMNode {
  let found: PMNode | undefined;
  doc.descendants((node) => {
    if (found) return false;
    if (node.type.name === "table") found = node;
    return !found;
  });
  if (!found) throw new Error("no table");
  return found;
}

/** `doc` past its title, whose ids each window makes up. */
const pastTitle = (doc: PMNode) => doc.toJSON().content.slice(1);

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

/** Every row's cell count, as a count of each width. */
const tally = (widths: number[]) =>
  widths.reduce<Record<number, number>>((counts, width) => {
    counts[width] = (counts[width] ?? 0) + 1;
    return counts;
  }, {});

/** `json`'s first table as prosemirror-tables' `fixTables` leaves it. */
function fixedByProsemirrorTables(json: JSONContent): PMNode {
  const state = EditorState.create({ doc: schema().nodeFromJSON(json) });
  const tr = fixTables(state);
  return firstTable(tr ? state.apply(tr).doc : state.doc);
}

/** A small deterministic random source. */
function random(seed: number) {
  let s = seed;
  return (n: number) => {
    s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
    return s % n;
  };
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
    it(`${name}: fills as fixTables does`, () => {
      const raw = schema().nodeFromJSON(json);
      const fill = fillTable(raw);
      if (!fill) throw new Error("expected a fill");
      expect(fill.table.toJSON()).toEqual(
        fixedByProsemirrorTables(docWith(json)).toJSON(),
      );
    });
  }

  it("random ragged tables with spans fill as fixTables does", () => {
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
      if (fill) filled += 1;
    }
    expect(filled).toBeGreaterThan(100);
  });

  it("leaves a whole table alone", () => {
    expect(fillTable(schema().nodeFromJSON(table(["a", "b"])))).toBeNull();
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

describe("TableSpanGuard fills once (#415)", () => {
  const editors: Editor[] = [];
  afterEach(() => {
    for (const editor of editors.splice(0)) editor.destroy();
  });

  /** Opens the app's editor on `ydoc`; returns it and the updates it makes. */
  async function open(ydoc: Y.Doc, canWrite = () => true) {
    const updates: Uint8Array[] = [];
    ydoc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin !== "remote") updates.push(update);
    });
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: extensionsFor(ydoc, canWrite),
    });
    editors.push(editor);
    await new Promise((resolve) => setTimeout(resolve, 20));
    return { editor, updates };
  }

  /** A collaborator's copy of `ydoc`; `sync` sends its changes to `to`. */
  function collaborator(ydoc: Y.Doc) {
    const remote = new Y.Doc();
    Y.applyUpdate(remote, Y.encodeStateAsUpdate(ydoc));
    const fragment = remote.getXmlFragment("default");
    return {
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

  /**
   * For each dispatch, the steps of each table fix appended to it: the
   * guard's (tagged for y-sync after a remote change, or the one after a
   * local one) and any of prosemirror-tables'.
   */
  function appended(editor: Editor) {
    const steps: number[][] = [];
    editor.on("transaction", ({ transaction, appendedTransactions }) => {
      const local = !isChangeOrigin(transaction);
      steps.push(
        appendedTransactions
          .filter(
            (tr) =>
              tr.getMeta(fixTablesKey) ||
              (tr.docChanged && (local || isChangeOrigin(tr))),
          )
          .map((tr) => tr.steps.length),
      );
    });
    return steps;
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

  it("a remote change hands back the same filled table, in one step, writing nothing", async () => {
    const ydoc = seeded(docWith(ragged(200)));
    const { editor, updates } = await open(ydoc);
    const filled = firstTable(editor.state.doc);
    expect(rowWidths(editor.state.doc).every((n) => n === 2)).toBe(true);
    expect(TableMap.get(filled).problems).toBeFalsy();

    const steps = appended(editor);
    const remote = collaborator(ydoc);
    for (let i = 0; i < 3; i += 1) {
      remote.title.insert(0, "a");
      remote.sync();
      expect(firstTable(editor.state.doc)).toBe(filled);
    }
    // The guard's one step; prosemirror-tables has nothing left to fill.
    expect(steps).toEqual([[1], [1], [1]]);
    expect(editor.state.doc.child(0).textContent).toBe("aaaTitle");
    expect(updates).toHaveLength(0);
    expect(undoDepth(editor)).toBe(0);
    expect(
      yRowWidths(ydoc)
        .slice(1)
        .every((n) => n === 1),
    ).toBe(true);
  });

  it("the caret keeps its place in a filled table across remote changes", async () => {
    // The last row short: `fixTable` puts its cell before the row's own
    // (prosemirror-tables #1023), so the caret there moves with it.
    const ydoc = seeded(
      docWith(table(["a", "b"], ["c", "d"], ["e"]), ragged(20)),
    );
    const { editor } = await open(ydoc);
    const remote = collaborator(ydoc);
    for (const [value, offset] of [
      ["e", 1],
      ["r7", 1],
    ] as const) {
      editor.commands.setTextSelection(at(editor, value, offset));
      remote.title.insert(0, "a");
      remote.sync();
      const { $from } = editor.state.selection;
      expect($from.parent.textContent).toBe(value);
      expect($from.parentOffset).toBe(offset);
    }
    editor.commands.insertContent("!");
    expect(at(editor, "r!7")).toBeGreaterThan(0);
  });

  it("a caret in a filled cell stays there, and typing writes that row, filled, and no other", async () => {
    const ydoc = seeded(docWith(ragged(20)));
    const { editor } = await open(ydoc);
    // Into the empty cell filled in after "r3".
    editor.commands.setTextSelection(at(editor, "r3") + 6);
    expect(editor.state.selection.$from.parent.textContent).toBe("");
    const remote = collaborator(ydoc);
    remote.title.insert(0, "a");
    remote.sync();
    const { $from } = editor.state.selection;
    expect($from.parent.textContent).toBe("");
    expect($from.node(-2).firstChild?.textContent).toBe("r3");
    editor.commands.insertContent("typed");
    expect(tally(yRowWidths(ydoc))).toEqual({ 1: 19, 2: 2 });
    expect(yRowWidths(ydoc)[4]).toBe(2);
    expect(ydoc.getXmlFragment("default").toString()).toContain("typed");
  });

  it("a caret in a filled cell stays there while a collaborator edits another row of the table", async () => {
    const ydoc = seeded(docWith(ragged(40)));
    const { editor } = await open(ydoc);
    // Into the empty cell filled in after "r20".
    editor.commands.setTextSelection(at(editor, "r20") + 7);
    expect(editor.state.selection.$from.parent.textContent).toBe("");
    const remote = collaborator(ydoc);
    const tableXml = remote.fragment.get(1) as Y.XmlElement;
    // A row after the caret's, then one before it (positions shift).
    for (const [row, value] of [
      [31, "r30"],
      [6, "r5"],
    ] as const) {
      const rowXml = tableXml.get(row) as Y.XmlElement;
      const paragraph = (rowXml.get(0) as Y.XmlElement).get(0) as Y.XmlElement;
      (paragraph.get(0) as Y.XmlText).insert(0, "x");
      remote.sync();
      expect(at(editor, `x${value}`)).toBeGreaterThan(0);
      const { $from } = editor.state.selection;
      expect($from.parent.textContent).toBe("");
      expect($from.node(-2).firstChild?.textContent).toBe("r20");
    }
  });

  it("undo puts the caret back where the undone edit was, not in the filled cell", async () => {
    const ydoc = seeded(docWith());
    const { editor } = await open(ydoc);
    editor.commands.setTextSelection(1);
    editor.commands.insertContent("My ");
    expect(editor.state.doc.child(0).textContent).toBe("My Title");
    // A collaborator adds a ragged table; this window fills it, unwritten.
    const remote = collaborator(ydoc);
    const element = (name: string, ...children: Y.XmlElement[]) => {
      const node = new Y.XmlElement(name);
      node.insert(0, children);
      return node;
    };
    const textCell = (value: string) => {
      const paragraph = new Y.XmlElement("paragraph");
      paragraph.insert(0, [new Y.XmlText(value)]);
      return element("tableCell", paragraph);
    };
    remote.fragment.insert(remote.fragment.length, [
      element(
        "table",
        element("tableRow", textCell("a"), textCell("b")),
        ...Array.from({ length: 20 }, (_, i) =>
          element("tableRow", textCell(`r${i}`)),
        ),
      ),
    ]);
    remote.sync();
    expect(rowWidths(editor.state.doc).every((n) => n === 2)).toBe(true);
    editor.commands.setTextSelection(at(editor, "r3") + 6);
    expect(editor.state.selection.$from.parent.textContent).toBe("");
    editor.commands.undo();
    expect(editor.state.doc.child(0).textContent).toBe("Title");
    expect(editor.state.selection.$from.parent.type.name).toBe("heading");
  });

  it("a remote edit in a cell refills only that cell's row", async () => {
    const ydoc = seeded(docWith(ragged(200)));
    const { editor } = await open(ydoc);
    const before = firstTable(editor.state.doc);
    const remote = collaborator(ydoc);
    const tableXml = remote.fragment.get(1) as Y.XmlElement;
    const rowXml = tableXml.get(9) as Y.XmlElement;
    const paragraph = (rowXml.get(0) as Y.XmlElement).get(0) as Y.XmlElement;
    (paragraph.get(0) as Y.XmlText).insert(0, "remote ");
    remote.sync();
    const after = firstTable(editor.state.doc);
    expect(after.child(9).firstChild?.textContent).toBe("remote r8");
    expect(after.child(9).childCount).toBe(2);
    for (let i = 0; i < after.childCount; i += 1)
      if (i !== 9) expect(after.child(i)).toBe(before.child(i));
  });

  it("a read-only window shows short rows short and writes nothing", async () => {
    const ydoc = seeded(docWith(ragged(20)));
    const { editor, updates } = await open(ydoc, () => false);
    expect(
      rowWidths(editor.state.doc)
        .slice(1)
        .every((n) => n === 1),
    ).toBe(true);
    const remote = collaborator(ydoc);
    remote.title.insert(0, "a");
    remote.sync();
    expect(
      rowWidths(editor.state.doc)
        .slice(1)
        .every((n) => n === 1),
    ).toBe(true);
    expect(updates).toHaveLength(0);
  });

  it("a local edit elsewhere writes the edit, not the fill (#423)", async () => {
    // 1,000 cells of fill: about 96 KB had it been written.
    const ydoc = seeded(docWith(ragged(1000)));
    const { editor, updates } = await open(ydoc);
    editor.commands.insertContentAt(1, "My ");
    expect(updates).toHaveLength(1);
    expect(updates[0].byteLength).toBeLessThan(200);
    expect(tally(yRowWidths(ydoc))).toEqual({ 1: 1000, 2: 1 });
    expect(editor.isEditable).toBe(true);

    // Still filled here: a remote change hands back the same table.
    const filled = firstTable(editor.state.doc);
    const remote = collaborator(ydoc);
    remote.title.insert(0, "a");
    remote.sync();
    expect(firstTable(editor.state.doc)).toBe(filled);
    expect(editor.state.doc.child(0).textContent).toBe("aMy Title");
    editor.commands.insertContentAt(1, "x");
    expect(updates).toHaveLength(2);
    expect(tally(yRowWidths(ydoc))).toEqual({ 1: 1000, 2: 1 });
  });

  it("the caret after a filled table keeps its place across local and remote edits", async () => {
    const ydoc = seeded(
      docWith(ragged(1000), { type: "paragraph", content: [text("after")] }),
    );
    const { editor } = await open(ydoc);
    const remote = collaborator(ydoc);
    editor.commands.setTextSelection(at(editor, "after", 2));
    for (let i = 0; i < 2; i += 1) {
      remote.title.insert(0, "a");
      remote.sync();
      expect(editor.state.selection.$from.parent.textContent).toBe("after");
      expect(editor.state.selection.$from.parentOffset).toBe(2);
    }
    editor.commands.insertContent("!");
    remote.title.insert(0, "b");
    remote.sync();
    expect(editor.state.selection.$from.parent.textContent).toBe("af!ter");
    expect(editor.state.selection.$from.parentOffset).toBe(3);
  });

  it("a short table pasted here fills in the same step and undoes with it", async () => {
    const ydoc = seeded(docWith());
    const { editor } = await open(ydoc);
    const steps = appended(editor);
    const before = pastTitle(editor.state.doc);
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.insertContent(
      "<table><tr><td>a</td><td>b</td></tr><tr><td>c</td></tr></table>",
    );
    expect(rowWidths(editor.state.doc)).toEqual([2, 2]);
    expect(steps.at(-1)).toContain(1);
    expect(yRowWidths(ydoc)).toEqual([2, 2]);
    editor.commands.undo();
    expect(pastTitle(editor.state.doc)).toEqual(before);
  });

  it("a nested short table fills with the table around it, and the caret keeps its place", async () => {
    const ydoc = seeded(docWith());
    const { editor } = await open(ydoc);
    const steps = appended(editor);
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.commands.insertContent(
      "<table><tr><td>a</td><td>b</td><td>c</td></tr>" +
        "<tr><td><table><tr><td>i</td><td>j</td></tr><tr><td>k</td></tr></table></td></tr>" +
        "<tr><td>d</td></tr></table><p>after</p>",
    );
    const doc = editor.state.doc;
    const tables: number[][] = [];
    doc.descendants((node) => {
      if (node.type.name === "table")
        tables.push(node.children.map((row) => row.childCount));
    });
    expect(tables).toEqual([
      [3, 3, 3],
      [2, 2],
    ]);
    expect(steps.at(-1)).toEqual([1]);
    const { $from } = editor.state.selection;
    expect($from.parent.textContent).toBe("after");
    expect($from.parentOffset).toBe(5);
  });

  it("a caret in a stored nested table's filled cell keeps its place", async () => {
    const nested = table(["a", "b", "c"], [], ["d"]);
    const row = nested.content?.[1];
    if (row)
      row.content = [
        {
          type: "tableCell",
          content: [table(["i", "j"], ["k"])],
        },
      ];
    const ydoc = seeded(docWith(nested, { type: "paragraph" }));
    const { editor } = await open(ydoc);
    // Just past "k", into the cell filled in after it.
    const inner = at(editor, "k", 1 + 4);
    editor.commands.setTextSelection(inner);
    expect(editor.state.selection.$from.node(-1).textContent).toBe("");
    const remote = collaborator(ydoc);
    remote.title.insert(0, "a");
    remote.sync();
    expect(editor.state.selection.from).toBe(inner + 1);
    editor.commands.insertContent("z");
    expect(firstTable(editor.state.doc).textContent).toContain("ijkz");
  });

  it("two writable windows that fill at once and edit before hearing from each other add no cell twice", async () => {
    const base = seeded(docWith());
    const one = new Y.Doc();
    const two = new Y.Doc();
    Y.applyUpdate(one, Y.encodeStateAsUpdate(base));
    Y.applyUpdate(two, Y.encodeStateAsUpdate(base));
    const a = await open(one);
    const b = await open(two);

    // A collaborator's raw ragged table reaches both windows at once.
    const hostile = collaborator(base);
    const yTable = seeded(docWith(ragged(30)))
      .getXmlFragment("default")
      .get(1) as Y.XmlElement;
    hostile.fragment.insert(1, [yTable.clone()]);
    hostile.sync(one, two);

    // Both filled it, and neither wrote the fill.
    for (const { editor, updates } of [a, b]) {
      expect(rowWidths(editor.state.doc).every((n) => n === 2)).toBe(true);
      expect(updates).toHaveLength(0);
    }
    expect(pastTitle(a.editor.state.doc)).toEqual(
      pastTitle(b.editor.state.doc),
    );
    for (const doc of [one, two])
      expect(
        yRowWidths(doc)
          .slice(1)
          .every((n) => n === 1),
      ).toBe(true);

    // Then both edit at once, one in the title and one in a filled cell,
    // and only then hear from each other.
    const relay = (from: Y.Doc, to: Y.Doc) =>
      Y.applyUpdate(
        to,
        Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)),
        "remote",
      );
    a.editor.commands.insertContentAt(1, "A ");
    b.editor.commands.setTextSelection(at(b.editor, "r4") + 6);
    b.editor.commands.insertContent("B");
    relay(one, two);
    relay(two, one);

    expect(one.getXmlFragment("default").toString()).toBe(
      two.getXmlFragment("default").toString(),
    );
    // Only the edited row was written, once.
    for (const doc of [one, two]) {
      expect(tally(yRowWidths(doc))).toEqual({ 1: 29, 2: 2 });
      expect(yRowWidths(doc)[5]).toBe(2);
    }
    expect(pastTitle(a.editor.state.doc)).toEqual(
      pastTitle(b.editor.state.doc),
    );
    expect(rowWidths(a.editor.state.doc).every((n) => n === 2)).toBe(true);
    expect(a.editor.state.doc.textContent).toContain("B");
  });

  it("a table Hocus filled on load opens as this window would fill it, with nothing left to fill", async () => {
    const shapes = docWith(
      ragged(30),
      table(["a", "b"], ["c", "d"], ["e"]),
      table([{ text: "a", rowspan: 2 }, "b", "c"], ["d"], ["e", "f", "g"]),
      table(
        [
          { text: "h1", header: true },
          { text: "h2", header: true },
        ],
        ["a"],
      ),
    );
    const raw = seeded(shapes);
    const loaded = seeded(shapes);
    expect(
      fillRaggedTables(loaded, { maxDocBytes: 64 * 1024 * 1024 }),
    ).toMatchObject({ status: "filled", tables: 4 });
    const shown = await open(raw);
    const filled = await open(loaded);
    expect(pastTitle(filled.editor.state.doc)).toEqual(
      pastTitle(shown.editor.state.doc),
    );
    // Whole as stored: a remote change hands back the same tables, and a
    // local edit writes only itself.
    const tablesOf = (doc: PMNode) =>
      doc.children.filter((node) => node.type.name === "table");
    const before = tablesOf(filled.editor.state.doc);
    for (const t of before) expect(TableMap.get(t).problems).toBeFalsy();
    const tablesXml = () =>
      loaded
        .getXmlFragment("default")
        .toArray()
        .filter((el) => (el as Y.XmlElement).nodeName === "table")
        .map(String);
    const stored = tablesXml();
    const remote = collaborator(loaded);
    remote.title.insert(0, "a");
    remote.sync();
    expect(tablesOf(filled.editor.state.doc)).toEqual(before);
    tablesOf(filled.editor.state.doc).forEach((t, i) => {
      expect(t).toBe(before[i]);
    });
    filled.editor.commands.insertContentAt(1, "My ");
    expect(filled.updates).toHaveLength(1);
    expect(tablesXml()).toEqual(stored);
  });

  /**
   * The issue's shape at a unit's size: two cells above 8,000 one-cell
   * rows. A step per short row on every remote keystroke took about 4.5 s
   * here (quadratic); one cached step is linear in rows.
   */
  it("a remote keystroke over 8,000 short rows costs one step, not one per row", async () => {
    const ydoc = seeded(docWith(ragged(8000)));
    const { editor, updates } = await open(ydoc);
    const remote = collaborator(ydoc);
    const time = (change: () => void) => {
      const times: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        change();
        const start = performance.now();
        remote.sync();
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
    console.info(
      `8,000 short rows, writable: remote keystroke median ${title.toFixed(1)} ms in the title, ${inTable.toFixed(1)} ms in a cell`,
    );
    expect(title).toBeLessThan(budget(250));
    expect(inTable).toBeLessThan(budget(400));
    expect(rowWidths(editor.state.doc).every((n) => n === 2)).toBe(true);
    expect(updates).toHaveLength(0);
  });
});
