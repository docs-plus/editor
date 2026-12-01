/**
 * The Electron side of `file-ops.ts`: native dialogs (a sheet on macOS),
 * `shell.showItemInFolder`, and `node:fs`. Test builds with
 * `TINYDOCY_EXTERNAL_OPEN=log` log a reveal instead of opening a file
 * manager window; the `electron` specs stub the dialogs from Playwright.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { app, type BrowserWindow, dialog, ShareMenu, shell } from "electron";

import type { ExportFormat } from "../shared/ipc-contract";
import {
  type BackupChoice,
  backupMessage,
  type FileOpsDeps,
  IMPORT_EXTENSIONS,
} from "./file-ops";
import { nodeFileOpsFs } from "./node-file-ops-fs";
import { testHooks } from "./test-hooks";

/** Shared copies stay this long: Mail and AirDrop read the file meanwhile. */
const SHARE_KEEP_MS = 60 * 60 * 1000;

/**
 * `<temp>/TinyDocy Share/<uuid>/<name>`: one folder per share, so names
 * never collide. Folders older than {@link SHARE_KEEP_MS} go first.
 */
async function freshSharePath(name: string): Promise<string> {
  const root = join(app.getPath("temp"), "TinyDocy Share");
  await mkdir(root, { recursive: true });
  const now = Date.now();
  for (const entry of await readdir(root).catch(() => [])) {
    const dir = join(root, entry);
    const info = await stat(dir).catch(() => null);
    if (info && now - info.mtimeMs > SHARE_KEEP_MS)
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
  const dir = join(root, randomUUID());
  await mkdir(dir);
  return join(dir, name);
}

const FORMAT_FILTERS: Record<ExportFormat, Electron.FileFilter> = {
  md: { name: "Markdown", extensions: ["md"] },
  tinydoc: { name: "TinyDocy document", extensions: ["tinydoc"] },
  html: { name: "Web page", extensions: ["html"] },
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
    dirName: (path) => dirname(path),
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
    async shareTempPath(name) {
      if (process.platform !== "darwin") return null;
      return freshSharePath(name);
    },
    async showShareMenu(windowId, path) {
      const window = parent(windowId);
      if (!window || process.platform !== "darwin") return false;
      // Test builds log instead of opening a system sheet.
      if (testHooks?.externalOpenLogOnly) return true;
      new ShareMenu({ filePaths: [path] }).popup({ window });
      return true;
    },
  };
}
