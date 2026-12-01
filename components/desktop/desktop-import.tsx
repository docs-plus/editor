"use client";

/**
 * File › Import… in the desktop window (IM1): the shared `ImportRun` over
 * this window's import job (`import-host.ts`), the library index for
 * folders and the Trash, the killable import worker, and the image
 * pipeline. A lazy chunk: it loads on the first import.
 */
import { useMemo } from "react";

import { ImportRun } from "@/components/import/import-run";
import { createImportConverter } from "@/lib/import/convert-client";
import { prepareImportImage } from "@/lib/import/image-step";
import { IMPORT_LIMITS } from "@/lib/import/manifest";
import type { ImportReport } from "@/lib/import/report";
import { zipRefusal } from "@/lib/import/zip-source";
import type { DesktopFiles, ImportJob } from "@/lib/platform/desktop-files";
import type { LibraryIndex } from "@/lib/platform/document-index";

import {
  desktopImportTarget,
  openDesktopImportSource,
  zipOfJob,
} from "./import-host";

/** How long Move Them to Trash waits for the index to list the import. */
const LISTED_WAIT_MS = 10_000;

/**
 * Resolves once the index lists every one of `ids` (or after a while):
 * documents committed through `import.commit` reach its view with the
 * next change feed, and it trashes only what it lists.
 */
function whenListed(index: LibraryIndex, ids: readonly string[]) {
  const listed = () => {
    const live = new Set(index.snapshot().items.map((doc) => doc.id));
    return ids.every((id) => live.has(id));
  };
  if (listed()) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      stop();
      resolve();
    };
    const timer = setTimeout(done, LISTED_WAIT_MS);
    const stop = index.subscribe(() => {
      if (listed()) done();
    });
  });
}

/** Word `.docx` import (IM3), the first import format to cut (D30). */
export const DOCX_IMPORT = true;

export function DesktopImport({
  job,
  folderId,
  files,
  index,
  written,
  openDocument,
  showFolder,
  onFinished,
}: {
  job: ImportJob;
  folderId: string | null;
  files: DesktopFiles;
  index: LibraryIndex;
  written: () => Promise<void>;
  openDocument: (id: string) => void;
  showFolder: (id: string) => void;
  onFinished: (report: ImportReport | null) => void;
}) {
  const target = useMemo(
    () =>
      desktopImportTarget({
        files,
        jobId: job.jobId,
        index,
        written,
        archiveIndex: zipOfJob(job)?.index ?? null,
      }),
    [files, job, index, written],
  );
  return (
    <ImportRun
      loadSource={() =>
        openDesktopImportSource(files, job, IMPORT_LIMITS.desktop)
      }
      name={job.label ?? job.files[0]?.name ?? "these files"}
      sourceRefusal={(error) => zipRefusal(error, IMPORT_LIMITS.desktop)}
      target={target}
      createConverter={createImportConverter}
      folderId={folderId}
      limits={IMPORT_LIMITS.desktop}
      docx={DOCX_IMPORT}
      prepareImage={(bytes) => prepareImportImage(bytes)}
      library={{
        openDocument,
        showFolder,
        trashFolder: async (id, ids) => {
          await whenListed(index, ids);
          const trashed = await index.trashFolder(id);
          return trashed
            ? {
                count: trashed.docCount,
                undo: () => void index.restoreFolder(id),
              }
            : null;
        },
        trashDocuments: async (ids) => {
          await whenListed(index, ids);
          const result = await index.trash(ids);
          return result.trashed.length > 0
            ? {
                count: result.trashed.length,
                undo: () => void index.restore(result.trashed),
              }
            : null;
        },
      }}
      onFinished={onFinished}
    />
  );
}
