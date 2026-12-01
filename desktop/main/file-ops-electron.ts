/**
 * The Electron side of `file-ops.ts`: native dialogs (a sheet on macOS),
 * `shell.showItemInFolder`, and `node:fs`. Test builds with
 * `TINYDOCY_EXTERNAL_OPEN=log` log a reveal instead of opening a file
 * manager window; the `electron` specs stub the dialogs from Playwright.
 */
import { basename } from "node:path";

import { type BrowserWindow, dialog, shell } from "electron";

import {
  type BackupChoice,
  backupMessage,
  type FileOpsDeps,
  IMPORT_EXTENSIONS,
} from "./file-ops";
import { nodeFileOpsFs } from "./node-file-ops-fs";
import { testHooks } from "./test-hooks";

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
