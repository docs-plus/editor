/**
 * `IdbBlobStore`: the web library's `BlobStore` over IndexedDB (image store
 * spec §3.3, §3.4, I5; web library W11). It keeps format 2's `blobs` and
 * `doc_blobs` stores, created empty by W2 (`library-schema.ts`), with the
 * same rows and rules as desktop's `assets.ts`:
 *
 *   blobs       key hash                 { hash, mime, size, width, height, created_at, origin, data: Uint8Array }
 *   doc_blobs   key [doc_id, hash, kind] { dropped_at }, index by_hash
 *
 * - **`put`** never trusts the caller: it snapshots the bytes, checks the
 *   size cap and the magic bytes against the declared type
 *   (`checkImageBytes`), and recomputes the SHA-256 with Web Crypto. Then
 *   the blob (unless stored) and the provisional row go in **one strict
 *   transaction**, which settles on `complete`: IndexedDB transactions are
 *   atomic, so no orphan sweep is needed, and the node is inserted only
 *   once the bytes are durable. A full origin aborts that transaction with
 *   `QuotaExceededError`, which rejects as `quota_exceeded` and stores
 *   nothing.
 * - **`url`** is always `null`: the web renders through the shared
 *   object-URL cache (`lib/assets/object-url-cache.ts`), from `get`.
 * - **`recount`** only sets `dropped_at`; rows go only with their blob.
 * - **`gc`** never deletes a referenced blob (I10): every row dropped at
 *   least the grace ago, or no rows and created that long ago, and no
 *   stored snapshot or update still names the hash (rows can lag content
 *   after a crash, as on desktop). Each delete transaction re-checks the
 *   rows and scans the stored content itself, so another tab's `put`, or
 *   its update naming a pasted ref, either lands first and keeps the
 *   blob, or lands after it is gone (a put then stores it again), as on
 *   desktop, whose worker runs GC in one thread.
 *
 * Several tabs may hold the same library: every read-modify-write is one
 * transaction, which IndexedDB serialises across connections.
 */
import {
  type AssetHex,
  collectAssetRefsInBytes,
  isAssetHex,
} from "@/lib/assets/asset-ref";
import { sha256Hex } from "@/lib/assets/hash";
import { type AssetMime, MAX_ASSET_BYTES } from "@/lib/assets/limits";
import { checkImageBytes } from "@/lib/assets/sniff";
import {
  ASSET_GC_GRACE_MS,
  type BlobOrigin,
  type BlobStore,
  BlobStoreError,
  type DocBlobKind,
} from "@/lib/platform/blob-store";
import { DocStoreError } from "@/lib/platform/doc-store";

import type { LibraryDb } from "./library-db";
import {
  type DocBlobRow,
  type MetaRow,
  type SnapshotRow,
  STORES,
  type UpdateRow,
} from "./library-schema";

/** A `blobs` row (format 2, snake_case as on desktop), with its bytes. */
export type BlobRow = {
  hash: AssetHex;
  mime: AssetMime;
  size: number;
  width: number;
  height: number;
  created_at: number;
  origin: BlobOrigin;
  /**
   * The bytes. A `Uint8Array`, like `snapshots` and `updates`, not the
   * spec's `Blob`: every engine stores typed arrays, while Blobs in
   * IndexedDB have failed in WebKit (private mode, older iOS), and Chromium
   * moves large values out of line either way.
   */
  data: Uint8Array;
};

/** Blobs deleted per GC transaction, as desktop's `GC_BATCH`. */
export const BLOB_GC_BATCH = 100;

/** `gcIfDue` runs at most this often (spec §3.4: at most once a day). */
export const BLOB_GC_INTERVAL_MS = 24 * 60 * 60 * 1000;

/** The `meta` row holding the last GC time (`gcIfDue`). */
export const BLOB_GC_META_KEY = "blob_gc_at";

/** Spec §7: the toast when the browser refuses to store an image. */
export const QUOTA_EXCEEDED_MESSAGE =
  "Your browser is out of space for TinyDocy. Export or delete some documents, then try again.";

export type IdbBlobStoreOptions = {
  /** The tab's library connection (or the promise of it). */
  library: LibraryDb | Promise<LibraryDb>;
  /** Default `globalThis.IDBKeyRange`: the one belonging to the library's factory. */
  keyRange?: typeof IDBKeyRange;
  /** Store time for `created_at` and `dropped_at`. Default `Date.now`. */
  now?: () => number;
  /** Default 30 days (`ASSET_GC_GRACE_MS`). */
  graceMs?: number;
  /**
   * Test seam: runs after `gc` picked its candidates and before it deletes,
   * so a test can land another tab's write in between.
   */
  beforeCollect?: (candidates: readonly AssetHex[]) => Promise<void> | void;
};

/** The `BlobStoreError` for a library failure (`DocStoreError` or DOMException). */
function toBlobStoreError(error: unknown): BlobStoreError {
  if (error instanceof BlobStoreError) return error;
  const code =
    error instanceof DocStoreError
      ? error.code
      : (error as { name?: unknown } | null)?.name;
  if (code === "quota_exceeded" || code === "QuotaExceededError") {
    return new BlobStoreError("quota_exceeded", QUOTA_EXCEEDED_MESSAGE);
  }
  return new BlobStoreError(
    "io_error",
    typeof code === "string" ? code : "the browser refused to save",
  );
}

/** Whether every row was dropped at or before `cutoff`. */
function rowsLetGo(rows: readonly DocBlobRow[], cutoff: number): boolean {
  return rows.every(
    (row) => row.dropped_at !== null && row.dropped_at <= cutoff,
  );
}

/** Whether the blob may go at `cutoff` (see the module comment). */
function collectable(
  blob: Pick<BlobRow, "created_at">,
  rows: readonly DocBlobRow[] | undefined,
  cutoff: number,
): boolean {
  return rows && rows.length > 0
    ? rowsLetGo(rows, cutoff)
    : blob.created_at <= cutoff;
}

function rowsByHash(rows: readonly DocBlobRow[]): Map<AssetHex, DocBlobRow[]> {
  const byHash = new Map<AssetHex, DocBlobRow[]>();
  for (const row of rows) {
    const list = byHash.get(row.hash);
    if (list) list.push(row);
    else byHash.set(row.hash, [row]);
  }
  return byHash;
}

/**
 * Every asset hash the stored content names, scanned inside `tx`: one pass
 * over each snapshot and update with cursors, so a large library never
 * sits in memory whole. Calls `then` once both passes finished.
 */
function scanStoredRefs(
  tx: IDBTransaction,
  guard: <A extends unknown[]>(
    fn: (...args: A) => void,
  ) => (...args: A) => void,
  then: (named: Set<AssetHex>) => void,
): void {
  const named = new Set<AssetHex>();
  let left = 2;
  for (const name of [STORES.snapshots, STORES.updates]) {
    const cursor = tx.objectStore(name).openCursor();
    cursor.onsuccess = guard(() => {
      const at = cursor.result;
      if (at) {
        const data = (at.value as SnapshotRow | UpdateRow).data;
        if (data instanceof Uint8Array) collectAssetRefsInBytes(data, named);
        at.continue();
        return;
      }
      left -= 1;
      if (left === 0) then(named);
    });
  }
}

export class IdbBlobStore implements BlobStore {
  private readonly library: Promise<LibraryDb>;
  private readonly keyRange: typeof IDBKeyRange | undefined;
  private readonly now: () => number;
  private readonly graceMs: number;
  private readonly beforeCollect: IdbBlobStoreOptions["beforeCollect"];

  constructor(options: IdbBlobStoreOptions) {
    this.library = Promise.resolve(options.library);
    // Each call reports a failed open itself; this one must not be unhandled.
    this.library.catch(() => {});
    this.keyRange =
      options.keyRange ??
      (globalThis.IDBKeyRange as typeof IDBKeyRange | undefined);
    this.now = options.now ?? Date.now;
    this.graceMs = options.graceMs ?? ASSET_GC_GRACE_MS;
    this.beforeCollect = options.beforeCollect;
  }

  /** Every `doc_blobs` key of one document (arrays sort after strings). */
  private docRange(docId: string): IDBKeyRange {
    if (!this.keyRange) {
      throw new BlobStoreError("io_error", "IndexedDB is unavailable");
    }
    return this.keyRange.bound([docId], [docId, []]);
  }

  private readable(): Promise<LibraryDb> {
    return this.library.catch((error: unknown) => {
      throw toBlobStoreError(error);
    });
  }

  private async writable(): Promise<LibraryDb> {
    const library = await this.readable();
    try {
      library.assertWritable();
    } catch (error) {
      throw toBlobStoreError(error);
    }
    return library;
  }

  async put(
    docId: string,
    bytes: Uint8Array,
    mime: AssetMime,
    origin: BlobOrigin = "insert",
  ): Promise<{ hex: AssetHex }> {
    // Over the cap: refused before anything is copied.
    if (bytes.byteLength > MAX_ASSET_BYTES) {
      throw new BlobStoreError("too_large");
    }
    // Snapshot first: the caller may reuse its buffer while we hash.
    const copy = bytes.slice();
    const check = checkImageBytes(copy, mime);
    if (!check.ok) {
      throw new BlobStoreError(
        check.reason === "too_many_pixels" ? "too_large" : "invalid_image",
        check.reason,
      );
    }
    const hex = await sha256Hex(copy);
    const library = await this.writable();
    const now = this.now();
    const row: BlobRow = {
      hash: hex,
      mime: check.mime,
      size: copy.byteLength,
      width: check.width,
      height: check.height,
      created_at: now,
      origin,
      data: copy,
    };
    const provisional: DocBlobRow = {
      doc_id: docId,
      hash: hex,
      kind: "provisional",
      dropped_at: null,
    };
    await library
      .run(
        [STORES.blobs, STORES.docBlobs],
        "readwrite",
        "strict",
        (tx, { done, guard }) => {
          const blobs = tx.objectStore(STORES.blobs);
          // A key read: a dedupe never loads the stored bytes.
          const stored = blobs.getKey(hex);
          stored.onsuccess = guard(() => {
            if (stored.result === undefined) blobs.put(row);
            tx.objectStore(STORES.docBlobs).put(provisional);
            done(undefined);
          });
        },
      )
      .catch((error: unknown) => {
        throw toBlobStoreError(error);
      });
    return { hex };
  }

  url(_hex: AssetHex): string | null {
    return null;
  }

  async get(hex: AssetHex): Promise<Blob | null> {
    if (!isAssetHex(hex)) return null;
    const library = await this.readable();
    const row = await library
      .run<BlobRow | undefined>(
        [STORES.blobs],
        "readonly",
        null,
        (tx, { done, guard }) => {
          const request = tx.objectStore(STORES.blobs).get(hex);
          request.onsuccess = guard(() => done(request.result));
        },
      )
      .catch((error: unknown) => {
        throw toBlobStoreError(error);
      });
    if (
      !(row?.data instanceof Uint8Array) ||
      row.data.byteLength !== row.size
    ) {
      return null;
    }
    // Typed with the type sniffed at put.
    return new Blob([row.data as Uint8Array<ArrayBuffer>], { type: row.mime });
  }

  async has(hexes: readonly AssetHex[]): Promise<AssetHex[]> {
    const wanted = hexes.filter(isAssetHex);
    if (wanted.length === 0) return [];
    const library = await this.readable();
    const present = await library
      .run<Set<AssetHex>>(
        [STORES.blobs],
        "readonly",
        null,
        (tx, { done, guard }) => {
          const blobs = tx.objectStore(STORES.blobs);
          const found = new Set<AssetHex>();
          done(found);
          for (const hex of new Set(wanted)) {
            const request = blobs.getKey(hex);
            request.onsuccess = guard(() => {
              if (request.result !== undefined) found.add(hex);
            });
          }
        },
      )
      .catch((error: unknown) => {
        throw toBlobStoreError(error);
      });
    return wanted.filter((hex) => present.has(hex));
  }

  async recount(docId: string, hexes: readonly AssetHex[]): Promise<void> {
    const library = await this.writable();
    const keep = new Set(hexes.filter(isAssetHex));
    const now = this.now();
    const range = this.docRange(docId);
    await library
      .run(
        [STORES.blobs, STORES.docBlobs],
        "readwrite",
        "strict",
        (tx, { done, guard }) => {
          done(undefined);
          const docBlobs = tx.objectStore(STORES.docBlobs);
          const rows = docBlobs.getAll(range);
          rows.onsuccess = guard(() => {
            for (const row of rows.result as DocBlobRow[]) {
              if (row.kind === "version" || row.dropped_at !== null) continue;
              if (row.kind === "current" && keep.has(row.hash)) continue;
              docBlobs.put({ ...row, dropped_at: now });
            }
            // RESTRICT: only hashes with stored bytes get a row.
            const blobs = tx.objectStore(STORES.blobs);
            for (const hex of keep) {
              const known = blobs.getKey(hex);
              known.onsuccess = guard(() => {
                if (known.result === undefined) return;
                const current: DocBlobRow = {
                  doc_id: docId,
                  hash: hex,
                  kind: "current",
                  dropped_at: null,
                };
                docBlobs.put(current);
              });
            }
          });
        },
      )
      .catch((error: unknown) => {
        throw toBlobStoreError(error);
      });
  }

  /**
   * Hashes collectable at `cutoff` by their rows. Reads keys and rows, not
   * bytes: only a blob with no rows at all (none on the web, where the row
   * is written with the blob) is read, for its `created_at`.
   */
  private async candidates(
    library: LibraryDb,
    cutoff: number,
  ): Promise<AssetHex[]> {
    return library.run<AssetHex[]>(
      [STORES.blobs, STORES.docBlobs],
      "readonly",
      null,
      (tx, { done, guard }) => {
        const found: AssetHex[] = [];
        done(found);
        const blobs = tx.objectStore(STORES.blobs);
        const rows = tx.objectStore(STORES.docBlobs).getAll();
        const keys = blobs.getAllKeys();
        // Requests complete in order: `rows` is done here too.
        keys.onsuccess = guard(() => {
          const byHash = rowsByHash(rows.result as DocBlobRow[]);
          for (const hex of keys.result as AssetHex[]) {
            const list = byHash.get(hex);
            if (list) {
              if (rowsLetGo(list, cutoff)) found.push(hex);
              continue;
            }
            const blob = blobs.get(hex);
            blob.onsuccess = guard(() => {
              const row = blob.result as BlobRow | undefined;
              if (row && collectable(row, undefined, cutoff)) found.push(hex);
            });
          }
        });
      },
    );
  }

  /**
   * Deletes `batch` where still collectable. One transaction over the
   * blobs, their rows **and the stored content**: the rows are re-checked
   * and the snapshots and updates scanned inside it, so nothing another
   * tab writes (a put, or an update naming a pasted ref) can land between
   * the check and the delete.
   */
  private async collect(
    library: LibraryDb,
    batch: readonly AssetHex[],
    cutoff: number,
  ): Promise<{ deleted: number; bytes: number }> {
    return library.run(
      [STORES.blobs, STORES.docBlobs, STORES.snapshots, STORES.updates],
      "readwrite",
      "strict",
      (tx, { done, guard }) => {
        const result = { deleted: 0, bytes: 0 };
        done(result);
        const blobs = tx.objectStore(STORES.blobs);
        const docBlobs = tx.objectStore(STORES.docBlobs);
        const byHash = docBlobs.index("by_hash");
        // Defence in depth: rows can lag the content (an undo after a
        // recount, a ref pasted from another document, then a crash).
        scanStoredRefs(tx, guard, (named) => {
          for (const hex of batch) {
            if (named.has(hex)) continue;
            const stored = blobs.get(hex);
            const rows = byHash.getAll(hex);
            rows.onsuccess = guard(() => {
              const blob = stored.result as BlobRow | undefined;
              const list = rows.result as DocBlobRow[];
              if (!blob || !collectable(blob, list, cutoff)) return;
              // Rows first, then the blob (RESTRICT); one transaction.
              for (const row of list) {
                docBlobs.delete([row.doc_id, row.hash, row.kind]);
              }
              blobs.delete(hex);
              result.deleted += 1;
              result.bytes += blob.size;
            });
          }
        });
      },
    );
  }

  async gc(now: number): Promise<{ deleted: number; bytes: number }> {
    const library = await this.writable();
    const cutoff = now - this.graceMs;
    const total = { deleted: 0, bytes: 0 };
    try {
      const candidates = await this.candidates(library, cutoff);
      if (candidates.length === 0) return total;
      await this.beforeCollect?.(candidates);
      for (let i = 0; i < candidates.length; i += BLOB_GC_BATCH) {
        const pass = await this.collect(
          library,
          candidates.slice(i, i + BLOB_GC_BATCH),
          cutoff,
        );
        total.deleted += pass.deleted;
        total.bytes += pass.bytes;
      }
    } catch (error) {
      throw toBlobStoreError(error);
    }
    return total;
  }

  /**
   * Runs `gc` when the last run (any tab's, kept in `meta`) is at least
   * {@link BLOB_GC_INTERVAL_MS} old, and records this one. Returns null
   * when it wasn't due. The library root calls it on idle in the tab that
   * holds the library (spec §3.4).
   */
  async gcIfDue(
    now: number = this.now(),
  ): Promise<{ deleted: number; bytes: number } | null> {
    const library = await this.writable();
    const due = await library
      .run<boolean>([STORES.meta], "readwrite", "relaxed", (tx, control) => {
        const meta = tx.objectStore(STORES.meta);
        const last = meta.get(BLOB_GC_META_KEY);
        last.onsuccess = control.guard(() => {
          const at = (last.result as MetaRow | undefined)?.value;
          const isDue =
            typeof at !== "number" || now - at >= BLOB_GC_INTERVAL_MS;
          // Claimed before the run, so two tabs don't both start one.
          if (isDue) meta.put({ key: BLOB_GC_META_KEY, value: now });
          control.done(isDue);
        });
      })
      .catch((error: unknown) => {
        throw toBlobStoreError(error);
      });
    return due ? this.gc(now) : null;
  }

  /** Bytes and count of stored blobs (the storage card, W6). Reads every row. */
  async totals(): Promise<{ count: number; bytes: number }> {
    const library = await this.readable();
    return library.run(
      [STORES.blobs],
      "readonly",
      null,
      (tx, { done, guard }) => {
        const totals = { count: 0, bytes: 0 };
        done(totals);
        const cursor = tx.objectStore(STORES.blobs).openCursor();
        cursor.onsuccess = guard(() => {
          const at = cursor.result;
          if (!at) return;
          totals.count += 1;
          totals.bytes += (at.value as BlobRow).size;
          at.continue();
        });
      },
    );
  }

  /** The `doc_blobs` rows of `docId`, for assertions and diagnostics. */
  async rows(docId: string): Promise<DocBlobRow[]> {
    const library = await this.readable();
    const range = this.docRange(docId);
    return library.run<DocBlobRow[]>(
      [STORES.docBlobs],
      "readonly",
      null,
      (tx, { done, guard }) => {
        const request = tx.objectStore(STORES.docBlobs).getAll(range);
        request.onsuccess = guard(() => done(request.result as DocBlobRow[]));
      },
    );
  }

  /**
   * Adds a `version` row, as a Live version save (P4.8) will; until then
   * only the contract suite calls it.
   */
  async addVersionRef(docId: string, hex: AssetHex): Promise<void> {
    const library = await this.writable();
    const kind: DocBlobKind = "version";
    await library.run(
      [STORES.blobs, STORES.docBlobs],
      "readwrite",
      "strict",
      (tx, { done, fail, guard }) => {
        done(undefined);
        const known = tx.objectStore(STORES.blobs).getKey(hex);
        known.onsuccess = guard(() => {
          if (known.result === undefined) {
            fail(new BlobStoreError("io_error", "FOREIGN KEY"));
            return;
          }
          tx.objectStore(STORES.docBlobs).put({
            doc_id: docId,
            hash: hex,
            kind,
            dropped_at: null,
          } satisfies DocBlobRow);
        });
      },
    );
  }
}
