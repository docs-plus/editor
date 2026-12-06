/**
 * Seeded tables for the table map tests (`tests/unit/lib/table-fill-map*`):
 * a random source and a table built from rows of cell attributes.
 */
import type { Node as PMNode } from "@tiptap/pm/model";

import { getHeadlessSchema } from "@/lib/headless/headless-schema";

export const schema = getHeadlessSchema();

/** mulberry32: a seeded source in [0, 1). */
export function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** A cell's span and width attributes, as stored (any value). */
export type Attrs = { colspan: unknown; rowspan: unknown; colwidth: unknown };

/** A table spec: rows of cells' attributes and kinds. */
export type TableSpec = { header: boolean; attrs: Attrs }[][];

/** `rows` as a table, each cell holding an empty paragraph. */
export function build(rows: TableSpec): PMNode {
  const { table, tableRow, tableCell, tableHeader, paragraph } = schema.nodes;
  return table.create(
    null,
    rows.map((row) =>
      tableRow.create(
        null,
        row.map(({ header, attrs }) =>
          (header ? tableHeader : tableCell).create(attrs, paragraph.create()),
        ),
      ),
    ),
  );
}
