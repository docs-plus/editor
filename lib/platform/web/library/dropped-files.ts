/**
 * Files and folders dropped on the web library (IM4; onboarding design
 * §4.6 "drag and drop (FileSystemEntry)"), as the `ImportFile`s
 * `importIntoLibrary` takes, with each file's path inside the drop (a
 * dropped folder's files start with its name, as `webkitdirectory` gives).
 *
 * Bounded like the desktop walk (onboarding §4.7): at most
 * `MAX_DROPPED_FILES + 1` files are collected (one more than an import
 * takes, so the preflight can refuse "too many"), folders deeper than 32
 * levels are not entered, and dot folders (`.git/`, `.trash/`) are skipped
 * here so their contents are never read. A browser gives no symlinks.
 */
import { isSkippedPath, MAX_PATH_SEGMENTS } from "@/lib/import/manifest";

import type { ImportFile } from "./import-library";

/** An import's entry limit (`IMPORT_LIMITS.web.maxEntries`). */
export const MAX_DROPPED_FILES = 10_000;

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
 * of `DataTransfer.items`, taken synchronously in the drop handler).
 */
export async function collectDroppedFiles(
  roots: readonly (DropEntry | null)[],
  limit: number = MAX_DROPPED_FILES + 1,
): Promise<ImportFile[]> {
  const files: ImportFile[] = [];
  let level = roots
    .filter((entry): entry is DropEntry => entry !== null)
    .map((entry) => ({ entry, path: entry.name }));
  for (let depth = 0; level.length > 0; depth += 1) {
    const next: typeof level = [];
    for (const { entry, path } of level) {
      if (files.length >= limit) return files;
      if (isSkippedPath(path)) continue;
      if (entry.isFile) {
        try {
          files.push({ path, blob: await fileOf(entry) });
        } catch {
          // Gone, or not readable: the browser won't hand it over.
        }
      } else if (entry.isDirectory && depth < MAX_PATH_SEGMENTS - 1) {
        const room = limit - files.length + 1;
        for (const child of await childrenOf(entry, room).catch(() => []))
          next.push({ entry: child, path: `${path}/${child.name}` });
      }
    }
    level = next;
  }
  return files;
}
