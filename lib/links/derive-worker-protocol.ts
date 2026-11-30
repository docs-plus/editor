/**
 * Messages between the derive queue's Web Worker (`derive-worker.ts`) and
 * the window that hosts it (`derive-worker-host.ts`). The worker can't
 * reach storage: it asks the host for `nextDerive` and `putDerived`, and
 * the host forwards them (desktop: main, which authorises each `putDerived`
 * against the batch it handed out, SEC-003; after P2.5b, a direct port).
 *
 * Both sides take any `postMessage` endpoint, so tests drive them over a
 * `MessageChannel`.
 */
import type { DerivedRows } from "@/lib/headless/derive";

import {
  createDeriveQueue,
  DeriveCallError,
  type DeriveEvent,
  type DeriveJob,
  type DerivePutResult,
  type DeriveQueue,
  type DeriveSource,
  errorCode,
} from "./derive-queue";

/** A call with no reply after this long fails as `timeout`. */
export const CALL_TIMEOUT_MS = 30_000;

/**
 * The storage calls a host forwards. A rejection should carry the storage
 * error's `code` (`errorCode`): `invalid_argument` skips the document, a
 * library refusal stops the queue, anything else waits for `wake()`.
 *
 * The buffers of a job `nextDerive` returns are transferred to the worker
 * and detached on the host's side (`transferables`), so they must be the
 * caller's own: fresh copies, never a view kept elsewhere.
 */
export interface DeriveStorage {
  nextDerive(skip: readonly string[]): Promise<DeriveJob | null>;
  putDerived(
    docId: string,
    atSeq: number,
    rows: DerivedRows,
  ): Promise<DerivePutResult>;
}

type Call =
  | { op: "nextDerive"; args: { skip: string[] } }
  | {
      op: "putDerived";
      args: { docId: string; atSeq: number; rows: DerivedRows };
    };

/** host → worker */
export type ToDeriveWorker =
  | { type: "start"; focused: boolean }
  | { type: "focus"; focused: boolean }
  | { type: "wake" }
  | { type: "stop" }
  | { type: "reply"; id: number; ok: true; value: unknown }
  | {
      type: "reply";
      id: number;
      ok: false;
      error: string;
      code: string | null;
    };

/** worker → host */
export type FromDeriveWorker =
  | ({ type: "call"; id: number } & Call)
  | { type: "event"; event: DeriveEvent };

export interface Endpoint<In, Out> {
  postMessage(message: Out, transfer?: Transferable[]): void;
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<In>) => void,
  ): void;
}

/**
 * The buffers of a job that can move instead of being copied: whole,
 * unshared ones only (a view into a pooled buffer is copied).
 */
function transferables(job: DeriveJob | null): ArrayBuffer[] {
  if (!job) return [];
  const out = new Set<ArrayBuffer>();
  for (const bytes of [job.snapshot, ...job.updates]) {
    if (
      bytes &&
      bytes.buffer instanceof ArrayBuffer &&
      bytes.byteOffset === 0 &&
      bytes.byteLength === bytes.buffer.byteLength
    )
      out.add(bytes.buffer);
  }
  return [...out];
}

/** The worker side: runs the queue, with storage behind the host. */
export function serveDeriveQueue(
  endpoint: Endpoint<ToDeriveWorker, FromDeriveWorker>,
  options: {
    derive?: (job: DeriveJob) => DerivedRows;
    callTimeoutMs?: number;
  } = {},
): void {
  const timeoutMs = options.callTimeoutMs ?? CALL_TIMEOUT_MS;
  let nextId = 1;
  const pending = new Map<
    number,
    {
      resolve: (value: unknown) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  // A reply that never comes (a host gone, a storage call hung) fails the
  // call, so the queue reports it and waits for `wake()`; a late reply is
  // dropped.
  const call = (message: Call) =>
    new Promise<unknown>((resolve, reject) => {
      const id = nextId;
      nextId += 1;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(
          new DeriveCallError(
            `${message.op} had no reply in ${timeoutMs} ms`,
            "timeout",
          ),
        );
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      endpoint.postMessage({ type: "call", id, ...message });
    });
  const source: DeriveSource = {
    next: (skip) =>
      call({
        op: "nextDerive",
        args: { skip: [...skip] },
      }) as Promise<DeriveJob | null>,
    put: (docId, atSeq, rows) =>
      call({
        op: "putDerived",
        args: { docId, atSeq, rows },
      }) as Promise<DerivePutResult>,
  };
  let queue: DeriveQueue | null = null;
  endpoint.addEventListener("message", ({ data }) => {
    switch (data.type) {
      case "start":
        queue ??= createDeriveQueue({
          source,
          focused: data.focused,
          derive: options.derive,
          onEvent: (event) => endpoint.postMessage({ type: "event", event }),
        });
        return;
      case "focus":
        queue?.setFocused(data.focused);
        return;
      case "wake":
        queue?.wake();
        return;
      case "stop":
        queue?.stop();
        return;
      case "reply": {
        const waiter = pending.get(data.id);
        if (!waiter) return;
        pending.delete(data.id);
        clearTimeout(waiter.timer);
        if (data.ok) waiter.resolve(data.value);
        else waiter.reject(new DeriveCallError(data.error, data.code));
      }
    }
  });
}

export interface DeriveWorkerHandle {
  setFocused(focused: boolean): void;
  wake(): void;
  stop(): void;
}

/** The host side: forwards the worker's storage calls to `storage`. */
export function attachDeriveWorker(
  endpoint: Endpoint<FromDeriveWorker, ToDeriveWorker>,
  storage: DeriveStorage,
  options: { focused?: boolean; onEvent?: (event: DeriveEvent) => void } = {},
): DeriveWorkerHandle {
  const answer = async <T>(
    id: number,
    run: () => Promise<T>,
    transfer: (value: T) => ArrayBuffer[] = () => [],
  ) => {
    try {
      const value = await run();
      endpoint.postMessage(
        { type: "reply", id, ok: true, value },
        transfer(value),
      );
    } catch (error) {
      endpoint.postMessage({
        type: "reply",
        id,
        ok: false,
        error: error instanceof Error ? error.message : String(error),
        code: errorCode(error),
      });
    }
  };
  endpoint.addEventListener("message", ({ data }) => {
    if (data.type === "event") {
      options.onEvent?.(data.event);
      return;
    }
    if (data.type !== "call") return;
    if (data.op === "nextDerive")
      void answer(
        data.id,
        () => storage.nextDerive(data.args.skip),
        transferables,
      );
    else if (data.op === "putDerived")
      void answer(data.id, () =>
        storage.putDerived(data.args.docId, data.args.atSeq, data.args.rows),
      );
    // Any other op is not ours: dropped.
  });
  endpoint.postMessage({ type: "start", focused: options.focused ?? true });
  return {
    setFocused: (focused) => endpoint.postMessage({ type: "focus", focused }),
    wake: () => endpoint.postMessage({ type: "wake" }),
    stop: () => endpoint.postMessage({ type: "stop" }),
  };
}
