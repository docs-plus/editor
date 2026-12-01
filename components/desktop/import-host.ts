/**
 * The desktop window's import engine host (IM1): the engine's source and
 * target over the `DesktopFiles` port and the library index. Paths stay
 * in main; the job lists manifest paths and the renderer reads by index.
 * In the file-operations lazy chunk with the engine.
 */
import type { ImportSource, ImportTarget } from "@/lib/import/engine";
import { cleanImportPath, type ManifestEntry } from "@/lib/import/manifest";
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
    read: (index) => files.read(job.jobId, index),
  };
}

export function desktopImportTarget({
  files,
  jobId,
  index,
  written,
}: {
  files: Pick<DesktopFiles, "commit" | "findSources">;
  jobId: string;
  index: Pick<LibraryIndex, "snapshot" | "createFolder">;
  /** Resolves once the index's writes reached storage. */
  written: () => Promise<void>;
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
      files.commit(jobId, doc.entry.index, {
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
      }),
  };
}
