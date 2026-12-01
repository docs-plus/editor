import type { Database } from "bun:sqlite";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import * as Y from "yjs";

import { collectAssetRefs } from "@/lib/assets/doc-asset-refs";
import { deleteUnlinkedAsset } from "@/lib/sharing/share-asset-store";
import { shareDocumentName } from "@/lib/sharing/share-name";

/**
 * The daily asset sweep (P4.4d-1b; image store design §4.6), run by the
 * `editor-purge` job. Reads the stored share documents, never the save
 * path, so it costs nothing while people type:
 *
 * 1. Each share's stored state is walked for image refs; a link it still
 *    references gets `referenced_at = now`.
 * 2. A link not referenced for longer than the grace (by `referenced_at`,
 *    or `uploaded_at` if never) is dropped. The uploader still has the
 *    bytes: reconciliation uploads them again if undo brings the image
 *    back.
 * 3. An asset no share links, older than the grace on disk, is deleted:
 *    the row and the file, inside one immediate transaction that
 *    re-checks for a link (`deleteUnlinkedAsset`), so an upload of the
 *    same bytes racing the sweep is never left without its file.
 * 4. Files with no row at all (a crash between placing and linking) and
 *    `tmp/` leftovers, older than the grace, are deleted the same way.
 *
 * With `apply: false` (`PURGE_MODE=dry-run`) it only counts: no row, file
 * or timestamp changes.
 */

export type AssetSweepOptions = {
  /** `dirname(DB_PATH)/assets`. */
  dir: string;
  nowMs: number;
  graceMs: number;
  apply: boolean;
};

export type AssetSweepReport = {
  sharesScanned: number;
  /** Shares whose stored state could not be read: their links are kept. */
  sharesUnreadable: number;
  linksReferenced: number;
  staleLinks: number;
  unlinkedAssets: number;
  unlinkedBytes: number;
  strayFiles: number;
  tmpFiles: number;
};

const HEX_FILE = /^[0-9a-f]{64}$/;
const PREFIX_DIR = /^[0-9a-f]{2}$/;

const hasTable = (db: Database, name: string) =>
  db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) !== null;

/** The file's last modification, or null if it is gone. */
function mtimeOf(path: string): number | null {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return null;
  }
}

/** Removes a file; a file already gone is fine, anything else throws. */
function removeFile(path: string): void {
  rmSync(path, { force: true });
}

/** The sha256 refs a stored share state holds, or null if unreadable. */
function storedRefs(db: Database, shareId: string): Set<string> | null {
  const row = db
    .query("SELECT data FROM documents WHERE name = ?")
    .get(shareDocumentName(shareId)) as { data: Uint8Array } | null;
  // Not stored yet (a pending share): nothing references its links.
  if (!row) return new Set();
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, row.data);
    return new Set(collectAssetRefs(doc));
  } catch {
    return null;
  } finally {
    doc.destroy();
  }
}

export function sweepShareAssets(
  db: Database,
  options: AssetSweepOptions,
): AssetSweepReport {
  const report: AssetSweepReport = {
    sharesScanned: 0,
    sharesUnreadable: 0,
    linksReferenced: 0,
    staleLinks: 0,
    unlinkedAssets: 0,
    unlinkedBytes: 0,
    strayFiles: 0,
    tmpFiles: 0,
  };
  if (!hasTable(db, "share_assets") || !hasTable(db, "assets")) return report;
  const { apply, nowMs } = options;
  const cutoff = nowMs - options.graceMs;
  const filePath = (hex: string) => join(options.dir, hex.slice(0, 2), hex);

  // 1–2: links against their share's stored state.
  const shareIds = (
    db.query("SELECT DISTINCT share_id FROM share_assets").all() as {
      share_id: string;
    }[]
  ).map((row) => row.share_id);
  const touch = db.prepare(
    "UPDATE share_assets SET referenced_at = ? WHERE share_id = ? AND hash = ?",
  );
  const dropStale = db.prepare(
    `DELETE FROM share_assets WHERE share_id = ? AND hash = ?
       AND COALESCE(referenced_at, uploaded_at) < ?`,
  );
  for (const shareId of shareIds) {
    report.sharesScanned += 1;
    const refs = storedRefs(db, shareId);
    if (!refs) {
      report.sharesUnreadable += 1;
      continue;
    }
    const links = db
      .query(
        "SELECT hash, uploaded_at, referenced_at FROM share_assets WHERE share_id = ?",
      )
      .all(shareId) as {
      hash: string;
      uploaded_at: number;
      referenced_at: number | null;
    }[];
    for (const link of links) {
      if (refs.has(link.hash)) {
        report.linksReferenced += 1;
        if (apply) touch.run(nowMs, shareId, link.hash);
      } else if ((link.referenced_at ?? link.uploaded_at) < cutoff) {
        // Re-checked in the statement itself.
        if (!apply) report.staleLinks += 1;
        else if (dropStale.run(shareId, link.hash, cutoff).changes > 0)
          report.staleLinks += 1;
      }
    }
  }

  // 3: assets no share links any more.
  const unlinked = db
    .query(
      `SELECT hash, size, first_seen_at FROM assets a
        WHERE NOT EXISTS (SELECT 1 FROM share_assets s WHERE s.hash = a.hash)`,
    )
    .all() as { hash: string; size: number; first_seen_at: number }[];
  for (const asset of unlinked) {
    const path = filePath(asset.hash);
    const stale = () => {
      const mtime = mtimeOf(path);
      return asset.first_seen_at < cutoff && (mtime === null || mtime < cutoff);
    };
    if (!stale()) continue;
    if (!apply) {
      report.unlinkedAssets += 1;
      report.unlinkedBytes += asset.size;
      continue;
    }
    if (deleteUnlinkedAsset(db, asset.hash, stale, () => removeFile(path))) {
      report.unlinkedAssets += 1;
      report.unlinkedBytes += asset.size;
    }
  }

  // 4: files with no row, and abandoned uploads.
  if (existsSync(options.dir)) {
    const known = db.prepare("SELECT 1 FROM assets WHERE hash = ?");
    for (const prefix of readdirSync(options.dir)) {
      if (!PREFIX_DIR.test(prefix)) continue;
      for (const name of readdirSync(join(options.dir, prefix))) {
        if (!HEX_FILE.test(name) || name.slice(0, 2) !== prefix) continue;
        const path = join(options.dir, prefix, name);
        const stale = () => {
          const mtime = mtimeOf(path);
          return mtime !== null && mtime < cutoff && !known.get(name);
        };
        if (!stale()) continue;
        if (!apply) report.strayFiles += 1;
        else if (deleteUnlinkedAsset(db, name, stale, () => removeFile(path)))
          report.strayFiles += 1;
      }
    }
    const tmpDir = join(options.dir, "tmp");
    if (existsSync(tmpDir)) {
      for (const name of readdirSync(tmpDir)) {
        const path = join(tmpDir, name);
        const mtime = mtimeOf(path);
        if (mtime === null || mtime >= cutoff) continue;
        report.tmpFiles += 1;
        if (apply) removeFile(path);
      }
    }
  }
  return report;
}
