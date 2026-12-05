import { describe, expect, test } from "bun:test";

import type { StorageCall } from "@/desktop/main/doc-handlers";
import {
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
  return {
    now: () => now,
    setTimer(ms: number, run: () => void) {
      const timer = { at: now + ms, run, live: true };
      timers.push(timer);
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
 * `timeline` records each step in order (#430: where the exit watcher is
 * armed); `fields` keeps each mark's fields.
 */
function coordinator(
  windows: number[],
  shutdown: (ms: number) => Promise<string> = async () => "clean",
  overrides: Partial<QuitDeps> = {},
) {
  const clock = fakeClock();
  const requests: Array<[number, number, string]> = [];
  const exits: number[] = [];
  const marks: string[] = [];
  const fields: Record<string, Record<string, number | string>> = {};
  const timeline: string[] = [];
  const deps: QuitDeps = {
    windowIds: () => windows,
    requestFlush: (w, r, reason) => {
      timeline.push(`flush ${w}`);
      requests.push([w, r, reason]);
    },
    shutdownStorage: async (ms) => {
      timeline.push("storage");
      try {
        return await shutdown(ms);
      } finally {
        timeline.push("storage settled");
      }
    },
    beforeExit: () => timeline.push("beforeExit"),
    armExitWatcher: () => timeline.push("watcher"),
    exit: (code) => {
      timeline.push("exit");
      exits.push(code);
    },
    now: clock.now,
    setTimer: clock.setTimer,
    mark: (mark, markFields) => {
      marks.push(mark);
      fields[mark] = markFields;
    },
    ...overrides,
  };
  return {
    quit: new QuitCoordinator(deps),
    clock,
    requests,
    exits,
    marks,
    fields,
    timeline,
  };
}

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

  test("#430: the exit watcher is armed after storage settles and beforeExit, just before exit", async () => {
    const { quit, requests, timeline, fields } = coordinator([1]);
    const done = quit.quit();
    await settle();
    quit.confirmFlushed(1, requests[0][1]);
    await done;
    // beforeExit (the updater's install) can outlast the watcher's delay.
    expect(timeline).toEqual([
      "flush 1",
      "storage",
      "storage settled",
      "beforeExit",
      "watcher",
      "exit",
    ]);
    expect(fields.exit).toMatchObject({ watcher: "spawned" });
    expect(typeof fields.exit.watcherMs).toBe("number");
  });

  test("#430: never armed while windows flush or storage shuts down", async () => {
    let closeStorage = (_: string) => {};
    const { quit, clock, timeline, exits } = coordinator(
      [1],
      () => new Promise<string>((resolve) => (closeStorage = resolve)),
    );
    const done = quit.quit();
    await settle();
    await clock.advance(FLUSH_BUDGET_MS - 1);
    expect(timeline).toEqual(["flush 1"]);
    await clock.advance(1);
    expect(timeline).toEqual(["flush 1", "storage"]);
    // A checkpoint (or the daily copy's stop) still running.
    await clock.advance(1000);
    expect(timeline).not.toContain("watcher");
    closeStorage("clean");
    await done;
    expect(timeline.slice(-3)).toEqual(["beforeExit", "watcher", "exit"]);
    expect(exits).toEqual([0]);
  });

  test("#430: the issue's trace (flush timeout, storage terminated) arms it", async () => {
    const { quit, clock, marks, fields, timeline } = coordinator(
      [1],
      async () => "terminated",
    );
    const done = quit.quit();
    await settle();
    await clock.advance(FLUSH_BUDGET_MS);
    await done;
    expect(marks).toEqual([
      "quit_start",
      "flush_timeout",
      "storage_closed",
      "exit",
    ]);
    expect(fields.storage_closed).toMatchObject({ outcome: "terminated" });
    expect(fields.exit).toMatchObject({ watcher: "spawned" });
    expect(timeline.slice(-3)).toEqual(["beforeExit", "watcher", "exit"]);
  });

  test("#430: the watchdog's exit arms it too, once, with storage still pending", async () => {
    const { quit, clock, fields, timeline, exits } = coordinator(
      [],
      () => new Promise(() => {}),
    );
    void quit.quit();
    await settle();
    await clock.advance(WATCHDOG_MS);
    expect(fields.watchdog_exit).toMatchObject({
      phase: "shutdown",
      watcher: "spawned",
    });
    expect(timeline).toEqual(["storage", "beforeExit", "watcher", "exit"]);
    expect(exits).toEqual([0]);
  });

  test("#430: a beforeExit or a watcher that throws, or an exit that throws, still exits", async () => {
    const failing = coordinator([], undefined, {
      beforeExit: () => {
        throw new Error("updater");
      },
    });
    await failing.quit.quit();
    expect(failing.timeline.slice(-2)).toEqual(["watcher", "exit"]);
    expect(failing.fields.exit).toMatchObject({
      beforeExit: "failed",
      watcher: "spawned",
    });
    expect(failing.exits).toEqual([0]);

    const { quit, fields, exits } = coordinator([], undefined, {
      armExitWatcher: () => {
        throw new Error("EAGAIN");
      },
    });
    await quit.quit();
    expect(fields.exit).toMatchObject({ watcher: "failed" });
    expect(exits).toEqual([0]);

    const throwing = coordinator([], undefined, {
      exit: () => {
        throw new Error("exit");
      },
    });
    await throwing.quit.quit();
    expect(throwing.quit.phase).toBe("exiting");
    expect(throwing.timeline).toEqual([
      "storage",
      "storage settled",
      "beforeExit",
      "watcher",
    ]);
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

  test("#430: a terminated worker is logged with its op and time", async () => {
    const logs: Array<[string, unknown]> = [];
    let events: StorageClientEvents = {};
    const sup = new StorageSupervisor({
      registry: new OpenDocRegistry(),
      log: (event, fields) => logs.push([event, fields]),
      start: async (given) => {
        events = given;
        return {
          call: (async () => null) as StorageCall,
          shutdown: async () => "terminated" as const,
        };
      },
    });
    await sup.start();
    events.onTerminate?.({ op: "append", ms: 2004 });
    expect(logs).toContainEqual([
      "storage_terminated",
      { op: "append", ms: 2004 },
    ]);
  });
});
