/**
 * What the Settings window's calls do in main (P2.9b; UX §7 Storage and
 * About; preferences design §4.1). Backups are the library's daily
 * snapshots (D-A6), taken by the storage worker's copy thread; "Back up
 * now" takes today's at once. The readable backup folder and "Restore from
 * backup…" arrive with P2.8b's files.
 *
 * No path comes from a renderer. The library folder is P2.8b's
 * `shell.reveal`; this only reveals the snapshots' folder.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

import { app, shell } from "electron";

import type { SettingsPane } from "../shared/prefs-contract";
import { displayPath } from "./display-path";
import type { SettingsDeps, StorageCall } from "./doc-handlers";
import type { PrefsStore } from "./prefs-store";

/** The daily snapshots' folder inside the library (`DAILY_DIR`). */
const SNAPSHOTS_DIR = "daily";

export function createSettingsServices(deps: {
  call: StorageCall;
  libraryDir: () => string;
  readOnly: () => boolean;
  prefs: PrefsStore;
  openSettings: (pane: SettingsPane | undefined) => void;
  openWhatsNew: () => void;
  log: (event: string) => void;
}): SettingsDeps {
  const { call } = deps;
  return {
    getPrefs: () => deps.prefs.get(),
    setPrefs: (patch) => deps.prefs.set(patch),
    openSettings: deps.openSettings,
    openWhatsNew: deps.openWhatsNew,
    backupStatus: async () => {
      const [stats, copies] = await Promise.all([
        call("stats", {}),
        call("listDailyCopies", {}),
      ]);
      return {
        libraryPath: displayPath(deps.libraryDir()),
        lastCopy: copies.at(-1) ?? null,
        copies: copies.length,
        running: stats.dailyCopyRunning,
        failed: stats.lastDailyCopyError !== null,
        readOnly: deps.readOnly(),
      };
    },
    backupNow: async () => {
      const result = await call("backupNow", {});
      deps.log(result.started ? "backup_now_started" : "backup_now_skipped");
      return result;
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
