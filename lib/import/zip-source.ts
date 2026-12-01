/**
 * A zip as an import source (IM2; onboarding design §4.3, §4.5, §4.7): a
 * zip of Markdown notes, an Obsidian vault, or a TinyDocy export, read
 * with the hostile zip reader (`lib/archive/zip.ts`, shared with W7).
 *
 * - Every rule runs on the directory before anything inflates: entry
 *   count, declared sizes, the ratio (an entry over 1 MiB that inflates
 *   more than 200× is refused), overlapping entries, unsafe or colliding
 *   names. Then each file inflates only when the engine reads it, checked
 *   byte by byte against its declared size and CRC.
 * - Names are names only: they become folder and document titles, never
 *   places on disk.
 * - A zip whose files all sit in one folder (a zipped folder) imports
 *   that folder's contents, so "Vault.zip" doesn't make "Vault/Vault".
 */
import {
  type OpenedZip,
  openZip,
  ZipError,
  type ZipLimits,
} from "@/lib/archive/zip";

import type { ImportSource } from "./engine";
import {
  cleanImportPath,
  type ImportLimits,
  type ManifestEntry,
  nameFromSegment,
} from "./manifest";
import type { ImportRefusal } from "./report";

/** The zip limits for an import with these limits (§4.5, §4.7). */
export function zipLimitsFor(limits: ImportLimits): ZipLimits {
  return {
    maxEntries: limits.maxEntries,
    // The largest single file an import takes (a `.tinydoc`).
    maxEntryBytes: 64 * 1024 * 1024,
    maxTotalBytes: limits.maxTotalBytes,
    maxRatio: 200,
    ratioFloorBytes: 1024 * 1024,
  };
}

/** A `ZipError("too_large")` message: the zip file, not what it inflates to. */
export const ZIP_FILE_TOO_LARGE = "zip file over the cap";

/** The refusal sheet for a zip the reader refused. */
export function zipRefusal(
  error: unknown,
  limits: ImportLimits,
): ImportRefusal {
  const code = error instanceof ZipError ? error.code : "corrupt";
  if (code === "too_many_entries")
    return {
      reason: "too_many_files",
      count: limits.maxEntries,
      max: limits.maxEntries,
      atLeast: true,
    };
  // The zip file itself over the cap (desktop: one IPC reply).
  if (error instanceof ZipError && error.message === ZIP_FILE_TOO_LARGE)
    return { reason: "too_large", max: limits.maxArchiveBytes };
  if (code === "too_large" || code === "entry_too_large" || code === "bomb")
    return { reason: "too_large", max: limits.maxTotalBytes };
  return { reason: "damaged" };
}

/** The folder every path starts with, when they all share one. */
function sharedRoot(paths: readonly string[]): string | null {
  const first = paths[0]?.split("/")[0];
  if (!first || paths.some((path) => !path.startsWith(`${first}/`)))
    return null;
  return first;
}

/**
 * Opens `bytes` (the zip named `name`) as an import source. Throws the
 * reader's `ZipError` for an archive it refuses; `zipRefusal` names it.
 */
export async function zipImportSource(
  name: string,
  bytes: Uint8Array,
  limits: ImportLimits,
): Promise<ImportSource> {
  const zip: OpenedZip = await openZip(bytes, zipLimitsFor(limits));
  const cleaned = zip.files.map((file) => cleanImportPath(file.path));
  const root = sharedRoot(
    cleaned.filter((path): path is string => path !== null),
  );
  const entries: ManifestEntry[] = [];
  cleaned.forEach((path, index) => {
    if (path === null) return;
    const inside = root ? path.slice(root.length + 1) : path;
    if (!inside) return;
    entries.push({
      index,
      path: inside,
      size: zip.files[index].size,
      modifiedAt: null,
    });
  });
  const obsidian = entries.some((entry) => entry.path.startsWith(".obsidian/"));
  return {
    label: nameFromSegment(name, true),
    entries,
    sourceApp: obsidian ? "obsidian" : "file",
    read: (index) => zip.read(index),
  };
}
