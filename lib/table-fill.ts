/**
 * Fills out a table the way prosemirror-tables' `fixTable` does, as one
 * new node (#415). `fixTable` makes a step per short row and per cell it
 * corrects, and each step rebuilds the table, so a ragged table of 14,000
 * rows took 14 s: y-tiptap hands the raw table back, as Yjs holds it, on
 * every remote change, and Tiptap's `getChangedRanges` is quadratic in
 * steps too.
 *
 * Each raw row's fill is kept, so a remote change to one cell refills
 * only that cell's row (`TableSpanGuard` keeps each raw table's whole
 * fix, so one that leaves the table alone gets the same node back).
 *
 * Shared by the editor's `TableSpanGuard` and Hocus, which fills ragged
 * tables once when a document loads (#423, `lib/table-fill-load.ts`), so
 * both put the same cells in the same places: no editor or DOM imports.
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
 * its index, 1 when they went in at the row's start (else at its end)
 * and their size. `cells` counts the cells added, `patched` the cells
 * whose attributes changed.
 */
export type TableFill = {
  table: PMNode;
  added: readonly number[];
  cells: number;
  patched: number;
};

type CellAttrs = Parameters<typeof removeColSpan>[0];

/** A raw row filled out by `add` cells, at its start or end. */
type RowFill = { add: number; atStart: boolean; row: PMNode };

/** Each raw row's last fill, reused while it needs the same one. */
const rowFills = new WeakMap<PMNode, RowFill>();

function fillRow(row: PMNode, add: number, atStart: boolean): PMNode {
  const last = rowFills.get(row);
  if (last && last.add === add && last.atStart === atStart) return last.row;
  const role: TableRole = row.firstChild?.type.spec.tableRole ?? "cell";
  const type = tableNodeTypes(row.type.schema)[role];
  const cells: PMNode[] = [];
  for (let i = 0; i < add; i += 1) {
    const cell = type.createAndFill();
    if (cell) cells.push(cell);
  }
  const content = atStart
    ? Fragment.fromArray(cells).append(row.content)
    : row.content.append(Fragment.fromArray(cells));
  const filled = row.copy(content);
  rowFills.set(row, { add, atStart, row: filled });
  return filled;
}

/**
 * `table` as `fixTable` leaves it, built once, or null when it has no
 * problems or one only `fixTable` handles (a table with no cells, which
 * it deletes). Cell attributes are patched where `fixTable` would set them
 * (the last patch of a cell wins, read from the raw cell as `fixTable`
 * does) and the missing cells added where it would insert them.
 */
export function fillTable(table: PMNode): TableFill | null {
  const map = TableMap.get(table);
  if (!map.problems) return null;
  const mustAdd = new Array<number>(map.height).fill(0);
  const patches = new Map<number, Record<string, unknown>>();
  for (const problem of map.problems) {
    if (problem.type === "zero_sized") return null;
    if (problem.type === "missing") {
      mustAdd[problem.row] += problem.n;
      continue;
    }
    const cell = table.nodeAt(problem.pos);
    if (!cell) continue;
    const { attrs } = cell;
    if (problem.type === "collision") {
      for (let j = 0; j < attrs.rowspan; j += 1)
        mustAdd[problem.row + j] += problem.n;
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
  // `fixTable` adds to the last row needing cells at its start when it is
  // the only one or follows the first one (prosemirror-tables #1023).
  const first = mustAdd.findIndex((n) => n > 0);
  const last = mustAdd.findLastIndex((n) => n > 0);
  const added: number[] = [];
  const rows: PMNode[] = [];
  let cells = 0;
  let pos = 0;
  for (let i = 0; i < table.childCount; i += 1) {
    let row = table.child(i);
    if (patches.size > 0) row = patchRow(row, pos + 1, patches);
    const add = mustAdd[i] ?? 0;
    if (add > 0) {
      const atStart = (i === 0 || first === i - 1) && last === i;
      const filled = fillRow(row, add, atStart);
      added.push(i, atStart ? 1 : 0, filled.content.size - row.content.size);
      cells += filled.childCount - row.childCount;
      row = filled;
    }
    rows.push(row);
    pos += table.child(i).nodeSize;
  }
  return {
    table: table.copy(Fragment.fromArray(rows)),
    added,
    cells,
    patched: patches.size,
  };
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
