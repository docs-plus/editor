/**
 * `BlobStore`: the image bytes port (image store spec §3.1, I4, I5). Image
 * nodes hold `asset:sha256-<hex>` refs; the bytes live here, keyed by the
 * SHA-256 of their (stripped) content.
 *
 * Implementations:
 * - desktop: `IpcBlobStore` → main → storage worker, files under
 *   `<library>/assets/` (P2.6b, `desktop/storage/engine/assets.ts`);
 * - web library: `IdbBlobStore` over IndexedDB (W11);
 * - tests and the dev bridge: `MemoryBlobStore`.
 * Every one passes `tests/helpers/blob-store-contract.ts`.
 *
 * Rules every store keeps:
 * - `put` never trusts the caller: it snapshots the bytes first (the caller
 *   may reuse its buffer), then re-checks the size and magic bytes against
 *   the declared type and recomputes the hash over that snapshot. It
 *   resolves only once the bytes are durable, so a document never
 *   references missing bytes.
 * - `doc_blobs` rows are keyed `(doc_id, hash, kind)`; `hash` references
 *   `blobs` ON DELETE RESTRICT.
 * - **GC never deletes a referenced blob** (I10). A blob is collectable only
 *   when every `doc_blobs` row for it was dropped at least
 *   `ASSET_GC_GRACE_MS` ago, or, with no rows at all, it was created that
 *   long ago. A row with `dropped_at` NULL (current or provisional)
 *   always keeps the blob.
 *
 * Stores keep format 2's `blobs` and `doc_blobs` tables (offline revision
 * §3.2) with their snake_case columns; A1 adds no tables. `recount` and
 * purges only set `dropped_at`; rows go only with their blob, in `gc`.
 *
 * Types only, plus the error class, so the storage worker and the IPC
 * contract can mirror it.
 */
import type { AssetHex } from "@/lib/assets/asset-ref";
import type { AssetMime } from "@/lib/assets/limits";

export type { AssetHex };

/** How a blob first arrived (`blobs.origin`). */
export type BlobOrigin = "insert" | "migration" | "import" | "fetched";

/** `doc_blobs.kind`, as format 2's CHECK. `version` rows arrive with Live versions (P4.8). */
export type DocBlobKind = "provisional" | "current" | "version";

/** 30 days (`ASSET_GC_GRACE_DAYS`): outlives every copy that can restore a ref (§3.4). */
export const ASSET_GC_GRACE_MS = 30 * 24 * 60 * 60 * 1000;

export interface BlobStore {
  /**
   * Verifies and stores `bytes`, and adds a provisional `doc_blobs` row for
   * `docId` (or clears its `dropped_at`). Storing bytes already present is a
   * dedupe, not an error. Resolves with the recomputed digest once durable.
   */
  put(
    docId: string,
    bytes: Uint8Array,
    mime: AssetMime,
    origin?: BlobOrigin,
  ): Promise<{ hex: AssetHex }>;
  /**
   * A URL for `hex` when it is present and cheap to know synchronously
   * (desktop: `app://tinydocy/_asset/<hex>`), otherwise `null` (always on
   * the web, which renders through the object-URL cache).
   */
  url(hex: AssetHex): string | null;
  /**
   * Optional, for stores whose `<img>` must load `url(hex)` itself (desktop:
   * its CSP allows no `blob:` object URLs): checks presence (and, for a
   * Live document, fetches the bytes, P4.4) and resolves with `url(hex)`,
   * or `null` when missing. The resolver prefers it to `get`.
   */
  ensure?(hex: AssetHex, docId?: string): Promise<string | null>;
  /**
   * Optional, live documents (P4.4d): why `hex` isn't here yet, for the
   * placeholder's copy, or null when nothing is known (spec §7).
   */
  missingReason?(hex: AssetHex): MissingReason | null;
  /**
   * Optional, live documents: calls `listener` each time a fetch of `hex`
   * settles (`present` once its bytes are stored); returns the removal.
   */
  watchMissing?(
    hex: AssetHex,
    listener: (present: boolean) => void,
  ): () => void;
  /** The bytes, typed with their sniffed type, or `null` when missing. */
  get(hex: AssetHex): Promise<Blob | null>;
  /** Which of `hexes` are present, in the order given. */
  has(hexes: readonly AssetHex[]): Promise<AssetHex[]>;
  /**
   * `hexes` is the FULL set the document's current state references (§3.4).
   * In one transaction: each hash with a `blobs` row gets a `current` row
   * with `dropped_at = NULL` (a hash with no stored bytes is skipped: there
   * is nothing to keep, and RESTRICT forbids its row); every other current
   * or provisional row of the document gets `dropped_at = now` if it was
   * NULL. `version` rows are never touched. Permanently deleting a
   * document is `recount(docId, [])`.
   */
  recount(docId: string, hexes: readonly AssetHex[]): Promise<void>;
  /** Deletes collectable blobs (see the module comment). */
  gc(now: number): Promise<{ deleted: number; bytes: number }>;
}

/** Why a live document's image isn't on this computer yet (spec §7). */
export type MissingReason =
  /** Asked for, no answer yet (a rate limit held the call back). */
  | "pending"
  /** The server doesn't have it yet (404): its author is offline. */
  | "not_uploaded"
  /** Not downloaded yet: the server can't be reached. */
  | "offline"
  /** The server operator removed it (410 `removed`). */
  | "removed"
  /** Sharing ended before it was downloaded. */
  | "ended"
  /** The bytes weren't the image they claimed to be. */
  | "invalid"
  /** No share to fetch it from. */
  | "unshared";

export const BLOB_STORE_ERROR_CODES = [
  /** Not one of the four types, a mismatched type, or an unreadable header. */
  "invalid_image",
  /** Over `MAX_ASSET_BYTES`, or over the pixel limits. */
  "too_large",
  /** Web: the browser's storage quota. */
  "quota_exceeded",
  /** Desktop: the disk is full. */
  "disk_full",
  "io_error",
] as const;

export type BlobStoreErrorCode = (typeof BLOB_STORE_ERROR_CODES)[number];

export class BlobStoreError extends Error {
  readonly code: BlobStoreErrorCode;

  constructor(code: BlobStoreErrorCode, message: string = code) {
    super(message);
    this.name = "BlobStoreError";
    this.code = code;
  }
}
