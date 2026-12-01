/**
 * What the Settings window's calls do in main (P2.9b; UX §7 Storage and
 * About; preferences design §4.1). Backups are the library's daily
 * snapshots (D-A6), taken by the storage worker's copy thread, and the
 * readable backup folder (`backup/backups.ts`); "Back up now" takes
 * today's snapshot and brings the folder up to date at once.
 *
 * No path comes from a renderer. The library folder is P2.8b's
 * `shell.reveal`; this reveals the snapshots' folder and the backup
 * folder, which only main's own folder picker changes.
 */
import { existsSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { app, shell } from "electron";

import type { BackupCloud, RestoreReport } from "../shared/ipc-contract";
import type { SettingsPane } from "../shared/prefs-contract";
import { cloudFolderOf } from "../storage/engine/cloud-folder";
import type { Backups } from "./backup/backups";
import type { ExportAll } from "./backup/export-all";
import { backupFolderProblem } from "./backup/names";
import { displayPath } from "./display-path";
import type { SettingsDeps, StorageCall } from "./doc-handlers";
import type { PrefsStore } from "./prefs-store";

/** The daily snapshots' folder inside the library (`DAILY_DIR`). */
const SNAPSHOTS_DIR = "daily";

/**
 * Export all… from Settings or File › Export All… (UX §5.4): main's own
 * folder picker, the same refusals as the backup folder (the library, a
 * folder around it, a disk root), then the export in the background.
 */
export async function startExportAll(deps: {
  exports: ExportAll;
  libraryDir: string;
  pick: () => Promise<string | null>;
  log: (event: string) => void;
}): Promise<{ started: boolean; problem: "library" | "root" | null }> {
  if (deps.exports.status().running) return { started: false, problem: null };
  const parent = await deps.pick();
  if (parent === null) return { started: false, problem: null };
  const problem =
    backupFolderProblem(realPath(parent), realPath(deps.libraryDir)) ??
    backupFolderProblem(parent, deps.libraryDir);
  if (problem) {
    deps.log("export_folder_refused");
    return {
      started: false,
      problem: problem === "library" ? "library" : "root",
    };
  }
  return { started: deps.exports.start(parent), problem: null };
}

/** A path's real path, or the path itself when it can't be resolved. */
function realPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** The sync service that copies `folder` (the note under the folder line). */
function cloudOf(folder: string): BackupCloud | null {
  try {
    return cloudFolderOf(folder, {
      platform: process.platform,
      env: process.env,
      realpath: realPath,
      homeDir: homedir(),
    });
  } catch {
    return null;
  }
}

export function createSettingsServices(deps: {
  call: StorageCall;
  libraryDir: () => string;
  readOnly: () => boolean;
  prefs: PrefsStore;
  openSettings: (pane: SettingsPane | undefined) => void;
  openWhatsNew: () => void;
  log: (event: string) => void;
  backups: Backups;
  /** The backup folder now, and whether it is the default one. */
  backupFolder: () => { path: string; isDefault: boolean };
  /** Keeps a picked folder (null: back to the default). */
  setBackupFolder: (path: string | null) => Promise<void>;
  /** Main's native folder picker, opening at `current`; null when cancelled. */
  pickFolder: (current: string) => Promise<string | null>;
  /** Main's native `.tinydoc` picker, opening at `folder`; null when cancelled. */
  pickBackupFiles: (folder: string) => Promise<string[] | null>;
  /** Restores the picked files (`backup/restore.ts`). */
  restore: (
    paths: readonly string[],
  ) => Promise<
    RestoreReport & { restoredPaths: string[]; presentPaths: string[] }
  >;
  exports: ExportAll;
  /** Main's native folder picker for Export all…; null when cancelled. */
  pickExportFolder: () => Promise<string | null>;
}): SettingsDeps {
  const { call } = deps;
  return {
    getPrefs: () => deps.prefs.get(),
    setPrefs: (patch) => deps.prefs.set(patch),
    openSettings: deps.openSettings,
    openWhatsNew: deps.openWhatsNew,
    backupStatus: async () => {
      const [stats, copies, mirror] = await Promise.all([
        call("stats", {}),
        call("listDailyCopies", {}),
        deps.backups.status(),
      ]);
      return {
        libraryPath: displayPath(deps.libraryDir()),
        lastCopy: copies.at(-1) ?? null,
        copies: copies.length,
        running: stats.dailyCopyRunning,
        failed: stats.lastDailyCopyError !== null,
        readOnly: deps.readOnly(),
        backupFolder: displayPath(mirror.folder),
        backupCloud: cloudOf(mirror.folder),
        lastBackup: mirror.lastBackup,
        backupRunning: mirror.running,
        backupProblem: mirror.problem,
        backupHeld: mirror.heldBack,
      };
    },
    backupNow: async () => {
      // The readable folder too; its pass reports through the status.
      const mirroring = deps.backups.canRun();
      if (mirroring) void deps.backups.runNow(true);
      const result = await call("backupNow", {}).catch(() => ({
        started: false,
      }));
      deps.log(result.started ? "backup_now_started" : "backup_now_skipped");
      return { started: mirroring || result.started };
    },
    chooseBackupFolder: async () => {
      const current = deps.backupFolder();
      const picked = await deps.pickFolder(current.path);
      if (picked === null) return { changed: false, problem: null };
      // Compared by real path, so a link into the library is refused too.
      const real = realPath(picked);
      const problem =
        backupFolderProblem(real, realPath(deps.libraryDir())) ??
        backupFolderProblem(picked, deps.libraryDir());
      if (problem) {
        deps.log("backup_folder_refused");
        return {
          changed: false,
          problem: problem === "library" ? "library" : "root",
        };
      }
      // The same folder again (say, a drive plugged back in, or its
      // manifest gone): it is taken as new and filled from scratch.
      await deps.setBackupFolder(picked);
      deps.log("backup_folder_changed");
      deps.backups.folderChanged();
      return { changed: picked !== current.path, problem: null };
    },
    restoreFromBackup: async () => {
      // One restore at a time, Settings' or the reinstall sheet's.
      if (deps.backups.restoreBusy())
        throw Object.assign(new Error("busy"), { code: "rate_limited" });
      // Paused from before the picker opens until the restore ends, so no
      // pass moves a file the person is about to pick.
      return await deps.backups.exclusiveRestore(async () => {
        const { path } = deps.backupFolder();
        const paths = await deps.pickBackupFiles(path);
        if (!paths || paths.length === 0) return { picked: false } as const;
        const { restoredPaths, presentPaths, ...report } =
          await deps.restore(paths);
        // Files restored from the backup folder itself are adopted: their
        // old copies move to Deleted/ (no two current copies). A file already
        // here is adopted only when the library has everything in it.
        deps.backups.adopt([...restoredPaths, ...presentPaths]);
        return { picked: true as const, ...report };
      });
    },
    exportAll: () =>
      startExportAll({
        exports: deps.exports,
        libraryDir: deps.libraryDir(),
        pick: deps.pickExportFolder,
        log: deps.log,
      }),
    exportStatus: () => {
      const state = deps.exports.status();
      return {
        ...state,
        folder: state.folder === null ? null : displayPath(state.folder),
      };
    },
    cancelExport: () => deps.exports.cancel(),
    showExport: async () => {
      const { folder } = deps.exports.status();
      if (folder === null || !existsSync(folder)) return false;
      deps.log("folder_revealed");
      return (await shell.openPath(folder)) === "";
    },
    releaseHeldBackups: async () => {
      if (!deps.backups.canRun()) return false;
      deps.log("backup_held_released");
      void deps.backups.releaseHeld();
      return true;
    },
    showBackupFolder: async () => {
      const { path, isDefault } = deps.backupFolder();
      if (isDefault) await deps.backups.ensureDefaultFolder();
      if (!existsSync(path)) return false;
      deps.log("folder_revealed");
      return (await shell.openPath(path)) === "";
    },
    showSnapshots: async () => {
      const folder = join(deps.libraryDir(), SNAPSHOTS_DIR);
      if (!existsSync(folder)) return false;
      deps.log("folder_revealed");
      // `openPath` answers "" on success, else the error's text.
      return (await shell.openPath(folder)) === "";
    },
    about: async () => {
      let formatVersion: number | null = null;
      try {
        formatVersion = (await call("stats", {})).formatVersion ?? null;
      } catch {
        formatVersion = null;
      }
      return {
        version: app.getVersion(),
        electron: process.versions.electron ?? "",
        chrome: process.versions.chrome ?? "",
        node: process.versions.node,
        formatVersion,
      };
    },
  };
}
