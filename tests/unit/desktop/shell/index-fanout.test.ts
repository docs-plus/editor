/**
 * `index.changed` fan-out with a ceiling (`index-fanout.ts`): a lone change
 * goes out at once; a burst (the derive queue writing one document at a
 * time) becomes one merged broadcast per interval spanning its revs.
 */
import { expect, test } from "bun:test";

import {
  createIndexFanout,
  type IndexChangeEntry,
} from "@/desktop/main/index-fanout";

function setup() {
  let clock = 0;
  const timers: Array<{ at: number; run: () => void }> = [];
  const sent: Array<{
    rev: number;
    fromRev: number;
    changes: IndexChangeEntry[];
  }> = [];
  const fanout = createIndexFanout({
    send: (rev, fromRev, changes) => sent.push({ rev, fromRev, changes }),
    now: () => clock,
    setTimer: (ms, run) => timers.push({ at: clock + ms, run }),
    intervalMs: 1000,
  });
  const advance = (ms: number) => {
    clock += ms;
    for (const timer of timers.splice(0))
      if (timer.at <= clock) timer.run();
      else timers.push(timer);
  };
  return { fanout, sent, advance, timers };
}

const doc = (id: string): IndexChangeEntry => ({ kind: "doc", id });

test("a lone change goes out at once", () => {
  const { fanout, sent } = setup();
  fanout.changed(1, [doc("a")]);
  expect(sent).toEqual([{ rev: 1, fromRev: 1, changes: [doc("a")] }]);
});

test("a burst becomes one merged broadcast per interval", () => {
  const { fanout, sent, advance, timers } = setup();
  fanout.changed(1, [doc("a")]);
  advance(100);
  fanout.changed(2, [doc("b")]);
  advance(100);
  fanout.changed(3, [doc("b"), { kind: "tag", id: "t" }]);
  expect(sent).toHaveLength(1);
  expect(timers).toHaveLength(1);
  advance(800);
  // The merged broadcast spans the burst's revs, lowest to newest.
  expect(sent).toEqual([
    { rev: 1, fromRev: 1, changes: [doc("a")] },
    { rev: 3, fromRev: 2, changes: [doc("b"), { kind: "tag", id: "t" }] },
  ]);
  // Still busy: the next change waits for the interval after that one.
  fanout.changed(4, [doc("c")]);
  expect(sent).toHaveLength(2);
  advance(1000);
  expect(sent.at(-1)).toEqual({ rev: 4, fromRev: 4, changes: [doc("c")] });
  // Quiet again: immediate.
  advance(5000);
  fanout.changed(5, [doc("d")]);
  expect(sent.at(-1)).toEqual({ rev: 5, fromRev: 5, changes: [doc("d")] });
});
