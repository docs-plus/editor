"use client";

/**
 * **Import…** for the web library (web library §6.4, W7), a lazy chunk:
 * choose files (`.tinydoc`, `.md`, `.txt`, a backup zip) or a folder
 * (`webkitdirectory`), or drop files on the library; the import runs with
 * [Cancel]; the summary says how many documents came in ("Imported 118
 * documents. 2 files couldn't be read." [Show details]); then each backup
 * of a document already here gets the lineage dialog: "This is a backup
 * of "Q4 plan" from 12 Nov." [Open current] [Restore this version…]
 * [Keep as separate copy].
 *
 * The import itself is `importIntoLibrary` (untrusted input, the capped
 * zip reader, the import converter in a worker); Restore this version is
 * `restoreVersion`, one forward edit the editor's undo takes back.
 */
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { announce } from "@/lib/announce";
import { createImportConverter } from "@/lib/import/convert-client";
import { restoreVersion } from "@/lib/import/restore-version";
import { IdbBlobStore } from "@/lib/platform/web/library/idb-blob-store";
import {
  type ImportFile,
  type ImportProblem,
  type ImportReport,
  importIntoLibrary,
  importSummaryText,
  keepAsSeparateCopy,
  LINEAGE_ACTIONS,
  type LineageMatch,
  lineageDialogText,
} from "@/lib/platform/web/library/import-library";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import type { WebDocSession } from "@/lib/platform/web/library/web-doc-session";

/** What the picker offers; the import decides what it can read. */
const ACCEPT = ".tinydoc,.md,.markdown,.txt,.zip";

/** Why a file couldn't be read, as the details list says it. */
export const PROBLEM_TEXT: Record<ImportProblem["reason"], string> = {
  unsupported: "not a file TinyDocy can import",
  too_large: "too large",
  corrupt: "damaged or not a TinyDocy file",
  too_new: "made with a newer version of TinyDocy",
  too_slow: "took too long to read",
  unreadable: "couldn't be read",
  unsafe_path: "has an unsafe name",
  missing_file: "missing from the backup",
};

/** Proposed copy (not in §6.4): owner to confirm. */
export const RESTORE_CONFIRM_TEXT = (title: string) =>
  `Replace the text of “${title}” with this backup? You can undo it.`;

type Phase =
  | { kind: "choose" }
  | { kind: "running"; imported: number }
  | { kind: "summary"; report: ImportReport; details: boolean }
  | { kind: "match"; matches: LineageMatch[]; confirm: boolean };

export function filesOf(list: FileList | readonly File[]): ImportFile[] {
  return [...list].map((file) => ({
    path: file.webkitRelativePath || file.name,
    blob: file,
  }));
}

/** Waits for the editor of `docId` to bind, then applies the backup. */
async function restoreWhenOpen(
  session: WebDocSession,
  docId: string,
  state: Uint8Array,
): Promise<boolean> {
  const handle = session.open(docId);
  try {
    // The editor's undo manager tracks `ySyncPluginKey`: wait until the
    // editor shows, so the restore is one step it can take back.
    for (let tries = 0; tries < 100; tries++) {
      const ready = handle.getState().ready;
      const bound = document.querySelector(
        `.lw-doc[data-document-id="${docId}"] .ProseMirror`,
      );
      if (ready && bound) break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!handle.getState().ready) return false;
    restoreVersion(handle.doc, state, ySyncPluginKey);
    await handle.flush();
    return true;
  } catch {
    return false;
  } finally {
    handle.release();
  }
}

export function ImportDialog({
  db,
  session,
  initialFiles,
  onOpenDocument,
  onClose,
}: {
  db: LibraryDb;
  session: WebDocSession;
  /** Files dropped on the library: the import starts at once. */
  initialFiles?: ImportFile[] | null;
  onOpenDocument: (id: string) => void;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: "choose" });
  const controller = useRef<AbortController | null>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);

  const run = useCallback(
    async (files: ImportFile[]) => {
      if (files.length === 0 || controller.current) return;
      const abort = new AbortController();
      controller.current = abort;
      setPhase({ kind: "running", imported: 0 });
      const converter = createImportConverter();
      let report: ImportReport | null = null;
      try {
        report = await importIntoLibrary({
          library: db,
          blobs: new IdbBlobStore({ library: db }),
          files,
          converter,
          signal: abort.signal,
          onProgress: (imported) => setPhase({ kind: "running", imported }),
        });
      } catch (error) {
        if ((error as { name?: string }).name !== "AbortError") {
          report = {
            imported: 0,
            docIds: [],
            failed: files.map((file) => ({
              path: file.path,
              reason: "unreadable" as const,
            })),
            matches: [],
            images: 0,
            restored: 0,
          };
        }
      } finally {
        converter.dispose();
        controller.current = null;
      }
      if (!report) {
        onClose();
        return;
      }
      announce(importSummaryText(report));
      setPhase({ kind: "summary", report, details: false });
    },
    [db, onClose],
  );

  useEffect(() => {
    if (initialFiles?.length) void run(initialFiles);
  }, [initialFiles, run]);

  const nextMatch = (matches: LineageMatch[]) => {
    const rest = matches.slice(1);
    if (rest.length === 0) onClose();
    else setPhase({ kind: "match", matches: rest, confirm: false });
  };

  const busy = phase.kind === "running";
  const match = phase.kind === "match" ? phase.matches[0] : null;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (open) return;
        if (busy) controller.current?.abort();
        else if (phase.kind === "match") nextMatch(phase.matches);
        else onClose();
      }}
    >
      <DialogContent
        data-testid="import-dialog"
        showCloseButton={!busy}
        // Three lineage actions side by side, wrapping on a phone.
        className="sm:max-w-lg"
      >
        {phase.kind === "choose" ? (
          <>
            <DialogTitle>Import</DialogTitle>
            <DialogDescription>
              TinyDocy documents (.tinydoc), Markdown, text, a backup zip or a
              backup folder. You can also drop files on My documents.
            </DialogDescription>
            <input
              ref={filesInput}
              type="file"
              multiple
              accept={ACCEPT}
              hidden
              data-testid="import-files"
              onChange={(event) => {
                if (event.target.files) void run(filesOf(event.target.files));
              }}
            />
            <input
              ref={folderInput}
              type="file"
              hidden
              data-testid="import-folder"
              {...{ webkitdirectory: "", directory: "" }}
              onChange={(event) => {
                if (event.target.files) void run(filesOf(event.target.files));
              }}
            />
            <DialogFooter className="flex-wrap">
              <Button
                variant="outline"
                onClick={() => folderInput.current?.click()}
              >
                Choose a folder…
              </Button>
              <Button onClick={() => filesInput.current?.click()}>
                Choose files…
              </Button>
            </DialogFooter>
          </>
        ) : null}

        {phase.kind === "running" ? (
          <>
            <DialogTitle>Importing</DialogTitle>
            <p role="status" aria-live="polite">
              {phase.imported === 0
                ? "Reading the files…"
                : `Imported ${phase.imported} so far…`}
            </p>
            <DialogFooter className="flex-wrap">
              <Button
                variant="outline"
                onClick={() => controller.current?.abort()}
              >
                Cancel
              </Button>
            </DialogFooter>
          </>
        ) : null}

        {phase.kind === "summary" ? (
          <>
            <DialogTitle>Import finished</DialogTitle>
            <p role="status">{importSummaryText(phase.report)}</p>
            {phase.details ? (
              <ul className="lw-import-details" data-testid="import-details">
                {phase.report.failed.map((problem) => (
                  <li key={`${problem.path}:${problem.reason}`}>
                    <span dir="auto">{problem.path}</span>:{" "}
                    {PROBLEM_TEXT[problem.reason]}
                  </li>
                ))}
              </ul>
            ) : null}
            <DialogFooter className="flex-wrap">
              {phase.report.failed.length > 0 && !phase.details ? (
                <Button
                  variant="outline"
                  onClick={() => setPhase({ ...phase, details: true })}
                >
                  Show details
                </Button>
              ) : null}
              <Button
                onClick={() => {
                  const { matches, docIds } = phase.report;
                  if (matches.length > 0) {
                    setPhase({ kind: "match", matches, confirm: false });
                    return;
                  }
                  onClose();
                  if (docIds.length === 1) onOpenDocument(docIds[0]);
                }}
              >
                {phase.report.matches.length > 0 ? "Next" : "Done"}
              </Button>
            </DialogFooter>
          </>
        ) : null}

        {match && phase.kind === "match" ? (
          <>
            <DialogTitle>Already in My documents</DialogTitle>
            <DialogDescription dir="auto">
              {phase.confirm
                ? RESTORE_CONFIRM_TEXT(match.existing.title || "Untitled")
                : lineageDialogText(match)}
            </DialogDescription>
            <DialogFooter className="flex-wrap">
              {phase.confirm ? (
                <>
                  <Button
                    variant="outline"
                    onClick={() => setPhase({ ...phase, confirm: false })}
                  >
                    Cancel
                  </Button>
                  <Button
                    onClick={() => {
                      const { id } = match.existing;
                      onOpenDocument(id);
                      void restoreWhenOpen(session, id, match.file.state).then(
                        (done) =>
                          announce(
                            done
                              ? "Restored this version. Undo takes it back."
                              : "Couldn’t restore this version.",
                          ),
                      );
                      nextMatch(phase.matches);
                    }}
                  >
                    Restore
                  </Button>
                </>
              ) : (
                <>
                  <Button
                    variant="outline"
                    onClick={() => {
                      onOpenDocument(match.existing.id);
                      nextMatch(phase.matches);
                    }}
                  >
                    {LINEAGE_ACTIONS.openCurrent}
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => setPhase({ ...phase, confirm: true })}
                  >
                    {LINEAGE_ACTIONS.restore}
                  </Button>
                  <Button
                    onClick={() =>
                      void keepAsSeparateCopy(db, match).then((id) => {
                        announce("Kept as a separate copy.");
                        if (phase.matches.length === 1) onOpenDocument(id);
                        nextMatch(phase.matches);
                      })
                    }
                  >
                    {LINEAGE_ACTIONS.keepCopy}
                  </Button>
                </>
              )}
            </DialogFooter>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
