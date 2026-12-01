import type { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { blockAsset } from "@/lib/sharing/share-asset-store";
import { isAssetHex } from "@/lib/sharing/share-assets";
import type { ShareAssetType } from "@/lib/sharing/share-assets-contract";

/**
 * The asset half of `share-admin` (S-A2; image store design §4.7). Files
 * live content-addressed at `<assetsDir>/<ab>/<hex>` (P4.4d-1) and are
 * deduplicated across shares, so a share's bytes are deleted only when no
 * other share links the same hash. Evidence copies go to private folders
 * (0700, files 0600) outside the serving path. Log lines name an asset by
 * its first 8 hex characters only; full hashes stay in this tool's output.
 */

export type ShareAssetListing = {
  hash: string;
  mime: ShareAssetType | null;
  size: number;
  width: number | null;
  height: number | null;
  uploaded_at: number;
  blocked: boolean;
  on_disk: boolean;
};

const EXTENSIONS: Record<ShareAssetType, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

/** The manifest an export or quarantine copy keeps next to the files. */
export const ASSET_MANIFEST = "assets.json";
export const ASSET_FOLDER = "assets";

export const HASH_LOG_PREFIX = 8;

export function assetFilePath(assetsDir: string, hex: string): string {
  return path.join(assetsDir, hex.slice(0, 2), hex);
}

function hasAssetTables(db: Database): boolean {
  return Boolean(
    db
      .prepare(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'share_assets'",
      )
      .get(),
  );
}

export function listShareAssets(
  db: Database,
  shareId: string,
  assetsDir: string,
): ShareAssetListing[] {
  if (!hasAssetTables(db)) return [];
  const rows = db
    .prepare(
      `SELECT s.hash AS hash, a.mime AS mime, s.size AS size,
              a.width AS width, a.height AS height,
              s.uploaded_at AS uploaded_at,
              b.hash IS NOT NULL AS blocked
         FROM share_assets s
         LEFT JOIN assets a ON a.hash = s.hash
         LEFT JOIN blocked_assets b ON b.hash = s.hash
        WHERE s.share_id = ?
        ORDER BY s.uploaded_at, s.hash`,
    )
    .all(shareId) as (Omit<ShareAssetListing, "blocked" | "on_disk"> & {
    blocked: number;
  })[];
  return rows.map((row) => ({
    ...row,
    blocked: row.blocked === 1,
    on_disk: existsSync(assetFilePath(assetsDir, row.hash)),
  }));
}

function makePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

/**
 * Copies a share's asset files into `<dir>/assets/<hex>.<ext>` with a
 * manifest, for review (`assets --out`) or as evidence (`export`, `end
 * --preserve`). Files already gone (blocked, swept) are listed but not
 * copied. Returns how many files were copied.
 */
export function copyShareAssetFiles(
  db: Database,
  shareId: string,
  assetsDir: string,
  dir: string,
): number {
  const listing = listShareAssets(db, shareId, assetsDir);
  const folder = path.join(dir, ASSET_FOLDER);
  makePrivateDir(folder);
  let copied = 0;
  for (const asset of listing) {
    if (!asset.on_disk) continue;
    const target = path.join(
      folder,
      `${asset.hash}.${asset.mime ? EXTENSIONS[asset.mime] : "bin"}`,
    );
    copyFileSync(assetFilePath(assetsDir, asset.hash), target);
    chmodSync(target, 0o600);
    copied += 1;
  }
  const manifest = path.join(dir, ASSET_MANIFEST);
  writeFileSync(manifest, `${JSON.stringify(listing, null, 2)}\n`, {
    mode: 0o600,
  });
  chmodSync(manifest, 0o600);
  return copied;
}

/** The share's linked hashes (read before ending it drops the links). */
export function shareAssetHashes(db: Database, shareId: string): string[] {
  if (!hasAssetTables(db)) return [];
  return (
    db
      .prepare("SELECT hash FROM share_assets WHERE share_id = ?")
      .all(shareId) as { hash: string }[]
  ).map((row) => row.hash);
}

/**
 * Deletes the files (and `assets` rows) of `hashes` that no share links
 * any more, so a removed share's images leave the serving path while a
 * byte-identical image in another share stays. Blocked hashes keep their
 * `assets` row (their readers' GET answers 410 from it). Returns how many
 * files were deleted.
 */
export function deleteUnlinkedAssets(
  db: Database,
  hashes: readonly string[],
  assetsDir: string,
): number {
  let deleted = 0;
  for (const hash of hashes) {
    const linked = db
      .prepare("SELECT 1 FROM share_assets WHERE hash = ? LIMIT 1")
      .get(hash);
    if (linked) continue;
    const blocked = db
      .prepare("SELECT 1 FROM blocked_assets WHERE hash = ?")
      .get(hash);
    if (!blocked) db.prepare("DELETE FROM assets WHERE hash = ?").run(hash);
    const file = assetFilePath(assetsDir, hash);
    if (existsSync(file)) {
      rmSync(file, { force: true });
      deleted += 1;
    }
  }
  return deleted;
}

export type RestoredAssets = { linked: number; skippedBlocked: number };

/**
 * Brings back a preserved share's images (`restore`): each manifest entry
 * whose copy hashes to its name and isn't blocked is put back on the
 * serving path if missing and linked to the share again. The quotas are
 * not checked: the operator restores what the share had.
 */
export function restoreShareAssets(
  db: Database,
  shareId: string,
  preserveDir: string,
  assetsDir: string,
  nowMs: number,
): RestoredAssets {
  const manifestPath = path.join(preserveDir, ASSET_MANIFEST);
  if (!existsSync(manifestPath) || !hasAssetTables(db)) {
    return { linked: 0, skippedBlocked: 0 };
  }
  const listing = JSON.parse(
    readFileSync(manifestPath, "utf8"),
  ) as ShareAssetListing[];
  let linked = 0;
  let skippedBlocked = 0;
  for (const asset of listing) {
    if (!isAssetHex(asset.hash) || !asset.mime || !EXTENSIONS[asset.mime]) {
      continue;
    }
    if (
      db.prepare("SELECT 1 FROM blocked_assets WHERE hash = ?").get(asset.hash)
    ) {
      skippedBlocked += 1;
      continue;
    }
    const copy = path.join(
      preserveDir,
      ASSET_FOLDER,
      `${asset.hash}.${EXTENSIONS[asset.mime]}`,
    );
    const target = assetFilePath(assetsDir, asset.hash);
    if (!existsSync(target)) {
      if (!existsSync(copy)) continue;
      const bytes = readFileSync(copy);
      // The name is the hash: a copy that doesn't match never goes back.
      if (createHash("sha256").update(bytes).digest("hex") !== asset.hash) {
        continue;
      }
      makePrivateDir(path.dirname(target));
      writeFileSync(target, bytes, { mode: 0o600 });
    }
    db.prepare(
      `INSERT OR IGNORE INTO assets (hash, mime, size, width, height, first_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(asset.hash, asset.mime, asset.size, asset.width, asset.height, nowMs);
    db.prepare(
      `INSERT OR IGNORE INTO share_assets (share_id, hash, size, uploaded_at)
       VALUES (?, ?, ?, ?)`,
    ).run(shareId, asset.hash, asset.size, asset.uploaded_at);
    linked += 1;
  }
  return { linked, skippedBlocked };
}

export type BlockResult =
  | { kind: "blocked"; shares: number; fileDeleted: boolean }
  | { kind: "invalid" }
  | { kind: "no-asset-tables" };

/**
 * `block-asset`: adds the hash to `blocked_assets` (new uploads get 451),
 * deletes its file from the serving path, and keeps every share's link and
 * its `assets` row, so each share that had it answers 410 `removed` to its
 * readers ("This image was removed by the server operator"). Quarantine
 * and export copies are left alone: they are evidence.
 */
export function blockAssetEverywhere(
  db: Database,
  hex: string,
  reason: string,
  assetsDir: string,
  nowMs: number,
): BlockResult {
  if (!isAssetHex(hex)) return { kind: "invalid" };
  if (!hasAssetTables(db)) return { kind: "no-asset-tables" };
  blockAsset(db, hex, reason, nowMs);
  const { count } = db
    .prepare("SELECT COUNT(*) AS count FROM share_assets WHERE hash = ?")
    .get(hex) as { count: number };
  const file = assetFilePath(assetsDir, hex);
  const fileDeleted = existsSync(file);
  rmSync(file, { force: true });
  return { kind: "blocked", shares: count, fileDeleted };
}
