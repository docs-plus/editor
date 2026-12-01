/**
 * The desktop image store (image store spec §3.2, §3.4; P2.6b): immutable,
 * content-addressed files under `<library>/assets/`, indexed by format 2's
 * `blobs` and `doc_blobs` tables (offline revision §3.2; no DDL here).
 *
 *   assets/3f/3f0c…e9a1   immutable, mode 0600, no extension (the type is sniffed when served)
 *   assets/tmp/<uuid>     in-flight writes, swept when the library opens
 *
 * **Write order** (`putAsset`): never trust the caller (check the size,
 * sniff the magic bytes against the declared type, recompute the SHA-256
 * and compare it with the renderer's), then, unless the file is already
 * there: write `tmp/<uuid>` → fsync → rename to `<ab>/<hex>` → fsync the
 * folder; only then, in one transaction, `INSERT OR IGNORE blobs` and
 * upsert the provisional `doc_blobs` row. So no row ever names bytes that
 * aren't durable, and a crash leaves at worst a temp file (swept at open)
 * or an orphan file (swept by GC after a day). Soak T16 kills at each step.
 *
 * **GC** never deletes a referenced blob (I10): a blob is collectable only
 * when every row for it was dropped at least the grace ago, or, with no
 * rows, it was created that long ago, and no stored snapshot or update
 * still names its hash (rows can lag the content after a crash). Rows go first, then the file: a
 * crash in between leaves an orphan file, never a row without bytes.
 *
 * Synchronous, like the rest of the engine: the worker owns `assets/`, and
 * a 2 MiB write is a few milliseconds off the renderer's thread.
 */
import { collectAssetRefsInBytes } from "@/lib/assets/asset-ref";
import { checkImageBytes } from "@/lib/assets/sniff";

import type { SqliteDriver } from "./driver";
import { StorageError } from "./errors";
import type { StorageHost } from "./host";
import { scalar, transaction } from "./sql";

export const ASSETS_DIR = "assets";
export const ASSET_TMP_DIR = "tmp";

/** Mirrors `MAX_ASSET_BYTES` (`lib/assets/limits.ts`; a unit test compares them). */
export const MAX_ASSET_FILE_BYTES = 2 * 1024 * 1024;
/** Mirrors `ASSET_GC_GRACE_MS` (`lib/platform/blob-store.ts`). */
export const ASSET_GRACE_MS = 30 * 24 * 60 * 60 * 1000;
/** A file with no row is an interrupted put after this long (spec §3.2). */
export const ORPHAN_FILE_MS = 24 * 60 * 60 * 1000;
/** Blobs (and orphan files) deleted per GC pass; the idle job yields between passes. */
export const GC_BATCH = 100;

/** `blobs.origin`, validated in code (offline revision §3.2 CHECK policy). */
export const BLOB_ORIGINS = [
  "insert",
  "migration",
  "import",
  "fetched",
] as const;
export type AssetOrigin = (typeof BLOB_ORIGINS)[number];

const HEX = /^[0-9a-f]{64}$/;

export type PutAssetInput = {
  docId: string;
  bytes: Uint8Array;
  /** The declared type; the magic bytes must agree. */
  mime: string;
  /** The renderer's SHA-256: checked against ours, never trusted. */
  hex: string;
  origin: AssetOrigin;
};

/** Protocol lines for soak T16 (one per write step). */
export type AssetTrace = (line: string) => void;

export function assetsRoot(host: StorageHost, dir: string): string {
  return host.join(dir, ASSETS_DIR);
}

/** `<root>/<ab>/<hex>`; `hex` must already be valid. */
export function assetFile(host: StorageHost, root: string, hex: string) {
  return host.join(root, hex.slice(0, 2), hex);
}

/** Deletes interrupted writes. Runs when the library opens. */
export function sweepAssetTmp(host: StorageHost, root: string): number {
  const tmp = host.join(root, ASSET_TMP_DIR);
  let removed = 0;
  for (const name of host.list(tmp)) {
    try {
      host.remove(host.join(tmp, name));
      removed += 1;
    } catch {
      // Held open elsewhere (Windows); the next open sweeps it.
    }
  }
  return removed;
}

function verify(host: StorageHost, input: PutAssetInput) {
  if (!HEX.test(input.hex))
    throw new StorageError("invalid_argument", "not a SHA-256 hex digest");
  if (!(BLOB_ORIGINS as readonly string[]).includes(input.origin))
    throw new StorageError("invalid_argument", "unknown blob origin");
  if (input.bytes.byteLength > MAX_ASSET_FILE_BYTES)
    throw new StorageError("too_large", "over the asset size cap");
  const check = checkImageBytes(input.bytes, input.mime);
  if (!check.ok)
    throw new StorageError(
      check.reason === "too_many_pixels" ? "too_large" : "invalid_image",
      check.reason,
    );
  const hex = host.sha256().update(input.bytes).digest();
  if (hex !== input.hex)
    throw new StorageError("invalid_image", "hash_mismatch");
  return { hex, check };
}

/**
 * Whether `path` has the size a row or the bytes say: the cheap check
 * `has` and the unclean-exit sample make on every image.
 */
function fileComplete(host: StorageHost, path: string, size: number): boolean {
  return host.statFile(path)?.size === size;
}

/**
 * Whether `path` holds exactly the bytes of `hex`: the dedupe check, so a
 * damaged copy of the right size is rewritten, never trusted.
 */
function fileHolds(
  host: StorageHost,
  path: string,
  hex: string,
  size: number,
): boolean {
  if (!fileComplete(host, path, size)) return false;
  const bytes = host.readBytes(path);
  return bytes !== null && host.sha256().update(bytes).digest() === hex;
}

function writeFile(
  host: StorageHost,
  root: string,
  hex: string,
  bytes: Uint8Array,
  trace?: AssetTrace,
) {
  const tmpDir = host.join(root, ASSET_TMP_DIR);
  const shard = host.join(root, hex.slice(0, 2));
  host.mkdirp(tmpDir);
  host.mkdirp(shard);
  const tmp = host.join(tmpDir, crypto.randomUUID());
  trace?.(`ASSET_TMP ${hex}`);
  try {
    host.writeFileDurable(tmp, bytes);
    trace?.(`ASSET_SYNCED ${hex}`);
    // Replaces a damaged copy; a sound one is never rewritten (immutable).
    host.rename(tmp, assetFile(host, root, hex));
  } catch (error) {
    try {
      host.remove(tmp);
    } catch {
      // The open's sweep removes it.
    }
    throw error;
  }
  trace?.(`ASSET_RENAMED ${hex}`);
  host.syncDir(shard);
  trace?.(`ASSET_DIR_SYNCED ${hex}`);
}

/** A verified asset whose file is durable, ready for its rows. */
export type StoredAssetFile = {
  hex: string;
  mime: string;
  size: number;
  width: number;
  height: number;
};

/**
 * Verifies `input` and makes its file durable (unless the same bytes are
 * already there). No row yet: the caller adds them in its transaction.
 */
function storeAssetFile(
  host: StorageHost,
  root: string,
  input: PutAssetInput,
  trace?: AssetTrace,
): StoredAssetFile {
  const { hex, check } = verify(host, input);
  const size = input.bytes.byteLength;
  // Dedupe when the same bytes are already stored; a file that was lost
  // or damaged (external damage) is written again.
  if (!fileHolds(host, assetFile(host, root, hex), hex, size))
    writeFile(host, root, hex, input.bytes, trace);
  return {
    hex,
    mime: check.mime,
    size,
    width: check.width,
    height: check.height,
  };
}

/**
 * The `blobs` row (once per hash) and a provisional `doc_blobs` row for
 * `docId`, for files {@link storeAssetFile} made durable. Inside the
 * caller's transaction.
 */
function insertAssetRows(
  db: SqliteDriver,
  docId: string,
  files: readonly StoredAssetFile[],
  origin: AssetOrigin,
  now: number,
): void {
  const blob = db.prepare(
    `INSERT OR IGNORE INTO blobs (hash, mime, size, width, height, created_at, origin)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  const use = db.prepare(
    `INSERT INTO doc_blobs (doc_id, hash, kind, dropped_at)
     VALUES (?, ?, 'provisional', NULL)
     ON CONFLICT (doc_id, hash, kind) DO UPDATE SET dropped_at = NULL`,
  );
  for (const file of files) {
    blob.run(
      file.hex,
      file.mime,
      file.size,
      file.width,
      file.height,
      now,
      origin,
    );
    use.run(docId, file.hex);
  }
}

/**
 * Stores `input.bytes` (unless present) and marks them used by its
 * document with a provisional row. Returns the verified digest.
 */
export function putAsset(
  db: SqliteDriver,
  host: StorageHost,
  root: string,
  input: PutAssetInput,
  now: number,
  trace?: AssetTrace,
): { hex: string } {
  const file = storeAssetFile(host, root, input, trace);
  transaction(db, () => {
    insertAssetRows(db, input.docId, [file], input.origin, now);
  });
  trace?.(`ASSET_ROW ${file.hex}`);
  return { hex: file.hex };
}

/** The checks refused the image itself (not the disk or the library). */
function isRefusedImage(error: unknown): boolean {
  return (
    error instanceof StorageError &&
    (error.code === "invalid_image" ||
      error.code === "too_large" ||
      error.code === "invalid_argument")
  );
}

/** One image an import brings (a `.tinydoc`'s verified assets). */
export type ImportAssetInput = { hex: string; mime: string; bytes: Uint8Array };

/**
 * An import's images (P2.8+): each is verified again and its file made
 * durable **before** the document that references it exists. One that
 * fails the checks is skipped (its image shows as missing); the import
 * goes on. `rows(docId)` then adds the rows inside the import's own
 * transaction, with origin `import`.
 */
export function prepareImportAssets(
  host: StorageHost,
  root: string,
  inputs: readonly ImportAssetInput[],
  now: number,
): { stored: number; rows(db: SqliteDriver, docId: string): void } {
  const files: StoredAssetFile[] = [];
  const seen = new Set<string>();
  for (const input of inputs) {
    if (seen.has(input.hex)) continue;
    try {
      files.push(
        storeAssetFile(host, root, {
          docId: "",
          bytes: input.bytes,
          mime: input.mime,
          hex: input.hex,
          origin: "import",
        }),
      );
      seen.add(input.hex);
    } catch (error) {
      // A full disk fails the import; a bad image is only left out.
      if (!isRefusedImage(error)) throw error;
    }
  }
  return {
    stored: files.length,
    rows: (db, docId) => insertAssetRows(db, docId, files, "import", now),
  };
}

/** Which of `hexes` have a row and a complete file, in the order given. */
export function hasAssets(
  db: SqliteDriver,
  host: StorageHost,
  root: string,
  hexes: readonly string[],
): string[] {
  const sizeOf = db.prepare("SELECT size FROM blobs WHERE hash = ?");
  return hexes.filter((hex) => {
    if (!HEX.test(hex)) return false;
    const row = sizeOf.get(hex);
    return (
      row !== undefined &&
      row !== null &&
      fileComplete(host, assetFile(host, root, hex), Number(row.size))
    );
  });
}

/**
 * The stored size of each of `hexes` that has a `blobs` row, in the order
 * given; a hash with no row is left out. An export sums these before it
 * reads any bytes (P2.8+), so a document too large to export is refused
 * without loading its images.
 */
export function assetSizes(
  db: SqliteDriver,
  hexes: readonly string[],
): { hex: string; size: number }[] {
  const sizeOf = db.prepare("SELECT size FROM blobs WHERE hash = ?");
  const out: { hex: string; size: number }[] = [];
  for (const hex of hexes) {
    if (!HEX.test(hex)) continue;
    const row = sizeOf.get(hex);
    if (row) out.push({ hex, size: Number(row.size) });
  }
  return out;
}

/** A stored asset's bytes and type, or null when missing. */
export function readAsset(
  db: SqliteDriver,
  host: StorageHost,
  root: string,
  hex: string,
): { bytes: Uint8Array; mime: string } | null {
  if (!HEX.test(hex)) return null;
  const row = db
    .prepare("SELECT mime, size FROM blobs WHERE hash = ?")
    .get(hex);
  if (!row) return null;
  const bytes = host.readBytes(assetFile(host, root, hex));
  if (!bytes || bytes.byteLength !== Number(row.size)) return null;
  return { bytes, mime: String(row.mime) };
}

/**
 * `hexes` is the FULL set the document's current state references
 * (§3.4). In one transaction: each stored hash gets a `current` row with
 * `dropped_at = NULL`; every other current or provisional row of the
 * document gets `dropped_at = now` if it was NULL. `version` rows are never
 * touched; a hash with no `blobs` row is skipped (RESTRICT).
 */
export function recountAssets(
  db: SqliteDriver,
  docId: string,
  hexes: readonly string[],
  now: number,
): void {
  const keep = new Set(hexes.filter((hex) => HEX.test(hex)));
  transaction(db, () => {
    const rows = db
      .prepare(
        `SELECT hash, kind FROM doc_blobs
         WHERE doc_id = ? AND kind <> 'version' AND dropped_at IS NULL`,
      )
      .all(docId);
    const drop = db.prepare(
      `UPDATE doc_blobs SET dropped_at = ?
       WHERE doc_id = ? AND hash = ? AND kind = ?`,
    );
    for (const row of rows) {
      const hash = String(row.hash);
      if (row.kind === "current" && keep.has(hash)) continue;
      drop.run(now, docId, hash, row.kind);
    }
    const upsert = db.prepare(
      `INSERT INTO doc_blobs (doc_id, hash, kind, dropped_at)
       SELECT ?, hash, 'current', NULL FROM blobs WHERE hash = ?
       ON CONFLICT (doc_id, hash, kind) DO UPDATE SET dropped_at = NULL`,
    );
    for (const hex of keep) upsert.run(docId, hex);
  });
}

export type AssetGcResult = {
  deleted: number;
  bytes: number;
  /** Orphan files (no row, older than a day) removed. */
  orphans: number;
  /** More work was left for the next pass. */
  more: boolean;
};

/**
 * One GC pass of at most `limit` blobs and `limit` orphan files. The
 * caller repeats it while `more` (the worker on later idle passes).
 */
export function gcAssets(
  db: SqliteDriver,
  host: StorageHost,
  root: string,
  now: number,
  options: { graceMs?: number; limit?: number } = {},
): AssetGcResult {
  const graceMs = options.graceMs ?? ASSET_GRACE_MS;
  const limit = options.limit ?? GC_BATCH;
  const cutoff = now - graceMs;
  const candidates = db
    .prepare(
      `SELECT b.hash, b.size FROM blobs b
       WHERE CASE
         WHEN EXISTS (SELECT 1 FROM doc_blobs d WHERE d.hash = b.hash)
           THEN NOT EXISTS (SELECT 1 FROM doc_blobs d WHERE d.hash = b.hash
                  AND (d.dropped_at IS NULL OR d.dropped_at > ?))
         ELSE b.created_at <= ?
       END`,
    )
    .all(cutoff, cutoff);
  // Defence in depth: rows can lag the content (an undo after a recount,
  // a ref pasted from another document, then a crash). A hash any stored
  // snapshot or update still names is kept, whatever its rows say.
  const stillNamed = candidates.length > 0 ? storedRefs(db) : new Set();
  const collectable = candidates.filter(
    (row) => !stillNamed.has(String(row.hash)),
  );
  const batch = collectable.slice(0, limit);
  let bytes = 0;
  for (const row of batch) {
    const hash = String(row.hash);
    // Rows first (RESTRICT), then the file: a crash between leaves an
    // orphan file, swept below, never a row without bytes.
    transaction(db, () => {
      db.prepare("DELETE FROM doc_blobs WHERE hash = ?").run(hash);
      db.prepare("DELETE FROM blobs WHERE hash = ?").run(hash);
    });
    try {
      host.remove(assetFile(host, root, hash));
    } catch {
      // Left as an orphan; a later pass removes it.
    }
    bytes += Number(row.size);
  }
  const orphans = sweepOrphans(db, host, root, now, limit);
  return {
    deleted: batch.length,
    bytes,
    orphans: orphans.removed,
    more: collectable.length > limit || orphans.more,
  };
}

function hasTable(db: SqliteDriver, name: string): boolean {
  return (
    db
      .prepare(
        "SELECT 1 AS found FROM sqlite_master WHERE type = 'table' AND name = ?",
      )
      .get(name) !== undefined
  );
}

/**
 * Every asset hash the stored content names: one pass over each snapshot
 * and update row, plus each version's `assets` list, read one at a time
 * so a large library never sits in memory whole.
 */
function storedRefs(db: SqliteDriver): Set<string> {
  const found = new Set<string>();
  const snapshot = db.prepare("SELECT data FROM snapshots WHERE doc_id = ?");
  for (const row of db.prepare("SELECT doc_id FROM snapshots").all()) {
    const data = snapshot.get(String(row.doc_id))?.data;
    if (data instanceof Uint8Array) collectAssetRefsInBytes(data, found);
  }
  const update = db.prepare("SELECT data FROM updates WHERE seq = ?");
  for (const row of db.prepare("SELECT seq FROM updates").all()) {
    const data = update.get(Number(row.seq))?.data;
    if (data instanceof Uint8Array) collectAssetRefsInBytes(data, found);
  }
  // Format 3: an unpruned version keeps its images (image store §3.4),
  // read from its `assets` list, never its bytes.
  if (hasTable(db, "versions"))
    for (const row of db.prepare("SELECT assets FROM versions").all())
      for (const hex of String(row.assets).split(","))
        if (HEX.test(hex)) found.add(hex);
  return found;
}

/** Files with no `blobs` row older than {@link ORPHAN_FILE_MS}. */
function sweepOrphans(
  db: SqliteDriver,
  host: StorageHost,
  root: string,
  now: number,
  limit: number,
): { removed: number; more: boolean } {
  const known = db.prepare("SELECT 1 AS found FROM blobs WHERE hash = ?");
  let removed = 0;
  for (const shard of host.list(root)) {
    if (!/^[0-9a-f]{2}$/.test(shard)) continue;
    const folder = host.join(root, shard);
    for (const name of host.list(folder)) {
      const path = host.join(folder, name);
      const stat = host.statFile(path);
      if (!stat || now - stat.mtimeMs < ORPHAN_FILE_MS) continue;
      if (HEX.test(name) && name.startsWith(shard) && known.get(name)) continue;
      if (removed >= limit) return { removed, more: true };
      try {
        host.remove(path);
        removed += 1;
      } catch {
        // Retried on the next pass.
      }
    }
  }
  return { removed, more: false };
}

export type AssetSample = { checked: number; missing: number };

/**
 * `quick_check`'s asset sample after an unclean exit (§3.2): up to `size`
 * random rows whose file must exist with the stored size.
 */
export function sampleAssets(
  db: SqliteDriver,
  host: StorageHost,
  root: string,
  size = 32,
): AssetSample {
  const rows = db
    .prepare("SELECT hash, size FROM blobs ORDER BY random() LIMIT ?")
    .all(size);
  let missing = 0;
  for (const row of rows) {
    if (
      !fileComplete(
        host,
        assetFile(host, root, String(row.hash)),
        Number(row.size),
      )
    )
      missing += 1;
  }
  return { checked: rows.length, missing };
}

/** Bytes and count of stored blobs (soak T18, Settings › Storage later). */
export function assetTotals(db: SqliteDriver): {
  count: number;
  bytes: number;
} {
  return {
    count: Number(scalar(db, "SELECT COUNT(*) FROM blobs")),
    bytes: Number(scalar(db, "SELECT COALESCE(SUM(size), 0) FROM blobs")),
  };
}
