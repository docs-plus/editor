/**
 * Opening the web library's database and running its transactions (web
 * library §2.3, §2.4). One `LibraryDb` per tab: `IdbDocStore` and, later,
 * `IdbDocumentIndex` share it.
 *
 * Opening:
 * - `onupgradeneeded` creates the stores (`library-schema.ts`).
 * - `onblocked`: another tab holds an older version open. The open waits,
 *   and `library_upgrade_blocked` tells the person to close other tabs.
 *   Once that tab lets go and the open succeeds, `library_upgrade_unblocked`
 *   clears it.
 * - `onversionchange`: a newer bundle in another tab wants to upgrade. The
 *   close hooks run first, for at most `CLOSE_HOOK_TIMEOUT_MS`:
 *   `IdbDocStore`'s waits only for the transactions it already issued, so
 *   batches still queued in the batcher are covered only when the
 *   composition root (W4) registers the session's drain as a hook too.
 *   Then the connection closes for good and `library_reload` asks for a
 *   reload. There is no reopen: a reload is the only recovery. Writes after
 *   that reject with `library_unavailable`, which is retryable, so the
 *   batcher keeps them, and the `beforeunload` guard stays armed, until the
 *   reload.
 * - `onversionchange` with no new version: another tab is deleting the
 *   library (**Delete my library**, §6.5). The connection closes at once,
 *   without the close hooks (nothing should be written into a library the
 *   person chose to delete), and `library_deleted` tells the root to drop
 *   its queued batches and disarm `beforeunload`.
 * - `onblocked` then a failed open: `library_upgrade_unblocked` still ends
 *   the notice, and the open rejects with `library_unavailable`.
 * - A database or `format_version` newer than this bundle knows opens
 *   read-only (`library_too_new`): reads work, writes reject.
 * - No IndexedDB, or an `open()` that fails: `library_unavailable`. There
 *   is never a silent fallback to memory.
 *
 * Transactions issue every request synchronously in the task that created
 * them (no `await` on anything but IndexedDB), and settle on `complete`,
 * never on request success: a write that later aborts (quota) must reject.
 */
import { DocStoreError } from "@/lib/platform/doc-store";

import {
  LIBRARY_DB_NAME,
  LIBRARY_DB_VERSION,
  LIBRARY_FORMAT_VERSION,
  META_KEYS,
  type MetaRow,
  STORES,
  type StoreName,
  upgradeLibrary,
} from "./library-schema";

/** Library-wide states the app health shows (web library §9). */
export type LibraryEvent =
  | "library_upgrade_blocked"
  | "library_upgrade_unblocked"
  | "library_reload"
  /** Another tab deleted the library (§6.5); nothing here is kept. */
  | "library_deleted"
  | "library_too_new";

export type OpenLibraryOptions = {
  /** Default `globalThis.indexedDB`; null or missing means unavailable. */
  factory?: IDBFactory | null;
  /** Default `globalThis.IDBKeyRange`: the one belonging to `factory`. */
  keyRange?: typeof IDBKeyRange;
  /** Default `tinydocy-library`. */
  name?: string;
  /** Default {@link LIBRARY_DB_VERSION}; tests open a later one to upgrade. */
  version?: number;
  /** Default {@link CLOSE_HOOK_TIMEOUT_MS}. */
  closeHookTimeoutMs?: number;
  now?: () => number;
  onEvent?: (event: LibraryEvent) => void;
};

/**
 * How long an upgrade in another tab waits for this tab's close hooks. A
 * drain stuck in a retry backoff (quota: 2 s → 60 s) must not hold the
 * other tab's upgrade forever; what didn't drain stays queued in memory
 * until the reload (§2.2 As built).
 */
export const CLOSE_HOOK_TIMEOUT_MS = 5_000;

/** `strict` for content and index writes, `relaxed` for caches (§2.3). */
export type WriteDurability = "strict" | "relaxed";

/** The DOMException name of a failed write, or of a request inside it. */
function errorName(error: unknown): string | undefined {
  return (error as { name?: unknown } | null)?.name as string | undefined;
}

/**
 * The `DocStoreError` for an IndexedDB failure. Quota comes as an aborted
 * transaction whose error is `QuotaExceededError` (§2.6); a closed
 * connection (another tab upgraded, or site data was cleared) throws
 * `InvalidStateError`. Everything else is an I/O error. All three are
 * retryable: the batcher keeps the batch and retries it in order. A
 * uniqueness clash (`ConstraintError`) is the caller's mistake.
 */
export function toDocStoreError(error: unknown): DocStoreError {
  if (error instanceof DocStoreError) return error;
  const name = errorName(error);
  if (name === "QuotaExceededError") {
    return new DocStoreError("quota_exceeded", "storage is full");
  }
  if (name === "InvalidStateError") {
    return new DocStoreError("library_unavailable", "the library is closed");
  }
  if (name === "ConstraintError") {
    return new DocStoreError("invalid_argument", "the row already exists");
  }
  return new DocStoreError("io_error", name ?? "the browser refused to save");
}

export class LibraryDb {
  private closedFlag = false;
  private readonly closeHooks = new Set<() => Promise<void>>();

  /** @internal Use {@link openLibraryDb}. */
  constructor(
    readonly db: IDBDatabase,
    /** A newer bundle wrote this library: reads only (`library_too_new`). */
    readonly readOnly: boolean,
    private readonly keyRange: typeof IDBKeyRange,
    private readonly onEvent: (event: LibraryEvent) => void,
    private readonly closeHookTimeoutMs: number = CLOSE_HOOK_TIMEOUT_MS,
    /**
     * `meta.eviction_sentinel` as read at open (the `library_id`), or null
     * when missing. W6 compares it with the `localStorage` marker
     * (`eviction.ts`).
     */
    readonly evictionSentinel: string | null = null,
  ) {
    // Never rejects: hooks are settled, a throwing listener is caught.
    db.onversionchange = (event) =>
      void this.handleVersionChange(event.newVersion === null);
    // The browser closed it (site data cleared, say): writes now reject.
    db.onclose = () => {
      this.closedFlag = true;
    };
  }

  get closed(): boolean {
    return this.closedFlag;
  }

  /**
   * Registers work to finish before an upgrade in another tab closes this
   * connection. `IdbDocStore` registers its `flush()`, which covers only
   * transactions it already issued; the composition root (W4) must register
   * the session's batcher drain for batches still queued. Hooks get
   * {@link CLOSE_HOOK_TIMEOUT_MS} together. Returns the unregister function.
   */
  addCloseHook(hook: () => Promise<void>): () => void {
    this.closeHooks.add(hook);
    return () => this.closeHooks.delete(hook);
  }

  /** Registered close hooks (diagnostics, tests). */
  get closeHookCount(): number {
    return this.closeHooks.size;
  }

  close(): void {
    this.closedFlag = true;
    this.db.close();
  }

  /** Every `updates.by_doc` key of one document, in seq order. */
  docRange(docId: string): IDBKeyRange {
    return this.keyRange.bound([docId, 0], [docId, Number.POSITIVE_INFINITY]);
  }

  /**
   * Every key starting with `docId` in a store keyed `[doc_id, …]`
   * (`doc_tags`, `links`, `headings`, `doc_blobs`): an array sorts after
   * every string and number, so `[docId, []]` closes the range.
   */
  docKeysRange(docId: string): IDBKeyRange {
    return this.keyRange.bound([docId], [docId, []]);
  }

  /** Rejects a write when this bundle may not write the library. */
  assertWritable(): void {
    if (this.readOnly) {
      throw new DocStoreError(
        "library_too_new",
        "a newer version of TinyDocy saved this library",
      );
    }
    if (this.closedFlag) {
      throw new DocStoreError("library_unavailable", "the library is closed");
    }
  }

  /**
   * Runs `body` in one transaction and settles once it commits. `body`
   * issues every request synchronously, may issue more from request
   * callbacks, and reports its value through `done`. `fail` aborts with a
   * chosen error; a throw from `body` or `fail` aborts too.
   */
  run<T>(
    stores: readonly StoreName[],
    mode: IDBTransactionMode,
    durability: WriteDurability | null,
    body: (tx: IDBTransaction, control: TransactionControl<T>) => void,
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      let tx: IDBTransaction;
      try {
        if (this.closedFlag)
          throw new DOMException("closed", "InvalidStateError");
        tx = durability
          ? this.db.transaction([...stores], mode, { durability })
          : this.db.transaction([...stores], mode);
      } catch (error) {
        reject(toDocStoreError(error));
        return;
      }
      let result: T;
      let failure: DocStoreError | null = null;
      const fail = (error: unknown) => {
        failure ??= toDocStoreError(error);
        try {
          tx.abort();
        } catch {
          // Already finished or aborting.
        }
      };
      tx.oncomplete = () => resolve(result);
      // The browser's reason (quota, a constraint) wins over ours: once it
      // aborts, later requests in `body` throw incidental errors.
      tx.onabort = () =>
        reject(
          tx.error
            ? toDocStoreError(tx.error)
            : (failure ?? new DocStoreError("io_error", "aborted")),
        );
      const control: TransactionControl<T> = {
        done: (value) => {
          result = value;
        },
        fail,
        guard:
          (fn) =>
          (...args) => {
            try {
              fn(...args);
            } catch (error) {
              fail(error);
            }
          },
      };
      try {
        body(tx, control);
      } catch (error) {
        fail(error);
      }
    });
  }

  /**
   * @internal Runs the close hooks (at most {@link CLOSE_HOOK_TIMEOUT_MS}),
   * closes and asks for a reload (another tab upgrades). When `deleted`
   * (another tab deletes the library), it closes at once without the hooks
   * and reports `library_deleted`. Never rejects, even when a hook throws
   * synchronously, so callers may leave it floating.
   */
  async handleVersionChange(deleted = false): Promise<void> {
    if (this.closedFlag) return;
    if (deleted) {
      this.close();
      this.emit("library_deleted");
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      Promise.allSettled([...this.closeHooks].map(async (hook) => hook())),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, this.closeHookTimeoutMs);
      }),
    ]);
    clearTimeout(timer);
    this.close();
    this.emit("library_reload");
  }

  private emit(event: LibraryEvent): void {
    try {
      this.onEvent(event);
    } catch {
      // The listener's failure is its own; the connection is closed anyway.
    }
  }
}

export type TransactionControl<T> = {
  /** Sets the value the transaction resolves with on `complete`. */
  done(value: T): void;
  /** Aborts the transaction; it rejects with this error. */
  fail(error: unknown): void;
  /** Wraps a request callback so a throw aborts the transaction. */
  guard<A extends unknown[]>(fn: (...args: A) => void): (...args: A) => void;
};

function openRequest(
  factory: IDBFactory,
  name: string,
  version: number | undefined,
  now: () => number,
  onEvent: (event: LibraryEvent) => void,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request =
        version === undefined
          ? factory.open(name)
          : factory.open(name, version);
    } catch (error) {
      reject(error);
      return;
    }
    request.onupgradeneeded = (event) => {
      try {
        upgradeLibrary(
          request.result,
          event.oldVersion,
          crypto.randomUUID(),
          now(),
        );
      } catch (error) {
        request.transaction?.abort();
        reject(error);
      }
    };
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      onEvent("library_upgrade_blocked");
    };
    request.onsuccess = () => {
      // The old tab let go: the "close other tabs" notice can go.
      if (blocked) onEvent("library_upgrade_unblocked");
      resolve(request.result);
    };
    request.onerror = () => {
      // The notice ends either way; `library_unavailable` follows.
      if (blocked) onEvent("library_upgrade_unblocked");
      reject(request.error);
    };
  });
}

/** The `meta` values `openLibraryDb` reads before handing the library out. */
type OpenMeta = { format: unknown; sentinel: unknown };

function readOpenMeta(db: IDBDatabase): Promise<OpenMeta> {
  return new Promise((resolve, reject) => {
    if (!db.objectStoreNames.contains(STORES.meta)) {
      resolve({ format: undefined, sentinel: undefined });
      return;
    }
    const meta = db
      .transaction(STORES.meta, "readonly")
      .objectStore(STORES.meta);
    const format = meta.get(META_KEYS.formatVersion);
    const sentinel = meta.get(META_KEYS.evictionSentinel);
    // Requests complete in order: `format` is done here too.
    sentinel.onsuccess = () =>
      resolve({
        format: (format.result as MetaRow | undefined)?.value,
        sentinel: (sentinel.result as MetaRow | undefined)?.value,
      });
    sentinel.onerror = () => reject(sentinel.error);
    format.onerror = () => reject(format.error);
  });
}

/**
 * Opens the library, creating it on first use. Rejects with
 * `library_unavailable` when this browser won't store anything.
 */
export async function openLibraryDb(
  options: OpenLibraryOptions = {},
): Promise<LibraryDb> {
  const factory =
    options.factory === undefined
      ? (globalThis.indexedDB as IDBFactory | undefined)
      : options.factory;
  const keyRange =
    options.keyRange ??
    (globalThis.IDBKeyRange as typeof IDBKeyRange | undefined);
  const name = options.name ?? LIBRARY_DB_NAME;
  const now = options.now ?? Date.now;
  const onEvent = options.onEvent ?? (() => {});
  if (!factory || !keyRange) {
    throw new DocStoreError("library_unavailable", "IndexedDB is unavailable");
  }

  let db: IDBDatabase;
  let tooNew = false;
  try {
    db = await openRequest(
      factory,
      name,
      options.version ?? LIBRARY_DB_VERSION,
      now,
      onEvent,
    );
  } catch (error) {
    if (errorName(error) !== "VersionError") {
      throw new DocStoreError("library_unavailable", errorName(error));
    }
    // A newer bundle upgraded the database: open it as it is, read-only.
    try {
      db = await openRequest(factory, name, undefined, now, onEvent);
    } catch (retryError) {
      throw new DocStoreError("library_unavailable", errorName(retryError));
    }
    tooNew = true;
  }

  // A newer tab may ask to upgrade while the format is read: let it in at
  // once, and hand back a closed library that asks for a reload.
  let upgradedMeanwhile = false;
  let deletedMeanwhile = false;
  db.onversionchange = (event) => {
    upgradedMeanwhile = true;
    deletedMeanwhile = event.newVersion === null;
    db.close();
  };
  let sentinel: string | null = null;
  try {
    const meta = await readOpenMeta(db);
    if (
      typeof meta.format === "number" &&
      meta.format > LIBRARY_FORMAT_VERSION
    ) {
      tooNew = true;
    }
    if (typeof meta.sentinel === "string") sentinel = meta.sentinel;
  } catch (error) {
    db.close();
    if (!upgradedMeanwhile) {
      throw new DocStoreError("library_unavailable", errorName(error));
    }
  }

  if (tooNew) onEvent("library_too_new");
  const library = new LibraryDb(
    db,
    tooNew,
    keyRange,
    onEvent,
    options.closeHookTimeoutMs,
    sentinel,
  );
  // Never rejects (see `handleVersionChange`).
  if (upgradedMeanwhile) void library.handleVersionChange(deletedMeanwhile);
  return library;
}
