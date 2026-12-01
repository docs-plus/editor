/**
 * Each window's share of the storage worker: one call at a time, a short
 * queue, a row budget and a measured-time budget. And main's handlers on
 * top of it: whole-library calls are priced by their time, a repeated
 * doc.open and doc.flush spend the same budget, and a stale doc.close
 * reply can't release what a reloaded page claimed.
 */
import { describe, expect, test } from "bun:test";

import {
  createDocHandlers,
  type StorageCall,
} from "@/desktop/main/doc-handlers";
import { OpenDocRegistry } from "@/desktop/main/registry";
import { REFUSED, TIMED_OUT, WindowWork } from "@/desktop/main/window-work";
import {
  LIBRARY_BUDGET_TIME_MS,
  LIBRARY_BUDGET_WINDOW_MS,
  LIBRARY_MAX_PENDING,
} from "@/desktop/shared/limits";

const A = 1;
const B = 2;
const docId = "0f8fad5b-d9cb-469f-a165-70867728950e";

type Deferred = { promise: Promise<void>; resolve: () => void };
function deferred(): Deferred {
  let resolve = () => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("WindowWork", () => {
  test("charges the worker's own time, not the time spent waiting for it", async () => {
    let clock = 0;
    const work = new WindowWork({
      maxPending: 8,
      rows: 1_000,
      timeMs: 100,
      windowMs: 1_000,
      timeoutMs: 60_000,
      now: () => clock,
    });
    // 5 s of wall time behind other windows' work, 5 ms on the worker.
    for (let i = 0; i < 10; i++) {
      expect(
        await work.run(A, 1, async (meter) => {
          clock += 5_000;
          meter.ms = 5;
          return "ok";
        }),
      ).toBe("ok");
      clock -= 5_000;
    }
    // A call the worker itself spent 150 ms on uses the window's time up.
    await work.run(A, 1, async (meter) => {
      meter.ms = 150;
    });
    expect(await work.run(A, 1, async () => "x")).toBe(REFUSED);
  });

  test("a call whose reply never comes times out and the queue moves on", async () => {
    const timers: (() => void)[] = [];
    const work = new WindowWork({
      maxPending: 8,
      rows: 1_000,
      timeMs: 1_000_000,
      windowMs: 1_000,
      timeoutMs: 30_000,
      now: () => 0,
      setTimer: (_ms, run) => {
        timers.push(run);
        return () => {};
      },
    });
    const lost = work.run(A, 1, () => new Promise<never>(() => {}));
    const next = work.run(A, 1, async () => "next");
    await tick();
    expect(timers).toHaveLength(1);
    timers[0]();
    expect(await lost).toBe(TIMED_OUT);
    expect(await next).toBe("next");
  });

  test("runs a window's calls one at a time, other windows alongside", async () => {
    const work = new WindowWork({
      maxPending: 8,
      rows: 1_000,
      timeMs: 1_000,
      windowMs: 10_000,
      timeoutMs: 60_000,
      now: () => 0,
    });
    const gates = [deferred(), deferred()];
    const log: string[] = [];
    const first = work.run(A, 1, async () => {
      log.push("a1 start");
      await gates[0].promise;
      log.push("a1 end");
    });
    const second = work.run(A, 1, async () => {
      log.push("a2 start");
    });
    const other = work.run(B, 1, async () => {
      log.push("b1 start");
      await gates[1].promise;
    });
    await tick();
    expect(log).toEqual(["a1 start", "b1 start"]);
    expect(work.pendingOf(A)).toBe(2);
    gates[0].resolve();
    gates[1].resolve();
    await Promise.all([first, second, other]);
    expect(log).toEqual(["a1 start", "b1 start", "a1 end", "a2 start"]);
    await tick();
    expect(work.pendingOf(A)).toBe(0);
  });

  test("refuses past the queue, the rows or the measured time", async () => {
    let clock = 0;
    const refusals: string[] = [];
    const work = new WindowWork({
      maxPending: 2,
      rows: 10,
      timeMs: 100,
      windowMs: 1_000,
      timeoutMs: 60_000,
      now: () => clock,
      onRefused: (_w, reason) => refusals.push(reason),
    });
    const gate = deferred();
    const held = work.run(A, 1, () => gate.promise);
    const queued = work.run(A, 1, async () => "ran");
    expect(await work.run(A, 1, async () => "x")).toBe(REFUSED);
    gate.resolve();
    await held;
    expect(await queued).toBe("ran");

    // Rows: 2 spent, 8 left.
    expect(await work.run(A, 9, async () => "x")).toBe(REFUSED);

    // Time: a call that took 150 ms spends the window's 100 ms.
    expect(
      await work.run(B, 1, async () => {
        clock += 150;
        return "slow";
      }),
    ).toBe("slow");
    expect(await work.run(B, 1, async () => "x")).toBe(REFUSED);
    clock += 1_000;
    expect(await work.run(B, 1, async () => "ok")).toBe("ok");
    expect(refusals).toEqual(["pending", "time"]);
  });

  test("a call queued before the time ran out is refused when its turn comes", async () => {
    let clock = 0;
    const work = new WindowWork({
      maxPending: 8,
      rows: 1_000,
      timeMs: 100,
      windowMs: 1_000,
      timeoutMs: 60_000,
      now: () => clock,
    });
    const slow = work.run(A, 1, async () => {
      await tick();
      clock += 500;
    });
    const behind = work.run(A, 1, async () => "ran");
    await slow;
    expect(await behind).toBe(REFUSED);
  });
});

function handlersWith(
  costMs: Partial<Record<string, number>>,
  workerMs: Partial<Record<string, number>> = {},
  beforeLibrary?: Parameters<typeof createDocHandlers>[0]["beforeLibrary"],
) {
  let clock = 0;
  const running = new Map<number, number>();
  let peak = 0;
  const calls: string[] = [];
  const gates: Deferred[] = [];
  const call = (async (
    op: string,
    args: { owner?: string },
    meter?: { ms?: number },
  ) => {
    calls.push(op);
    if (meter && workerMs[op] !== undefined) meter.ms = workerMs[op];
    const owner = args?.owner ?? "";
    const n = (running.get(owner.length) ?? 0) + 1;
    running.set(owner.length, n);
    peak = Math.max(peak, n);
    await tick();
    clock += costMs[op] ?? 0;
    running.set(owner.length, n - 1);
    if ((op === "close" || op === "trashList") && gates.length > 0)
      await gates.shift()?.promise;
    switch (op) {
      case "load":
        return { snapshot: null, updates: [], maxSeq: 0, schema: 0 };
      default:
        return null;
    }
  }) as StorageCall;
  const registry = new OpenDocRegistry();
  const docHandlers = createDocHandlers({
    registry,
    call,
    focusWindow: () => undefined,
    windowDoc: () => null,
    build: "b",
    now: () => clock,
    beforeLibrary,
  });
  return {
    ...docHandlers,
    registry,
    calls,
    gates,
    advance: (ms: number) => {
      clock += ms;
    },
    peak: () => peak,
  };
}

const RATE_LIMITED = {
  ok: false,
  error: { code: "rate_limited", retryable: true },
} as const;

describe("main's library work per window", () => {
  test("whole-library reads are priced by their time, not their rows", async () => {
    // A sidebar read of a big library: 400 ms each, 1 row each.
    const h = handlersWith({ sidebar: 400 });
    const answers = await Promise.all(
      Array.from({ length: 8 }, () => h.handlers["index.sidebar"](A, {})),
    );
    const served = answers.filter((a) => a.ok).length;
    expect(served).toBe(Math.ceil(LIBRARY_BUDGET_TIME_MS / 400));
    expect(answers.at(-1)).toEqual(RATE_LIMITED);
    // Window B's work, and every window's saves, still run.
    expect((await h.handlers["index.sidebar"](B, {})).ok).toBe(true);
    h.advance(LIBRARY_BUDGET_WINDOW_MS);
    expect((await h.handlers["index.sidebar"](A, {})).ok).toBe(true);
  });

  test("a window's library calls never run side by side, and the queue is short", async () => {
    const h = handlersWith({});
    const answers = await Promise.all(
      Array.from({ length: LIBRARY_MAX_PENDING + 5 }, () =>
        h.handlers["index.trashList"](A, {}),
      ),
    );
    expect(answers.filter((a) => !a.ok)).toHaveLength(5);
    expect(answers.filter((a) => !a.ok)[0]).toEqual(RATE_LIMITED);
    expect(h.peak()).toBe(1);
  });

  test("a repeated doc.open and doc.flush spend the same budget", async () => {
    const h = handlersWith({ load: 300, flush: 300 });
    const answers = [];
    for (let i = 0; i < 8; i++) {
      answers.push(await h.handlers["doc.open"](A, { docId }));
      answers.push(await h.handlers["doc.flush"](A, {}));
    }
    expect(answers.some((a) => !a.ok)).toBe(true);
    expect(answers.find((a) => !a.ok)).toEqual(RATE_LIMITED);
    expect(h.calls.length).toBeLessThan(16);
  });

  test("a doc.close reply to a page that reloaded keeps the new page's claim", async () => {
    const h = handlersWith({});
    await h.handlers["doc.open"](A, { docId });
    const gate = deferred();
    h.gates.push(gate);
    const closing = h.handlers["doc.close"](A, { docId });
    await tick();
    // The page reloads (window-reset) and the new page opens it again.
    h.forgetWindow(A);
    h.registry.releaseWindow(A);
    expect((await h.handlers["doc.open"](A, { docId })).ok).toBe(true);
    gate.resolve();
    await closing;
    expect(h.registry.holder(docId)).toBe(A);
  });
});

describe("main's library work and a page that starts over", () => {
  test("a doc.open the old page queued never claims after the reset, with the Trash prompts on too", async () => {
    const asked: string[] = [];
    const h = handlersWith({}, {}, async (_windowId, channel) => {
      asked.push(channel);
      return null;
    });
    // A long library call holds the window's queue.
    const gate = deferred();
    h.gates.push(gate);
    const busy = h.handlers["index.trashList"](A, {});
    const queued = h.handlers["doc.open"](A, { docId });
    await tick();
    // The page reloads: window-reset releases and forgets the hello.
    h.forgetWindow(A);
    h.registry.releaseWindow(A);
    gate.resolve();
    await busy;
    const answer = await queued;
    expect(answer.ok).toBe(false);
    expect(h.registry.holder(docId)).toBeUndefined();
    expect(h.calls.filter((op) => op === "load")).toEqual([]);
    // The new page can open it.
    expect((await h.handlers["doc.open"](A, { docId })).ok).toBe(true);
    // Only Trash and Delete go through the prompt hook.
    await h.handlers["index.trashDoc"](A, { id: docId });
    expect(asked).toEqual(["index.trashDoc"]);
  });

  test("a window is charged the worker's time on its calls", async () => {
    // Each sidebar read waits 3 s behind other windows but takes the
    // worker 10 ms: the window keeps its budget.
    const h = handlersWith({ sidebar: 3_000 }, { sidebar: 10 });
    for (let i = 0; i < 10; i++)
      expect((await h.handlers["index.sidebar"](A, {})).ok).toBe(true);
  });
});
