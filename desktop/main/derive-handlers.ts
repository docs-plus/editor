/**
 * `derive.*` (offline data-model revision §4.3, LK4a): main's half of the
 * derive queue, which runs in the library window's Web Worker.
 *
 * - **`derive.next`** asks the storage worker for the next stale document,
 *   skipping every id main's registry has claimed for an open editor (a
 *   claim lands here before the worker's own load does) and the queue's
 *   failures. Main remembers the id it handed to that window.
 * - **One queue per app:** every window is a library window, but only one
 *   derives at a time. The first window to ask holds the queue until it
 *   closes or reloads; the others get `null` and wait for their next
 *   `wake()` (`index.changed`, or focus), when one of them takes over.
 * - **`derive.put`** is forwarded only for an id main handed to that same
 *   window's batch, or one that window holds open (SEC-003). Anything else
 *   is refused with `forbidden` and logged, as is a request that fails the
 *   shape check (§4.3 step 2). The worker re-checks the rows, strips
 *   controls and hashes them itself.
 *
 * Electron-free, like `doc-handlers.ts`, which serves these handlers.
 */
import { fail, type IpcResult, ok } from "../shared/errors";
import {
  type CallArgs,
  type CallResult,
  calls,
  type DeriveJobResult,
} from "../shared/ipc-contract";
import type { SafeFields } from "./diagnostics";
import { errorCodeOf, type StorageCall } from "./doc-handlers";
import type { OpenDocRegistry } from "./registry";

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
};

type Handler<C extends "derive.next" | "derive.put"> = (
  windowId: number,
  raw: unknown,
) => Promise<IpcResult<CallResult<C>>>;

export type DeriveHandlers = {
  "derive.next": Handler<"derive.next">;
  "derive.put": Handler<"derive.put">;
  /** The window closed or reloaded: its batch and queue went with its worker. */
  forgetWindow(windowId: number): void;
};

export function createDeriveHandlers(deps: DeriveHandlerDeps): DeriveHandlers {
  const { registry, call } = deps;
  const log = deps.log ?? (() => {});
  const grants = new Map<number, Set<string>>();
  let queueWindow: number | null = null;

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

  return {
    async "derive.next"(windowId, raw) {
      if (!calls["derive.next"].req(raw)) {
        log("derive_refused", { window: windowId, reason: "shape" });
        return fail("invalid_argument");
      }
      const { skip } = raw as CallArgs<"derive.next">;
      if (queueWindow !== null && queueWindow !== windowId) return ok(null);
      queueWindow = windowId;
      try {
        const job = await call("nextDerive", {
          skip: [...new Set([...skip, ...registry.docIds()])],
        });
        if (job === null) return ok(null);
        grant(windowId, job.docId);
        const result: DeriveJobResult = {
          docId: job.docId,
          atSeq: job.atSeq,
          snapshot: job.snapshot,
          updates: job.updates,
        };
        return ok(result);
      } catch (error) {
        return fail(errorCodeOf(error));
      }
    },

    async "derive.put"(windowId, raw) {
      if (!calls["derive.put"].req(raw)) {
        log("derive_refused", { window: windowId, reason: "shape" });
        return fail("invalid_argument");
      }
      const { docId, atSeq, rows } = raw as CallArgs<"derive.put">;
      if (!authorised(windowId, docId)) {
        log("derive_refused", { window: windowId, reason: "not_granted" });
        return fail("forbidden");
      }
      // One write per hand-out: a `stale` answer sends the queue back to
      // `derive.next`, which hands the document out again.
      grants.get(windowId)?.delete(docId);
      try {
        return ok(await call("putDerived", { docId, atSeq, rows }));
      } catch (error) {
        return fail(errorCodeOf(error));
      }
    },

    forgetWindow(windowId) {
      grants.delete(windowId);
      if (queueWindow === windowId) queueWindow = null;
    },
  };
}
