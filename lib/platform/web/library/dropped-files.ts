/**
 * Files and folders dropped on the web library (IM4; onboarding design
 * §4.6 "drag and drop (FileSystemEntry)"), as the `ImportFile`s
 * `importIntoLibrary` takes, with each file's path inside the drop (a
 * dropped folder's files start with its name, as `webkitdirectory` gives).
 *
 * Bounded like the desktop walk (onboarding §4.7): files and folders count
 * the moment a folder lists them (reviews of #371: counting only what was
 * already read let 200 folders each read up to the limit), at most
 * `MAX_DROPPED_FILES` files, `MAX_DROPPED_FOLDERS` folders and
 * `MAX_DROPPED_ENTRIES` entries read in all, and no folder is read past
 * what is left. Past a bound the walk stops, reads no file and says so
 * (`stopped`); the import refuses it as too many files, as the desktop
 * does. Folders deeper than 32 levels are not entered, and dot folders
 * (`.git/`, `.trash/`) are skipped here so their contents are never read.
 * A browser gives no symlinks.
 */
import { isSkippedPath, MAX_PATH_SEGMENTS } from "@/lib/import/manifest";

import type { ImportFile } from "./import-library";

/** An import's entry limit (`IMPORT_LIMITS.web.maxEntries`). */
export const MAX_DROPPED_FILES = 10_000;
/** Folders and entries a drop may list, as the desktop walk (`folder-walk.ts`). */
export const MAX_DROPPED_FOLDERS = 20_000;
export const MAX_DROPPED_ENTRIES = 200_000;

export type DroppedFiles = {
  files: ImportFile[];
  /** Stopped at a bound: more than an import takes. No file is read. */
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

/** The walk's bounds; the defaults are the import's. */
export type DropLimits = {
  files: number;
  folders: number;
  entries: number;
};

const DROP_LIMITS: DropLimits = {
  files: MAX_DROPPED_FILES,
  folders: MAX_DROPPED_FOLDERS,
  entries: MAX_DROPPED_ENTRIES,
};

/**
 * The files of dropped entries (`item.webkitGetAsEntry()` for each item
 * of `DataTransfer.items`, taken synchronously in the drop handler).
 */
export async function collectDroppedFiles(
  roots: readonly (DropEntry | null)[],
  bounds: Partial<DropLimits> = {},
): Promise<DroppedFiles> {
  const limits = { ...DROP_LIMITS, ...bounds };
  const found: { entry: DropEntry; path: string }[] = [];
  let level: { entry: DropEntry; path: string }[] = [];
  // Counted when listed, whether read yet or not.
  let folders = 0;
  let listed = 0;
  /** Sorts one listed entry: a file is found, a folder waits its turn. */
  const take = (
    entry: DropEntry,
    path: string,
    depth: number,
    next: typeof level,
  ) => {
    listed += 1;
    if (isSkippedPath(path)) return;
    if (entry.isFile) found.push({ entry, path });
    else if (entry.isDirectory) {
      folders += 1;
      if (depth < MAX_PATH_SEGMENTS - 1) next.push({ entry, path });
    }
  };
  const over = () =>
    found.length > limits.files ||
    folders > limits.folders ||
    listed > limits.entries;
  for (const root of roots) if (root) take(root, root.name, 0, level);
  let stopped = over();
  for (let depth = 0; level.length > 0 && !stopped; depth += 1) {
    const next: typeof level = [];
    for (const { entry, path } of level) {
      // What is left of every bound, and one more to notice a folder past
      // them without reading it whole.
      const room = Math.min(
        limits.files - found.length + (limits.folders - folders),
        limits.entries - listed,
      );
      const children = await childrenOf(entry, room + 1).catch(() => []);
      for (const child of children)
        take(child, `${path}/${child.name}`, depth + 1, next);
      if (children.length > room || over()) {
        stopped = true;
        break;
      }
    }
    level = next;
  }
  // A stopped drop is refused whole: none of its files is read.
  if (stopped) return { files: [], stopped };
  const files: ImportFile[] = [];
  for (const { entry, path } of found) {
    try {
      files.push({ path, blob: await fileOf(entry) });
    } catch {
      // Gone, or not readable: the browser won't hand it over.
    }
  }
  return { files, stopped };
}
