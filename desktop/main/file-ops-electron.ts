/**
 * The Electron side of `file-ops.ts`: native dialogs (a sheet on macOS),
 * `shell.showItemInFolder`, and `node:fs`. Test builds with
 * `TINYDOCY_EXTERNAL_OPEN=log` log a reveal instead of opening a file
 * manager window; the `electron` specs stub the dialogs from Playwright.
 */
import { randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import { lstat, open, opendir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { type BrowserWindow, dialog, shell } from "electron";

import {
  type BackupChoice,
  backupMessage,
  type FileOpsDeps,
  type FileOpsFs,
  type FileStat,
  IMPORT_EXTENSIONS,
} from "./file-ops";
import type { DirEntry } from "./folder-walk";
import { testHooks } from "./test-hooks";

const statOf = (stat: Stats): FileStat => ({
  isFile: stat.isFile(),
  isSymbolicLink: stat.isSymbolicLink(),
  size: stat.size,
  mtimeMs: stat.mtimeMs,
  dev: stat.dev,
  ino: stat.ino,
});

/**
 * `O_NOFOLLOW`: a final symlink fails the open (ELOOP). `O_NONBLOCK`: a
 * FIFO swapped in never blocks main. Windows has neither flag; there the
 * dev/ino check against the pick still catches a swap.
 */
const READ_FLAGS =
  constants.O_RDONLY |
  (constants.O_NOFOLLOW ?? 0) |
  (constants.O_NONBLOCK ?? 0);

export const nodeFileOpsFs: FileOpsFs = {
  lstat: async (path) => statOf(await lstat(path)),
  async open(path) {
    const handle = await open(path, READ_FLAGS);
    try {
      const stat = statOf(await handle.stat());
      return {
        stat,
        async read(max) {
          const buffer = new Uint8Array(Math.min(max, stat.size + 1));
          let filled = 0;
          // Reads until the end or `max`: a file that grew since the fstat
          // fills the spare byte, and the caller refuses it.
          while (filled < buffer.length) {
            const { bytesRead } = await handle.read(
              buffer,
              filled,
              buffer.length - filled,
              filled,
            );
            if (bytesRead === 0) break;
            filled += bytesRead;
          }
          return buffer.subarray(0, filled);
        },
        close: () => handle.close(),
      };
    } catch (error) {
      await handle.close().catch(() => undefined);
      throw error;
    }
  },
  async readdir(path, max) {
    // `opendir` reads in batches, so a huge folder is read only to `max`.
    const dir = await opendir(path);
    const entries: DirEntry[] = [];
    try {
      for await (const entry of dir) {
        entries.push({
          name: entry.name,
          isFile: entry.isFile(),
          isDirectory: entry.isDirectory(),
          isSymbolicLink: entry.isSymbolicLink(),
        });
        if (entries.length >= max) break;
      }
    } finally {
      await dir.close().catch(() => undefined);
    }
    return entries;
  },
  async writeFileAtomic(path, data) {
    const temp = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, data, { flag: "wx" });
      await rename(temp, path);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
  },
};

const FORMAT_FILTERS: Record<"md" | "tinydoc", Electron.FileFilter> = {
  md: { name: "Markdown", extensions: ["md"] },
  tinydoc: { name: "TinyDocy document", extensions: ["tinydoc"] },
};

export function electronFileOpsDeps(
  base: Pick<FileOpsDeps, "call" | "libraryDir" | "log">,
  windowOf: (windowId: number) => BrowserWindow | undefined,
): FileOpsDeps {
  const parent = (windowId: number) => {
    const window = windowOf(windowId);
    return window && !window.isDestroyed() ? window : undefined;
  };
  return {
    ...base,
    fs: nodeFileOpsFs,
    baseName: (path) => basename(path),
    joinPath: (...parts) => join(...parts),
    now: () => Date.now(),
    async pickImportFiles(windowId, { folder = false } = {}) {
      // macOS's dialog offers files and folders at once; Windows and Linux
      // get File › Import Folder… (onboarding §5.1).
      const options: Electron.OpenDialogOptions = folder
        ? {
            title: "Import Folder",
            buttonLabel: "Import",
            properties: ["openDirectory"],
          }
        : {
            title: "Import",
            buttonLabel: "Import",
            properties:
              process.platform === "darwin"
                ? ["openFile", "openDirectory", "multiSelections"]
                : ["openFile", "multiSelections"],
            filters: [
              { name: "Documents", extensions: [...IMPORT_EXTENSIONS] },
            ],
          };
      const window = parent(windowId);
      const result = window
        ? await dialog.showOpenDialog(window, options)
        : await dialog.showOpenDialog(options);
      return result.canceled ? null : result.filePaths;
    },
    async pickExportPath(windowId, suggestedName, format) {
      const options: Electron.SaveDialogOptions = {
        title: "Export",
        defaultPath: suggestedName,
        filters: [FORMAT_FILTERS[format]],
        properties: ["createDirectory", "showOverwriteConfirmation"],
      };
      const window = parent(windowId);
      const result = window
        ? await dialog.showSaveDialog(window, options)
        : await dialog.showSaveDialog(options);
      return result.canceled || !result.filePath ? null : result.filePath;
    },
    async askAboutBackup(windowId, info): Promise<BackupChoice> {
      const options: Electron.MessageBoxOptions = {
        type: "question",
        message: backupMessage(info),
        detail:
          "Open the document you have, or import this file as a separate copy.",
        buttons: ["Open Current", "Open as Separate Copy", "Cancel"],
        defaultId: 0,
        cancelId: 2,
      };
      const window = parent(windowId);
      const { response } = window
        ? await dialog.showMessageBox(window, options)
        : await dialog.showMessageBox(options);
      return response === 0 ? "current" : response === 1 ? "copy" : "cancel";
    },
    reveal(path) {
      if (testHooks?.externalOpenLogOnly) return;
      shell.showItemInFolder(path);
    },
  };
}
