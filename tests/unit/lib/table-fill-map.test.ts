/**
 * `linearTableMap` (`lib/table-fill-map.ts`) is prosemirror-tables'
 * `TableMap` in linear time, for Hocus's load-time fill (#423). It must
 * find the same width, map and problems, in the same order, so a window
 * (`TableMap.get`) and Hocus size and fill a table the same way. Seeded
 * random tables compare them; a 30,000-row table under a rowspan, which
 * took 6-7 s per load with `TableMap`, loads within a time budget
 * (serial: `SERIAL_FILES`).
 */
import { describe, expect, it } from "bun:test";

import type { Node as PMNode } from "@tiptap/pm/model";
import { TableMap } from "@tiptap/pm/tables";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { getHeadlessSchema } from "@/lib/headless/headless-schema";
import { fillSize, fillTable, isLargeFill } from "@/lib/table-fill";
import { fillRaggedTables } from "@/lib/table-fill-load";
import { linearTableMap } from "@/lib/table-fill-map";
import { budget, fastestOf } from "@/tests/helpers/time-budget";

const schema = getHeadlessSchema();

/** mulberry32: a seeded source in [0, 1). */
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

type Attrs = { colspan: unknown; rowspan: unknown; colwidth: unknown };

/** A random table spec: rows of cells' attributes and kinds. */
function randomRows(seed: number): { header: boolean; attrs: Attrs }[][] {
  const next = mulberry32(seed);
  const pick = (n: number) => Math.floor(next() * n);
  const odd = pick(10) === 0;
  const widths = [100, 200, 0, 150];
  const span = (max: number): unknown => {
    if (odd && pick(8) === 0) return [0, 2.5, -1][pick(3)];
    return pick(4) === 0 ? 1 + pick(max) : 1;
  };
  return Array.from({ length: pick(9) }, () =>
    Array.from({ length: pick(5) }, () => {
      const colspan = span(3);
      const colwidth = (() => {
        const roll = pick(4);
        if (roll === 0) return null;
        if (odd && pick(8) === 0) return ["100"];
        const n = typeof colspan === "number" && colspan >= 1 ? colspan : 1;
        const length = roll === 1 ? n + pick(2) : n;
        return Array.from({ length }, () => widths[pick(widths.length)]);
      })();
      return {
        header: pick(5) === 0,
        attrs: { colspan, rowspan: span(4), colwidth },
      };
    }),
  );
}

function build(rows: { header: boolean; attrs: Attrs }[][]): PMNode {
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

const fields = (
  map: Pick<TableMap, "width" | "height" | "map" | "problems">,
) => ({
  width: map.width,
  height: map.height,
  map: [...map.map],
  problems: map.problems,
});

describe("linearTableMap is prosemirror-tables' TableMap (#423)", () => {
  it("finds the same width, map and problems, in order, on 5,000 random tables", () => {
    let problems = 0;
    let rowspans = 0;
    for (let seed = 1; seed <= 5000; seed += 1) {
      const rows = randomRows(seed);
      const table = build(rows);
      const linear = linearTableMap(table);
      const expected = TableMap.get(table);
      if (expected.problems) problems += 1;
      if (rows.some((row) => row.some((c) => (c.attrs.rowspan as number) > 1)))
        rowspans += 1;
      expect({ seed, ...fields(linear.map) }).toEqual({
        seed,
        ...fields(expected),
      });
      for (const problem of expected.problems ?? [])
        if ("pos" in problem)
          expect(linear.cellAt(problem.pos)).toBe(table.nodeAt(problem.pos));
    }
    // The seeds reach the shapes that matter.
    expect(problems).toBeGreaterThan(2500);
    expect(rowspans).toBeGreaterThan(2500);
  });

  it("sizes and fills each random table as the window does", () => {
    for (let seed = 1; seed <= 5000; seed += 1) {
      const rows = randomRows(seed);
      // Two equal nodes: `fillSize` caches by node.
      const forWindow = build(rows);
      const forHocus = build(rows);
      let threw: unknown = null;
      let expected: ReturnType<typeof fillTable> = null;
      try {
        expected = fillTable(forWindow);
      } catch (error) {
        threw = error;
      }
      if (threw) {
        expect(() => fillTable(forHocus, linearTableMap)).toThrow();
        continue;
      }
      expect({ seed, size: fillSize(forHocus, linearTableMap) }).toEqual({
        seed,
        size: fillSize(forWindow),
      });
      expect(isLargeFill(forHocus, 200, linearTableMap)).toBe(
        isLargeFill(forWindow, 200),
      );
      const filled = fillTable(build(rows), linearTableMap);
      expect(filled === null).toBe(expected === null);
      if (!filled || !expected) continue;
      expect({ seed, ...filled, table: filled.table.toJSON() }).toEqual({
        seed,
        ...expected,
        table: expected.table.toJSON(),
      });
    }
  });
});

describe("Hocus's load-time fill on a long table under a rowspan (#423)", () => {
  const cell = (text: string, attrs: Record<string, unknown> = {}) => ({
    type: "tableCell",
    attrs,
    content: [
      {
        type: "paragraph",
        content: text ? [{ type: "text", text }] : undefined,
      },
    ],
  });
  /** A top rowspan over `rows` two-cell rows; `ragged` adds a third cell. */
  function stored(rows: number, ragged: boolean): Y.Doc {
    const top = [cell("a", { rowspan: 2 }), cell("b")];
    if (ragged) top.push(cell("z"));
    const json = {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "T" }],
        },
        {
          type: "table",
          content: [
            top,
            [cell("c")],
            ...Array.from({ length: rows - 2 }, () => [cell(""), cell("")]),
          ].map((content) => ({ type: "tableRow", content })),
        },
      ],
    };
    const source = prosemirrorJSONToYDoc(schema, json, "default");
    const update = Y.encodeStateAsUpdate(source);
    const doc = new Y.Doc();
    doc.clientID = 3_000_000_000;
    Y.applyUpdate(doc, update);
    return doc;
  }

  it("reads 30,000 rows at once, whole or ragged, at the 2 MiB cap", () => {
    for (const ragged of [false, true]) {
      const docs = Array.from({ length: 3 }, () => stored(30_000, ragged));
      let status = "";
      const ms = fastestOf(() => {
        const doc = docs.pop() ?? stored(30_000, ragged);
        const start = performance.now();
        status = fillRaggedTables(doc, { maxDocBytes: 2 * 1024 * 1024 }).status;
        return performance.now() - start;
      }, budget(400));
      console.log(
        `30,000 rows under a rowspan${ragged ? ", ragged" : ""}: load fill ${ms.toFixed(0)} ms (${status})`,
      );
      // With prosemirror-tables' map: 2.5-5.3 s whole, 6.8-7.0 s ragged.
      expect(ms).toBeLessThan(budget(400));
      expect(status).toBe(ragged ? "done" : "none");
    }
  });
});
