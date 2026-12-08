/**
 * Fills out a table the way prosemirror-tables' `fixTable` does, but at
 * each short row's end (see `fillTable`), as one new node (#415).
 * `fixTable` makes a step per short row and per cell it corrects, and
 * each step rebuilds the table, so a ragged table of 14,000 rows took
 * 14 s, and Tiptap's `getChangedRanges` is quadratic in steps too.
 *
 * Each raw row's fill is kept, so a change to one cell refills only that
 * cell's row (`TableSpanGuard` keeps each raw table's whole fix, so one
 * that leaves the table alone gets the same node back).
 *
 * Who fills a ragged table depends on its fill's size (#423,
 * `fillSize`): an editor window fills one up to
 * `TABLE_FILL_CLIENT_MAX_BYTES`, with its own next edit in the table
 * (`TableSpanGuard`), and Hocus one past it, once, when the document
 * loads (`lib/table-fill-load.ts`). Both read the size here, so no table
 * is filled by both. No editor or DOM imports.
 */
import { Fragment, type Node as PMNode } from "@tiptap/pm/model";
import {
  removeColSpan,
  TableMap,
  type TableRole,
  tableNodeTypes,
} from "@tiptap/pm/tables";

/**
 * A filled table and where its cells went in: for each row that got any,
 * its index and their size (they go in at the row's end). `cells` counts
 * the cells added, `patched` the cells whose attributes changed.
 */
export type TableFill = {
  table: PMNode;
  added: readonly number[];
  cells: number;
  patched: number;
};

/**
 * What a fill adds: cells, and cells whose attributes it sets. `ragged`
 * says whether the table's shape needs it (rows short of cells, spans
 * that overlap or run past the last row: prosemirror-tables' map of it
 * has holes), not only its column widths, which disagree harmlessly.
 */
export type FillSize = Pick<TableFill, "cells" | "patched"> & {
  ragged: boolean;
};

/**
 * Bytes one filled cell adds to a Yjs update, rounded up: the cell, its
 * two span attributes and its empty paragraph, as y-tiptap or Hocus
 * writes them. Measured at 78-83 B with a server-sized client id; the
 * margin covers larger clocks (`tests/unit/lib/table-fill-load.test.ts`).
 */
export const TABLE_FILL_CELL_BYTES = 96;

/** Bytes one cell attribute fix adds (a span or column width set again). */
export const TABLE_FILL_PATCH_BYTES = 48;

/** What writing a fill of `size` to Yjs adds to an update, rounded up. */
export const fillBytes = (size: Pick<FillSize, "cells" | "patched">) =>
  size.cells * TABLE_FILL_CELL_BYTES + size.patched * TABLE_FILL_PATCH_BYTES;

/**
 * The largest fill an editor window writes (`fillBytes`, 64 KiB: 682
 * empty cells); Hocus fills only larger ones, when a document loads
 * (#423). A table a few cells short, the honest kind, is far below it,
 * so windows fill it with their next edit there, as before. Above it, a
 * window leaves the table as stored and locks its layout: its next edit
 * wrote a fill to Yjs, over 1 MB at 14,000 short rows, past the size cap,
 * and two windows whose edits crossed both wrote one. At 64 KiB that
 * doubling costs at most 128 KiB, under 2% of production's 8 MiB cap.
 *
 * A code constant, not an environment setting: windows and Hocus must
 * read the same number, or a table between theirs would be filled twice
 * (or by neither, and stay locked). Tests pass a smaller one to both.
 */
export const TABLE_FILL_CLIENT_MAX_BYTES = 64 * 1024;

type CellAttrs = Parameters<typeof removeColSpan>[0];

/** A table's map (`problems` and `height` are read) and its cells by offset. */
export type MappedTable = {
  map: Pick<TableMap, "width" | "height" | "map" | "problems">;
  cellAt(pos: number): PMNode | null;
};

/**
 * Maps a table for a fill. The editor uses prosemirror-tables' cached
 * `TableMap`; Hocus passes `linearTableMap` (`lib/table-fill-map.ts`),
 * which finds the same problems in linear time.
 */
export type TableMapper = (table: PMNode) => MappedTable;

const tableMap: TableMapper = (table) => ({
  map: TableMap.get(table),
  cellAt: (pos) => table.nodeAt(pos),
});

/** Cells each row needs and the cell attributes to set, by position. */
type FillPlan = {
  mustAdd: number[];
  patches: Map<number, Record<string, unknown>>;
  cells: number;
  ragged: boolean;
};

/**
 * What `fixTable` would do to `table`, or null when it has no problems or
 * one only `fixTable` handles (a table with no cells, which it deletes).
 * Cell attributes are patched where `fixTable` would set them (the last
 * patch of a cell wins, read from the raw cell as `fixTable` does).
 */
function planFill(table: PMNode, mapOf = tableMap): FillPlan | null {
  const { map, cellAt } = mapOf(table);
  if (!map.problems) return null;
  const mustAdd = new Array<number>(map.height).fill(0);
  const patches = new Map<number, Record<string, unknown>>();
  let cells = 0;
  let ragged = false;
  for (const problem of map.problems) {
    if (problem.type === "zero_sized") return null;
    if (problem.type !== "colwidth mismatch") ragged = true;
    if (problem.type === "missing") {
      mustAdd[problem.row] += problem.n;
      cells += problem.n;
      continue;
    }
    const cell = cellAt(problem.pos);
    if (!cell) continue;
    const { attrs } = cell;
    if (problem.type === "collision") {
      for (let j = 0; j < attrs.rowspan; j += 1)
        if (problem.row + j < mustAdd.length) {
          mustAdd[problem.row + j] += problem.n;
          cells += problem.n;
        }
      patches.set(
        problem.pos,
        removeColSpan(
          attrs as CellAttrs,
          attrs.colspan - problem.n,
          problem.n,
        ) as unknown as Record<string, unknown>,
      );
    } else if (problem.type === "overlong_rowspan")
      patches.set(problem.pos, {
        ...attrs,
        rowspan: attrs.rowspan - problem.n,
      });
    else patches.set(problem.pos, { ...attrs, colwidth: problem.colwidth });
  }
  return { mustAdd, patches, cells, ragged };
}

/** Each table's fill size, by node: tables are immutable. */
const sizes = new WeakMap<PMNode, FillSize | null>();

/**
 * What filling `table` adds (`fillTable`), without building it, or null
 * when there is nothing to fill: one look at its map's problems. It
 * leaves out the column widths new cells take (`fillTable`'s `patched`
 * can be larger): an estimate, the same in every window and in Hocus.
 */
export function fillSize(table: PMNode, mapOf = tableMap): FillSize | null {
  let size = sizes.get(table);
  if (size === undefined) {
    const plan = planFill(table, mapOf);
    size = plan && {
      cells: plan.cells,
      patched: plan.patches.size,
      ragged: plan.ragged,
    };
    sizes.set(table, size);
  }
  return size;
}

/** Whether `table`'s shape needs a fill (`FillSize`'s `ragged`). */
export const isRagged = (table: PMNode) => fillSize(table)?.ragged === true;

/** Whether `table`'s fill is past `maxBytes`: a window leaves it as stored. */
export function isLargeFill(
  table: PMNode,
  maxBytes = TABLE_FILL_CLIENT_MAX_BYTES,
  mapOf = tableMap,
): boolean {
  const size = fillSize(table, mapOf);
  return size !== null && fillBytes(size) > maxBytes;
}

/** A raw row filled out by `add` cells at its end. */
type RowFill = { add: number; row: PMNode };

/** Each raw row's last fill, reused while it needs the same one. */
const rowFills = new WeakMap<PMNode, RowFill>();

function fillRow(row: PMNode, add: number): PMNode {
  const last = rowFills.get(row);
  if (last && last.add === add) return last.row;
  const role: TableRole = row.firstChild?.type.spec.tableRole ?? "cell";
  const type = tableNodeTypes(row.type.schema)[role];
  const cells: PMNode[] = [];
  for (let i = 0; i < add; i += 1) {
    const cell = type.createAndFill();
    if (cell) cells.push(cell);
  }
  const filled = row.copy(row.content.append(Fragment.fromArray(cells)));
  rowFills.set(row, { add, row: filled });
  return filled;
}

/**
 * `table` as `fixTable` leaves it, built once, or null when it has no
 * problems or one only `fixTable` handles (`planFill`), with the missing
 * cells added at each short row's end.
 *
 * `fixTable` adds them at a row's start when it is the last short row and
 * the only one or right after the first (prosemirror-tables #1023): where
 * a row's cells go then depends on which other rows are short. At the
 * end, a row's fill depends on the table's width only, so a window and
 * Hocus (`lib/table-fill-load.ts`) put them in the same places. Every
 * window fills here before prosemirror-tables sees a table
 * (`TableSpanGuard`).
 */
export function fillTable(table: PMNode, mapOf = tableMap): TableFill | null {
  const plan = planFill(table, mapOf);
  if (!plan) return null;
  const { mustAdd, patches } = plan;
  const added: number[] = [];
  const rows: PMNode[] = [];
  let cells = 0;
  let pos = 0;
  for (let i = 0; i < table.childCount; i += 1) {
    let row = table.child(i);
    if (patches.size > 0) row = patchRow(row, pos + 1, patches);
    const add = mustAdd[i] ?? 0;
    if (add > 0) {
      const filled = fillRow(row, add);
      added.push(i, filled.content.size - row.content.size);
      cells += filled.childCount - row.childCount;
      row = filled;
    }
    rows.push(row);
    pos += table.child(i).nodeSize;
  }
  const filled = table.copy(Fragment.fromArray(rows));
  // A new cell under a column with a width shows that width as missing
  // on the next look: set it now, so one fill leaves the table whole.
  const widths = cells > 0 ? planFill(filled, mapOf) : null;
  if (!widths) return { table: filled, added, cells, patched: patches.size };
  return {
    table: patchRows(filled, widths.patches),
    added,
    cells,
    patched: patches.size + widths.patches.size,
  };
}

/** `table` with `patches` set, by position in it. */
function patchRows(
  table: PMNode,
  patches: ReadonlyMap<number, Record<string, unknown>>,
): PMNode {
  const rows: PMNode[] = [];
  let pos = 0;
  table.forEach((row) => {
    rows.push(patchRow(row, pos + 1, patches));
    pos += row.nodeSize;
  });
  return table.copy(Fragment.fromArray(rows));
}

/** `row` (whose content starts at `start` in its table) with `patches` set. */
function patchRow(
  row: PMNode,
  start: number,
  patches: ReadonlyMap<number, Record<string, unknown>>,
): PMNode {
  let cells: PMNode[] | null = null;
  row.forEach((cell, offset, index) => {
    const attrs = patches.get(start + offset);
    if (!attrs) return;
    cells ??= row.children.slice();
    cells[index] = cell.type.create(attrs, cell.content, cell.marks);
  });
  return cells ? row.copy(Fragment.fromArray(cells)) : row;
}
