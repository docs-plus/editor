import { describe, expect, test } from "bun:test";

import type { StorageCall } from "@/desktop/main/doc-handlers";
import {
  EXIT_BACKSTOP_MS,
  FLUSH_BUDGET_MS,
  QuitCoordinator,
  type QuitDeps,
  WATCHDOG_MS,
} from "@/desktop/main/quit-coordinator";
import { OpenDocRegistry } from "@/desktop/main/registry";
import {
  MAX_RESTARTS_PER_MINUTE,
  StorageSupervisor,
} from "@/desktop/main/storage-supervisor";
import type { StorageClientEvents } from "@/desktop/storage/client";

/** A manual clock: timers fire only when the test advances time. */
function fakeClock() {
  let now = 0;
  let timers: Array<{ at: number; run: () => void; live: boolean }> = [];
  /** Every timer ever set, with its options (the backstop's `unref`). */
  const armed: Array<{ ms: number; unref: boolean }> = [];
  return {
    now: () => now,
    armed,
    setTimer(ms: number, run: () => void, options?: { unref?: boolean }) {
      const timer = { at: now + ms, run, live: true };
      timers.push(timer);
      armed.push({ ms, unref: options?.unref === true });
      return {
        cancel() {
          timer.live = false;
        },
      };
    },
    async advance(ms: number) {
      const target = now + ms;
      for (;;) {
        const due = timers
          .filter((t) => t.live && t.at <= target)
          .sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        now = due.at;
        due.live = false;
        due.run();
        await Promise.resolve();
      }
      now = target;
      timers = timers.filter((t) => t.live);
      await new Promise((r) => setTimeout(r, 0));
    },
  };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

/**
 * `exit` only records the call: like the #430 `app.exit` on Windows, it
 * returns and the process lives on, so the backstop can fire.
 */
function coordinator(
  windows: number[],
  shutdown = async () => "clean",
  exit: (code: number) => void = () => {},
) {
  const clock = fakeClock();
  const requests: Array<[number, number, string]> = [];
  const exits: number[] = [];
  const hardExits: number[] = [];
  const marks: string[] = [];
  const deps: QuitDeps = {
    windowIds: () => windows,
    requestFlush: (w, r, reason) => requests.push([w, r, reason]),
    shutdownStorage: shutdown,
    exit: (code) => {
      exits.push(code);
      exit(code);
    },
    hardExit: (code) => hardExits.push(code),
    now: clock.now,
    setTimer: clock.setTimer,
    mark: (mark) => marks.push(mark),
  };
  return {
    quit: new QuitCoordinator(deps),
    clock,
    requests,
    exits,
    hardExits,
    marks,
  };
}

const backstops = (armed: Array<{ ms: number; unref: boolean }>) =>
  armed.filter((t) => t.unref);

describe("QuitCoordinator", () => {
  test("flushes every window, closes storage, then exits once", async () => {
    const { quit, requests, exits, marks } = coordinator([1, 2]);
    const done = quit.quit();
    await settle();
    expect(requests.map(([w, , reason]) => [w, reason])).toEqual([
      [1, "quit"],
      [2, "quit"],
    ]);
    const requestId = requests[0][1];
    quit.confirmFlushed(1, requestId);
    quit.confirmFlushed(2, requestId);
    await done;
    expect(marks).toEqual([
      "quit_start",
      "flush_done",
      "storage_closed",
      "exit",
    ]);
    expect(exits).toEqual([0]);
    expect(quit.phase).toBe("exiting");
  });

  test("a window that never answers costs the 3 s budget, not a hang", async () => {
    const { quit, clock, exits, marks } = coordinator([1]);
    const done = quit.quit();
    await settle();
    await clock.advance(FLUSH_BUDGET_MS);
    await done;
    expect(marks).toContain("flush_timeout");
    expect(exits).toEqual([0]);
  });

  test("re-entrant: a second quit request runs nothing new", async () => {
    const { quit, requests, exits } = coordinator([]);
    await Promise.all([quit.quit(), quit.quit()]);
    expect(requests).toEqual([]);
    expect(exits).toEqual([0]);
  });

  test("the watchdog exits when storage never answers", async () => {
    const { quit, clock, exits, marks } = coordinator(
      [],
      () => new Promise(() => {}),
    );
    void quit.quit();
    await settle();
    await clock.advance(WATCHDOG_MS);
    expect(marks).toContain("watchdog_exit");
    expect(exits).toEqual([0]);
  });

  test("a window closed mid-flush stops being waited for", async () => {
    const { quit, exits } = coordinator([1, 2]);
    const done = quit.quit();
    await settle();
    quit.forgetWindow(1);
    quit.forgetWindow(2);
    await done;
    expect(exits).toEqual([0]);
  });

  test("a throwing storage shutdown still exits", async () => {
    const { quit, exits } = coordinator([], async () => {
      throw new Error("boom");
    });
    await quit.quit();
    expect(exits).toEqual([0]);
  });

  test("#430: an exit that returns is backed by process exit a second later", async () => {
    const { quit, clock, exits, hardExits, marks } = coordinator([]);
    await quit.quit();
    expect(exits).toEqual([0]);
    await clock.advance(EXIT_BACKSTOP_MS - 1);
    expect(hardExits).toEqual([]);
    await clock.advance(1);
    expect(hardExits).toEqual([0]);
    expect(marks).toEqual([
      "quit_start",
      "flush_done",
      "storage_closed",
      "exit",
      "exit_backstop",
    ]);
  });

  test("#430: the backstop is armed only at exit, and unref'd", async () => {
    const { quit, clock, exits, hardExits, requests } = coordinator([1]);
    const done = quit.quit();
    await settle();
    // Flushing: only the flush budget and the watchdog, neither unref'd.
    expect(backstops(clock.armed)).toEqual([]);
    await clock.advance(FLUSH_BUDGET_MS - 1);
    quit.confirmFlushed(1, requests[0][1]);
    await done;
    expect(exits).toEqual([0]);
    expect(backstops(clock.armed)).toEqual([
      { ms: EXIT_BACKSTOP_MS, unref: true },
    ]);
    expect(hardExits).toEqual([]);
  });

  test("#430: the issue's trace (flush timeout, storage terminated) still ends", async () => {
    const { quit, clock, exits, hardExits, marks } = coordinator(
      [1],
      async () => "terminated",
    );
    const done = quit.quit();
    await settle();
    await clock.advance(FLUSH_BUDGET_MS);
    await done;
    await clock.advance(EXIT_BACKSTOP_MS);
    expect(marks).toEqual([
      "quit_start",
      "flush_timeout",
      "storage_closed",
      "exit",
      "exit_backstop",
    ]);
    expect(exits).toEqual([0]);
    expect(hardExits).toEqual([0]);
  });

  test("#430: the watchdog's exit is backed too", async () => {
    const { quit, clock, exits, hardExits, marks } = coordinator(
      [],
      () => new Promise(() => {}),
    );
    void quit.quit();
    await settle();
    await clock.advance(WATCHDOG_MS);
    expect(exits).toEqual([0]);
    expect(hardExits).toEqual([]);
    await clock.advance(EXIT_BACKSTOP_MS);
    expect(hardExits).toEqual([0]);
    expect(marks).toEqual([
      "quit_start",
      "flush_done",
      "watchdog_exit",
      "exit_backstop",
    ]);
  });

  test("#430: an exit that throws still ends in the backstop", async () => {
    const { quit, clock, hardExits, marks } = coordinator([], undefined, () => {
      throw new Error("updater");
    });
    await quit.quit();
    expect(quit.phase).toBe("exiting");
    await clock.advance(EXIT_BACKSTOP_MS);
    expect(hardExits).toEqual([0]);
    expect(marks.at(-1)).toBe("exit_backstop");
  });

  test("flushWindows on close waits for that window only", async () => {
    const { quit, requests } = coordinator([1, 2]);
    const pending = quit.flushWindows([2], "close");
    await settle();
    expect(requests).toEqual([[2, requests[0][1], "close"]]);
    quit.confirmFlushed(2, requests[0][1]);
    expect(await pending).toBe(0);
  });
});

describe("StorageSupervisor", () => {
  function supervisor(now = { t: 0 }) {
    const registry = new OpenDocRegistry();
    const exits: Array<(code: number) => void> = [];
    const replayed: unknown[] = [];
    let starts = 0;
    let failStart: string | null = null;
    const sup = new StorageSupervisor({
      registry,
      now: () => now.t,
      start: async (events: StorageClientEvents) => {
        starts++;
        if (failStart) throw { code: failStart };
        exits.push((code) => events.onExit?.(code));
        const call = (async (op: string, args: unknown) => {
          if (op === "claim" && (args as { docId: string }).docId === "gone")
            throw { code: "not_found" };
          if (op === "claim") replayed.push(args);
          return op === "append" ? 1 : null;
        }) as StorageCall;
        return { call, shutdown: async () => "clean" as const };
      },
    });
    return {
      sup,
      registry,
      exits,
      replayed,
      starts: () => starts,
      failWith: (code: string) => {
        failStart = code;
      },
    };
  }

  test("calls made before ready wait for the worker", async () => {
    const { sup } = supervisor();
    const started = sup.start();
    const result = sup.call("flush", {});
    await started;
    expect(await result).toBeNull();
    expect(sup.state).toBe("ready");
  });

  test("a crash restarts the worker and replays the registry's claims", async () => {
    const { sup, registry, exits, replayed, starts } = supervisor();
    await sup.start();
    registry.claim("doc-a", 4);
    exits[0](1);
    await sup.call("flush", {});
    expect(starts()).toBe(2);
    expect(replayed).toEqual([{ docId: "doc-a", owner: "w4" }]);
  });

  test("a claim the restarted worker refuses is dropped, not fatal", async () => {
    const { sup, registry, exits, replayed } = supervisor();
    await sup.start();
    registry.claim("gone", 1);
    registry.claim("doc-b", 2);
    exits[0](1);
    expect(await sup.call("flush", {})).toBeNull();
    expect(sup.state).toBe("ready");
    expect(replayed).toEqual([{ docId: "doc-b", owner: "w2" }]);
  });

  test(`more than ${MAX_RESTARTS_PER_MINUTE} crashes a minute leaves it degraded`, async () => {
    const now = { t: 0 };
    const { sup, exits } = supervisor(now);
    await sup.start();
    for (let i = 0; i < MAX_RESTARTS_PER_MINUTE; i++) {
      exits[i](1);
      await sup.call("flush", {});
      now.t += 1000;
    }
    exits[MAX_RESTARTS_PER_MINUTE](1);
    expect(sup.state).toBe("degraded");
    await expect(sup.call("flush", {})).rejects.toMatchObject({
      code: "library_unavailable",
    });
  });

  test("restarts spread over more than a minute don't degrade", async () => {
    const now = { t: 0 };
    const { sup, exits } = supervisor(now);
    await sup.start();
    for (let i = 0; i < MAX_RESTARTS_PER_MINUTE * 2; i++) {
      exits[i](1);
      await sup.call("flush", {});
      now.t += 61_000;
    }
    expect(sup.state).toBe("ready");
  });

  test("an open error leaves it degraded with the reason", async () => {
    const { sup, failWith } = supervisor();
    failWith("locked_elsewhere");
    await sup.start();
    expect(sup.state).toBe("degraded");
    expect(sup.openError).toBe("locked_elsewhere");
  });

  test("shutdown is idempotent and refuses calls after", async () => {
    const { sup } = supervisor();
    await sup.start();
    expect(await sup.shutdown(10)).toBe("clean");
    expect(await sup.shutdown(10)).toBe("none");
    await expect(sup.call("flush", {})).rejects.toMatchObject({
      code: "library_unavailable",
    });
  });

  test("waiting for a worker still opening comes out of the same budget (#223)", async () => {
    const now = { t: 0 };
    const budgets: number[] = [];
    let open: () => void = () => {};
    const sup = new StorageSupervisor({
      registry: new OpenDocRegistry(),
      now: () => now.t,
      start: async () => {
        await new Promise<void>((resolve) => {
          open = resolve;
        });
        return {
          call: (async () => null) as StorageCall,
          shutdown: async (ms?: number) => {
            budgets.push(ms ?? -1);
            return "clean" as const;
          },
        };
      },
    });
    void sup.start();
    const closing = sup.shutdown(2000);
    now.t = 1500; // the open took 1.5 s of the quit's 2 s
    open();
    expect(await closing).toBe("clean");
    expect(budgets).toEqual([500]);
  });
});
