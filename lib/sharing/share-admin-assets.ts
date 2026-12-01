import type { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { sniffImage } from "@/lib/sharing/image-sniff";
import { blockAsset } from "@/lib/sharing/share-asset-store";
import {
  assetFilePath,
  EXTENSIONS,
  isAssetHex,
} from "@/lib/sharing/share-assets";
import {
  SHARE_ASSET_TYPES,
  type ShareAssetType,
} from "@/lib/sharing/share-assets-contract";

/**
 * The asset half of `share-admin` (S-A2; image store design §4.7). Files
 * live content-addressed at `<assetsDir>/<ab>/<hex>` (P4.4d-1) and are
 * deduplicated across shares, so a share's bytes are deleted only when no
 * other share links the same hash. Every step that decides on the links
 * and then touches a file runs in one immediate transaction, the same lock
 * `linkAsset` takes, so an upload can never slip in between.
 *
 * Evidence copies go to private folders (0700, files 0600) under
 * `<dirname DB_PATH>/quarantine/`, outside `assets/`, which is all the
 * asset sweep (P4.4d-1b) walks. Log lines name an asset by its first
 * `HASH_PREFIX` hex characters; full hashes stay in this tool's output.
 */

export { assetFilePath };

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

/** The manifest an export or quarantine copy keeps next to the files. */
export const ASSET_MANIFEST = "assets.json";
export const ASSET_FOLDER = "assets";
/**
 * Every name an evidence copy can have: an allowed type's extension, or
 * `.bin` when `block-asset` didn't know the type (its row was gone).
 */
const EVIDENCE_EXTENSIONS: readonly string[] = [
  ...Object.values(EXTENSIONS),
  "bin",
];

/** Under the quarantine root: one evidence copy per blocked hash. */
export const BLOCKED_FOLDER = "blocked";

function isShareAssetType(value: unknown): value is ShareAssetType {
  return (
    typeof value === "string" &&
    (SHARE_ASSET_TYPES as readonly string[]).includes(value)
  );
}

/** A file name for a hash; an unknown type gets `.bin`. */
function evidenceName(hash: string, mime: unknown): string {
  return `${hash}.${isShareAssetType(mime) ? EXTENSIONS[mime] : "bin"}`;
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

const isBlocked = (db: Database, hash: string) =>
  db.prepare("SELECT 1 FROM blocked_assets WHERE hash = ?").get(hash) !== null;

function makePrivateDir(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
}

function copyPrivate(from: string, to: string): void {
  copyFileSync(from, to);
  chmodSync(to, 0o600);
}

const sha256Hex = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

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
    copyPrivate(
      assetFilePath(assetsDir, asset.hash),
      path.join(folder, evidenceName(asset.hash, asset.mime)),
    );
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

const removeFileDefault = (file: string) => rmSync(file, { force: true });

/**
 * Deletes the files (and `assets` rows) of `hashes` that no share links
 * any more, so a removed share's images leave the serving path while a
 * byte-identical image in another share stays. For each hash, the link
 * check, the row delete and the file delete run in one immediate
 * transaction (as the sweep's `deleteUnlinkedAsset`): a `linkAsset` for
 * another share either commits first (and the file stays) or waits and
 * puts the file back. Blocked hashes are left alone, row and file:
 * readers' GET answers 410 from the row, and only `block-asset` deletes
 * the file, after its evidence copy. Returns how many files were deleted.
 */
export function deleteUnlinkedAssets(
  db: Database,
  hashes: readonly string[],
  assetsDir: string,
  removeFile: (file: string) => void = removeFileDefault,
): number {
  let deleted = 0;
  for (const hash of hashes) {
    const removed = db
      .transaction((): boolean => {
        const linked = db
          .prepare("SELECT 1 FROM share_assets WHERE hash = ? LIMIT 1")
          .get(hash);
        if (linked) return false;
        // A blocked hash's file is `block-asset`'s alone: it is evidence
        // until that command has copied it to quarantine (its copy may
        // have failed), and it is never served meanwhile.
        if (isBlocked(db, hash)) return false;
        db.prepare("DELETE FROM assets WHERE hash = ?").run(hash);
        const file = assetFilePath(assetsDir, hash);
        if (!existsSync(file)) return false;
        removeFile(file);
        return true;
      })
      .immediate();
    if (removed) deleted += 1;
  }
  return deleted;
}

export type RestoredAssets = {
  /** Images linked again with their bytes. */
  linked: number;
  /** Blocked images linked again without bytes: their readers get 410. */
  blocked: number;
  /** Manifest entries refused: bad shape, missing or mismatched copy. */
  skipped: number;
};

function readManifest(file: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

type VerifiedCopy = {
  bytes: Uint8Array;
  image: NonNullable<ReturnType<typeof sniffImage>>;
};

/**
 * The first copy of `hash` in `dirs` (as `<hash>.<ext>` for any allowed
 * type: the manifest's type isn't trusted even for the file name) whose
 * bytes hash to it and sniff as an allowed image.
 */
function readVerifiedCopy(
  dirs: readonly string[],
  hash: string,
): VerifiedCopy | null {
  for (const dir of dirs) {
    for (const ext of EVIDENCE_EXTENSIONS) {
      const file = path.join(dir, `${hash}.${ext}`);
      if (!existsSync(file)) continue;
      const bytes = new Uint8Array(readFileSync(file));
      const image = sniffImage(bytes);
      if (image && sha256Hex(bytes) === hash) return { bytes, image };
    }
  }
  return null;
}

function insertAssetRow(
  db: Database,
  hash: string,
  { bytes, image }: VerifiedCopy,
  nowMs: number,
): void {
  db.prepare(
    `INSERT OR IGNORE INTO assets (hash, mime, size, width, height, first_seen_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(hash, image.type, bytes.byteLength, image.width, image.height, nowMs);
}

/**
 * A relinked row starts a fresh grace: the sweep (P4.4d-1b) counts from
 * `unlinked_at`, which only databases with the sweep have.
 */
function clearUnlinkedAt(db: Database, hash: string): void {
  const hasColumn = db
    .prepare(
      "SELECT 1 FROM pragma_table_info('assets') WHERE name = 'unlinked_at'",
    )
    .get();
  if (hasColumn) {
    db.prepare("UPDATE assets SET unlinked_at = NULL WHERE hash = ?").run(hash);
  }
}

function linkRestored(
  db: Database,
  shareId: string,
  hash: string,
  uploadedAt: number,
): void {
  const { size } = db
    .prepare("SELECT size FROM assets WHERE hash = ?")
    .get(hash) as { size: number };
  db.prepare(
    `INSERT OR IGNORE INTO share_assets (share_id, hash, size, uploaded_at)
     VALUES (?, ?, ?, ?)`,
  ).run(shareId, hash, size, uploadedAt);
  clearUnlinkedAt(db, hash);
}

/**
 * Brings back a preserved share's images (`restore`). The manifest is not
 * trusted: an entry needs a hex hash, and an image's bytes must hash to it
 * and sniff as an allowed type; type, size and dimensions come from the
 * bytes. A blocked hash is linked again without its file, so the share's
 * readers see it as removed (410), as before the takedown; if the sweep
 * dropped its `assets` row once it was unlinked, the row is rebuilt from a
 * verified copy (the share's quarantine copy, or `blockedDir`'s), still
 * without putting the file back. Quotas are not checked: the operator
 * restores what the share had.
 */
export function restoreShareAssets(
  db: Database,
  shareId: string,
  preserveDir: string,
  assetsDir: string,
  nowMs: number,
  { blockedDir }: { blockedDir?: string } = {},
): RestoredAssets {
  const result: RestoredAssets = { linked: 0, blocked: 0, skipped: 0 };
  const manifestPath = path.join(preserveDir, ASSET_MANIFEST);
  if (!existsSync(manifestPath) || !hasAssetTables(db)) return result;
  const preserved = path.join(preserveDir, ASSET_FOLDER);
  for (const entry of readManifest(manifestPath)) {
    const record =
      entry && typeof entry === "object"
        ? (entry as Record<string, unknown>)
        : {};
    const hash = record.hash;
    if (typeof hash !== "string" || !isAssetHex(hash)) {
      result.skipped += 1;
      continue;
    }
    // A time from the manifest, never later than now.
    const uploadedAt =
      typeof record.uploaded_at === "number" &&
      Number.isSafeInteger(record.uploaded_at) &&
      record.uploaded_at > 0
        ? Math.min(record.uploaded_at, nowMs)
        : nowMs;
    const hasRow = () =>
      db.prepare("SELECT 1 FROM assets WHERE hash = ?").get(hash) !== null;
    // Read before taking the lock. An image comes back only from the
    // share's own copy; a blocked one's row may also be rebuilt from the
    // block's evidence copy.
    const preservedCopy = readVerifiedCopy([preserved], hash);
    const rowCopy =
      preservedCopy ??
      (blockedDir ? readVerifiedCopy([blockedDir], hash) : null);
    const outcome = db
      .transaction((): keyof RestoredAssets => {
        if (isBlocked(db, hash)) {
          // Never the file: only the row, so readers get 410.
          if (!hasRow()) {
            if (!rowCopy) return "skipped";
            insertAssetRow(db, hash, rowCopy, nowMs);
          }
          linkRestored(db, shareId, hash, uploadedAt);
          return "blocked";
        }
        if (!preservedCopy) return "skipped";
        const target = assetFilePath(assetsDir, hash);
        if (!existsSync(target)) {
          makePrivateDir(path.dirname(target));
          const temp = `${target}.${randomUUID()}.tmp`;
          writeFileSync(temp, preservedCopy.bytes, { mode: 0o600 });
          renameSync(temp, target);
        }
        insertAssetRow(db, hash, preservedCopy, nowMs);
        linkRestored(db, shareId, hash, uploadedAt);
        return "linked";
      })
      .immediate();
    result[outcome] += 1;
  }
  return result;
}

export type BlockResult =
  | {
      kind: "blocked";
      shares: number;
      fileDeleted: boolean;
      /** The evidence copy, when the file was still on disk. */
      evidence: string | null;
      /**
       * The evidence copy failed: the file stays on disk (never served,
       * the hash is blocked); run the command again to finish.
       */
      copyError: string | null;
      /**
       * Neither the file nor an evidence copy exists: nothing of the image
       * is kept (it was never stored here, or its evidence was lost).
       */
      evidenceMissing: boolean;
    }
  | { kind: "invalid" }
  | { kind: "no-asset-tables" };

/**
 * `block-asset`, failing closed. First it commits the hash to
 * `blocked_assets` in an immediate transaction (the lock `linkAsset`
 * takes): from then on GET answers 410 and an upload, even one already
 * streaming, is refused 451 and never puts the file back. Only then,
 * outside the transaction, it copies the file to
 * `<quarantineRoot>/blocked/<hex>.<ext>` (0700 folder, 0600 file) as
 * evidence and deletes it from the serving path. If the copy fails, the
 * file is kept (it is never served) and the error is returned, so a re-run
 * finishes the job; a crash at any point after the commit leaves the hash
 * blocked. Every share's link and the `assets` row stay, so each share
 * that had it answers 410 `removed` to its readers.
 */
export function blockAssetEverywhere(
  db: Database,
  hex: string,
  reason: string,
  {
    assetsDir,
    quarantineRoot,
    copyEvidence = copyPrivate,
  }: {
    assetsDir: string;
    quarantineRoot: string;
    /** Tests replace the copy to fail it or crash in it. */
    copyEvidence?: (from: string, to: string) => void;
  },
  nowMs: number,
): BlockResult {
  if (!isAssetHex(hex)) return { kind: "invalid" };
  if (!hasAssetTables(db)) return { kind: "no-asset-tables" };
  const { shares, mime } = db
    .transaction(() => {
      blockAsset(db, hex, reason, nowMs);
      const { count } = db
        .prepare("SELECT COUNT(*) AS count FROM share_assets WHERE hash = ?")
        .get(hex) as { count: number };
      const row = db
        .prepare("SELECT mime FROM assets WHERE hash = ?")
        .get(hex) as { mime: string } | null;
      return { shares: count, mime: row?.mime };
    })
    .immediate();
  const blocked = {
    kind: "blocked" as const,
    shares,
    fileDeleted: false,
    evidence: null,
    copyError: null,
    evidenceMissing: false,
  };
  const folder = path.join(quarantineRoot, BLOCKED_FOLDER);
  const file = assetFilePath(assetsDir, hex);
  if (!existsSync(file)) {
    // A re-run after the copy and delete: point at the copy, or warn.
    const kept = EVIDENCE_EXTENSIONS.map((ext) =>
      path.join(folder, `${hex}.${ext}`),
    ).find((candidate) => existsSync(candidate));
    return { ...blocked, evidence: kept ?? null, evidenceMissing: !kept };
  }
  const evidence = path.join(folder, evidenceName(hex, mime));
  try {
    makePrivateDir(folder);
    copyEvidence(file, evidence);
  } catch (error) {
    return {
      ...blocked,
      copyError: error instanceof Error ? error.message : String(error),
    };
  }
  rmSync(file, { force: true });
  return { ...blocked, fileDeleted: true, evidence };
}
