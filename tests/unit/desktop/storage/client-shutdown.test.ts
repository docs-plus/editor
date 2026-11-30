/**
 * #223: main's storage shutdown never waits past its budget. A worker that
 * has closed the library (replied) but can't exit yet, because its copy
 * thread is stuck in a native call, is a clean close; one that never replies
 * is terminated. Either way `shutdown(ms)` returns within `ms`.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";

import { EXIT_MARGIN_MS, StorageClient } from "@/desktop/storage/client";

const FIXTURE = join(import.meta.dir, "fixtures/slow-exit-storage-worker.ts");
const SLACK_MS = 150;

async function start(mode: "reply" | "silent") {
  // The fixture reads `mode`; the rest of the options are the real shape.
  return StorageClient.start(FIXTURE, { dir: "unused", mode } as never);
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
