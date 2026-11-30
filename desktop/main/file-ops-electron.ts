/**
 * The Electron side of `file-ops.ts`: native dialogs (a sheet on macOS),
 * `shell.showItemInFolder`, and `node:fs`. Test builds with
 * `TINYDOCY_EXTERNAL_OPEN=log` log a reveal instead of opening a file
 * manager window; the `electron` specs stub the dialogs from Playwright.
 */
import { randomUUID } from "node:crypto";
import {
  lstat,
  readFile,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { type BrowserWindow, dialog, shell } from "electron";

import {
  type BackupChoice,
  type FileOpsDeps,
  type FileOpsFs,
  IMPORT_EXTENSIONS,
  shortDate,
} from "./file-ops";
import { testHooks } from "./test-hooks";

export const nodeFileOpsFs: FileOpsFs = {
  async lstat(path) {
    const stat = await lstat(path);
    return {
      isFile: stat.isFile(),
      isSymbolicLink: stat.isSymbolicLink(),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
    };
  },
  realpath: (path) => realpath(path),
  async readFile(path) {
    const buffer = await readFile(path);
    return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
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
    now: () => Date.now(),
    async pickImportFiles(windowId) {
      const options: Electron.OpenDialogOptions = {
        title: "Import",
        buttonLabel: "Import",
        properties: ["openFile", "multiSelections"],
        filters: [{ name: "Documents", extensions: [...IMPORT_EXTENSIONS] }],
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
    async askAboutBackup(windowId, { title, fileDate }): Promise<BackupChoice> {
      const options: Electron.MessageBoxOptions = {
        type: "question",
        message: `This is a backup of “${title || "Untitled"}” from ${shortDate(fileDate)}.`,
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
