/**
 * #223: quitting during a daily copy stays inside the 2 s shutdown budget
 * even when the copy thread is stuck in one native call (a slow Windows
 * write, `integrity_check`, the `COMMIT` fsync) that neither a stop nor
 * `terminate()` can interrupt, and the partial file and its rollback
 * journal are still deleted once the thread lets go of them.
 */
import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  COPY_ANSWER_MS,
  COPY_RELEASE_MS,
  type CopyThread,
  createCopyProgress,
  readCopyStep,
  removeUntil,
  stopCopyThread,
  writeCopyStep,
} from "@/desktop/storage/copy-stop";
import { createTempDir } from "@/tests/helpers/storage-library";

/** Timer slack for a loaded runner; the budgets themselves are fixed. */
const SLACK_MS = 150;

type Behaviour =
  /** Answers the stop after `ms` (it closed its files), then exits. */
  | { answerAfter: number }
  /** In a native call for `ms` more: only exits (after terminate) then. */
  | { stuckFor: number };

/**
 * A copy thread that holds `partial` open (a delete fails with EBUSY, as on
 * Windows) until it answers or exits.
 */
function fakeThread(behaviour: Behaviour) {
  const events = new EventEmitter();
  const started = performance.now();
  const state = { holding: true, terminated: false, stops: 0 };
  const exit = () => {
    state.holding = false;
    events.emit("exit", 1);
  };
  const thread: CopyThread = {
    postMessage(message) {
      if ((message as { type?: string }).type !== "stop") return;
      state.stops += 1;
      if ("answerAfter" in behaviour)
        setTimeout(() => {
          state.holding = false;
          events.emit("message", { ok: false, code: "stopped" });
          exit();
        }, behaviour.answerAfter);
    },
    terminate() {
      state.terminated = true;
      if (!("stuckFor" in behaviour)) return Promise.resolve(1);
      const left = behaviour.stuckFor - (performance.now() - started);
      return new Promise((resolve) =>
        setTimeout(
          () => {
            exit();
            resolve(1);
          },
          Math.max(0, left),
        ),
      );
    },
    once: (event, listener) => {
      events.once(event, listener);
    },
    off: (event, listener) => {
      events.off(event, listener);
    },
  };
  const remove = async (path: string) => {
    if (state.holding)
      throw Object.assign(new Error("resource busy or locked"), {
        code: "EBUSY",
      });
    await Bun.file(path).delete();
  };
  return { thread, state, remove };
}

/** A partial copy stopped mid-transaction: the file and its journal. */
function partialFile() {
  const temp = createTempDir("tinydocy-stop-");
  const partial = join(temp.dir, "library-2026-11-30.sqlite.partial");
  writeFileSync(partial, "half a copy");
  writeFileSync(`${partial}-journal`, "its rollback journal");
  const left = () =>
    [partial, `${partial}-journal`].filter((file) => existsSync(file));
  return { temp, partial, left };
}

describe("stopCopyThread (#223)", () => {
  test("a thread that answers: closed, deleted, no terminate", async () => {
    const { temp, partial, left } = partialFile();
    const { thread, state, remove } = fakeThread({ answerAfter: 20 });
    const t0 = performance.now();
    const { released } = await stopCopyThread(thread, partial, {
      remove,
      step: () => "rows",
    });
    const report = await released;
    expect(performance.now() - t0).toBeLessThan(20 + SLACK_MS);
    expect(report).toMatchObject({
      outcome: "answered",
      removed: true,
      step: "rows",
    });
    expect(state.terminated).toBe(false);
    expect(left()).toEqual([]);
    temp.cleanUp();
  });

  test("a thread stuck in one native call doesn't hold the library's close", async () => {
    const { temp, partial, left } = partialFile();
    const { thread, state, remove } = fakeThread({ stuckFor: 900 });
    const t0 = performance.now();
    // In "verify" when the stop is sent, stuck in "integrity" by the time
    // the answer budget runs out: the report names where it stuck.
    const { released } = await stopCopyThread(thread, partial, {
      remove,
      step: () => (performance.now() - t0 < 100 ? "verify" : "integrity"),
    });
    // Phase 1 (the library may close now) ends at the answer budget…
    const closeAt = performance.now() - t0;
    expect(closeAt).toBeGreaterThanOrEqual(COPY_ANSWER_MS - 5);
    expect(closeAt).toBeLessThan(COPY_ANSWER_MS + SLACK_MS);
    expect(state.terminated).toBe(true);
    // …and the partial goes as soon as the stuck call returns.
    const report = await released;
    expect(report).toMatchObject({
      outcome: "terminated_exited",
      removed: true,
      step: "integrity",
    });
    expect(report.ms).toBeLessThan(900 + SLACK_MS);
    expect(left()).toEqual([]);
    temp.cleanUp();
  });

  test("a thread stuck past the release budget is left to the next open's sweep", async () => {
    const { temp, partial, left } = partialFile();
    const { thread, remove } = fakeThread({ stuckFor: 5000 });
    const t0 = performance.now();
    const { released } = await stopCopyThread(thread, partial, { remove });
    const report = await released;
    const total = performance.now() - t0;
    expect(total).toBeGreaterThanOrEqual(COPY_RELEASE_MS - 5);
    expect(total).toBeLessThan(COPY_RELEASE_MS + SLACK_MS);
    expect(report).toMatchObject({
      outcome: "terminated_timed_out",
      removed: false,
    });
    expect(left()).toEqual([partial, `${partial}-journal`]);
    temp.cleanUp();
  });

  test("phase 2 ends at main's deadline when that comes first", async () => {
    // Final-flush appends queued ahead of the shutdown used part of main's
    // budget: the release gives up at main's deadline, not 1.3 s.
    const { temp, partial } = partialFile();
    const { thread, remove } = fakeThread({ stuckFor: 5000 });
    const t0 = performance.now();
    const { released } = await stopCopyThread(thread, partial, {
      remove,
      releaseBy: t0 + 700,
    });
    await released;
    const total = performance.now() - t0;
    expect(total).toBeGreaterThanOrEqual(695);
    expect(total).toBeLessThan(700 + SLACK_MS);
    temp.cleanUp();
  });
});

describe("removeUntil", () => {
  test("retries a busy file until it is released", async () => {
    const { temp, partial } = partialFile();
    const busyUntil = performance.now() + 120;
    const removed = await removeUntil(partial, performance.now() + 1000, {
      remove: async (path) => {
        if (performance.now() < busyUntil)
          throw Object.assign(new Error("busy"), { code: "EPERM" });
        await Bun.file(path).delete();
      },
    });
    expect(removed).toBe(true);
    expect(existsSync(partial)).toBe(false);
    temp.cleanUp();
  });

  test("gives up at once on an error that isn't busy", async () => {
    const t0 = performance.now();
    const removed = await removeUntil("/nowhere", performance.now() + 1000, {
      remove: async () => {
        throw Object.assign(new Error("denied"), { code: "EROFS" });
      },
    });
    expect(removed).toBe(false);
    expect(performance.now() - t0).toBeLessThan(50);
  });
});

test("the copy step crosses threads through one shared word", () => {
  const progress = createCopyProgress();
  expect(readCopyStep(progress)).toBe("idle");
  writeCopyStep(progress, "commit");
  expect(readCopyStep(new Int32Array(progress.buffer))).toBe("commit");
});
