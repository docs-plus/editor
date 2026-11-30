/**
 * `RevLedger`: which revs an index reflects, so a merged `index.changed`
 * span is skipped only when every rev in it was loaded or is the index's
 * own write.
 */
import { expect, test } from "bun:test";

import { MAX_OWN_REVS, RevLedger } from "@/lib/platform/desktop/rev-ledger";

test("a span is covered by the last load and the index's own writes", () => {
  const revs = new RevLedger();
  revs.loadedAt(10);
  expect(revs.covers(3, 10)).toBe(true);
  revs.wrote(12);
  // 11 is someone else's: a span through it isn't covered.
  expect(revs.covers(12, 12)).toBe(true);
  expect(revs.covers(11, 12)).toBe(false);
  revs.wrote(11);
  expect(revs.covers(11, 12)).toBe(true);
  expect(revs.covers(11, 13)).toBe(false);
});

test("a load covers what came before it and drops older own revs", () => {
  const revs = new RevLedger();
  revs.wrote(5);
  revs.loadedAt(8);
  expect(revs.covers(1, 8)).toBe(true);
  // Loads only move forward.
  revs.loadedAt(4);
  expect(revs.covers(8, 8)).toBe(true);
});

test("past the cap the oldest own revs go, which only costs a reload", () => {
  const revs = new RevLedger();
  for (let rev = 1; rev <= MAX_OWN_REVS + 1; rev += 1) revs.wrote(rev);
  expect(revs.covers(1, 1)).toBe(false);
  expect(revs.covers(2, MAX_OWN_REVS + 1)).toBe(true);
  // An absurd span is never treated as covered.
  expect(revs.covers(0, 1_000_000)).toBe(false);
  expect(revs.covers(5, 4)).toBe(false);
});
