import type { Database } from "bun:sqlite";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
} from "node:fs";
import path from "node:path";

import { logAbuseEvent } from "../lib/security/abuse-log";
import {
  bootstrapDocumentActivityTable,
  countExpiredTombstones,
  countStaleDocuments,
  findKeptStaleDocuments,
  findStaleDocuments,
  purgeStaleDocuments,
  purgeTombstones,
} from "../lib/security/activity-store";
import {
  findClosedDocumentsToPurge,
  purgeClosedDocuments,
} from "../lib/security/closed-documents";
import {
  CLOSED_RETENTION_DAYS,
  RETENTION_DAYS,
  TOMBSTONE_RETENTION_DAYS,
} from "../lib/security/guardrail-config";
import {
  EMPTY_KEEP,
  type PurgeKeepList,
  parsePurgeKeepDocuments,
} from "../lib/security/purge-keep";
import {
  type AssetSweepReport,
  sweepShareAssets,
} from "../lib/sharing/share-asset-sweep";
import {
  ASSET_UNREFERENCED_GRACE_HOURS,
  SHARE_EXPIRY_DAYS,
} from "../lib/sharing/share-config";
import {
  endExpiredShares,
  findExpiredShareIds,
} from "../lib/sharing/share-store";
import { getSqliteDbPath } from "../lib/sqlite-db-path";
import { isSqliteBusyError, openSqlite } from "../lib/sqlite-open";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * `PURGE_MODE`: `off` does nothing; `dry-run` (the default) logs what a
 * purge would delete and changes nothing; `on` backs the database up, then
 * purges, then ends expired shares, then sweeps share assets no share
 * references any more. PM2 runs this daily (editor-purge in
 * ecosystem.config.cjs); a run started by a deploy exits at once (see
 * DEPLOY_MARKER_NAME).
 */
export type PurgeMode = "off" | "dry-run" | "on";

const PURGE_MODES: readonly PurgeMode[] = ["off", "dry-run", "on"];

/** Days a dated backup is kept. */
export const PURGE_BACKUP_RETENTION_DAYS = 14;

/**
 * The backup taken before the first real purge (production's is from
 * 2026-11-22, before shared documents existed). Never deleted, and never
 * written again: a run that finds it missing writes a dated copy, so a
 * deleted one can't come back as a permanent copy holding shares.
 */
export const FIRST_BACKUP_NAME = "db-first.sqlite";

/**
 * `scripts/deploy.sh` writes this file (Unix seconds) next to the database
 * just before it registers editor-purge with PM2. PM2 cannot register an app
 * without running it, so the run that follows finds the marker, deletes it
 * and exits: deploys never purge, only the cron does.
 */
export const DEPLOY_MARKER_NAME = ".purge-skip-next";

/** A marker older than this is ignored (the run it was for never came). */
const DEPLOY_MARKER_MAX_AGE_MS = 10 * 60 * 1000;

export function parsePurgeMode(value: string | undefined): PurgeMode {
  const mode = value?.trim() || "dry-run";
  if (!PURGE_MODES.includes(mode as PurgeMode)) {
    throw new Error(
      `PURGE_MODE must be one of ${PURGE_MODES.join(", ")}; got "${value}"`,
    );
  }
  return mode as PurgeMode;
}

interface PurgeOptions {
  retentionDays?: number;
  closedRetentionDays?: number;
  batchSize?: number;
  nowMs?: number;
  /** Names never deleted or tombstoned (`PURGE_KEEP_DOCUMENTS`). */
  keep?: ReadonlySet<string>;
}

function cutoffs(options: PurgeOptions) {
  const nowMs = options.nowMs ?? Date.now();
  return {
    nowMs,
    documentCutoffMs:
      nowMs - (options.retentionDays ?? RETENTION_DAYS) * DAY_MS,
    // Closed tabs are past their restore window.
    closedCutoffMs:
      nowMs - (options.closedRetentionDays ?? CLOSED_RETENTION_DAYS) * DAY_MS,
    // Tombstones must outlive every offline copy in a browser, which can
    // reconnect long after the document went idle on the server.
    tombstoneCutoffMs: nowMs - TOMBSTONE_RETENTION_DAYS * DAY_MS,
  };
}

export function runRetentionPurge(
  db: Database,
  options: PurgeOptions = {},
): {
  deletedCount: number;
  deletedNames: string[];
  closedNames: string[];
  /** Kept documents idle past the cutoff, which the purge left alone. */
  keptNames: string[];
} {
  bootstrapDocumentActivityTable(db);
  const { nowMs, documentCutoffMs, closedCutoffMs, tombstoneCutoffMs } =
    cutoffs(options);
  const keep = options.keep ?? EMPTY_KEEP;
  const keptNames = findKeptStaleDocuments(db, documentCutoffMs, keep);
  // Closed tabs first: they are past their restore window.
  const closed = purgeClosedDocuments(
    db,
    closedCutoffMs,
    options.batchSize,
    nowMs,
    keep,
  );
  const result = purgeStaleDocuments(
    db,
    documentCutoffMs,
    options.batchSize,
    nowMs,
    keep,
  );
  purgeTombstones(db, tombstoneCutoffMs);
  return { ...result, closedNames: closed.deletedNames, keptNames };
}

const hasTable = (db: Database, name: string) =>
  db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) !== null;

/**
 * What `runRetentionPurge` would delete with the same options. Reads only:
 * it creates no table and writes no row.
 */
export function previewRetentionPurge(
  db: Database,
  options: PurgeOptions = {},
): {
  wouldDeleteCount: number;
  wouldDeleteNames: string[];
  staleTotal: number;
  expiredTombstoneCount: number;
  wouldDeleteClosedNames: string[];
  keptCount: number;
  keptNames: string[];
} {
  const { documentCutoffMs, closedCutoffMs, tombstoneCutoffMs } =
    cutoffs(options);
  const keep = options.keep ?? EMPTY_KEEP;
  const hasActivity = hasTable(db, "document_activity");
  const wouldDeleteNames = hasActivity
    ? findStaleDocuments(db, documentCutoffMs, options.batchSize, keep)
    : [];
  // The whole backlog: a run deletes at most one batch of it.
  const staleTotal = hasActivity
    ? countStaleDocuments(db, documentCutoffMs, keep)
    : 0;
  const keptNames = hasActivity
    ? findKeptStaleDocuments(db, documentCutoffMs, keep)
    : [];
  const expiredTombstoneCount = hasTable(db, "document_tombstones")
    ? countExpiredTombstones(db, tombstoneCutoffMs)
    : 0;
  // The closed purge reads the stored tab lists from `documents`.
  const wouldDeleteClosedNames =
    hasTable(db, "document_closures") && hasTable(db, "documents")
      ? findClosedDocumentsToPurge(db, closedCutoffMs, keep)
      : [];
  return {
    wouldDeleteCount: wouldDeleteNames.length,
    wouldDeleteNames,
    staleTotal,
    expiredTombstoneCount,
    wouldDeleteClosedNames,
    keptCount: keptNames.length,
    keptNames,
  };
}

/**
 * Deletes the deploy marker next to `dbPath` and says whether it was fresh,
 * i.e. whether this run was started by a deploy registering the app.
 */
export function consumeDeployMarker(
  dbPath: string,
  nowMs: number = Date.now(),
): boolean {
  const marker = path.join(
    path.dirname(path.resolve(dbPath)),
    DEPLOY_MARKER_NAME,
  );
  if (!existsSync(marker)) return false;
  const writtenAtMs = Number(readFileSync(marker, "utf8").trim()) * 1000;
  rmSync(marker, { force: true });
  const ageMs = nowMs - writtenAtMs;
  return ageMs >= 0 && ageMs < DEPLOY_MARKER_MAX_AGE_MS;
}

const backupStamp = (ms: number) =>
  `db-${new Date(ms).toISOString().replace(/[:.]/g, "-")}.sqlite`;

/**
 * Copies the database with `VACUUM INTO` (a consistent snapshot, safe while
 * Hocus writes) into `backups/` next to `dbPath`, as
 * `db-<UTC time>.sqlite`, deleted after PURGE_BACKUP_RETENTION_DAYS; an
 * existing FIRST_BACKUP_NAME is left alone. The copy
 * is written under a temporary name and renamed, so a killed run never
 * leaves a half-written backup. Throws if the copy fails.
 */
export function backupDatabase(
  db: Database,
  dbPath: string,
  {
    nowMs = Date.now(),
    retentionDays = PURGE_BACKUP_RETENTION_DAYS,
  }: { nowMs?: number; retentionDays?: number } = {},
): string {
  const dir = path.join(path.dirname(path.resolve(dbPath)), "backups");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, backupStamp(nowMs));
  const partial = `${file}.partial`;
  // A run killed while copying leaves its .partial behind under a name no
  // later run would reuse. Only one purge runs at a time, so any left is junk.
  for (const name of readdirSync(dir)) {
    if (name.endsWith(".partial"))
      rmSync(path.join(dir, name), { force: true });
  }
  db.prepare("VACUUM INTO ?").run(partial);
  renameSync(partial, file);

  // Dated names sort by time, so everything before the cutoff's name is
  // older than the retention window. db-first.sqlite never matches.
  const cutoff = backupStamp(nowMs - retentionDays * DAY_MS);
  for (const name of readdirSync(dir)) {
    if (/^db-\d{4}-\d{2}-\d{2}T[\d-]+Z\.sqlite$/.test(name) && name < cutoff) {
      rmSync(path.join(dir, name), { force: true });
    }
  }
  return file;
}

const shareExpiryMs = () => SHARE_EXPIRY_DAYS * DAY_MS;

/**
 * Ends the shares past their expiry (`endExpiredShares`), as their next
 * connection would; Hocus closes any still open within
 * `SHARE_ENDED_POLL_SECONDS`. `expiredShareIds` are the ones ended, and
 * `busyShareIds` the ones skipped because the write lock stayed taken (the
 * next run ends them). `apply: false` (dry-run) only lists them. Does
 * nothing where shares never ran (no `shares` table).
 */
export function runShareExpiry(
  db: Database,
  { apply, nowMs = Date.now() }: { apply: boolean; nowMs?: number },
): { expiredShareIds: string[]; busyShareIds: string[] } {
  if (!hasTable(db, "shares")) return { expiredShareIds: [], busyShareIds: [] };
  if (!apply)
    return {
      expiredShareIds: findExpiredShareIds(db, nowMs, shareExpiryMs()),
      busyShareIds: [],
    };
  const { endedIds, busyIds } = endExpiredShares(db, nowMs, shareExpiryMs());
  return { expiredShareIds: endedIds, busyShareIds: busyIds };
}

/**
 * The share asset sweep (P4.4d-1b) over `dirname(dbPath)/assets`:
 * `apply: false` (dry-run) only counts. Does nothing where shares never
 * ran (no asset tables).
 */
export function runAssetSweep(
  db: Database,
  dbPath: string,
  { apply, nowMs = Date.now() }: { apply: boolean; nowMs?: number },
): AssetSweepReport {
  return sweepShareAssets(db, {
    dir: path.join(path.dirname(path.resolve(dbPath)), "assets"),
    nowMs,
    graceMs: ASSET_UNREFERENCED_GRACE_HOURS * 60 * 60 * 1000,
    shareExpiryMs: shareExpiryMs(),
    apply,
  });
}

function endShares(db: Database): void {
  try {
    const { expiredShareIds, busyShareIds } = runShareExpiry(db, {
      apply: true,
    });
    logAbuseEvent("share_expiry_completed", {
      endedCount: expiredShareIds.length,
      endedIds: expiredShareIds,
      busyCount: busyShareIds.length,
      busyIds: busyShareIds,
    });
  } catch (error) {
    // Each share ends in its own transaction; the next day's run ends the
    // rest, and a connection ends an expired share on its own meanwhile.
    logAbuseEvent("share_expiry_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    process.exitCode = 1;
  }
}

function sweepAssets(db: Database): void {
  try {
    logAbuseEvent("share_asset_sweep_completed", {
      ...runAssetSweep(db, getSqliteDbPath(), { apply: true }),
    });
  } catch (error) {
    // Documents are purged already; the next day's run sweeps again.
    logAbuseEvent("share_asset_sweep_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    process.exitCode = 1;
  }
}

/**
 * The document purge. A failure is logged and fails the run, but share
 * expiry and the asset sweep still run after it: they don't depend on it.
 */
function purgeDocuments(db: Database, keep: ReadonlySet<string>): void {
  try {
    purgeWithBusyRetry(db, keep);
  } catch (error) {
    logAbuseEvent("retention_purge_failed", {
      error: error instanceof Error ? error.message : String(error),
    });
    process.exitCode = 1;
  }
}

function purgeWithBusyRetry(db: Database, keep: ReadonlySet<string>): void {
  const fields = (result: ReturnType<typeof runRetentionPurge>) => ({
    deletedCount: result.deletedCount,
    deletedNames: result.deletedNames,
    closedNames: result.closedNames,
    keptCount: result.keptNames.length,
    keptNames: result.keptNames,
  });
  try {
    logAbuseEvent(
      "retention_purge_completed",
      fields(runRetentionPurge(db, { keep })),
    );
  } catch (error) {
    if (!isSqliteBusyError(error)) throw error;
    logAbuseEvent(
      "retention_purge_completed_retry",
      fields(runRetentionPurge(db, { keep })),
    );
  }
}

/**
 * `PURGE_KEEP_DOCUMENTS`, with invalid or surplus entries logged
 * (`retention_purge_keep_ignored`) and left out.
 */
export function readPurgeKeepList(
  raw: string | undefined = process.env.PURGE_KEEP_DOCUMENTS,
): PurgeKeepList {
  const list = parsePurgeKeepDocuments(raw);
  if (list.invalid.length || list.overLimit.length)
    logAbuseEvent("retention_purge_keep_ignored", {
      invalid: list.invalid,
      overLimit: list.overLimit,
    });
  return list;
}

function runCli(): void {
  const mode = parsePurgeMode(process.env.PURGE_MODE);
  if (consumeDeployMarker(getSqliteDbPath())) {
    logAbuseEvent("retention_purge_registered", { mode });
    return;
  }
  if (mode === "off") {
    logAbuseEvent("retention_purge_skipped", { mode });
    return;
  }

  const keep = readPurgeKeepList().names;
  const db = openSqlite({ busyTimeoutMs: 10_000 });
  try {
    if (mode === "dry-run") {
      logAbuseEvent("retention_purge_dry_run", {
        retentionDays: RETENTION_DAYS,
        closedRetentionDays: CLOSED_RETENTION_DAYS,
        tombstoneRetentionDays: TOMBSTONE_RETENTION_DAYS,
        keepListSize: keep.size,
        ...previewRetentionPurge(db, { keep }),
        // The shares a run would end; it ends none.
        shareExpiry: runShareExpiry(db, { apply: false }),
        // What the share asset sweep would remove; it changes nothing.
        assetSweep: runAssetSweep(db, getSqliteDbPath(), { apply: false }),
      });
      return;
    }

    let backup: string;
    try {
      backup = backupDatabase(db, getSqliteDbPath());
    } catch (error) {
      logAbuseEvent("retention_purge_backup_failed", {
        error: error instanceof Error ? error.message : String(error),
      });
      process.exitCode = 1;
      return;
    }
    logAbuseEvent("retention_purge_backup_written", { backup });
    purgeDocuments(db, keep);
    // Before the sweep, so the images only expired shares held are swept
    // the same way as every other unlinked image.
    endShares(db);
    sweepAssets(db);
  } finally {
    db.close();
  }
}

if (import.meta.main) {
  runCli();
}
