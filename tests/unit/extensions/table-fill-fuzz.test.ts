/**
 * Ragged tables across windows, seeded (#423, #435). A window fills a
 * ragged table whose fill is at most its limit with its own local change
 * there (or its caret placed in it), so the fill reaches Yjs with that
 * change, and leaves a larger one as stored, its layout locked, for Hocus
 * to fill on a later load. Four reviews of the design this replaced (a
 * window showing a fill Yjs lacked) found windows disagreeing on a
 * table's shape and y-tiptap's positions, carets and undo going wrong
 * around cells ProseMirror had and Yjs didn't.
 *
 * Each seed builds a document of random ragged tables (short rows next to
 * each other, spans, a row wider than the first, small and large
 * fills; in the first table, spans up to and past the guard's limits) at the top level, in a blockquote, a list
 * item or another table's cell, opens it in two windows on their own
 * Y.Docs with a small fill limit (`LIMIT`, Hocus's too), and runs random
 * steps in either: typing outside and in cells, the caret or a selection
 * anywhere (cells included), typing over a selection, deleting a range,
 * Enter, the table commands, pasting ragged tables (as HTML, through the
 * real paste path) outside and into cells, undo and redo, and the first
 * window going read-only and back. A step's updates reach the other
 * window at once, or later: edits overlap. After every step:
 *
 * - (i) each window shows what a fresh window on its own Yjs shows: the
 *   stored document with spans bounded, full node equality (attributes
 *   such as `colwidth` included);
 * - (ii) a position in every text block comes back from y-tiptap's
 *   relative position exactly, in the window and, once both have each
 *   other's changes, in the other window; the other window's caret in
 *   the paragraph below stays put;
 * - (iii) Yjs gains no cell in a locked table, and no more cells than the
 *   step's own (rows, columns, a paste) plus the fill of the short tables
 *   it could fill;
 * - (iv) nothing throws, undo and redo included, and a structure command
 *   is never available in a ragged table.
 *
 * Spans at the guard's limits go only in the first table, and only when
 * it is short enough that its fill fits one pass's budget
 * (`TABLE_FILL_BUDGET`): past it, tables share what is left, which a
 * window that bounds one changed table charges after the others and a
 * fresh window in document order, so they can be bounded differently
 * (the span guard's, as on main).
 *
 * At each seed's end a real fresh window shows what the windows show, and
 * Hocus's load-time fill fills exactly the locked tables it can, which a
 * fresh window then shows whole.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { type AnyExtension, Editor, type JSONContent } from "@tiptap/core";
import { Fragment, type Node as PMNode, type Schema } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { Mapping } from "@tiptap/pm/transform";
import {
  absolutePositionToRelativePosition,
  type ProsemirrorBinding,
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
  yUndoPluginKey,
  yXmlFragmentToProseMirrorRootNode,
} from "@tiptap/y-tiptap";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { isLockedTable } from "@/extensions/table-span/table-span-guard";
import { getHeadlessSchema } from "@/lib/headless/headless-schema";
import {
  fillBytes,
  fillSize,
  isRagged,
  TABLE_FILL_CELL_BYTES,
} from "@/lib/table-fill";
import { fillRaggedTables } from "@/lib/table-fill-load";
import {
  boundTableSpans,
  MAX_TABLE_COLUMNS,
  MAX_TABLE_ROWSPAN,
  spanBudget,
} from "@/lib/table-span";
import {
  type CellSpec,
  docWith,
  extensionsFor,
  paragraph,
  schema,
  seeded,
  table,
} from "@/tests/helpers/table-fill-editor";

const HEADLESS = getHeadlessSchema();

/**
 * `TABLE_FILL_FUZZ_SEED=n` runs only seed `n`, to look into a failure;
 * `TABLE_FILL_FUZZ_SEEDS=n` runs seeds 1 to `n` (60 by default).
 */
const ONLY = Number(process.env.TABLE_FILL_FUZZ_SEED) || 0;
const SEEDS = Number(process.env.TABLE_FILL_FUZZ_SEEDS) || 60;
const STEPS = 30;
const TAIL = "tail of the document";
/** A window's fill limit, and Hocus's lower bound: eight cells. */
const LIMIT = 8 * TABLE_FILL_CELL_BYTES;
const ROOMY = 64 * 1024 * 1024;
/** The most cells a window's fill of one table adds. */
const FILL_CELLS = LIMIT / TABLE_FILL_CELL_BYTES;

type Pick = (n: number) => number;

/** mulberry32: `pick(n)` is in [0, n), every bit of it random. */
function random(seed: number): Pick {
  let s = seed >>> 0;
  return (n: number) => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return (((t ^ (t >>> 14)) >>> 0) % n) | 0;
  };
}

/**
 * A span: mostly 1 or 2, and, when `extreme`, now and then at or past the
 * guard's limits.
 */
function span(pick: Pick, max: number, extreme: boolean): number | undefined {
  const roll = pick(40);
  if (roll === 0 && extreme) return max;
  if (roll === 1 && extreme) return max * 5;
  if (roll < 6) return 2;
  return undefined;
}

/**
 * A random ragged table: short rows, spans (at the guard's limits now and
 * then when `extreme`), sometimes a wider row; tall enough, now and then,
 * that its fill is past `LIMIT`.
 */
function raggedRows(pick: Pick, label: string, extreme = false): CellSpec[][] {
  const width = 1 + pick(4);
  const rows: CellSpec[][] = [];
  const height = pick(3) === 0 ? 8 + pick(12) : 2 + pick(4);
  // At the limits only in a short table: a colspan of 1,000 needs about
  // 1,000 fill cells per other row, within the pass's fill budget (10,000)
  // up to 6 rows.
  const atLimits = extreme && height <= 6;
  for (let r = 0; r < height; r += 1) {
    const n = r === 0 ? width : pick(5) === 0 ? width + 1 : 1 + pick(width);
    rows.push(
      Array.from({ length: n }, (_, c): CellSpec => {
        const spec: CellSpec = { text: `${label}${r}.${c}` };
        const colspan = span(pick, MAX_TABLE_COLUMNS, atLimits);
        const rowspan = span(pick, MAX_TABLE_ROWSPAN, atLimits);
        if (colspan) spec.colspan = colspan;
        if (rowspan) spec.rowspan = rowspan;
        if (pick(10) === 0) spec.colwidth = [50 + pick(100)];
        if (r === 0 && pick(6) === 0) spec.header = true;
        return spec;
      }),
    );
  }
  return rows;
}

const raggedTable = (pick: Pick, label: string, extreme = false) =>
  table(...raggedRows(pick, label, extreme));

/** The table placed somewhere the schema allows one. */
function placed(pick: Pick, inner: JSONContent): JSONContent {
  switch (pick(4)) {
    case 0:
      return inner;
    case 1:
      return {
        type: "blockquote",
        content: [paragraph("quote"), inner, paragraph("quote end")],
      };
    case 2:
      return {
        type: "bulletList",
        content: [{ type: "listItem", content: [paragraph("item"), inner] }],
      };
    default: {
      const nested: CellSpec = { content: [inner, paragraph("o.cell")] };
      // The outer table is ragged too, now and then.
      const rows: CellSpec[][] = [
        [{ text: "o0" }, nested],
        pick(2) ? [{ text: "o1" }] : [{ text: "o1" }, { text: "o2" }],
      ];
      return table(...rows);
    }
  }
}

function randomDoc(pick: Pick): JSONContent {
  const blocks = [
    paragraph("before"),
    placed(pick, raggedTable(pick, "t", true)),
  ];
  if (pick(2) === 0) blocks.push(raggedTable(pick, "u"));
  blocks.push(paragraph("after"), paragraph(TAIL));
  return docWith(...blocks);
}

/** A ragged table as pasted HTML. */
function tableHtml(rows: CellSpec[][]): string {
  const cells = (row: CellSpec[]) =>
    row
      .map((cell) => {
        const tag = cell.header ? "th" : "td";
        const attrs = [
          cell.colspan ? ` colspan="${cell.colspan}"` : "",
          cell.rowspan ? ` rowspan="${cell.rowspan}"` : "",
        ].join("");
        return `<${tag}${attrs}><p>${cell.text ?? ""}</p></${tag}>`;
      })
      .join("");
  return `<table><tbody>${rows.map((row) => `<tr>${cells(row)}</tr>`).join("")}</tbody></table>`;
}

const isTable = (node: PMNode) => node.type.spec.tableRole === "table";

/**
 * `doc` as a fresh window shows it: each table's spans bounded
 * (`boundTableSpans`, one budget in document order, a table before the
 * ones in its cells), and nothing filled: a change from Yjs never is.
 */
function bounded(doc: PMNode): PMNode {
  const budget = spanBudget();
  const fix = (node: PMNode): PMNode => {
    if (node.isTextblock || node.isLeaf) return node;
    const spans = isTable(node)
      ? boundTableSpans(
          node.children.map((row) => row.children.map((cell) => cell.attrs)),
          budget,
        )
      : null;
    const kids = node.children.map((child, r) => {
      if (!spans) return fix(child);
      const cells = child.children.map((cell, c) => {
        const next = fix(cell);
        const { colspan, rowspan } = spans[r][c];
        return cell.attrs.colspan === colspan && cell.attrs.rowspan === rowspan
          ? next
          : next.type.create(
              { ...next.attrs, colspan, rowspan },
              next.content,
              next.marks,
            );
      });
      return child.copy(Fragment.fromArray(cells));
    });
    return node.copy(Fragment.fromArray(kids));
  };
  return fix(doc);
}

/** What a window (of `schema`) opened fresh on `ydoc` shows. */
const freshDoc = (ydoc: Y.Doc, docSchema: Schema = schema()) =>
  bounded(
    yXmlFragmentToProseMirrorRootNode(
      ydoc.getXmlFragment("default"),
      docSchema,
    ),
  );

/**
 * `doc` as JSON without heading ids: each window makes them up when it
 * opens and writes them with its first edit, tables or not.
 */
function comparable(doc: PMNode): unknown {
  return JSON.parse(JSON.stringify(doc.toJSON()), (key, value) =>
    key === "id" || key === "data-toc-id" ? undefined : value,
  );
}

const sameDoc = (a: PMNode, b: PMNode) =>
  JSON.stringify(comparable(a)) === JSON.stringify(comparable(b));

/** Every table in `doc` with where it starts, outer before inner. */
function tablesIn(doc: PMNode): { node: PMNode; pos: number }[] {
  const out: { node: PMNode; pos: number }[] = [];
  doc.descendants((node, pos) => {
    if (isTable(node)) out.push({ node, pos });
    return !node.isTextblock;
  });
  return out;
}

/** `table`'s rows and each cell's span attributes, not their content. */
const shape = (table: PMNode) =>
  JSON.stringify(
    table.children.map((row) =>
      row.children.map(({ attrs }) => [
        attrs.colspan,
        attrs.rowspan,
        attrs.colwidth,
      ]),
    ),
  );

/** Every cell of `doc` with where it starts, and its table. */
function cellsIn(doc: PMNode) {
  const out: { pos: number; node: PMNode; table: PMNode }[] = [];
  for (const { node: tbl, pos } of tablesIn(doc))
    tbl.forEach((row, rowOffset) => {
      row.forEach((cell, cellOffset) => {
        out.push({
          pos: pos + 1 + rowOffset + 1 + cellOffset,
          node: cell,
          table: tbl,
        });
      });
    });
  return out;
}

/** Each row's cell count. */
const rowWidths = (table: PMNode) =>
  table.children.map((row) => row.childCount);

/** Cells in every Yjs table. */
function yCells(ydoc: Y.Doc): number {
  let cells = 0;
  const walk = (el: Y.XmlFragment | Y.XmlElement) => {
    for (const child of el.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === "tableRow") cells += child.length;
      walk(child);
    }
  };
  walk(ydoc.getXmlFragment("default"));
  return cells;
}

/** A position in each text block, and every text position in a few. */
function textPositions(doc: PMNode, pick?: Pick): number[] {
  const out: number[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (pick && pick(4) === 0)
      for (let i = 0; i <= node.content.size; i += 1) out.push(pos + 1 + i);
    else out.push(pos + 1 + Math.min(1, node.content.size));
    return false;
  });
  return out;
}

/** Where `a` and `b` first differ, by path, with both nodes there. */
function firstDiff(a: PMNode, b: PMNode, path = ""): string {
  if (sameDoc(a, b)) return "";
  if (
    a.type.name !== b.type.name ||
    JSON.stringify(comparable(a.type.create(a.attrs))) !==
      JSON.stringify(comparable(b.type.create(b.attrs))) ||
    a.childCount !== b.childCount ||
    a.isText ||
    a.isTextblock
  )
    return `${path}: ${a.childCount} ${a.children.map((c) => c.type.name)} ${JSON.stringify(a.toJSON()).slice(0, 400)}\nvs ${b.childCount} ${b.children.map((c) => c.type.name)} ${JSON.stringify(b.toJSON()).slice(0, 400)}`;
  for (let i = 0; i < a.childCount; i += 1) {
    const diff = firstDiff(a.child(i), b.child(i), `${path}/${i}`);
    if (diff) return diff;
  }
  return `${path}: same children, ${a.type.name}`;
}

/**
 * The hyperlink extension with autolink off. Autolink also links text in a
 * remote render, which y-tiptap never writes, so that window shows a link
 * Yjs lacks (a cell label joined to "er" makes "t0.er"; it does the same in
 * a list, with no table: @docs.plus/extension-hyperlink 2.3, as on main).
 */
const noAutolink = (extension: AnyExtension) =>
  extension.name === "hyperlink"
    ? extension.configure({ autolink: false })
    : extension;

type Win = {
  name: string;
  editor: Editor;
  ydoc: Y.Doc;
  writable: boolean;
  /** Updates this window made while read-only. */
  readOnlyWrites: number;
};

const bindingOf = (win: Win) =>
  ySyncPluginKey.getState(win.editor.state)?.binding as ProsemirrorBinding;

/** `pos` from `from` through a relative position into `to`. */
function across(from: Win, to: Win, pos: number): number | null {
  const source = bindingOf(from);
  const target = bindingOf(to);
  const rel = absolutePositionToRelativePosition(
    pos,
    source.type,
    source.mapping,
  );
  return relativePositionToAbsolutePosition(
    to.ydoc,
    target.type,
    rel,
    target.mapping,
  );
}

/** The paragraph holding `TAIL`, and where its content starts. */
function tailAt(doc: PMNode): number {
  let at = -1;
  doc.forEach((node, offset) => {
    if (node.textContent === TAIL) at = offset + 1;
  });
  if (at < 0) throw new Error("no tail");
  return at;
}

/** Where the text block holding `pos` ends, before the tail. */
const beforeTail = (doc: PMNode) => tailAt(doc) - 1;

type Step = {
  kind: string;
  detail: string;
  /** Cells the step itself may add, past any fill; null: not checked. */
  ownCells: number | null;
};

const STRUCTURE = [
  "addRowBefore",
  "addRowAfter",
  "deleteRow",
  "addColumnBefore",
  "addColumnAfter",
  "deleteColumn",
  "toggleHeaderRow",
  "toggleHeaderColumn",
  "splitCell",
] as const;

describe("ragged tables across windows, seeded (#423)", () => {
  const editors: { editor: Editor; awareness: Awareness }[] = [];
  /**
   * Destroys every open editor, its element and its awareness, whose
   * interval would keep the whole window alive (10,000 seeds).
   */
  const closeAll = () => {
    for (const { editor, awareness } of editors.splice(0)) {
      const { element } = editor.options;
      editor.destroy();
      awareness.destroy();
      if (element instanceof HTMLElement) element.remove();
    }
  };
  afterEach(closeAll);

  async function open(ydoc: Y.Doc, name: string): Promise<Win> {
    const win = { name, ydoc, writable: true, readOnlyWrites: 0 } as Win;
    ydoc.on("update", (_: Uint8Array, origin: unknown) => {
      if (origin !== "remote" && !win.writable) win.readOnlyWrites += 1;
    });
    const element = document.createElement("div");
    document.body.append(element);
    const awareness = new Awareness(ydoc);
    win.editor = new Editor({
      element,
      extensions: extensionsFor(ydoc, () => win.writable, awareness, LIMIT).map(
        noAutolink,
      ),
    });
    editors.push({ editor: win.editor, awareness });
    await new Promise((resolve) => setTimeout(resolve, 0));
    return win;
  }

  /** Relays whose caret check y-tiptap's text merge skipped. */
  let textMerges = 0;

  const relay = (from: Y.Doc, to: Y.Doc) =>
    Y.applyUpdate(
      to,
      Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)),
      "remote",
    );

  /** A random position in a text block before the tail. */
  function textPos(doc: PMNode, pick: Pick): number {
    const blocks: number[] = [];
    const end = beforeTail(doc);
    doc.descendants((node, pos) => {
      if (node.isTextblock && pos < end)
        blocks.push(pos + 1 + pick(node.content.size + 1));
      return !node.isTextblock;
    });
    return blocks[pick(blocks.length)];
  }

  /** The innermost table around the selection, if any. */
  function tableAtSelection(editor: Editor): PMNode | null {
    const { $from } = editor.state.selection;
    for (let d = $from.depth; d > 0; d -= 1)
      if (isTable($from.node(d))) return $from.node(d);
    return null;
  }

  /** One random step in `win`; null when there was nothing to do. */
  function edit(win: Win, pick: Pick, token: string): Step | null {
    const { editor } = win;
    const { state } = editor;
    const cells = cellsIn(state.doc).filter(
      (c) => c.node.firstChild?.isTextblock,
    );
    const choice = pick(16);
    const inCell = () => {
      const c = cells[pick(cells.length)];
      editor.commands.setTextSelection(
        c.pos + 2 + pick((c.node.firstChild?.content.size ?? 0) + 1),
      );
      return c;
    };
    if (cells.length === 0 && choice < 9) return null;
    switch (choice) {
      case 0:
      case 1: {
        const c = inCell();
        editor.view.dispatch(editor.state.tr.insertText(token));
        return { kind: "type in a cell", detail: `${c.pos}`, ownCells: 0 };
      }
      case 2: {
        const c = inCell();
        return { kind: "caret in a cell", detail: `${c.pos}`, ownCells: 0 };
      }
      case 3: {
        const c = inCell();
        editor.commands.splitBlock();
        return { kind: "Enter in a cell", detail: `${c.pos}`, ownCells: 0 };
      }
      case 4:
      case 5: {
        const c = inCell();
        const tbl = tableAtSelection(editor);
        const ragged = !!tbl && isRagged(tbl);
        const command = STRUCTURE[pick(STRUCTURE.length)];
        const can = editor.can()[command]();
        if (ragged && can)
          throw new Error(`${command} available in a ragged table`);
        const before = editor.state.doc;
        const ran = editor.commands[command]();
        if (ragged && (ran || editor.state.doc !== before))
          throw new Error(`${command} ran in a ragged table`);
        return {
          kind: `command ${command}`,
          detail: `${c.pos}${ragged ? " (ragged)" : ""}`,
          ownCells: null,
        };
      }
      case 6: {
        // A cell selection: only over a whole table; refused over a
        // ragged one.
        // The caret goes in first: it fills a short table.
        editor.commands.setTextSelection(cells[pick(cells.length)].pos + 2);
        const tbl = tableAtSelection(editor);
        const mine = cellsIn(editor.state.doc).filter((x) => x.table === tbl);
        const c = mine.find(
          (x) =>
            x.pos < editor.state.selection.from &&
            editor.state.selection.from < x.pos + x.node.nodeSize,
        );
        const d = mine[pick(mine.length)];
        if (!tbl || !c || !d) return null;
        const ragged = isRagged(tbl);
        const set = editor.commands.setCellSelection({
          anchorCell: c.pos,
          headCell: d.pos,
        });
        if (ragged && set)
          throw new Error("a cell selection over a ragged table");
        if (set && pick(2)) {
          if (pick(2)) editor.commands.mergeCells();
          else editor.commands.setCellAttribute("colwidth", [60 + pick(100)]);
        }
        return {
          kind: "cell selection",
          detail: `${c.pos}-${d.pos}${ragged ? " (ragged)" : ""}`,
          ownCells: null,
        };
      }
      case 7:
      case 8: {
        // A selection anywhere, typed over or deleted.
        const a = textPos(state.doc, pick);
        const b = textPos(state.doc, pick);
        editor.commands.setTextSelection({
          from: Math.min(a, b),
          to: Math.max(a, b),
        });
        const { $from, $to } = editor.state.selection;
        if (choice === 7)
          editor.view.dispatch(editor.state.tr.insertText(token));
        else editor.commands.deleteSelection();
        return {
          kind: choice === 7 ? "type over a selection" : "delete a selection",
          detail: `${Math.min(a, b)}-${Math.max(a, b)}`,
          // Across blocks, ProseMirror may make cells to join what is
          // left (two tables' rows, say).
          ownCells: $from.sameParent($to) ? 0 : null,
        };
      }
      case 9: {
        const at = textPos(state.doc, pick);
        editor.commands.setTextSelection(at);
        editor.view.dispatch(editor.state.tr.insertText(token));
        return { kind: "type", detail: `${at}`, ownCells: 0 };
      }
      case 10:
      case 11: {
        // Paste a ragged table, through the real paste path.
        const rows = raggedRows(pick, `p${token}`);
        const at = textPos(state.doc, pick);
        editor.commands.setTextSelection(at);
        const intoTable = !!tableAtSelection(editor);
        const own = rows.reduce((n, row) => n + row.length, 0);
        editor.view.pasteHTML(tableHtml(rows));
        return {
          kind: intoTable ? "paste a table into a table" : "paste a table",
          detail: `${at} (${rows.map((r) => r.length).join(",")})`,
          // Its cells, and a fill of at most the limit. Into a whole
          // table, prosemirror-tables may add rows and columns for them.
          ownCells: intoTable ? null : own,
        };
      }
      case 12:
        editor.commands.undo();
        return { kind: "undo", detail: "", ownCells: null };
      case 13:
        editor.commands.redo();
        return { kind: "redo", detail: "", ownCells: null };
      default:
        return null;
    }
  }

  function check(win: Win, pick: Pick, label: () => string): void {
    const { doc } = win.editor.state;
    const fresh = freshDoc(win.ydoc, win.editor.schema);
    if (!sameDoc(doc, fresh))
      throw new Error(
        `${label()}: ${win.name} shows another document than a fresh window: ${firstDiff(doc, fresh)}`,
      );
    for (const pos of textPositions(doc, pick)) {
      const back = across(win, win, pos);
      if (back !== pos)
        throw new Error(
          `${label()}: ${win.name}'s position ${pos} came back as ${back}`,
        );
    }
    if (win.readOnlyWrites > 0)
      throw new Error(`${label()}: ${win.name} wrote while read-only`);
    // No cell selection over a ragged table.
    const sel = win.editor.state.selection;
    if (sel instanceof CellSelection && isRagged(sel.$anchorCell.node(-1)))
      throw new Error(`${label()}: a cell selection in a ragged table`);
  }

  async function runSeed(seed: number): Promise<number> {
    const pick = random(seed);
    const base = seeded(randomDoc(pick));
    // Now and then Hocus filled the large tables it could on load.
    if (pick(4) === 0)
      fillRaggedTables(base, {
        schema: HEADLESS,
        maxDocBytes: ROOMY,
        minFillBytes: LIMIT,
      });
    const docs = [new Y.Doc(), new Y.Doc()];
    // Client ids from the seed: they order concurrent inserts.
    docs[0].clientID = 1 + pick(2 ** 30);
    docs[1].clientID = docs[0].clientID + 1 + pick(2 ** 20);
    for (const doc of docs) Y.applyUpdate(doc, Y.encodeStateAsUpdate(base));
    const wins = [await open(docs[0], "A"), await open(docs[1], "B")];
    const log: string[] = [];
    const label = () => `seed ${seed}\n${log.join("\n")}`;
    for (const win of wins) check(win, pick, label);
    let steps = 0;
    let synced = true;
    for (let s = 0; s < STEPS; s += 1) {
      const actor = wins[pick(2)];
      const other = actor === wins[0] ? wins[1] : wins[0];
      // The other window's caret sits in the tail while this one edits.
      const tail = tailAt(other.editor.state.doc);
      const offset = pick(TAIL.length + 1);
      other.editor.commands.setTextSelection(tail + offset);
      for (const win of wins)
        yUndoPluginKey.getState(win.editor.state)?.undoManager.stopCapturing();

      // Before: locked tables' rows, every cell, small tables' fill.
      const view = actor.editor.state;
      const locked = tablesIn(view.doc)
        .filter(({ node }) => isLockedTable(view, node))
        .map(({ node, pos }) => ({ pos, rows: rowWidths(node) }));
      const cellsBefore = yCells(actor.ydoc);
      const tablesBefore = new Set(tablesIn(view.doc).map(({ node }) => node));

      // The step's transactions, appended ones included.
      const mapping = new Mapping();
      const onTransaction = ({
        transaction,
        appendedTransactions,
      }: {
        transaction: Transaction;
        appendedTransactions: Transaction[];
      }) => {
        for (const tr of [transaction, ...appendedTransactions])
          mapping.appendMapping(tr.mapping);
      };
      actor.editor.on("transaction", onTransaction);
      let step: Step | null;
      try {
        if (actor === wins[0] && pick(10) === 0) {
          actor.writable = !actor.writable;
          actor.editor.setEditable(actor.writable);
          await Promise.resolve();
          step = {
            kind: actor.writable ? "writable" : "read-only",
            detail: "",
            ownCells: 0,
          };
        } else if (!actor.writable) step = null;
        else step = edit(actor, pick, `k${s}`);
      } catch (error) {
        throw new Error(
          `${label()}\n${s}: ${actor.name} threw: ${error}\n${(error as Error).stack}`,
        );
      }
      actor.editor.off("transaction", onTransaction);
      if (!step) continue;
      steps += 1;
      log.push(`${s}: ${actor.name} ${step.kind} ${step.detail}`);

      // (iii) before the other window's changes arrive.
      // Read in the document through the step's mapping, not by Yjs
      // element: y-tiptap may reuse a table's element for another (a table
      // pasted before it), and (i) holds the document to Yjs.
      const { doc } = actor.editor.state;
      for (const { pos, rows } of locked) {
        // Removed whole, or undone or redone with what made it.
        if (mapping.mapResult(pos + 1).deleted) continue;
        if (step.kind === "undo" || step.kind === "redo") continue;
        const now = doc.nodeAt(mapping.map(pos, 1));
        const after = now && isTable(now) ? rowWidths(now) : null;
        if (JSON.stringify(after) !== JSON.stringify(rows))
          throw new Error(
            `${label()}: a locked table's rows ${JSON.stringify(rows)} became ${JSON.stringify(after)}`,
          );
      }
      // A window fills each table it changes, and the one its caret lands
      // in first, at most once, by at most its limit.
      const changed = tablesIn(actor.editor.state.doc).filter(
        ({ node }) => !tablesBefore.has(node),
      ).length;
      const fills = (changed + 1) * FILL_CELLS;
      const grown = yCells(actor.ydoc) - cellsBefore;
      if (step.ownCells !== null && grown > step.ownCells + fills)
        throw new Error(
          `${label()}: Yjs gained ${grown} cells, past ${step.ownCells} + ${fills}`,
        );

      // Edits overlap: the updates go now, or with a later step.
      // y-tiptap renders a relay once, or again after it merges two texts
      // that concurrent typing left in one empty text block (a write in
      // its own render), from the first render's stale caret position: it
      // moves a caret in another block by the merged text's length, with
      // no table in the document too (y-tiptap 3.3.1).
      let renders = 0;
      const onRender = ({ transaction }: { transaction: Transaction }) => {
        if (transaction.getMeta(ySyncPluginKey)?.isChangeOrigin) renders += 1;
      };
      if (pick(3) > 0) {
        other.editor.on("transaction", onRender);
        relay(actor.ydoc, other.ydoc);
        other.editor.off("transaction", onRender);
        relay(other.ydoc, actor.ydoc);
        synced = true;
      } else synced = false;
      for (const win of wins) check(win, pick, label);
      if (synced) {
        for (const pos of textPositions(actor.editor.state.doc)) {
          const there = across(actor, other, pos);
          if (there !== pos)
            throw new Error(
              `${label()}: ${actor.name}'s position ${pos} reads ${there} in ${other.name}`,
            );
        }
        const { $from } = other.editor.state.selection;
        if (renders > 1) textMerges += 1;
        else if (
          $from.parent.textContent !== TAIL ||
          $from.parentOffset !== offset
        )
          throw new Error(
            `${label()}: ${other.name}'s caret in the tail at ${offset} moved to ${JSON.stringify($from.parent.textContent)} at ${$from.parentOffset}`,
          );
      }
    }
    relay(docs[0], docs[1]);
    relay(docs[1], docs[0]);
    for (const win of wins) check(win, pick, label);

    // A real fresh window shows what the windows show.
    const copy = new Y.Doc();
    Y.applyUpdate(copy, Y.encodeStateAsUpdate(docs[0]));
    const fresh = await open(copy, "fresh");
    check(fresh, pick, label);
    if (!sameDoc(fresh.editor.state.doc, wins[1].editor.state.doc))
      throw new Error(`${label()}: a fresh window shows another document`);

    // Hocus fills only the locked tables, which then open whole.
    const loaded = new Y.Doc();
    Y.applyUpdate(loaded, Y.encodeStateAsUpdate(docs[0]));
    const shown = freshDoc(loaded);
    fillRaggedTables(loaded, {
      schema: HEADLESS,
      maxDocBytes: ROOMY,
      minFillBytes: LIMIT,
    });
    const after = freshDoc(loaded);
    const before = tablesIn(shown);
    const filled = tablesIn(after);
    if (before.length === filled.length)
      before.forEach(({ node }, i) => {
        const was = fillSize(node);
        // Its own rows and cells: a large table in one of its cells is
        // Hocus's to fill.
        if (
          (!was || fillBytes(was) <= LIMIT) &&
          shape(filled[i].node) !== shape(node)
        )
          throw new Error(`${label()}: Hocus filled a window's table`);
      });
    closeAll();
    return steps;
  }

  it(
    `windows show what Yjs holds, keep positions, and never fill a locked table (${SEEDS} seeds)`,
    async () => {
      const started = performance.now();
      let steps = 0;
      const seeds = ONLY
        ? [ONLY]
        : Array.from({ length: SEEDS }, (_, i) => i + 1);
      for (const seed of seeds) {
        steps += await runSeed(seed);
        if (process.env.TABLE_FILL_FUZZ_MEMORY && seed % 1000 === 0)
          console.log(
            `seed ${seed}: ${Math.round(process.memoryUsage().rss / 1e6)} MB`,
          );
      }
      console.log(
        `table-fill fuzz: ${seeds.length} seeds, ${steps} steps, ${textMerges} y-tiptap text merges, ${Math.round(performance.now() - started)} ms`,
      );
      expect(steps).toBeGreaterThan(seeds.length * STEPS * 0.5);
      // No time budget: room for a loaded runner.
    },
    120_000 + SEEDS * 500,
  );
});
