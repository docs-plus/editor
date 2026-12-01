/**
 * Restore from backup… (P2.9b follow-up; UX §5.1, §5.5 "Two meanings of
 * restore", §7 Storage; image store §5.4). Brings documents back into the
 * library from readable backup files (`.tinydoc`) the person picks in
 * main's own dialog, which opens at the backup folder. It is never the
 * per-document Restore This Version, which replays a daily snapshot into
 * an open document.
 *
 * - **A document already here is left as it is.** A file whose lineage a
 *   live document has is counted, not imported, so restoring a whole
 *   folder only brings back what is missing.
 * - **Main never parses the file.** It reads the bytes (no symlink, a
 *   regular file, under the cap, the same file it checked), the backup
 *   thread decodes them, and the storage worker runs the import guard
 *   before anything is written.
 * - **Images come from the `assets/` folder beside the file**, by the hash
 *   the document references; the storage worker recomputes the SHA-256
 *   and sniffs the type, so a swapped file is refused.
 *
 * Electron-free: the file system, the thread and storage are injected.
 */
import { basename, dirname, join } from "node:path";

import type { InspectedBackup } from "../../backup-thread/protocol";
import type { RestoreFailure, RestoreReport } from "../../shared/ipc-contract";
import { MAX_ASSET_BYTES, MAX_IMPORT_STATE_BYTES } from "../../shared/limits";
import type { StorageCall } from "../doc-handlers";
import type { FileOpsFs, OpenedFile } from "../file-ops";
import { BackupWorkerError } from "./backup-worker-client";
import { BACKUP_ASSETS_DIR, DELETED_DIR } from "./names";

/** A `.tinydoc` is its state plus a small header. */
export const MAX_BACKUP_FILE_BYTES = MAX_IMPORT_STATE_BYTES + 1024 * 1024;
/** The storage owner a restore claims a new document under, for its images. */
export const RESTORE_OWNER = "main:restore";

const IMAGE_TYPES: ReadonlyArray<[string, string]> = [
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
];

export type { RestoreFailure, RestoreReport };

export type RestoreDeps = {
  fs: Pick<FileOpsFs, "open">;
  /** Converts a file as an import does, in the backup thread (bytes transferred). */
  inspect: (name: string, bytes: Uint8Array) => Promise<InspectedBackup>;
  call: StorageCall;
  now: () => number;
  log: (event: string, fields?: Record<string, string | number>) => void;
};

/** Reads a whole regular file, at most `max` bytes; null if it isn't one. */
async function readRegular(
  fs: RestoreDeps["fs"],
  path: string,
  max: number,
): Promise<Uint8Array | "too_large" | null> {
  let file: OpenedFile;
  try {
    file = await fs.open(path);
  } catch {
    return null;
  }
  try {
    if (file.stat.isSymbolicLink || !file.stat.isFile) return null;
    if (file.stat.size > max) return "too_large";
    const bytes = await file.read(max + 1);
    return bytes.byteLength > max ? "too_large" : bytes;
  } catch {
    return null;
  } finally {
    await file.close().catch(() => undefined);
  }
}

const failureOf = (error: unknown): RestoreFailure => {
  if (error instanceof BackupWorkerError)
    return error.code === "too_new"
      ? "too_new"
      : error.code === "too_large"
        ? "too_large"
        : "damaged";
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "import_too_large" || code === "document_too_large")
    return "too_large";
  if (code === "unknown_schema") return "too_new";
  return "damaged";
};

/** A title for a file whose document has none: its name, less the short id. */
export function titleFromName(name: string): string {
  return name
    .replace(/\.tinydoc$/i, "")
    .replace(/-[0-9a-f]{8}$|-[0-9a-f]{32}$/, "")
    .trim();
}

/**
 * The `assets/` folders a backup file's images may be in: beside it, and
 * for a file in `Deleted/` the backup folder's own (the mirror writes each
 * image once, at the top).
 */
function assetDirs(fileDir: string): string[] {
  const dirs = [join(fileDir, BACKUP_ASSETS_DIR)];
  if (basename(fileDir) === DELETED_DIR)
    dirs.push(join(dirname(fileDir), BACKUP_ASSETS_DIR));
  return dirs;
}

/**
 * Stores the images `hexes` the library lacks, from the `assets/` folders
 * for `fileDir`. Returns how many it couldn't find or store.
 */
async function restoreImages(
  deps: RestoreDeps,
  fileDir: string,
  docId: string,
  hexes: readonly string[],
): Promise<number> {
  if (hexes.length === 0) return 0;
  const have = new Set(await deps.call("hasAssets", { hexes: [...hexes] }));
  const missing = hexes.filter((hex) => !have.has(hex));
  if (missing.length === 0) return 0;
  let notStored = 0;
  await deps.call("claim", { docId, owner: RESTORE_OWNER });
  try {
    for (const hex of missing) {
      if (!(await storeImage(deps, fileDir, docId, hex))) notStored += 1;
    }
  } finally {
    await deps
      .call("close", { docId, owner: RESTORE_OWNER })
      .catch(() => undefined);
  }
  return notStored;
}

/** One image from the first `assets/` folder that has it; false if none could be stored. */
async function storeImage(
  deps: RestoreDeps,
  fileDir: string,
  docId: string,
  hex: string,
): Promise<boolean> {
  if (!/^[0-9a-f]{64}$/.test(hex)) return false;
  for (const dir of assetDirs(fileDir))
    for (const [ext, mime] of IMAGE_TYPES) {
      const bytes = await readRegular(
        deps.fs,
        join(dir, `${hex}.${ext}`),
        MAX_ASSET_BYTES,
      );
      if (!(bytes instanceof Uint8Array)) continue;
      try {
        await deps.call("putAsset", {
          owner: RESTORE_OWNER,
          input: { docId, bytes, mime, hex, origin: "import" },
        });
        return true;
      } catch {
        // Not the image its name says (the hash check): try elsewhere.
      }
    }
  return false;
}

/** Restores each picked file, one at a time, and says what happened. */
export async function restoreFromBackup(
  paths: readonly string[],
  deps: RestoreDeps,
): Promise<
  RestoreReport & { restoredPaths: string[]; presentPaths: string[] }
> {
  const report: RestoreReport = {
    restored: 0,
    existing: 0,
    inTrash: 0,
    failed: [],
    imagesMissing: [],
  };
  /** Files imported, for the mirror to adopt (main only, never sent). */
  const restoredPaths: string[] = [];
  /**
   * Files whose document was already here (live or in the Trash) with
   * the same content.
   */
  const presentPaths: string[] = [];
  let imagesMissing = 0;
  // One file at a time, however many were picked (nothing is held at once).
  for (const path of paths) {
    const name = basename(path).slice(0, 255);
    if (!/\.tinydoc$/i.test(name)) {
      report.failed.push({ name, reason: "unsupported" });
      continue;
    }
    const bytes = await readRegular(deps.fs, path, MAX_BACKUP_FILE_BYTES);
    if (bytes === null || bytes === "too_large") {
      report.failed.push({
        name,
        reason: bytes === null ? "unreadable" : "too_large",
      });
      continue;
    }
    try {
      const backup = await deps.inspect(name, bytes);
      // Here already, live or waiting in the Trash: left as it is, so a
      // second restore never adds a second copy.
      const { lineage } = backup;
      const here =
        lineage === null ? null : await deps.call("lineageStatus", { lineage });
      if (lineage !== null && here !== null) {
        if (here === "live") report.existing += 1;
        else report.inTrash += 1;
        // Adopted only when the library's copy has the same content. A
        // different copy (newer, from another computer) stays where it is,
        // never retired to Deleted/.
        if (await deps.call("lineageMatches", { lineage, state: backup.state }))
          presentPaths.push(path);
        continue;
      }
      const now = deps.now();
      const savedAt =
        backup.savedAt !== null && backup.savedAt <= now
          ? backup.savedAt
          : null;
      const created = await deps.call("importDoc", {
        input: {
          title: backup.title || titleFromName(name) || "Untitled",
          folderId: null,
          schema: backup.schema,
          lineage: backup.lineage,
          tags: [],
          createdAt: null,
          modifiedAt: savedAt,
          sourceName: name,
        },
        state: backup.state,
      });
      report.restored += 1;
      restoredPaths.push(path);
      // An image that can't be restored is a broken image in a restored
      // document, never a failed file; the report names the document.
      let notStored: number;
      try {
        notStored = await restoreImages(
          deps,
          dirname(path),
          created.id,
          backup.hexes,
        );
      } catch {
        notStored = backup.hexes.length;
      }
      if (notStored > 0) {
        imagesMissing += notStored;
        report.imagesMissing.push({ name, count: notStored });
      }
    } catch (error) {
      report.failed.push({ name, reason: failureOf(error) });
    }
  }
  deps.log("restore_from_backup", {
    restored: report.restored,
    existing: report.existing,
    in_trash: report.inTrash,
    failed: report.failed.length,
    images_missing: imagesMissing,
  });
  return { ...report, restoredPaths, presentPaths };
}
