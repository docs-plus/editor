/**
 * Stopping the daily-copy thread for quit (P2.6 decision 5, #223), within
 * the 2 s shutdown budget on every OS.
 *
 * The copy thread sees a stop only between native calls, and `terminate()`
 * can't interrupt one either. On a loaded Windows runner a single call (a
 * batch write, `integrity_check`, the `COMMIT` fsync) can run for seconds,
 * and the storage worker can't exit before its child thread has (Node joins
 * it). The quit used to wait for all of that before closing the library.
 *
 * So the stop has two phases:
 * 1. **stop** (at most {@link COPY_ANSWER_MS}): ask the thread to stop; at
 *    its next yield it rolls back, closes its connection and answers. If it
 *    doesn't answer in time, `terminate()` it and move on. Either way the
 *    library can now close: the copy only ever reads it through its own
 *    read-only connection, and the quit checkpoint never waits for readers.
 * 2. **release** (until {@link COPY_RELEASE_MS} after the stop, or main's
 *    `releaseBy` if that comes first: appends queued ahead of the shutdown
 *    may have used part of main's budget): wait for the thread to let go of
 *    the partial file, then delete it and its rollback journal, retrying
 *    while Windows reports them busy. Whatever is still held then is left
 *    to the next open's sweep; the earlier copies are never touched.
 *
 * Electron-free and clock-injected, so the budget is unit-tested.
 */
import { rm } from "node:fs/promises";

import { COPY_STEPS, type CopyStep } from "./engine/copy-library";
import { partialCopyFiles } from "./engine/daily-copy";

/** How long a stop waits for the thread's answer before `terminate()`. */
export const COPY_ANSWER_MS = 400;
/** From the stop: the latest moment the partial's delete is retried. */
export const COPY_RELEASE_MS = 1300;
/** Between delete attempts while Windows reports the file busy. */
const REMOVE_RETRY_MS = 25;

/** The part of a `Worker` the stop uses. */
export type CopyThread = {
  postMessage(message: unknown): void;
  terminate(): Promise<number>;
  once(event: "message" | "exit", listener: (...args: unknown[]) => void): void;
  off(event: "message" | "exit", listener: (...args: unknown[]) => void): void;
};

export type CopyStopReport = {
  /** `answered`, `exited`, or `terminated_exited` / `terminated_timed_out`. */
  outcome: string;
  /** Stop to release, rounded. */
  ms: number;
  removed: boolean;
  /** The step the thread was in when the stop was answered or timed out. */
  step: CopyStep;
};

export type CopyStopDeps = {
  now?: () => number;
  /** Deletes one file; throws like `fs.rm`. */
  remove?: (path: string) => Promise<void>;
  /** The thread's current step, from its shared progress word. */
  step?: () => CopyStep;
  /** The latest moment (on `now`'s clock) phase 2 may run to. */
  releaseBy?: number;
};

/** A shared word the copy thread writes its step into (see `copy-worker`). */
export function createCopyProgress(): Int32Array {
  return new Int32Array(new SharedArrayBuffer(4));
}

export function readCopyStep(progress: Int32Array): CopyStep {
  return COPY_STEPS[Atomics.load(progress, 0)] ?? "idle";
}

export function writeCopyStep(progress: Int32Array, step: CopyStep): void {
  Atomics.store(progress, 0, COPY_STEPS.indexOf(step));
}

const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)));

const BUSY = new Set(["EBUSY", "EPERM", "EACCES"]);

/**
 * Deletes `path`, retrying while Windows reports it busy (a handle closing,
 * Defender or the indexer scanning a fresh file) until `deadline`.
 */
export async function removeUntil(
  path: string,
  deadline: number,
  {
    now = () => performance.now(),
    remove = (file: string) => rm(file, { force: true }),
  }: Pick<CopyStopDeps, "now" | "remove"> = {},
): Promise<boolean> {
  for (;;) {
    try {
      await remove(path);
      return true;
    } catch (error) {
      const code = (error as { code?: string }).code ?? "";
      if (!BUSY.has(code) || now() + REMOVE_RETRY_MS > deadline) return false;
      await delay(REMOVE_RETRY_MS);
    }
  }
}

/**
 * Deletes a partial copy and its rollback journal (a thread stopped
 * mid-transaction leaves one), each retried like {@link removeUntil}.
 * True when both are gone; what is left goes in the next open's sweep.
 */
export async function removePartialUntil(
  partial: string,
  deadline: number,
  deps: Pick<CopyStopDeps, "now" | "remove"> = {},
): Promise<boolean> {
  // The database first; its journal only once the database is gone.
  for (const file of partialCopyFiles(partial))
    if (!(await removeUntil(file, deadline, deps))) return false;
  return true;
}

/** Resolves with what ended the thread first, or "timed_out" after `ms`. */
function settleWithin(
  thread: CopyThread,
  ms: number,
  events: ("message" | "exit")[],
): Promise<"answered" | "exited" | "timed_out"> {
  return new Promise((resolve) => {
    const onMessage = () => done("answered");
    const onExit = () => done("exited");
    const done = (outcome: "answered" | "exited" | "timed_out") => {
      clearTimeout(guard); // a pending timer would keep the thread alive
      thread.off("message", onMessage);
      thread.off("exit", onExit);
      resolve(outcome);
    };
    const guard = setTimeout(() => done("timed_out"), Math.max(0, ms));
    if (events.includes("message")) thread.once("message", onMessage);
    if (events.includes("exit")) thread.once("exit", onExit);
  });
}

/**
 * Phase 1 of the stop. Resolves within about {@link COPY_ANSWER_MS} with
 * `released`, phase 2, which settles within {@link COPY_RELEASE_MS} of the
 * stop and never rejects.
 */
export async function stopCopyThread(
  thread: CopyThread,
  partial: string,
  {
    now = () => performance.now(),
    remove,
    step = () => "idle",
    releaseBy = Number.POSITIVE_INFINITY,
  }: CopyStopDeps = {},
): Promise<{ released: Promise<CopyStopReport> }> {
  const started = now();
  const deadline = Math.min(started + COPY_RELEASE_MS, releaseBy);
  thread.postMessage({ type: "stop" });
  const answer = await settleWithin(thread, COPY_ANSWER_MS, [
    "message",
    "exit",
  ]);
  // Read once the stop has had its chance: where a stuck thread really is.
  const stuckIn = step();
  const report = (outcome: string, removed: boolean): CopyStopReport => ({
    outcome,
    ms: Math.round(now() - started),
    removed,
    step: stuckIn,
  });
  if (answer !== "timed_out") {
    // It closed its own files before answering: the delete is immediate.
    return {
      released: removePartialUntil(partial, deadline, { now, remove }).then(
        (removed) => report(answer, removed),
      ),
    };
  }
  // Stuck in one native call: terminate() lands when it returns. Don't
  // hold the library's close for it; wait for its handles only in phase 2.
  const exited = settleWithin(thread, deadline - now(), ["exit"]);
  thread.terminate().catch(() => {});
  return {
    released: exited.then(async (outcome) => {
      const removed = await removePartialUntil(partial, deadline, {
        now,
        remove,
      });
      return report(`terminated_${outcome}`, removed);
    }),
  };
}
