/**
 * The storage worker's entry (D-A1): a `worker_thread` inside Electron
 * main, and the only SQLite connection to the library. Main starts it in
 * parallel with the first window and sends it validated requests; it
 * answers them one at a time, in order, so a `flush` or `shutdown` queued
 * behind appends runs after they have committed.
 *
 * Messages: `ready` (or `open_failed`) once, then one `reply` per request,
 * and `index_changed` after a metadata write. Idle jobs run between
 * requests after 30 s without a write: the Trash purge and the image GC
 * (P2.6b) here, and the daily copy in its own thread (`copy-worker.ts`), so a long copy never holds an
 * append or the quit flush.
 *
 * With `trace`, the engine's protocol lines (`BATCH_BEGIN`, `ACK <seq>`,
 * `COMPACT_BEGIN`, `COMPACT_ACK`) go straight to fd 1 with `writeSync`, so
 * the durability soak knows what committed before it kills the process.
 */
import { writeSync } from "node:fs";
import { parentPort, Worker, workerData } from "node:worker_threads";

import {
  createCopyProgress,
  readCopyStep,
  removePartialUntil,
  stopCopyThread,
} from "./copy-stop";
import type { CopyWorkerData } from "./copy-worker";
import { openNodeSqlite } from "./drivers/node-sqlite";
import type { DailyCopyJob } from "./engine/daily-copy";
import { toEnvelope } from "./engine/errors";
import { Library } from "./engine/library";
import { createNodeHost } from "./node-host";
import {
  dispatch,
  type Result,
  type StorageMessage,
  type StorageOps,
  type StorageRequest,
  type StorageWorkerOptions,
  transferablesOf,
} from "./protocol";

if (!parentPort)
  throw new Error("the storage worker must run in a worker_thread");
const port = parentPort;

const options = workerData as StorageWorkerOptions;

const post = (message: StorageMessage) => {
  port.postMessage(
    message,
    message.type === "reply" && message.result.ok
      ? transferablesOf(message.result.value)
      : [],
  );
};

const line = (text: string) => {
  writeSync(1, `${text}\n`);
};

/** A clock that grows by at least 1 ms a call (`strictClock`). */
function strictNow(): () => number {
  let last = 0;
  return () => {
    last = Math.max(Date.now(), last + 1);
    return last;
  };
}

let library: Library | null = null;
const started = performance.now();
try {
  library = Library.open({
    dir: options.dir,
    host: createNodeHost(options.strictClock ? { now: strictNow() } : {}),
    openSqlite: openNodeSqlite,
    fullfsync: options.fullfsync,
    synchronous: options.synchronous,
    trace: options.trace ? line : undefined,
    idleMs: options.idleMs,
  });
  post({
    type: "ready",
    status: library.status,
    openMs: performance.now() - started,
  });
} catch (error) {
  post({ type: "open_failed", error: toEnvelope(error) });
}

/** Sends `index_changed` if anything the sidebar shows moved. */
function announceChanges(open: Library) {
  const changed = open.takeIndexChanges();
  if (changed) post({ type: "index_changed", ...changed });
}

/** Set once quit starts stopping the copy: `stopCopyThread` owns its delete. */
let stopping = false;

/** The daily copy running in its own thread, if any (decision 5). */
let copy: { job: DailyCopyJob; thread: Worker; progress: Int32Array } | null =
  null;

function startCopy(open: Library, job: DailyCopyJob, copyWorkerPath: string) {
  const progress = createCopyProgress();
  const thread = new Worker(copyWorkerPath, {
    workerData: {
      source: job.source,
      partial: job.partial,
      progress,
    } satisfies CopyWorkerData,
  });
  copy = { job, thread, progress };
  const settle = (reason: string | null, ms?: number) => {
    if (copy?.thread !== thread) return;
    copy = null;
    if (!library) return; // shut down meanwhile; shutdown abandoned the job
    try {
      if (reason === null) {
        open.completeDailyCopy(job, ms ?? null);
      } else open.failDailyCopy(job, reason);
    } catch (error) {
      open.failDailyCopy(job, `daily_copy_failed: ${toEnvelope(error).code}`);
    }
    announceChanges(open);
  };
  thread.once("message", (reply: { ok: boolean; code?: string; ms?: number }) =>
    settle(reply.ok ? null : `daily_copy_failed: ${reply.code}`, reply.ms),
  );
  thread.once("error", (error) =>
    settle(`daily_copy_failed: ${String(error)}`),
  );
  thread.once("exit", (code) => settle(`daily_copy_failed: exit ${code}`));
  // A failed copy closed its files before answering; a crashed one may not
  // have, so the engine's own delete can miss on Windows. Retry it (quit
  // deletes its own partial, in `stopCopyThread`).
  thread.once("exit", () => {
    if (!stopping && copy?.thread !== thread)
      void removePartialUntil(job.partial, performance.now() + 420);
  });
}

let idleTimer: ReturnType<typeof setInterval> | null = null;
if (library) {
  const open = library;
  idleTimer = setInterval(() => {
    try {
      if (!copy && options.copyWorkerPath) {
        const job = open.beginDailyCopy();
        if (job) startCopy(open, job, options.copyWorkerPath);
      }
      open.purgeExpiredTrash();
      // One batch per pass (yields between batches of 100), at most daily.
      open.collectAssetsWhenIdle();
    } catch {
      // A failed purge, GC or copy start retries on the next pass.
    }
    announceChanges(open);
  }, options.idlePollMs ?? 5000);
  idleTimer.unref();
}

port.on("message", (request: StorageRequest) => {
  if (!library) {
    post({
      type: "reply",
      id: request.id,
      result: {
        ok: false,
        error: {
          code: "library_unavailable",
          retryable: true,
          message: "the library did not open",
        },
      },
    });
    return;
  }
  const open = library;
  if (request.op === "shutdown") {
    void shutDown(open, request);
    return;
  }
  if (request.op === "backupNow") {
    post({ type: "reply", id: request.id, result: backupNow(open) });
    return;
  }
  const started = performance.now();
  const result = dispatch(open, request);
  const ms = performance.now() - started;
  post({ type: "reply", id: request.id, result, ms });
  announceChanges(open);
});

/** Settings › Storage › Back up now: today's copy, in the copy thread. */
function backupNow(open: Library): Result<{ started: boolean }> {
  try {
    if (copy || !options.copyWorkerPath)
      return { ok: true, value: { started: false } };
    const job = open.beginBackupNow();
    if (job) startCopy(open, job, options.copyWorkerPath);
    return { ok: true, value: { started: job !== null } };
  } catch (error) {
    return { ok: false, error: toEnvelope(error) };
  }
}

/**
 * The quit flush's last step. Every request sent before it has committed:
 * the writer never waited on the daily copy. Stop the copy (phase 1, at
 * most 400 ms), then checkpoint, clear `unclean_exit`, close, release the
 * lock and reply, so main has a closed library even while a stuck copy
 * thread still holds its partial file; then delete that file (phase 2,
 * bounded) before exiting (#223).
 */
async function shutDown(open: Library, request: StorageRequest) {
  if (idleTimer) clearInterval(idleTimer);
  stopping = true;
  const running = copy;
  copy = null;
  const { deadlineAt } = request.args as StorageOps["shutdown"]["args"];
  const stop = running
    ? await stopCopyThread(running.thread, running.job.partial, {
        step: () => readCopyStep(running.progress),
        // Main's deadline, moved onto this thread's clock.
        releaseBy:
          deadlineAt === undefined
            ? undefined
            : performance.now() + (deadlineAt - Date.now()),
      })
    : null;
  const result = dispatch(open, request);
  library = null;
  post({ type: "reply", id: request.id, result });
  if (stop) {
    const stopped = await stop.released;
    if (options.trace)
      line(
        `COPY_STOPPED ${stopped.outcome} ${stopped.ms} ${stopped.removed ? "removed" : "left"} ${stopped.step}`,
      );
  }
  port.close();
}
