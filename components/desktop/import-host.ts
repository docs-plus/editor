/**
 * The desktop window's import engine host (IM1): the engine's source and
 * target over the `DesktopFiles` port and the library index. Paths stay
 * in main; the job lists manifest paths and the renderer reads by index.
 * In the file-operations lazy chunk with the engine.
 */

import { ZipError } from "@/lib/archive/zip";
import type { ImportSource, ImportTarget } from "@/lib/import/engine";
import {
  cleanImportPath,
  entryKindOf,
  type ImportLimits,
  type ManifestEntry,
} from "@/lib/import/manifest";
import { ZIP_FILE_TOO_LARGE, zipImportSource } from "@/lib/import/zip-source";
import type { DesktopFiles, ImportJob } from "@/lib/platform/desktop-files";
import type { LibraryIndex } from "@/lib/platform/document-index";

/** Hashes per `import.findSources` call (its guard's limit). */
const HASHES_PER_CALL = 10_000;

export function desktopImportSource(
  files: Pick<DesktopFiles, "read">,
  job: ImportJob,
): ImportSource {
  const entries: ManifestEntry[] = [];
  for (const file of job.files) {
    const path = cleanImportPath(file.path) ?? cleanImportPath(file.name);
    if (!path) continue;
    entries.push({
      index: file.index,
      path,
      size: file.size,
      modifiedAt: file.modifiedAt,
    });
  }
  return {
    label: job.label,
    entries,
    total: job.total,
    totalAtLeast: job.totalAtLeast,
    sourceApp: job.sourceApp,
    read: (index) => files.read(job.jobId, index),
  };
}

/** The job's one zip, when that is what was chosen (IM2). */
export function zipOfJob(job: ImportJob): ImportJob["files"][number] | null {
  const [only] = job.files;
  return job.files.length === 1 &&
    only.refused === null &&
    entryKindOf(only.name) === "archive"
    ? only
    : null;
}

/**
 * The job as an import source: a chosen zip is read once from main (the
 * bytes cross as one buffer, main never unzips) and opened here; anything
 * else is read file by file. Rejects with the zip reader's error.
 */
export async function openDesktopImportSource(
  files: Pick<DesktopFiles, "read">,
  job: ImportJob,
  limits: ImportLimits,
): Promise<ImportSource> {
  const [only] = job.files;
  if (
    job.files.length === 1 &&
    entryKindOf(only.name) === "archive" &&
    only.refused === "too_large"
  )
    throw new ZipError("too_large", ZIP_FILE_TOO_LARGE);
  const zip = zipOfJob(job);
  if (!zip) return desktopImportSource(files, job);
  const bytes = await files.read(job.jobId, zip.index);
  return zipImportSource(zip.name, bytes, limits);
}

export function desktopImportTarget({
  files,
  jobId,
  index,
  written,
  archiveIndex = null,
}: {
  files: Pick<DesktopFiles, "commit" | "findSources">;
  jobId: string;
  index: Pick<LibraryIndex, "snapshot" | "createFolder">;
  /** Resolves once the index's writes reached storage. */
  written: () => Promise<void>;
  /** The job entry of a chosen zip: every document commits under it. */
  archiveIndex?: number | null;
}): ImportTarget {
  return {
    async findImported(hashes) {
      const found = [];
      for (let i = 0; i < hashes.length; i += HASHES_PER_CALL)
        found.push(
          ...(await files.findSources(hashes.slice(i, i + HASHES_PER_CALL))),
        );
      return found;
    },
    folderNames: (parentId) =>
      index
        .snapshot()
        .folders.filter((folder) => folder.parentId === parentId)
        .map((folder) => folder.name),
    async createFolder(name, parentId) {
      const folder = index.createFolder({ name, parentId });
      if (!folder) return null;
      // A document committed into it must find the folder stored.
      await written();
      return folder.id;
    },
    commit: (doc) =>
      files.commit(jobId, archiveIndex ?? doc.entry.index, {
        title: doc.title,
        state: doc.state,
        schema: doc.schema,
        lineage: doc.lineage,
        tags: doc.tags,
        createdAt: doc.createdAt,
        modifiedAt: doc.modifiedAt,
        savedAt: doc.savedAt,
        folderId: doc.folderId,
        sourcePath: doc.sourcePath,
        sourceHash: doc.sourceHash,
        sourceApp: doc.sourceApp,
      }),
  };
}
