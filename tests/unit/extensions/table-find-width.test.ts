/**
 * A table under a long rowspan stays quick to edit (#431).
 *
 * prosemirror-tables' `findWidth` rescanned every earlier row for each row
 * once a table had a rowspan: about 1 s per edit inside a table of 14,000
 * rows under one, in Chromium and Firefox alike, since every edit makes a
 * new table node to map (and Firefox paid it again when the table opened).
 * `patches/prosemirror-tables@1.8.5.patch` keeps a running sum instead,
 * which finds the stock width for whole-number spans (the tables below);
 * `tests/unit/ci/prosemirror-tables-patch.test.ts` pins it to the version.
 */
import { describe, expect, it } from "bun:test";

import { getSchema, type JSONContent } from "@tiptap/core";
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import { TableMap } from "@tiptap/pm/tables";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { buildDocumentEditorExtensions } from "@/components/document-editor/document-editor-config";
import { budget } from "@/tests/helpers/time-budget";

const cell = (
  colspan = 1,
  rowspan = 1,
  content: JSONContent[] = [{ type: "paragraph" }],
): JSONContent => ({ type: "tableCell", attrs: { colspan, rowspan }, content });

/** A table of rows of `[colspan, rowspan]` cells. */
const table = (rows: [number, number][][]): JSONContent => ({
  type: "table",
  content: rows.map((row) => ({
    type: "tableRow",
    content: row.map(([colspan, rowspan]) => cell(colspan, rowspan)),
  })),
});

/** One cell spanning `height` rows beside one-cell rows. */
const underRowspan = (height: number): JSONContent =>
  table(
    Array.from({ length: height }, (_, row): [number, number][] =>
      row === 0
        ? [
            [1, height],
            [1, 1],
          ]
        : [[1, 1]],
    ),
  );

const extensions = () =>
  buildDocumentEditorExtensions({
    documentId: "table-find-width",
    ydoc: new Y.Doc(),
    awareness: {} as Awareness,
    getProvider: () => null,
    canWrite: () => true,
    onFoldChange() {},
    onFilterChange() {},
    onTocUpdate() {},
  }).filter((ext) => !ext.name.startsWith("collaboration"));

let cachedSchema: Schema | undefined;
const schema = () => {
  cachedSchema ??= getSchema(extensions());
  return cachedSchema;
};

const tableNode = (json: JSONContent): PMNode => schema().nodeFromJSON(json);

/** prosemirror-tables 1.8.5's own `findWidth`, before the patch. */
function stockFindWidth(node: PMNode): number {
  let width = -1;
  let hasRowSpan = false;
  for (let row = 0; row < node.childCount; row++) {
    const rowNode = node.child(row);
    let rowWidth = 0;
    if (hasRowSpan)
      for (let j = 0; j < row; j++) {
        const prevRow = node.child(j);
        for (let i = 0; i < prevRow.childCount; i++) {
          const c = prevRow.child(i);
          if (j + c.attrs.rowspan > row) rowWidth += c.attrs.colspan;
        }
      }
    for (let i = 0; i < rowNode.childCount; i++) {
      const c = rowNode.child(i);
      rowWidth += c.attrs.colspan;
      if (c.attrs.rowspan > 1) hasRowSpan = true;
    }
    if (width === -1) width = rowWidth;
    else if (width !== rowWidth) width = Math.max(width, rowWidth);
  }
  return width;
}

/** A small deterministic random source. */
function random(seed: number) {
  let s = seed;
  return (n: number) => {
    s = (s * 1_103_515_245 + 12_345) % 2_147_483_648;
    return s % n;
  };
}

describe("TableMap width (patched findWidth)", () => {
  it("matches the stock findWidth on 500 seeded random tables", () => {
    const pick = random(431);
    for (let n = 0; n < 500; n++) {
      const height = 1 + pick(30);
      const rows = Array.from({ length: height }, () =>
        Array.from({ length: pick(5) }, (): [number, number] => [
          1 + pick(3),
          1 + pick(pick(4) === 0 ? 40 : 3),
        ]),
      );
      // A row with no cells is not a valid table row.
      for (const row of rows) if (row.length === 0) row.push([1, 1]);
      const node = tableNode(table(rows));
      expect(TableMap.get(node).width).toBe(stockFindWidth(node));
    }
  });

  it("matches it where spans end together and on the last row", () => {
    const shapes: [number, number][][][] = [
      [
        [
          [1, 3],
          [2, 2],
          [1, 1],
        ],
        [[1, 1]],
        [
          [1, 1],
          [2, 1],
        ],
      ],
      [
        [[2, 5]],
        [[1, 1]],
        [
          [1, 1],
          [1, 1],
        ],
        [[1, 1]],
        [[1, 1]],
      ],
      [[[1, 2]], [[1, 2]], [[1, 2]], [[1, 1]]],
    ];
    for (const rows of shapes) {
      const node = tableNode(table(rows));
      expect(TableMap.get(node).width).toBe(stockFindWidth(node));
    }
  });

  it("maps 14,000 rows under one rowspan in linear time", () => {
    const node = tableNode(underRowspan(14_000));
    const started = performance.now();
    const map = TableMap.get(node);
    const ms = performance.now() - started;
    expect(map.width).toBe(2);
    expect(map.height).toBe(14_000);
    // About 5 ms here; the stock findWidth's 98 million cell reads took
    // 0.7 s in Bun and about 1 s in a browser, on every edit in the table.
    expect(ms).toBeLessThan(budget(60));
  });
});
