/**
 * Fills a document's ragged tables once, when Hocus loads it (#423). A
 * ragged table (rows with too few cells) only comes from a client writing
 * Yjs by hand; each editor window fills it (`TableSpanGuard`), and a
 * window's fill reached Yjs with its next local edit. Two windows whose
 * first edits crossed both wrote it, doubling the cells, and at 14,000
 * short rows the write (over 1 MB) passed the size cap, so Hocus refused
 * it and the editor went read-only.
 *
 * Hocus runs one load per document before any client syncs, so filling
 * here, under the server's own client id, has no second writer to race.
 * The cells go where the editor puts them: the same `fillTable`, on a
 * skeleton of each table (its rows, cells and their spans), so the
 * editor finds nothing left to fill.
 *
 * Bounded three ways:
 * - Spans: only a table whose spans `boundTableSpans` keeps as stored
 *   (in document order, sharing one budget, as the editor's first pass
 *   does) is filled. Others are the editor's to bound and fill, so the
 *   table map here never outgrows what the editor would draw.
 * - Cells: only a table whose fill stays within its own allowance (one
 *   cell per row, `spanAllowance`) is filled: an honest ragged table, a
 *   row a cell short here and there, or the #423 shape of two cells above
 *   one-cell rows. The fill then adds about what the stored rows cost
 *   their writer, so a small document can't be inflated here. A table
 *   past it draws on the editor's shared fill budget, and a fill here
 *   would hand that budget on to the next table.
 * - Size: the fill's estimated update (`fillBytes`) must fit
 *   `tableFillLimit`, a share of the room left under the document's cap.
 *   Past it nothing is written; each window shows the tables filled and
 *   keeps the fill out of Yjs (`TableSpanGuard`).
 *
 * Yjs and ProseMirror's model only: no editor schema, no DOM.
 */
import { type Node as PMNode, Schema } from "@tiptap/pm/model";
import * as Y from "yjs";

import { fillTable, type TableFill } from "@/lib/table-fill";
import {
  boundTableSpans,
  type SpanBudget,
  spanAllowance,
  spanBudget,
} from "@/lib/table-span";
import { EDITOR_FRAGMENT_NAME } from "@/lib/yjs-mark-migration";

/** Transaction origin of the load-time fill. */
export const TABLE_FILL_ORIGIN = "table-fill-load";

/**
 * Bytes one filled cell adds to a Yjs update, rounded up: the cell, its
 * two span attributes and its empty paragraph, as y-tiptap or Hocus
 * writes them. Measured at 78-83 B with a server-sized client id; the
 * margin covers larger clocks (`tests/unit/lib/table-fill-load.test.ts`).
 */
export const TABLE_FILL_CELL_BYTES = 96;

/** Bytes one cell attribute fix adds (a span or column width set again). */
export const TABLE_FILL_PATCH_BYTES = 48;

/** What writing `fill` to Yjs adds to an update, rounded up. */
export const fillBytes = (fill: Pick<TableFill, "cells" | "patched">) =>
  fill.cells * TABLE_FILL_CELL_BYTES + fill.patched * TABLE_FILL_PATCH_BYTES;

/**
 * The share of a document's room under its size cap that Hocus may spend
 * filling its ragged tables when it loads: the rest stays for its
 * writers. Past it, the tables stay ragged in Yjs and each window shows
 * them filled without writing the fill (`TableSpanGuard`).
 */
export const TABLE_FILL_HEADROOM_SHARE = 0.5;

/** The most a load-time fill may write to a document of `docBytes`. */
export const tableFillLimit = (docBytes: number, maxDocBytes: number) =>
  Math.floor(TABLE_FILL_HEADROOM_SHARE * Math.max(0, maxDocBytes - docBytes));

const CELL_ATTRS = {
  colspan: { default: 1 },
  rowspan: { default: 1 },
  colwidth: { default: null },
};

/**
 * Tables as `fillTable` and prosemirror-tables' map read them: rows,
 * cells and the cells' spans and widths. Cell content never matters, so
 * a skeleton cell is empty. Node names are the editor's.
 */
const skeleton = new Schema({
  nodes: {
    doc: { content: "table*" },
    text: {},
    table: { content: "tableRow*", tableRole: "table" },
    tableRow: {
      content: "(tableCell | tableHeader)*",
      tableRole: "row",
    },
    tableCell: { attrs: CELL_ATTRS, tableRole: "cell" },
    tableHeader: { attrs: CELL_ATTRS, tableRole: "header_cell" },
  },
});

const CELL_NAMES = new Set(["tableCell", "tableHeader"]);

type Cell = {
  name: string;
  colspan: unknown;
  rowspan: unknown;
  colwidth: unknown;
};

/** `el`'s element children, or null when it holds text. */
function elements(el: Y.XmlElement): Y.XmlElement[] | null {
  const children = el.toArray();
  return children.every((child) => child instanceof Y.XmlElement)
    ? (children as Y.XmlElement[])
    : null;
}

/** A table's row in Yjs and its cells. */
type Row = { el: Y.XmlElement; cells: Y.XmlElement[] };

/**
 * `table`'s rows, or null for a shape the editor's schema wouldn't hold
 * as a table (a row of something else, text in a row): left as it is.
 */
function readRows(table: Y.XmlElement): Row[] | null {
  const rows = elements(table);
  if (!rows) return null;
  const out: Row[] = [];
  for (const el of rows) {
    if (el.nodeName !== "tableRow") return null;
    const cells = elements(el);
    if (!cells?.every((cell) => CELL_NAMES.has(cell.nodeName))) return null;
    out.push({ el, cells });
  }
  return out;
}

const cellOf = (el: Y.XmlElement): Cell => ({
  name: el.nodeName,
  colspan: el.getAttribute("colspan"),
  rowspan: el.getAttribute("rowspan"),
  colwidth: el.getAttribute("colwidth"),
});

/** A stored span the editor reads as `bounded`: absent reads as 1. */
const keeps = (stored: unknown, bounded: number) => (stored ?? 1) === bounded;

const isColwidth = (value: unknown) =>
  value === undefined ||
  value === null ||
  (Array.isArray(value) &&
    value.every((w) => typeof w === "number" && Number.isFinite(w)));

/**
 * Whether the editor shows `rows` with every span as stored (spending
 * `budget` as its first pass would), and every width is one it reads.
 */
function spansKept(rows: Cell[][], budget: SpanBudget): boolean {
  if (!rows.every((row) => row.every((cell) => isColwidth(cell.colwidth))))
    return false;
  const bounded = boundTableSpans(rows, budget);
  return rows.every((row, r) =>
    row.every(
      (cell, i) =>
        keeps(cell.colspan, bounded[r][i].colspan) &&
        keeps(cell.rowspan, bounded[r][i].rowspan),
    ),
  );
}

/** Whether `rows` is whole at a glance: same widths, no spans, no widths. */
const plain = (rows: Cell[][]) =>
  rows.every(
    (row) =>
      row.length === rows[0].length &&
      row.every(
        (cell) =>
          (cell.colspan ?? 1) === 1 &&
          (cell.rowspan ?? 1) === 1 &&
          cell.colwidth == null,
      ),
  );

function skeletonOf(rows: Cell[][]): PMNode {
  const { table, tableRow } = skeleton.nodes;
  return table.create(
    null,
    rows.map((row) =>
      tableRow.create(
        null,
        row.map(({ name, colspan, rowspan, colwidth }) =>
          skeleton.nodes[name].create({
            colspan: colspan ?? 1,
            rowspan: rowspan ?? 1,
            colwidth: colwidth ?? null,
          }),
        ),
      ),
    ),
  );
}

/** A table to fill: its Yjs rows, its skeleton and the skeleton filled. */
type Planned = { rows: Row[]; raw: PMNode; fill: TableFill };

/** Every table in `parent`, a table before the ones nested in its cells. */
function forEachTable(
  parent: Y.XmlFragment | Y.XmlElement,
  visit: (table: Y.XmlElement) => void,
): void {
  for (const child of parent.toArray()) {
    if (!(child instanceof Y.XmlElement)) continue;
    if (child.nodeName === "table") visit(child);
    forEachTable(child, visit);
  }
}

/** The tables in `fragment` to fill, in document order. */
function plan(fragment: Y.XmlFragment): Planned[] {
  const budget = spanBudget();
  const planned: Planned[] = [];
  forEachTable(fragment, (table) => {
    const rows = readRows(table);
    if (!rows || rows.length === 0) return;
    const cells = rows.map((row) => row.cells.map(cellOf));
    if (plain(cells) || !spansKept(cells, budget)) return;
    const raw = skeletonOf(cells);
    const fill = fillTable(raw);
    const count = cells.reduce((sum, row) => sum + row.length, 0);
    if (fill && fill.cells <= spanAllowance(rows.length, count).fill)
      planned.push({ rows, raw, fill });
  });
  return planned;
}

/** A filled cell as y-tiptap writes one: non-null attributes, empty paragraph. */
function newCell(cell: PMNode): Y.XmlElement {
  const el = new Y.XmlElement(cell.type.name);
  for (const [key, value] of Object.entries(cell.attrs))
    if (value !== null) el.setAttribute(key, value);
  el.insert(0, [new Y.XmlElement("paragraph")]);
  return el;
}

/** Sets `el`'s attributes that `next` changed from `prev`, as y-tiptap would. */
function patchCell(el: Y.XmlElement, prev: PMNode, next: PMNode): void {
  for (const key of Object.keys(CELL_ATTRS)) {
    const value = next.attrs[key];
    if (value === prev.attrs[key]) continue;
    if (value === null) el.removeAttribute(key);
    else el.setAttribute(key, value);
  }
}

/** Writes one planned fill into its Yjs table. */
function apply({ rows, raw, fill }: Planned): void {
  const atStart = new Map<number, boolean>();
  for (let k = 0; k < fill.added.length; k += 3)
    atStart.set(fill.added[k], fill.added[k + 1] === 1);
  for (let r = 0; r < rows.length; r += 1) {
    const before = raw.child(r);
    const after = fill.table.child(r);
    if (after === before) continue;
    const add = after.childCount - before.childCount;
    const first = atStart.get(r) ? add : 0;
    for (let i = 0; i < before.childCount; i += 1) {
      const next = after.child(first + i);
      if (next !== before.child(i))
        patchCell(rows[r].cells[i], before.child(i), next);
    }
    if (add === 0) continue;
    const cells: Y.XmlElement[] = [];
    const from = atStart.get(r) ? 0 : before.childCount;
    for (let i = 0; i < add; i += 1) cells.push(newCell(after.child(from + i)));
    const { el } = rows[r];
    el.insert(atStart.get(r) ? 0 : el.length, cells);
  }
}

export type TableFillOutcome =
  | { status: "none" }
  | {
      status: "filled" | "skipped";
      /** Tables that needed a fill. */
      tables: number;
      /** Cells the fill adds. */
      cells: number;
      /** The fill's estimated update (`fillBytes`). */
      estimatedBytes: number;
      /** The most a fill may write to this document (`tableFillLimit`). */
      limitBytes: number;
      /** The document's encoded size before the fill. */
      docBytes: number;
    };

/**
 * Fills every ragged table in `doc`'s editor fragment that the editor
 * would fill without narrowing its spans, in one transaction under
 * `doc`'s client id, unless the fill's estimated size passes
 * `tableFillLimit(docBytes, maxDocBytes)`; then it writes nothing.
 */
export function fillRaggedTables(
  doc: Y.Doc,
  { maxDocBytes }: { maxDocBytes: number },
): TableFillOutcome {
  if (!doc.share.has(EDITOR_FRAGMENT_NAME)) return { status: "none" };
  const planned = plan(doc.getXmlFragment(EDITOR_FRAGMENT_NAME));
  if (planned.length === 0) return { status: "none" };

  let cells = 0;
  let patched = 0;
  for (const { fill } of planned) {
    cells += fill.cells;
    patched += fill.patched;
  }
  const estimatedBytes = fillBytes({ cells, patched });
  const docBytes = Y.encodeStateAsUpdate(doc).byteLength;
  const limitBytes = tableFillLimit(docBytes, maxDocBytes);
  const outcome = {
    tables: planned.length,
    cells,
    estimatedBytes,
    limitBytes,
    docBytes,
  };
  if (estimatedBytes > limitBytes) return { status: "skipped", ...outcome };
  doc.transact(() => {
    for (const table of planned) apply(table);
  }, TABLE_FILL_ORIGIN);
  return { status: "filled", ...outcome };
}
