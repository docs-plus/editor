/**
 * `derive.*` (offline data-model revision §4.3, LK4a): main's half of the
 * derive queue, which runs in a library window's Web Worker.
 *
 * - **`derive.next`** asks the storage worker for the next stale document,
 *   skipping every id main's registry has claimed for an open editor (a
 *   claim lands here before the worker's own load does) and the queue's
 *   failures. Main remembers the id it handed to that window, unless the
 *   window reset (reload, crash) or lost the queue while the call ran.
 * - **One queue per app:** every window is a library window, but only one
 *   derives at a time. The first window to ask holds the queue until it
 *   closes, reloads, calls `derive.release` (its worker failed, halted or
 *   the library refuses writes) or makes no call for
 *   `DERIVE_LEASE_IDLE_MS` while another window asks. The others get
 *   `null` and wait for their next `wake()` (`index.changed`, or focus).
 * - **`derive.put`** is forwarded only for an id main handed to that same
 *   window's batch, or one that window holds open (SEC-003). That check
 *   runs on the id alone, before the full shape check (§4.3 step 2), so a
 *   window with no grant can't make main walk 10,000 rows. Anything else
 *   is refused with `forbidden` and logged. The worker re-checks the rows,
 *   strips controls and hashes them itself.
 * - **Budget:** derive calls run one at a time per window on their own
 *   share of the storage worker (`DERIVE_BUDGET_*`, `window-work.ts`): a
 *   load is a whole document (up to the 32 MiB cap), and a flood would
 *   starve every window's saves.
 *   Over budget answers `rate_limited`, which the renderer waits out.
 * - **`derive_failed`:** §4.3 step 2 marks a document whose rows fail the
 *   shape check in the repair report. That report has no per-document
 *   store yet (P2.6f's check mode reports counts); until it does, main
 *   logs `derive_refused` (a code, never the id, SEC-010) and the queue
 *   skips the document for the session.
 *
 * Electron-free, like `doc-handlers.ts`, which serves these handlers.
 */
import { fail, type IpcResult, ok } from "../shared/errors";
import { safeId } from "../shared/guard";
import {
  type CallArgs,
  type CallResult,
  calls,
  type DeriveJobResult,
} from "../shared/ipc-contract";
import {
  DERIVE_BUDGET_TIME_MS,
  DERIVE_BUDGET_UNITS,
  DERIVE_BUDGET_WINDOW_MS,
  DERIVE_CALL_TIMEOUT_MS,
  DERIVE_LEASE_IDLE_MS,
} from "../shared/limits";
import type { SafeFields } from "./diagnostics";
import { errorCodeOf, type StorageCall } from "./doc-handlers";
import type { OpenDocRegistry } from "./registry";
import { REFUSED, TIMED_OUT, WindowWork } from "./window-work";

/**
 * Ids main remembers per window. The queue takes one document per call, so
 * one would do; a few more cover a renderer that reloads mid-call.
 */
export const MAX_DERIVE_GRANTS = 16;

export type DeriveHandlerDeps = {
  registry: OpenDocRegistry;
  call: StorageCall;
  /** Main's diagnostics ring: codes and numbers, never ids (SEC-010). */
  log?: (event: string, fields: SafeFields) => void;
  now?: () => number;
  setTimer?: (ms: number, run: () => void) => () => void;
};

type DeriveChannel = "derive.next" | "derive.put" | "derive.release";

type Handler<C extends DeriveChannel> = (
  windowId: number,
  raw: unknown,
) => Promise<IpcResult<CallResult<C>>>;

export type DeriveHandlers = {
  "derive.next": Handler<"derive.next">;
  "derive.put": Handler<"derive.put">;
  "derive.release": Handler<"derive.release">;
  /** The window reloaded: its batch and queue went with its worker. */
  forgetWindow(windowId: number): void;
  /** The window closed: everything main kept for it goes. */
  closeWindow(windowId: number): void;
};

/** The id of a `derive.put`, read before the full guard, or null. */
function putDocId(raw: unknown): string | null {
  if (typeof raw !== "object" || raw === null) return null;
  const docId = (raw as { docId?: unknown }).docId;
  return safeId(docId) ? docId : null;
}

export function createDeriveHandlers(deps: DeriveHandlerDeps): DeriveHandlers {
  const { registry, call } = deps;
  const log = deps.log ?? (() => {});
  const now = deps.now ?? (() => performance.now());
  const grants = new Map<number, Set<string>>();
  /** Each window's page: a reset moves it on (`forgetWindow`). */
  const generations = new Map<number, number>();
  const generationOf = (windowId: number) => generations.get(windowId) ?? 0;
  let queue: { windowId: number; lastCall: number } | null = null;

  const work = new WindowWork({
    maxPending: 1,
    rows: DERIVE_BUDGET_UNITS,
    timeMs: DERIVE_BUDGET_TIME_MS,
    windowMs: DERIVE_BUDGET_WINDOW_MS,
    timeoutMs: DERIVE_CALL_TIMEOUT_MS,
    now: deps.now,
    setTimer: deps.setTimer,
    onRefused: (windowId, reason) =>
      log(`derive_rate_limited_${reason}`, { window: windowId }),
  });

  /** Runs one storage call on the window's derive budget. */
  const budgeted = async <T>(
    windowId: number,
    run: (meter: { ms?: number }) => Promise<T>,
  ): Promise<IpcResult<T>> => {
    try {
      const result = await work.run(windowId, 1, run);
      if (result === REFUSED) return fail("rate_limited");
      if (result === TIMED_OUT) return fail("library_unavailable");
      return ok(result);
    } catch (error) {
      return fail(errorCodeOf(error));
    }
  };

  const grant = (windowId: number, docId: string) => {
    let ids = grants.get(windowId);
    if (!ids) {
      ids = new Set();
      grants.set(windowId, ids);
    }
    ids.delete(docId);
    ids.add(docId);
    if (ids.size > MAX_DERIVE_GRANTS) {
      const oldest = ids.values().next().value;
      if (oldest !== undefined) ids.delete(oldest);
    }
  };

  const authorised = (windowId: number, docId: string) =>
    grants.get(windowId)?.has(docId) === true ||
    registry.holds(docId, windowId);

  /** Takes the queue for `windowId` if it is free or its holder went idle. */
  const takeQueue = (windowId: number): boolean => {
    const at = now();
    if (
      queue !== null &&
      queue.windowId !== windowId &&
      at - queue.lastCall < DERIVE_LEASE_IDLE_MS
    )
      return false;
    if (queue !== null && queue.windowId !== windowId)
      log("derive_queue_moved", { window: windowId });
    queue = { windowId, lastCall: at };
    return true;
  };

  const touch = (windowId: number) => {
    if (queue?.windowId === windowId) queue.lastCall = now();
  };

  return {
    async "derive.next"(windowId, raw) {
      if (!calls["derive.next"].req(raw)) {
        log("derive_refused", { window: windowId, reason: "shape" });
        return fail("invalid_argument");
      }
      const { skip } = raw as CallArgs<"derive.next">;
      if (!takeQueue(windowId)) return ok(null);
      const generation = generationOf(windowId);
      const answer = await budgeted(windowId, (meter) =>
        call(
          "nextDerive",
          { skip: [...new Set([...skip, ...registry.docIds()])] },
          meter,
        ),
      );
      touch(windowId);
      if (!answer.ok) return answer;
      const job = answer.value;
      if (job === null) return ok(null);
      // The page that asked reset, or lost the queue, while the load ran:
      // its new page (or another window) asks again for itself.
      if (generationOf(windowId) !== generation || queue?.windowId !== windowId)
        return ok(null);
      grant(windowId, job.docId);
      const result: DeriveJobResult = {
        docId: job.docId,
        atSeq: job.atSeq,
        snapshot: job.snapshot,
        updates: job.updates,
      };
      return ok(result);
    },

    async "derive.put"(windowId, raw) {
      const docId = putDocId(raw);
      if (docId === null) {
        log("derive_refused", { window: windowId, reason: "shape" });
        return fail("invalid_argument");
      }
      if (!authorised(windowId, docId)) {
        log("derive_refused", { window: windowId, reason: "not_granted" });
        return fail("forbidden");
      }
      if (!calls["derive.put"].req(raw)) {
        // Refused for good: the queue skips the document, so the hand-out
        // is spent.
        grants.get(windowId)?.delete(docId);
        log("derive_refused", { window: windowId, reason: "shape" });
        return fail("invalid_argument");
      }
      const { atSeq, rows } = raw as CallArgs<"derive.put">;
      touch(windowId);
      // One write per hand-out, spent when the write runs: a `rate_limited`
      // refusal keeps it for the renderer's retry, and a `stale` answer
      // sends the queue back to `derive.next`, which hands it out again.
      const answer = await budgeted(windowId, (meter) => {
        grants.get(windowId)?.delete(docId);
        return call("putDerived", { docId, atSeq, rows }, meter);
      });
      touch(windowId);
      return answer;
    },

    async "derive.release"(windowId, raw) {
      if (!calls["derive.release"].req(raw)) return fail("invalid_argument");
      grants.delete(windowId);
      if (queue?.windowId === windowId) queue = null;
      return ok(null);
    },

    forgetWindow(windowId) {
      grants.delete(windowId);
      generations.set(windowId, generationOf(windowId) + 1);
      if (queue?.windowId === windowId) queue = null;
    },

    closeWindow(windowId) {
      // Window ids are never reused, and a load still running for it can't
      // grant anything: the queue is no longer its own.
      grants.delete(windowId);
      generations.delete(windowId);
      if (queue?.windowId === windowId) queue = null;
    },
  };
}
