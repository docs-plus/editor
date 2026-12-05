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

/**
 * A hostile table spec, as a client writing Yjs by hand could store one:
 * up to 24 rows of up to 6 cells, spans past the table (30 and more, now
 * and then 1,000,000 down, or across in a table of at most two rows),
 * width arrays empty, short or long, and widths that are NaN, infinite,
 * negative or 0.
 */
function hostileRows(seed: number): { header: boolean; attrs: Attrs }[][] {
  const next = mulberry32(seed);
  const pick = (n: number) => Math.floor(next() * n);
  const height = pick(25);
  const short = height <= 2;
  const widths = [Number.NaN, Infinity, -Infinity, -5, 0, 100, 200, 1e9];
  const span = (across: boolean) => {
    const roll = pick(100);
    // A million down is rarer: each collision with one costs a fill a
    // million turns (windows and Hocus bound spans before they fill).
    if (roll === 0 && (across ? short : pick(10) === 0)) return 1_000_000;
    if (roll < 15) return 30 + pick(11);
    if (roll < 40) return 2 + pick(5);
    return 1;
  };
  return Array.from({ length: height }, () =>
    Array.from({ length: pick(7) }, () => {
      const colspan = span(true);
      const colwidth = (() => {
        const roll = pick(5);
        if (roll === 0) return null;
        if (roll === 1) return [];
        const length = roll === 2 ? pick(3) : roll === 3 ? 4 + pick(4) : 1;
        return Array.from({ length }, () => widths[pick(widths.length)]);
      })();
      return {
        header: pick(4) === 0,
        attrs: { colspan, rowspan: span(false), colwidth },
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

/** Whether two number arrays hold the same numbers (`Object.is`). */
function sameNumbers(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1)
    if (!Object.is(a[i], b[i])) return false;
  return true;
}

/** A fill outcome as text, with NaN and infinite widths kept apart. */
const asText = (o: { value: ReturnType<typeof fillTable> } | { threw: true }) =>
  JSON.stringify(
    "value" in o && o.value ? { ...o.value, table: o.value.table.toJSON() } : o,
    (_, v) => (typeof v === "number" && !Number.isFinite(v) ? String(v) : v),
  );

/** What `run` returns, or that it threw. */
function outcome<T>(run: () => T): { value: T } | { threw: true } {
  try {
    return { value: run() };
  } catch {
    return { threw: true };
  }
}

describe("linearTableMap on hostile tables (#423)", () => {
  it("maps, sizes and fills 3,000 hostile tables as TableMap does, or throws as it does", () => {
    let huge = 0;
    for (let seed = 1; seed <= 3000; seed += 1) {
      const rows = hostileRows(seed);
      const table = build(rows);
      const expected = outcome(() => TableMap.get(table));
      const linear = outcome(() => linearTableMap(table));
      expect({ seed, threw: "threw" in linear }).toEqual({
        seed,
        threw: "threw" in expected,
      });
      if (!("value" in linear) || !("value" in expected)) continue;
      const got = linear.value.map;
      const want = expected.value;
      // The map compared in a loop: deep equality is slow at a million.
      expect({
        seed,
        width: got.width,
        height: got.height,
        problems: got.problems,
        map: sameNumbers(got.map, want.map),
      }).toEqual({
        seed,
        width: want.width,
        height: want.height,
        problems: want.problems,
        map: true,
      });
      for (const problem of want.problems ?? [])
        if ("pos" in problem)
          expect(linear.value.cellAt(problem.pos)).toBe(
            table.nodeAt(problem.pos),
          );
      // Two equal nodes: `fillSize` caches by node.
      const forWindow = build(rows);
      const forHocus = build(rows);
      const size = outcome(() => fillSize(forWindow));
      expect({
        seed,
        size: outcome(() => fillSize(forHocus, linearTableMap)),
      }).toEqual({
        seed,
        size,
      });
      // A fill of thousands of cells is sized, not built: building them
      // twice a seed is most of the time.
      if (!("value" in size) || (size.value?.cells ?? 0) > 2000) {
        huge += 1;
        continue;
      }
      const filled = outcome(() => fillTable(build(rows), linearTableMap));
      const window = outcome(() => fillTable(forWindow));
      // Compared as text: deep equality is slow on thousands of cells,
      // and `eq` never matches a NaN width.
      expect({ seed, fill: asText(filled) }).toEqual({
        seed,
        fill: asText(window),
      });
    }
    // The seeds reach fills too large to build.
    expect(huge).toBeGreaterThan(0);
  }, 60_000);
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
