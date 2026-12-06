import type { Database } from "bun:sqlite";
import { type Dirent, lstatSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";

import * as Y from "yjs";

import { collectAssetRefs } from "@/lib/assets/doc-asset-refs";
import { logAbuseEvent } from "@/lib/security/abuse-log";
import { withBusyRetry } from "@/lib/security/json-body";
import {
  deleteUnlinkedAsset,
  isBlockedIfTracked,
} from "@/lib/sharing/share-asset-store";
import { shareDocumentName } from "@/lib/sharing/share-name";
import { getShare, isShareExpired } from "@/lib/sharing/share-store";

/**
 * The daily asset sweep (P4.4d-1b; image store design §4.6), run by the
 * `editor-purge` job. Reads the stored share documents, never the save
 * path, so it costs nothing while people type:
 *
 * 1. Each share's stored state is walked for image refs; the links it
 *    references get `referenced_at = now` (one transaction per share).
 * 2. A link not referenced for longer than the grace (by `referenced_at`,
 *    or `uploaded_at` if never) is dropped. The uploader still has the
 *    bytes: reconciliation uploads them again if undo brings the image
 *    back. A share whose document can't be read, or a live share whose
 *    document isn't stored yet (a pending share, or a reset whose new
 *    document isn't saved), keeps all its links. An unstored share past
 *    its expiry (a pending one after an hour) doesn't: an abandoned
 *    create can't hold images forever. Ending a share drops its links.
 * 3. An asset with no link gets `unlinked_at = now` the first time the
 *    sweep sees it so (a link made later clears it), and is deleted, row
 *    and file, only once that is older than the grace. So an image whose
 *    link went this run (a share stopped at 03:16, a save still in its
 *    debounce) keeps its file for at least the grace. Each delete
 *    re-checks inside one immediate transaction (`deleteUnlinkedAsset`),
 *    so an upload of the same bytes racing the sweep never loses its file.
 * 4. The disk is walked too: files in `ab/` with no row at all (a crash
 *    after placing a file) and `tmp/` leftovers older than the grace go.
 *    Only real folders and regular files: a symlink, a prefix that is a
 *    file or a 64-hex folder is skipped and counted, never followed, so
 *    nothing outside the store is ever deleted. `quarantine/` (removed
 *    images kept as evidence) is never entered.
 *
 * A write (a delete, drop or mark) that stays busy or fails is skipped and
 * counted; the next run tries again. With `apply: false` (`PURGE_MODE=dry-run`) it counts the
 * same set and changes nothing.
 */

export type AssetSweepOptions = {
  /** `dirname(DB_PATH)/assets`. */
  dir: string;
  nowMs: number;
  graceMs: number;
  /** `SHARE_EXPIRY_DAYS` in ms: when an unedited share stops being live. */
  shareExpiryMs: number;
  apply: boolean;
};

export type AssetSweepReport = {
  sharesScanned: number;
  /** Shares whose stored state could not be read: their links are kept. */
  sharesUnreadable: number;
  /**
   * Live shares with no stored document yet (pending, or a reset whose new
   * document isn't saved yet): their links are kept too. Once such a share
   * is past its expiry (a pending one after `PENDING_SHARE_TTL_MS`), its
   * links age out as usual; ending a share drops them.
   */
  sharesNotStored: number;
  linksReferenced: number;
  staleLinks: number;
  /** Assets seen without a link for the first time (their grace starts). */
  newlyUnlinked: number;
  unlinkedAssets: number;
  unlinkedBytes: number;
  strayFiles: number;
  tmpFiles: number;
  /**
   * Symlinks and entries of the wrong kind on disk, left alone, counting
   * an `assets/` folder that is itself a symlink (its disk walk is skipped).
   */
  skippedEntries: number;
  /** Writes (deletes, drops, marks) that stayed busy or failed; tried again tomorrow. */
  skippedDeletes: number;
};

/** `share-admin block-asset`'s evidence folder (T27, S-A2): never swept. */
export const QUARANTINE_DIR = "quarantine";

const HEX_FILE = /^[0-9a-f]{64}$/;
const PREFIX_DIR = /^[0-9a-f]{2}$/;

const hasTable = (db: Database, name: string) =>
  db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name) !== null;

/** What sits at `path`, never following a symlink. */
function kindOf(path: string): "dir" | "file" | "missing" | "other" {
  try {
    const stat = lstatSync(path);
    if (stat.isDirectory()) return "dir";
    if (stat.isFile()) return "file";
    return "other";
  } catch {
    return "missing";
  }
}

/** A regular file's modification time, or null. Never follows a symlink. */
function fileMtime(path: string): number | null {
  try {
    const stat = lstatSync(path);
    return stat.isFile() ? stat.mtimeMs : null;
  } catch {
    return null;
  }
}

/** The entries of a real folder (not a symlink), or [] for anything else. */
function entriesOf(path: string): Dirent[] {
  if (kindOf(path) !== "dir") return [];
  try {
    return readdirSync(path, { withFileTypes: true });
  } catch {
    return [];
  }
}

/**
 * The sha256 refs a stored share state holds; "unreadable" if it can't be
 * decoded, "not stored" if there is no document row yet.
 */
function storedRefs(
  db: Database,
  shareId: string,
): Set<string> | "unreadable" | "not stored" {
  const row = db
    .query("SELECT data FROM documents WHERE name = ?")
    .get(shareDocumentName(shareId)) as { data: Uint8Array } | null;
  // A pending share, or a reset whose new document isn't saved yet: its
  // links are kept, so nothing has to be uploaded again (§4.6).
  if (!row) return "not stored";
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, row.data);
    return new Set(collectAssetRefs(doc));
  } catch {
    return "unreadable";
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
    sharesNotStored: 0,
    linksReferenced: 0,
    staleLinks: 0,
    newlyUnlinked: 0,
    unlinkedAssets: 0,
    unlinkedBytes: 0,
    strayFiles: 0,
    tmpFiles: 0,
    skippedEntries: 0,
    skippedDeletes: 0,
  };
  if (!hasTable(db, "share_assets") || !hasTable(db, "assets")) return report;
  const { apply, nowMs } = options;
  const cutoff = nowMs - options.graceMs;

  /**
   * The file for `hex` if it is a regular file in a real prefix folder;
   * "missing" if nothing is there; null for anything else (left alone).
   */
  const storeFile = (hex: string): string | "missing" | null => {
    const prefixDir = join(options.dir, hex.slice(0, 2));
    const prefix = kindOf(prefixDir);
    if (prefix === "missing") return "missing";
    if (prefix !== "dir") return null;
    const path = join(prefixDir, hex);
    const kind = kindOf(path);
    if (kind === "missing") return "missing";
    return kind === "file" ? path : null;
  };

  /** One delete, retried while busy; skipped (and counted) if it fails. */
  const tryDelete = (run: () => boolean): boolean => {
    try {
      return withBusyRetry(run);
    } catch {
      report.skippedDeletes += 1;
      return false;
    }
  };

  // 1–2: links against their share's stored state. `dropped` remembers the
  // links this run drops (or would drop, in a dry run) for step 3.
  const dropped = new Set<string>();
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
    if (refs === "unreadable") {
      report.sharesUnreadable += 1;
      continue;
    }
    // A live share not stored yet keeps its links. Expiry ends a share
    // when someone next connects or in the purge's `runShareExpiry`, just
    // before this sweep; one that expires in between is judged here: past
    // its expiry, nothing references its links.
    const share = refs === "not stored" ? getShare(db, shareId) : null;
    if (
      share &&
      share.status !== "ended" &&
      !isShareExpired(share, nowMs, options.shareExpiryMs)
    ) {
      report.sharesNotStored += 1;
      continue;
    }
    const stored = refs === "not stored" ? new Set<string>() : refs;
    const links = db
      .query(
        "SELECT hash, uploaded_at, referenced_at FROM share_assets WHERE share_id = ?",
      )
      .all(shareId) as {
      hash: string;
      uploaded_at: number;
      referenced_at: number | null;
    }[];
    const referenced = links.filter((link) => stored.has(link.hash));
    const stale = links.filter(
      (link) =>
        !stored.has(link.hash) &&
        (link.referenced_at ?? link.uploaded_at) < cutoff,
    );
    report.linksReferenced += referenced.length;
    if (!apply) {
      report.staleLinks += stale.length;
      for (const link of stale) dropped.add(`${shareId}\u0000${link.hash}`);
      continue;
    }
    // One transaction per share (#338 review); the drop re-checks itself.
    try {
      withBusyRetry(() =>
        db.transaction(() => {
          for (const link of referenced) touch.run(nowMs, shareId, link.hash);
          for (const link of stale)
            if (dropStale.run(shareId, link.hash, cutoff).changes > 0)
              report.staleLinks += 1;
        })(),
      );
    } catch {
      report.skippedDeletes += 1;
    }
  }

  // 3: assets with no link. Their grace starts when the sweep first sees
  // them unlinked; a dry run counts as if this run's drops had happened.
  // Blocked hashes are never swept: their rows let a restore answer 410
  // "removed", and block-asset removes their files itself (S-A2).
  const blockedFilter = hasTable(db, "blocked_assets")
    ? " WHERE hash NOT IN (SELECT hash FROM blocked_assets)"
    : "";
  const assets = db
    .query(`SELECT hash, size, unlinked_at FROM assets${blockedFilter}`)
    .all() as { hash: string; size: number; unlinked_at: number | null }[];
  const linksOf = db.prepare(
    "SELECT share_id FROM share_assets WHERE hash = ?",
  );
  // Conditional on no link: one committed (by an upload in Hocus) after
  // the check below must never leave a linked asset with `unlinked_at` set.
  const markUnlinked = db.prepare(
    `UPDATE assets SET unlinked_at = ? WHERE hash = ? AND unlinked_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM share_assets s WHERE s.hash = assets.hash)`,
  );
  const unlinkedSince = db.prepare(
    "SELECT unlinked_at FROM assets WHERE hash = ?",
  );
  for (const asset of assets) {
    const remaining = (
      linksOf.all(asset.hash) as { share_id: string }[]
    ).filter((link) => !dropped.has(`${link.share_id}\u0000${asset.hash}`));
    if (remaining.length > 0) continue;
    if (asset.unlinked_at === null) {
      if (!apply) report.newlyUnlinked += 1;
      else
        try {
          const marked = withBusyRetry(() =>
            markUnlinked.run(nowMs, asset.hash),
          );
          if (marked.changes > 0) report.newlyUnlinked += 1;
        } catch {
          report.skippedDeletes += 1;
        }
      continue;
    }
    if (asset.unlinked_at >= cutoff) continue;
    const file = storeFile(asset.hash);
    if (file === null) {
      report.skippedEntries += 1;
      continue;
    }
    if (!apply) {
      report.unlinkedAssets += 1;
      report.unlinkedBytes += asset.size;
      continue;
    }
    const stillUnlinked = () => {
      const row = unlinkedSince.get(asset.hash) as {
        unlinked_at: number | null;
      } | null;
      return (
        row !== null && row.unlinked_at !== null && row.unlinked_at < cutoff
      );
    };
    const deleted = tryDelete(() =>
      deleteUnlinkedAsset(db, asset.hash, stillUnlinked, () => {
        if (file !== "missing") rmSync(file, { force: true });
      }),
    );
    if (deleted) {
      report.unlinkedAssets += 1;
      report.unlinkedBytes += asset.size;
    }
  }

  // 4: the disk: files in ab/ with no row, and abandoned uploads. An
  // `assets/` that is itself a symlink is never walked; say so.
  if (kindOf(options.dir) === "other") {
    report.skippedEntries += 1;
    logAbuseEvent("share_asset_sweep_assets_symlink", {});
  }
  const known = db.prepare("SELECT 1 FROM assets WHERE hash = ?");
  const blocked = (hash: string) => isBlockedIfTracked(db, hash);
  for (const prefix of entriesOf(options.dir)) {
    // `tmp/` is swept below; `quarantine/` holds `share-admin`'s evidence
    // (S-A2) and is never read, counted or touched.
    if (prefix.name === "tmp" || prefix.name === QUARANTINE_DIR) continue;
    if (!prefix.isDirectory() || !PREFIX_DIR.test(prefix.name)) {
      report.skippedEntries += 1;
      continue;
    }
    for (const entry of entriesOf(join(options.dir, prefix.name))) {
      if (
        !entry.isFile() ||
        !HEX_FILE.test(entry.name) ||
        entry.name.slice(0, 2) !== prefix.name
      ) {
        report.skippedEntries += 1;
        continue;
      }
      const path = join(options.dir, prefix.name, entry.name);
      const stray = () => {
        const mtime = fileMtime(path);
        return (
          mtime !== null &&
          mtime < cutoff &&
          !known.get(entry.name) &&
          !blocked(entry.name)
        );
      };
      if (!stray()) continue;
      if (!apply) {
        report.strayFiles += 1;
        continue;
      }
      const deleted = tryDelete(() =>
        deleteUnlinkedAsset(db, entry.name, stray, () =>
          rmSync(path, { force: true }),
        ),
      );
      if (deleted) report.strayFiles += 1;
    }
  }
  const tmpDir = join(options.dir, "tmp");
  for (const entry of entriesOf(tmpDir)) {
    if (!entry.isFile()) {
      report.skippedEntries += 1;
      continue;
    }
    const path = join(tmpDir, entry.name);
    const mtime = fileMtime(path);
    if (mtime === null || mtime >= cutoff) continue;
    report.tmpFiles += 1;
    if (apply) {
      try {
        rmSync(path, { force: true });
      } catch {
        report.skippedDeletes += 1;
      }
    }
  }
  return report;
}
