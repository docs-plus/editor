/**
 * `linearTableMap` (`lib/table-fill-map.ts`) against prosemirror-tables'
 * `TableMap` on hostile tables, as a client writing Yjs by hand could
 * store them (#423): the same map, problems, fill size and fill, or a
 * throw where it throws. Not serial: no time budget, an explicit timeout.
 */
import { describe, expect, it } from "bun:test";

import { TableMap } from "@tiptap/pm/tables";

import { fillSize, fillTable } from "@/lib/table-fill";
import { linearTableMap } from "@/lib/table-fill-map";
import {
  build,
  mulberry32,
  type TableSpec,
} from "@/tests/helpers/table-map-tables";

/**
 * A hostile table spec, as a client writing Yjs by hand could store one:
 * up to 24 rows of up to 6 cells, spans past the table (30 and more, now
 * and then 1,000,000 down, or across in a table of at most two rows),
 * width arrays empty, short or long, and widths that are NaN, infinite,
 * negative or 0.
 */
function hostileRows(seed: number): TableSpec {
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
