/**
 * prosemirror-tables' `TableMap` (1.8.5 `computeMap`) in linear time, for
 * Hocus's load-time fill (#423, `lib/table-fill-load.ts`). Its width and
 * problems are the ones `TableMap.get` finds, in the same order, so
 * `fillSize` and `fillTable` read the same fill from either, and a table
 * is still a window's or Hocus's, never both
 * (`tests/unit/lib/table-fill-map.test.ts` compares them on seeded
 * random tables).
 *
 * `computeMap` is quadratic in rows in three places, which a client
 * writing Yjs by hand can reach and Hocus would pay on every load, on its
 * one event loop: 30,000 rows under one rowspan took 6-7 s, even with no
 * fill to write.
 * - `findWidth` rescans every earlier row for each row once any cell
 *   spans rows; here a running sum of open rowspans does it.
 * - `findBadColWidths` and `fixTable`'s callers look each cell up with
 *   `table.nodeAt`, a scan of the rows before it; here an index of the
 *   cells by offset, built with the map, does.
 * - `findBadColWidths` puts each width mismatch first with `unshift`; here
 *   they are gathered and put first once, in the same order.
 *
 * A span that is not a positive integer, or a width that is not a number
 * (neither reaches Hocus's fill: `boundTableSpans`, `spansKept`), goes to
 * `TableMap.get`, whose loose arithmetic on them this doesn't copy.
 */
import type { Node as PMNode } from "@tiptap/pm/model";
import { TableMap } from "@tiptap/pm/tables";

import type { MappedTable } from "@/lib/table-fill";

type Problem = NonNullable<TableMap["problems"]>[number];

const isSpan = (value: unknown) =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1;

const isWidths = (value: unknown) =>
  value == null ||
  (Array.isArray(value) && value.every((w) => typeof w === "number"));

/** Whether every cell in `table` has whole spans and numeric widths. */
function plainAttrs(table: PMNode): boolean {
  for (let r = 0; r < table.childCount; r += 1) {
    const row = table.child(r);
    for (let i = 0; i < row.childCount; i += 1) {
      const { attrs } = row.child(i);
      if (
        !isSpan(attrs.colspan) ||
        !isSpan(attrs.rowspan) ||
        !isWidths(attrs.colwidth)
      )
        return false;
    }
  }
  return true;
}

/**
 * `findWidth`: the widest row, counting the columns that rowspans from
 * the rows above cover. A cell in row `j` with rowspan `n` covers rows
 * `j + 1` to `j + n - 1` there.
 */
function findWidth(table: PMNode): number {
  const height = table.childCount;
  const opens = new Array<number>(height + 1).fill(0);
  let width = -1;
  let carried = 0;
  for (let row = 0; row < height; row += 1) {
    carried += opens[row];
    let rowWidth = carried;
    table.child(row).forEach((cell) => {
      const { colspan, rowspan } = cell.attrs;
      rowWidth += colspan;
      if (rowspan > 1) {
        opens[row + 1] += colspan;
        opens[Math.min(row + rowspan, height)] -= colspan;
      }
    });
    width = width === -1 ? rowWidth : Math.max(width, rowWidth);
  }
  return width;
}

/** `TableMap.get(table)`'s fields and cells, in linear time. */
export function linearTableMap(table: PMNode): MappedTable {
  if (!plainAttrs(table))
    return { map: TableMap.get(table), cellAt: (pos) => table.nodeAt(pos) };
  const cells = new Map<number, PMNode>();
  const cellAt = (pos: number) => cells.get(pos) ?? null;
  const width = findWidth(table);
  const height = table.childCount;
  const map = new Array<number>(Math.max(0, width * height)).fill(0);
  let problems: Problem[] | null = null;
  const report = (problem: Problem) => {
    problems ??= [];
    problems.push(problem);
  };
  const colWidths: number[] = [];
  let mapPos = 0;
  for (let row = 0, pos = 0; row < height; row += 1) {
    const rowNode = table.child(row);
    pos += 1;
    for (let i = 0; ; i += 1) {
      while (mapPos < map.length && map[mapPos] !== 0) mapPos += 1;
      if (i === rowNode.childCount) break;
      const cellNode = rowNode.child(i);
      cells.set(pos, cellNode);
      const { colspan, rowspan, colwidth } = cellNode.attrs;
      for (let h = 0; h < rowspan; h += 1) {
        if (h + row >= height) {
          report({ type: "overlong_rowspan", pos, n: rowspan - h });
          break;
        }
        const start = mapPos + h * width;
        for (let w = 0; w < colspan; w += 1) {
          if (map[start + w] === 0) map[start + w] = pos;
          else report({ type: "collision", row, pos, n: colspan - w });
          const colW = colwidth?.[w];
          if (colW) {
            const widthIndex = ((start + w) % width) * 2;
            const prev = colWidths[widthIndex];
            if (
              prev == null ||
              (prev !== colW && colWidths[widthIndex + 1] === 1)
            ) {
              colWidths[widthIndex] = colW;
              colWidths[widthIndex + 1] = 1;
            } else if (prev === colW) colWidths[widthIndex + 1] += 1;
          }
        }
      }
      mapPos += colspan;
      pos += cellNode.nodeSize;
    }
    const expectedPos = (row + 1) * width;
    let missing = 0;
    while (mapPos < expectedPos) if (map[mapPos++] === 0) missing += 1;
    if (missing) report({ type: "missing", row, n: missing });
    pos += 1;
  }
  if (width === 0 || height === 0) report({ type: "zero_sized" });
  let badWidths = false;
  for (let i = 0; !badWidths && i < colWidths.length; i += 2)
    if (colWidths[i] != null && colWidths[i + 1] < height) badWidths = true;
  if (badWidths)
    problems = [
      ...badColWidths(map, width, colWidths, cellAt).reverse(),
      ...(problems ?? []),
    ];
  return { map: { width, height, map, problems }, cellAt };
}

/** `findBadColWidths`' mismatches, in the order it finds them. */
function badColWidths(
  map: readonly number[],
  width: number,
  colWidths: readonly number[],
  cellAt: (pos: number) => PMNode | null,
): Problem[] {
  const found: Problem[] = [];
  const seen = new Set<number>();
  for (let i = 0; i < map.length; i += 1) {
    const pos = map[i];
    // 0 is a hole; `findBadColWidths` reads the first row there, which
    // has no colspan, so it finds nothing.
    if (pos === 0 || seen.has(pos)) continue;
    seen.add(pos);
    const node = cellAt(pos);
    if (!node) throw new RangeError(`No cell with offset ${pos} found`);
    let updated: number[] | null = null;
    const { attrs } = node;
    for (let j = 0; j < attrs.colspan; j += 1) {
      const colWidth = colWidths[((i + j) % width) * 2];
      if (
        colWidth != null &&
        (!attrs.colwidth || attrs.colwidth[j] !== colWidth)
      ) {
        updated ??= freshColWidth(attrs);
        updated[j] = colWidth;
      }
    }
    if (updated)
      found.push({ type: "colwidth mismatch", pos, colwidth: updated });
  }
  return found;
}

function freshColWidth(attrs: PMNode["attrs"]): number[] {
  if (attrs.colwidth) return attrs.colwidth.slice();
  return new Array<number>(attrs.colspan).fill(0);
}
