import type { Database } from "bun:sqlite";

import type { ShareAssetType } from "@/lib/sharing/share-assets-contract";

/**
 * Share asset metadata (P4.4d-1; image store design §4.6), in the same
 * SQLite file as `shares`. The bytes live on disk, content-addressed
 * (`share-assets.ts`); these tables say which share may read which hash:
 *
 * - `assets`: one row per distinct file on disk (sniffed type and size).
 * - `share_assets`: the links. A share sees only its own rows: `missing`
 *   and GET answer per share, so on-disk dedupe is never observable (§4.3).
 * - `blocked_assets`: the operator's exact-hash blocklist.
 *
 * Retention follows the share: ending a share drops its links (the files
 * stay until the unreferenced sweep, a follow-up), and a reset copies them
 * to the new share id, so nothing is uploaded again.
 */
export function bootstrapShareAssetTables(db: Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS assets (
      hash TEXT PRIMARY KEY,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      width INTEGER,
      height INTEGER,
      first_seen_at INTEGER NOT NULL,
      -- Set by the sweep when it first sees no link (P4.4d-1b), cleared when
      -- a link is made: the asset is deleted only past the grace after it.
      unlinked_at INTEGER
    );
    CREATE TABLE IF NOT EXISTS share_assets (
      share_id TEXT NOT NULL,
      hash TEXT NOT NULL,
      size INTEGER NOT NULL,
      uploaded_at INTEGER NOT NULL,
      referenced_at INTEGER,
      PRIMARY KEY (share_id, hash)
    );
    CREATE INDEX IF NOT EXISTS share_assets_hash ON share_assets (hash);
    CREATE TABLE IF NOT EXISTS blocked_assets (
      hash TEXT PRIMARY KEY,
      reason TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);
  addUnlinkedAt(db);
}

/** Tables made before `unlinked_at` (P4.4d-1b) gain it. */
function addUnlinkedAt(db: Database): void {
  const columns = db.query("PRAGMA table_info(assets)").all() as {
    name: string;
  }[];
  if (!columns.some((column) => column.name === "unlinked_at"))
    db.exec("ALTER TABLE assets ADD COLUMN unlinked_at INTEGER");
}

export type LinkedAsset = { hash: string; mime: ShareAssetType; size: number };

/** The hash if `shareId` may read it, with the type sniffed at upload. */
export function linkedAsset(
  db: Database,
  shareId: string,
  hash: string,
): LinkedAsset | null {
  const row = db
    .query(
      `SELECT a.hash AS hash, a.mime AS mime, a.size AS size
         FROM share_assets s JOIN assets a ON a.hash = s.hash
        WHERE s.share_id = ? AND s.hash = ?`,
    )
    .get(shareId, hash) as LinkedAsset | null;
  return row ?? null;
}

/** Which of `hashes` are not linked to `shareId`, in their order. */
export function missingForShare(
  db: Database,
  shareId: string,
  hashes: readonly string[],
): string[] {
  const linked = db.prepare(
    "SELECT 1 FROM share_assets WHERE share_id = ? AND hash = ?",
  );
  return hashes.filter((hash) => !linked.get(shareId, hash));
}

export type ShareAssetUsage = { bytes: number; count: number };

export function shareAssetUsage(
  db: Database,
  shareId: string,
): ShareAssetUsage {
  const row = db
    .query(
      "SELECT COALESCE(SUM(size), 0) AS bytes, COUNT(*) AS count FROM share_assets WHERE share_id = ?",
    )
    .get(shareId) as ShareAssetUsage;
  return { bytes: Number(row.bytes), count: Number(row.count) };
}

/**
 * Distinct asset bytes on disk. Blocked hashes are left out: `block-asset`
 * deletes their bytes but keeps the row (and the links), so their readers
 * get 410.
 */
export function assetStoreBytes(db: Database): number {
  const row = db
    .query(
      `SELECT COALESCE(SUM(size), 0) AS bytes FROM assets
        WHERE hash NOT IN (SELECT hash FROM blocked_assets)`,
    )
    .get() as { bytes: number };
  return Number(row.bytes);
}

export function isAssetBlocked(db: Database, hash: string): boolean {
  return (
    db.query("SELECT 1 FROM blocked_assets WHERE hash = ?").get(hash) !== null
  );
}

export type AssetQuota = {
  maxShareAssetBytes: number;
  maxShareAssets: number;
  maxAssetStoreBytes: number;
};

export type QuotaRefusal =
  | "share_asset_quota"
  | "share_asset_count"
  | "asset_store_full";

/**
 * Whether `shareId` may link one more asset of `size` bytes. The share and
 * the whole store are charged the full size even when the bytes are
 * already on disk: a refusal that depended on that would tell an uploader
 * the file exists (§4.3).
 */
export function quotaRefusal(
  db: Database,
  shareId: string,
  size: number,
  quota: AssetQuota,
): QuotaRefusal | null {
  const usage = shareAssetUsage(db, shareId);
  if (usage.count + 1 > quota.maxShareAssets) return "share_asset_count";
  if (usage.bytes + size > quota.maxShareAssetBytes) return "share_asset_quota";
  if (assetStoreBytes(db) + size > quota.maxAssetStoreBytes)
    return "asset_store_full";
  return null;
}

export type NewAsset = {
  hash: string;
  mime: ShareAssetType;
  size: number;
  width: number | null;
  height: number | null;
};

export type LinkResult =
  | { kind: "linked" }
  | { kind: "already_linked" }
  | { kind: "refused"; reason: QuotaRefusal }
  /** The share ended while the upload ran (stopped, reset, expired). */
  | { kind: "ended"; reason: string }
  /** The share turned view-only while the upload ran. */
  | { kind: "view_only" }
  /** The operator blocked the hash while the upload ran (S-A2). */
  | { kind: "blocked" };

/**
 * Links an uploaded asset to `shareId` in one immediate transaction:
 * the share must still take edits (an upload that ran while the share
 * was stopped, reset or made view-only is refused), and the quotas are
 * checked again, so two uploads at the edge can't both pass.
 *
 * `place` puts the verified file in place (if it isn't there already)
 * inside that same transaction, only once the link is allowed: a refused
 * upload never leaves a file on disk that no row counts (#335 review). A
 * failure after the rename (the inserts, the commit) does leave a file
 * with no row; the asset sweep deletes it after its grace (24 h).
 */
export function linkAsset(
  db: Database,
  shareId: string,
  asset: NewAsset,
  quota: AssetQuota,
  nowMs: number,
  place: () => void,
): LinkResult {
  return db
    .transaction((): LinkResult => {
      const share = db
        .query(
          "SELECT status, ended_reason, view_only FROM shares WHERE share_id = ?",
        )
        .get(shareId) as {
        status: string;
        ended_reason: string | null;
        view_only: number;
      } | null;
      if (!share || share.status === "ended")
        return {
          kind: "ended",
          reason: share?.ended_reason ?? "sharing_stopped",
        };
      if (share.view_only === 1) return { kind: "view_only" };
      // Checked again under the lock: a block that landed mid-upload must
      // never see its file put back by `place` (S-A2).
      if (isAssetBlocked(db, asset.hash)) return { kind: "blocked" };
      if (linkedAsset(db, shareId, asset.hash))
        return { kind: "already_linked" };
      const refused = quotaRefusal(db, shareId, asset.size, quota);
      if (refused) return { kind: "refused", reason: refused };
      place();
      db.prepare(
        `INSERT OR IGNORE INTO assets (hash, mime, size, width, height, first_seen_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        asset.hash,
        asset.mime,
        asset.size,
        asset.width,
        asset.height,
        nowMs,
      );
      // Linked again: no longer on its way out (the sweep's grace).
      db.prepare("UPDATE assets SET unlinked_at = NULL WHERE hash = ?").run(
        asset.hash,
      );
      db.prepare(
        "INSERT INTO share_assets (share_id, hash, size, uploaded_at) VALUES (?, ?, ?, ?)",
      ).run(shareId, asset.hash, asset.size, nowMs);
      return { kind: "linked" };
    })
    .immediate();
}

/** Drops a share's links (the share ended). Runs inside the caller's transaction. */
export function dropShareAssets(db: Database, shareId: string): void {
  db.prepare("DELETE FROM share_assets WHERE share_id = ?").run(shareId);
}

/** Reset link: the new share keeps the old one's assets. Inside the caller's transaction. */
export function copyShareAssets(
  db: Database,
  fromShareId: string,
  toShareId: string,
): void {
  db.prepare(
    `INSERT OR IGNORE INTO share_assets (share_id, hash, size, uploaded_at, referenced_at)
     SELECT ?, hash, size, uploaded_at, referenced_at FROM share_assets WHERE share_id = ?`,
  ).run(toShareId, fromShareId);
}

/**
 * The operator's blocklist (`share-admin block-asset`, S-A2, which also
 * deletes the bytes). Links stay, so a share that had the image answers
 * 410 `removed` to its readers, and only to them.
 */
export function blockAsset(
  db: Database,
  hash: string,
  reason: string,
  nowMs: number,
): void {
  db.prepare(
    "INSERT OR IGNORE INTO blocked_assets (hash, reason, created_at) VALUES (?, ?, ?)",
  ).run(hash, reason, nowMs);
}

/** True when `hash` is on the blocklist; false where no blocklist exists. */
export function isBlockedIfTracked(db: Database, hash: string): boolean {
  const table = db
    .query(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'blocked_assets'",
    )
    .get();
  return table !== null && isAssetBlocked(db, hash);
}

/**
 * Deletes an asset no share links (the sweep, P4.4d-1b): inside one
 * immediate transaction it re-checks that no link exists and that
 * `stillStale` holds (for a row: unlinked for longer than the grace) and
 * that the hash isn't blocked, then drops the row and calls `removeFile`. A link being made holds the same
 * lock, clears `unlinked_at` and puts the file back if it is missing
 * (`linkAsset`'s `place`), so the two can't interleave. False when the
 * asset was linked or refreshed meanwhile.
 */
export function deleteUnlinkedAsset(
  db: Database,
  hash: string,
  stillStale: () => boolean,
  removeFile: () => void,
): boolean {
  return db
    .transaction((): boolean => {
      const linked =
        db.query("SELECT 1 FROM share_assets WHERE hash = ?").get(hash) !==
        null;
      // A blocked hash keeps its row (and any file, which block-asset
      // removes itself): a restore must still answer 410 "removed".
      if (linked || isBlockedIfTracked(db, hash) || !stillStale()) return false;
      db.prepare("DELETE FROM assets WHERE hash = ?").run(hash);
      removeFile();
      return true;
    })
    .immediate();
}
