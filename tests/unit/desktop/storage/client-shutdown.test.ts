/**
 * #223: main's storage shutdown never waits past its budget. A worker that
 * has closed the library (replied) but can't exit yet, because its copy
 * thread is stuck in a native call, is a clean close; one that never replies
 * is terminated. Either way `shutdown(ms)` returns within `ms`.
 *
 * #430: a terminate is logged with the op the worker was running (op names
 * only), since a thread stuck in a native call then holds `app.exit()`.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import {
  EXIT_MARGIN_MS,
  StorageClient,
  type StuckWorker,
} from "@/desktop/storage/client";

const FIXTURE = join(import.meta.dir, "fixtures/slow-exit-storage-worker.ts");
const SLACK_MS = 150;

async function start(
  mode: "reply" | "silent",
  onTerminate?: (stuck: StuckWorker) => void,
) {
  // The fixture reads `mode`; the rest of the options are the real shape.
  return StorageClient.start(FIXTURE, { dir: "unused", mode } as never, {
    onTerminate,
  });
}

describe("StorageClient.shutdown budget (#223)", () => {
  test("replied but not exited: clean, inside the budget", async () => {
    const client = await start("reply");
    const t0 = performance.now();
    expect(await client.shutdown(300)).toBe("clean");
    const took = performance.now() - t0;
    expect(took).toBeGreaterThanOrEqual(300 - EXIT_MARGIN_MS - 5);
    expect(took).toBeLessThan(300 + SLACK_MS);
  });

  test("never replied: terminated, at the budget, not later", async () => {
    const client = await start("silent");
    const t0 = performance.now();
    expect(await client.shutdown(300)).toBe("terminated");
    expect(performance.now() - t0).toBeLessThan(300 + SLACK_MS);
  });
});

describe("StorageClient.shutdown terminate log (#430)", () => {
  test("names the unanswered op the worker runs, and for how long", async () => {
    const stuck: StuckWorker[] = [];
    const client = await start("silent", (s) => stuck.push(s));
    // The silent worker never answers: it is still "in" this flush.
    void client.call("flush", {}).catch(() => {});
    await new Promise((r) => setTimeout(r, 50));
    expect(await client.shutdown(200)).toBe("terminated");
    expect(stuck).toHaveLength(1);
    expect(stuck[0].op).toBe("flush");
    expect(stuck[0].ms).toBeGreaterThanOrEqual(240);
    expect(stuck[0].ms).toBeLessThan(250 + SLACK_MS);
  });

  test("an unanswered shutdown is the op", async () => {
    const stuck: StuckWorker[] = [];
    const client = await start("silent", (s) => stuck.push(s));
    await client.shutdown(100);
    expect(stuck.map((s) => s.op)).toEqual(["shutdown"]);
  });

  test("replied but not exited: `exit`, timed from the reply", async () => {
    const stuck: StuckWorker[] = [];
    const client = await start("reply", (s) => stuck.push(s));
    expect(await client.shutdown(300)).toBe("clean");
    expect(stuck).toHaveLength(1);
    expect(stuck[0].op).toBe("exit");
    expect(stuck[0].ms).toBeLessThan(300);
  });

  test("a throwing logger never holds the shutdown", async () => {
    const client = await start("silent", () => {
      throw new Error("log");
    });
    expect(await client.shutdown(100)).toBe("terminated");
  });
});
