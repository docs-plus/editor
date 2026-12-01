/**
 * `share_blobs` (format 4, P4.4d; image store spec §5.2): which images the
 * server has for a share, as far as this device knows. Main reads it
 * before asking the server (`missing`) and writes it after the server
 * answered, so a reconnect asks only about images it hasn't confirmed.
 *
 * - Rows are written only for a share id a `remotes` row still has: an
 *   answer that arrives after Stop sharing or a reset stores nothing.
 * - A row is a hint, never a promise: the server's sweep may drop an
 *   unreferenced image, and its operator may block one. The uploader
 *   re-checks on 404 by forgetting the row (`forgetShareBlobs`).
 * - Joiners' downloads go through {@link putSharedAsset}: a document with
 *   a share stores the verified bytes (`blobs.origin` `fetched`) and the
 *   share's row in one call, without a holder (main asked for it).
 */
import { type PutAssetInput, putAsset } from "./assets";
import type { SqliteDriver } from "./driver";
import { StorageError } from "./errors";
import type { StorageHost } from "./host";
import { transaction } from "./sql";

const HEX = /^[0-9a-f]{64}$/;

/** One batch: the server's `missing` cap, and the IPC guard's. */
export const MAX_SHARE_BLOB_HASHES = 500;

function checkHashes(hashes: readonly string[]): void {
  if (hashes.length > MAX_SHARE_BLOB_HASHES)
    throw new StorageError("invalid_argument", "too many hashes");
  for (const hash of hashes)
    if (typeof hash !== "string" || !HEX.test(hash))
      throw new StorageError("invalid_argument", "not a SHA-256 hex digest");
}

function hasShare(db: SqliteDriver, shareId: string): boolean {
  return (
    db.prepare("SELECT 1 FROM remotes WHERE share_id = ?").get(shareId) != null
  );
}

/** Which of `hashes` the share has confirmed, in the order given. */
export function confirmedShareBlobs(
  db: SqliteDriver,
  shareId: string,
  hashes: readonly string[],
): string[] {
  checkHashes(hashes);
  const find = db.prepare(
    "SELECT 1 FROM share_blobs WHERE share_id = ? AND hash = ?",
  );
  return hashes.filter((hash) => find.get(shareId, hash) != null);
}

/**
 * Records that the server has `hashes` for `shareId`. A share id no
 * `remotes` row holds stores nothing (answers 0).
 */
export function confirmShareBlobs(
  db: SqliteDriver,
  shareId: string,
  hashes: readonly string[],
  now: number,
): number {
  checkHashes(hashes);
  if (hashes.length === 0) return 0;
  return transaction(db, () => {
    if (!hasShare(db, shareId)) return 0;
    const insert = db.prepare(
      `INSERT INTO share_blobs (share_id, hash, confirmed_at) VALUES (?, ?, ?)
       ON CONFLICT (share_id, hash) DO UPDATE SET confirmed_at = excluded.confirmed_at`,
    );
    for (const hash of hashes) insert.run(shareId, hash, now);
    return hashes.length;
  });
}

/** The server no longer has these (a 404 after all): ask again next time. */
export function forgetShareBlobs(
  db: SqliteDriver,
  shareId: string,
  hashes: readonly string[],
): number {
  checkHashes(hashes);
  if (hashes.length === 0) return 0;
  return transaction(db, () => {
    const remove = db.prepare(
      "DELETE FROM share_blobs WHERE share_id = ? AND hash = ?",
    );
    let removed = 0;
    for (const hash of hashes) removed += remove.run(shareId, hash).changes;
    return removed;
  });
}

/**
 * Which of `hashes` the document has a `doc_blobs` row for, of any kind or
 * state: main uploads only a document's own images (#343 review), beside
 * the holder check. A row stays until GC, so undo bringing an image back
 * still finds one.
 */
export function docBlobHashes(
  db: SqliteDriver,
  docId: string,
  hashes: readonly string[],
): string[] {
  checkHashes(hashes);
  const find = db.prepare(
    "SELECT 1 FROM doc_blobs WHERE doc_id = ? AND hash = ? LIMIT 1",
  );
  return hashes.filter((hash) => find.get(docId, hash) != null);
}

/** Every row of a share id no `remotes` row holds any more (a reset). */
export function dropShareBlobs(db: SqliteDriver, shareId: string): void {
  if (hasShare(db, shareId)) return;
  db.prepare("DELETE FROM share_blobs WHERE share_id = ?").run(shareId);
}

/**
 * The stored size of each of `hexes` that is present (a row and its
 * file), in the order given: the share pre-check's sums.
 */
export function assetSizes(
  db: SqliteDriver,
  present: readonly string[],
): { hex: string; size: number }[] {
  checkHashes(present);
  const sizeOf = db.prepare("SELECT size FROM blobs WHERE hash = ?");
  const sizes: { hex: string; size: number }[] = [];
  for (const hex of present) {
    const row = sizeOf.get(hex);
    if (row) sizes.push({ hex, size: Number(row.size) });
  }
  return sizes;
}

/**
 * A joiner's download (spec §5.3): verified and stored like any put (the
 * worker sniffs and rehashes; a mismatch is `invalid_image`), for a
 * document that has a share, with that share's row. No holder check: main
 * fetched it for the window that holds the document.
 */
export function putSharedAsset(
  db: SqliteDriver,
  host: StorageHost,
  root: string,
  input: Omit<PutAssetInput, "origin">,
  shareId: string,
  now: number,
): { hex: string } {
  const remote = db
    .prepare("SELECT 1 FROM remotes WHERE doc_id = ? AND share_id = ?")
    .get(input.docId, shareId);
  if (!remote) throw new StorageError("not_found", "no such share");
  const stored = putAsset(db, host, root, { ...input, origin: "fetched" }, now);
  confirmShareBlobs(db, shareId, [stored.hex], now);
  return stored;
}
