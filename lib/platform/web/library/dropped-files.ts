/**
 * Files and folders dropped on the web library (IM4; onboarding design
 * §4.6 "drag and drop (FileSystemEntry)"), as the `ImportFile`s
 * `importIntoLibrary` takes, with each file's path inside the drop (a
 * dropped folder's files start with its name, as `webkitdirectory` gives).
 *
 * Bounded like the desktop walk (onboarding §4.7): a file counts the moment
 * a folder lists it (review of #371: counting only files already read let
 * a level of 200 folders each read up to the limit), at most
 * `MAX_DROPPED_FOLDERS` folders are read, and no folder is read past what
 * is left of either. Past a bound the walk stops and says so (`stopped`),
 * and the import's preflight refuses it as too many files, as the desktop
 * does. Folders deeper than 32 levels are not entered, and dot folders
 * (`.git/`, `.trash/`) are skipped here so their contents are never read.
 * A browser gives no symlinks.
 */
import { isSkippedPath, MAX_PATH_SEGMENTS } from "@/lib/import/manifest";

import type { ImportFile } from "./import-library";

/** An import's entry limit (`IMPORT_LIMITS.web.maxEntries`). */
export const MAX_DROPPED_FILES = 10_000;
/** Folders a drop may read, as the desktop walk (`folder-walk.ts`). */
export const MAX_DROPPED_FOLDERS = 20_000;

export type DroppedFiles = {
  files: ImportFile[];
  /** Stopped at a bound: more files or folders than an import takes. */
  stopped: boolean;
};

/** The parts of the File and Directory Entries API this reads. */
export type DropEntry = {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
  file?(
    success: (file: File) => void,
    failure?: (error: unknown) => void,
  ): void;
  createReader?(): {
    readEntries(
      success: (entries: DropEntry[]) => void,
      failure?: (error: unknown) => void,
    ): void;
  };
};

function fileOf(entry: DropEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file?.(resolve, reject));
}

/**
 * A folder's children, at most `max`: `readEntries` answers in batches
 * until empty, and reading stops once `max` is reached (a huge folder is
 * never read whole).
 */
async function childrenOf(entry: DropEntry, max: number): Promise<DropEntry[]> {
  const reader = entry.createReader?.();
  if (!reader) return [];
  const all: DropEntry[] = [];
  while (all.length < max) {
    const batch = await new Promise<DropEntry[]>((resolve, reject) =>
      reader.readEntries(resolve, reject),
    );
    if (batch.length === 0) return all;
    all.push(...batch);
  }
  return all.slice(0, max);
}

/**
 * The files of dropped entries (`item.webkitGetAsEntry()` for each item
 * of `DataTransfer.items`, taken synchronously in the drop handler): at
 * most `limit` files and `maxFolders` folders read.
 */
export async function collectDroppedFiles(
  roots: readonly (DropEntry | null)[],
  limit: number = MAX_DROPPED_FILES,
  maxFolders: number = MAX_DROPPED_FOLDERS,
): Promise<DroppedFiles> {
  const found: { entry: DropEntry; path: string }[] = [];
  let level: { entry: DropEntry; path: string }[] = [];
  let folders = 0;
  let stopped = false;
  /** Sorts one listed entry: a file is found, a folder waits its turn. */
  const take = (
    entry: DropEntry,
    path: string,
    depth: number,
    next: typeof level,
  ) => {
    if (isSkippedPath(path)) return;
    if (entry.isFile) found.push({ entry, path });
    else if (entry.isDirectory && depth < MAX_PATH_SEGMENTS - 1)
      next.push({ entry, path });
  };
  for (const root of roots) if (root) take(root, root.name, 0, level);
  if (found.length > limit) stopped = true;
  for (let depth = 0; level.length > 0 && !stopped; depth += 1) {
    const next: typeof level = [];
    for (const { entry, path } of level) {
      if (folders >= maxFolders) {
        stopped = true;
        break;
      }
      folders += 1;
      // What is left of both bounds, and one more to notice a folder
      // past them without reading it whole.
      const room = limit - found.length + (maxFolders - folders);
      const children = await childrenOf(entry, room + 1).catch(() => []);
      for (const child of children)
        take(child, `${path}/${child.name}`, depth + 1, next);
      if (children.length > room || found.length > limit) {
        stopped = true;
        break;
      }
    }
    level = next;
  }
  const files: ImportFile[] = [];
  for (const { entry, path } of found.slice(0, limit)) {
    try {
      files.push({ path, blob: await fileOf(entry) });
    } catch {
      // Gone, or not readable: the browser won't hand it over.
    }
  }
  return { files, stopped };
}
