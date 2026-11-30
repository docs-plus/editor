/**
 * The derive queue (offline data-model revision §4.3, LK4a): derives the
 * documents no editor has open, one per call, so their Linked from,
 * headings, title and snippet are right without opening them (D-O2).
 *
 * - **One document per call:** `source.next` answers the next stale
 *   document (`derived_seq IS NOT head_seq`) that no window holds, with
 *   its `head_seq` and stored content, read together.
 * - **Headless:** `lib/headless/derive.ts` builds the rows; `source.put`
 *   writes them with `atSeq`, and the storage worker refuses them as
 *   `stale` if an append landed in between (the next pass covers it).
 * - **Duty cycle:** at most one document per 250 ms while the app is
 *   focused; unthrottled (one task turn apart) when it is not. T22
 *   measures it.
 * - **Failures:** a document that can't be derived (its content doesn't
 *   fit the schema or doesn't parse, or `derive.put` refuses the rows as
 *   `invalid_argument`) is skipped for the rest of the session and
 *   reported, so it never loops. After `MAX_FAILED` failures the queue
 *   halts: something systemic is wrong.
 * - **Refusals:** a refusal of the whole library (read-only, too new,
 *   corrupt…) stops the queue: no write can land. Any other error (a
 *   restarting worker, a timeout, a transport failure) is reported and the
 *   queue waits for `wake()`.
 * - **Idle:** when nothing is stale, the queue waits for `wake()` (the
 *   host calls it on `index.changed`).
 *
 * It runs in a dedicated Web Worker (`derive-worker.ts`); the transport is
 * the host's (`DeriveSource`). Never on a thread that handles input.
 */
import { type DerivedRows, deriveContent } from "@/lib/headless/derive";

/** `nextDerive`'s answer (desktop `engine/derive.ts` `DeriveJob`). */
export interface DeriveJob {
  readonly docId: string;
  readonly atSeq: number;
  readonly snapshot: Uint8Array | null;
  readonly updates: readonly Uint8Array[];
}

export type DerivePutResult = "ok" | "stale" | "gone";

/** The storage calls the queue makes (`nextDerive`, `putDerived`). */
export interface DeriveSource {
  next(skip: readonly string[]): Promise<DeriveJob | null>;
  put(
    docId: string,
    atSeq: number,
    rows: DerivedRows,
  ): Promise<DerivePutResult>;
}

export type DeriveEvent =
  | { readonly type: DerivePutResult; readonly docId: string; ms: number }
  | { readonly type: "failed"; readonly docId: string; reason: string }
  /** A call failed: the queue waits for the next `wake()`. */
  | { readonly type: "error"; code: string | null; reason: string }
  /** The library refuses every write: the queue has stopped. */
  | { readonly type: "refused"; code: string; reason: string }
  | { readonly type: "halted"; failed: number };

/**
 * A failed storage call, with the storage error's `code` (the worker's
 * envelope), so the queue can tell a refused document from a refused
 * library or a passing failure. `code` is null when there is none.
 */
export class DeriveCallError extends Error {
  readonly code: string | null;

  constructor(message: string, code: string | null) {
    super(message);
    this.name = "DeriveCallError";
    this.code = code;
  }
}

/** An error's string `code` (a `StorageError` or `DeriveCallError`), or null. */
export function errorCode(error: unknown): string | null {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? error.code
      : null;
  return typeof code === "string" ? code : null;
}

/** `derive.put` refusing this document's rows (the shape check). */
const DOCUMENT_REFUSAL = "invalid_argument";
/** Storage refusing every write in the library. */
export const LIBRARY_REFUSALS: ReadonlySet<string> = new Set([
  "library_read_only",
  "library_too_new",
  "migration_failed",
  "corrupt",
  "locked_elsewhere",
  "cloud_folder",
]);

export interface DeriveQueueOptions {
  readonly source: DeriveSource;
  readonly focused?: boolean;
  /** Tests: the deriver, the clock and the wait. */
  readonly derive?: (job: DeriveJob) => DerivedRows;
  readonly now?: () => number;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly onEvent?: (event: DeriveEvent) => void;
}

export interface DeriveQueue {
  setFocused(focused: boolean): void;
  /** Something may be stale again: look, if the queue is waiting. */
  wake(): void;
  /** Resolves when the queue next has nothing to do (or has stopped). */
  idle(): Promise<void>;
  stop(): void;
  readonly failed: ReadonlySet<string>;
}

/** The focused duty cycle: one document per this many ms at most. */
export const FOCUSED_INTERVAL_MS = 250;
/** Failures before the queue halts for the session. */
export const MAX_FAILED = 500;

let turn: { port: MessagePort; waiting: (() => void)[] } | null = null;

/**
 * Waits `ms`; 0 is one task turn through a `MessageChannel`, because nested
 * `setTimeout(0)` calls are clamped to 4 ms, which would cap the unfocused
 * drain at 250 documents a second.
 */
function defaultSleep(ms: number): Promise<void> {
  if (ms > 0 || typeof MessageChannel === "undefined")
    return new Promise((resolve) => setTimeout(resolve, ms));
  if (!turn) {
    const { port1, port2 } = new MessageChannel();
    const waiting: (() => void)[] = [];
    port1.onmessage = () => waiting.shift()?.();
    // Node and Bun: an idle channel must not keep the process alive.
    for (const port of [port1, port2])
      (port as MessagePort & { unref?: () => void }).unref?.();
    turn = { port: port2, waiting };
  }
  const { port, waiting } = turn;
  return new Promise((resolve) => {
    waiting.push(resolve);
    port.postMessage(null);
  });
}

function reasonOf(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  return String(error);
}

export function createDeriveQueue(options: DeriveQueueOptions): DeriveQueue {
  const { source } = options;
  const derive = options.derive ?? deriveContent;
  const now = options.now ?? (() => performance.now());
  const sleep = options.sleep ?? defaultSleep;
  const emit = options.onEvent ?? (() => {});
  const failed = new Set<string>();
  let focused = options.focused ?? true;
  let running = false;
  let stopped = false;
  let woken = false;
  let lastStart = Number.NEGATIVE_INFINITY;
  let waiters: (() => void)[] = [];

  const settle = () => {
    const done = waiters;
    waiters = [];
    for (const resolve of done) resolve();
  };

  const fail = (docId: string, error: unknown) => {
    failed.add(docId);
    emit({ type: "failed", docId, reason: reasonOf(error) });
    if (failed.size >= MAX_FAILED) {
      stopped = true;
      emit({ type: "halted", failed: failed.size });
    }
  };

  /**
   * A failed call: a library refusal stops the queue; anything else is
   * reported and waits for `wake()`. Returns false (stop pumping).
   */
  const callFailed = (error: unknown): false => {
    const code = errorCode(error);
    if (code !== null && LIBRARY_REFUSALS.has(code)) {
      stopped = true;
      emit({ type: "refused", code, reason: reasonOf(error) });
    } else emit({ type: "error", code, reason: reasonOf(error) });
    return false;
  };

  /** One document; false when there is nothing to do until `wake()`. */
  const step = async (): Promise<boolean> => {
    // A wake during this step's `next` may concern a document it missed.
    woken = false;
    let job: DeriveJob | null;
    try {
      job = await source.next([...failed]);
    } catch (error) {
      return callFailed(error);
    }
    if (job === null) return woken;
    const started = now();
    let rows: DerivedRows;
    try {
      rows = derive(job);
    } catch (error) {
      // The deriver is pure: a throw is about this document's content.
      fail(job.docId, error);
      return true;
    }
    try {
      const result = await source.put(job.docId, job.atSeq, rows);
      emit({ type: result, docId: job.docId, ms: now() - started });
    } catch (error) {
      if (errorCode(error) !== DOCUMENT_REFUSAL) return callFailed(error);
      fail(job.docId, error);
    }
    return true;
  };

  const pump = async () => {
    running = true;
    try {
      while (!stopped) {
        // Focused: one document per interval. Otherwise one task turn, so
        // focus changes and `stop()` are seen between documents.
        const wait = focused ? lastStart + FOCUSED_INTERVAL_MS - now() : 0;
        await sleep(Math.max(0, wait));
        if (stopped) break;
        lastStart = now();
        if (!(await step())) break;
      }
    } finally {
      running = false;
      settle();
    }
  };

  const start = () => {
    if (running || stopped) return;
    void pump();
  };

  start();
  return {
    setFocused(next) {
      focused = next;
    },
    wake() {
      woken = true;
      start();
    },
    idle() {
      if (!running) return Promise.resolve();
      return new Promise((resolve) => waiters.push(resolve));
    },
    stop() {
      stopped = true;
    },
    failed,
  };
}
