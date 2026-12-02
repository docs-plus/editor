/**
 * #223, end to end through the real storage worker (`worker.ts` on
 * `node:sqlite`): a quit while the daily-copy thread is stuck in one native
 * call. The worker must close the library and reply after the stop's
 * answer budget, not after the stuck call, then delete the partial file
 * once the thread has let go of it.
 */
import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Worker } from "node:worker_threads";

import { COPY_ANSWER_MS } from "@/desktop/storage/copy-stop";
import { LIBRARY_FILE } from "@/desktop/storage/engine/library";
import { LOCK_FILE } from "@/desktop/storage/engine/lock";
import type { StorageMessage } from "@/desktop/storage/protocol";
import { createTempDir } from "@/tests/helpers/storage-library";

import { STUCK_MS } from "./fixtures/stuck-copy";

const ROOT = join(import.meta.dir, "../../../..");
const WORKER = join(ROOT, "desktop/storage/worker.ts");
const STUCK_COPY = join(import.meta.dir, "fixtures/stuck-copy-worker.ts");

let temp: ReturnType<typeof createTempDir> | null = null;
let worker: Worker | null = null;

afterEach(async () => {
  await worker?.terminate();
  temp?.cleanUp();
  worker = null;
  temp = null;
});

const partials = (dir: string) =>
  existsSync(join(dir, "daily"))
    ? readdirSync(join(dir, "daily")).filter((f) => f.includes(".partial"))
    : [];

async function until(check: () => boolean, ms: number, what: string) {
  const deadline = performance.now() + ms;
  while (!check()) {
    if (performance.now() > deadline) throw new Error(`timed out: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

test("a stuck copy thread doesn't hold the library's close, and its partial still goes", async () => {
  temp = createTempDir("tinydocy-stuck-copy-");
  const dir = temp.dir;
  const messages: StorageMessage[] = [];
  const w = new Worker(WORKER, {
    workerData: { dir, copyWorkerPath: STUCK_COPY, idleMs: 0, idlePollMs: 20 },
  });
  worker = w;
  w.on("message", (message: StorageMessage) => messages.push(message));
  const exited = new Promise<void>((resolve) =>
    w.once("exit", () => resolve()),
  );
  await until(() => messages.some((m) => m.type === "ready"), 5000, "ready");
  // The first idle pass starts today's copy; the fixture creates the
  // partial, then blocks.
  await until(() => partials(dir).length === 2, 5000, "the copy starting");

  const t0 = performance.now();
  w.postMessage({
    id: 1,
    op: "shutdown",
    args: { deadlineAt: Date.now() + 1900 },
  });
  await until(
    () => messages.some((m) => m.type === "reply" && m.id === 1),
    5000,
    "the shutdown reply",
  );
  const replyMs = performance.now() - t0;
  const reply = messages.find((m) => m.type === "reply" && m.id === 1);
  expect(reply).toMatchObject({ result: { ok: true } });
  // After the answer budget and the close, well before the stuck call ends.
  expect(replyMs).toBeGreaterThanOrEqual(COPY_ANSWER_MS - 5);
  expect(replyMs).toBeLessThan(STUCK_MS - 150);
  // The library is closed cleanly: lock released, unclean_exit cleared.
  expect(existsSync(join(dir, LOCK_FILE))).toBe(false);
  // Not `readonly`: a closed WAL library has no -shm, which that needs.
  const db = new Database(join(dir, LIBRARY_FILE));
  const unclean = db
    .query("SELECT value FROM meta WHERE key = 'unclean_exit'")
    .get() as { value: string } | null;
  db.close();
  expect(unclean?.value).toBe("0");

  // The worker exits once the stuck thread has, with the partial and its
  // journal deleted.
  await exited;
  expect(performance.now() - t0).toBeGreaterThanOrEqual(STUCK_MS - 50);
  expect(partials(dir)).toEqual([]);
});
