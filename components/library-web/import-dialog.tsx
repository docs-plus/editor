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
import { MAX_ARCHIVE_PATH_DEPTH, ZIP_IMPORT_LIMITS } from "@/lib/archive/zip";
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
import {
  FOLDER_IMPORT_HIDDEN,
  folderImportAvailable,
} from "@/lib/platform/web/library/phone-share";
import type { WebDocSession } from "@/lib/platform/web/library/web-doc-session";

import { currentPhonePlatform } from "./phone-platform";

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
export const KEEP_FAILED_TEXT =
  "Couldn’t keep a separate copy. Your documents are unchanged; try again.";

/** Proposed copy (not in §6.4): owner to confirm. */
export const RESTORE_CONFIRM_TEXT = (title: string) =>
  `Replace the text of “${title}” with this backup? You can undo it.`;

type Phase =
  | { kind: "choose" }
  | { kind: "running"; imported: number }
  | { kind: "summary"; report: ImportReport; details: boolean }
  | { kind: "match"; matches: LineageMatch[]; confirm: boolean };

/** At most this many files are taken from a dropped folder tree. */
const MAX_DROPPED_FILES = ZIP_IMPORT_LIMITS.maxEntries;

/**
 * The files under dropped entries, with their paths relative to the
 * drop (`Backups/Documents/a.tinydoc`), as a picked folder gives them.
 * Bounded in count and depth; unreadable entries are skipped.
 */
export async function filesOfEntries(
  entries: readonly FileSystemEntry[],
): Promise<ImportFile[]> {
  const out: ImportFile[] = [];
  const walk = async (entry: FileSystemEntry, depth: number) => {
    if (out.length >= MAX_DROPPED_FILES || depth > MAX_ARCHIVE_PATH_DEPTH)
      return;
    if (entry.isFile) {
      const file = await new Promise<File | null>((resolve) =>
        (entry as FileSystemFileEntry).file(resolve, () => resolve(null)),
      );
      if (file)
        out.push({ path: entry.fullPath.replace(/^\/+/, ""), blob: file });
      return;
    }
    if (!entry.isDirectory) return;
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    for (;;) {
      // `readEntries` hands out a batch at a time until it returns none.
      const batch = await new Promise<FileSystemEntry[]>((resolve) =>
        reader.readEntries(resolve, () => resolve([])),
      );
      if (batch.length === 0) return;
      for (const child of batch) await walk(child, depth + 1);
    }
  };
  for (const entry of entries) await walk(entry, 0);
  return out;
}

export function filesOf(list: FileList | readonly File[]): ImportFile[] {
  return [...list].map((file) => ({
    path: file.webkitRelativePath || file.name,
    blob: file,
  }));
}

export type RestoreOutcome =
  | "restored"
  /** Another tab edits it: this tab's copy would be thrown away. */
  | "elsewhere"
  /** The editor didn't open in time (or the document is read-only here). */
  | "not_open"
  | "failed";

/** What each outcome tells the person (proposed copy, owner to confirm). */
export const RESTORE_TEXT: Record<RestoreOutcome, string> = {
  restored: "Restored this version. Undo takes it back.",
  elsewhere:
    "This document is being edited in another tab. Restore this version there, or choose Edit here first.",
  not_open:
    "Couldn’t restore this version: the document didn’t open for editing here.",
  failed: "Couldn’t restore this version.",
};

/**
 * Applies the backup to the open document, only where it counts: this
 * tab is its writer (or every tab writes, without Web Locks) and its
 * editor is bound, so the restore is saved and is one step the editor's
 * undo (which tracks `ySyncPluginKey`) takes back. Waits up to 10 s for
 * the editor; otherwise changes nothing and says why.
 */
async function restoreWhenOpen(
  session: WebDocSession,
  docId: string,
  state: Uint8Array,
): Promise<RestoreOutcome> {
  const handle = session.open(docId);
  try {
    const selector = `.lw-doc[data-document-id="${CSS.escape(docId)}"] .ProseMirror`;
    for (let tries = 0; tries < 100; tries++) {
      const role = session.lease(docId)?.getState().role;
      if (role === "mirror") return "elsewhere";
      const bound = document.querySelector(selector);
      const { ready, readOnlyReason } = handle.getState();
      if (ready && bound && readOnlyReason === null && role !== "pending")
        break;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const role = session.lease(docId)?.getState().role;
    if (role === "mirror") return "elsewhere";
    const { ready, readOnlyReason } = handle.getState();
    if (
      !ready ||
      readOnlyReason !== null ||
      (role !== "writer" && role !== "solo") ||
      !document.querySelector(selector)
    )
      return "not_open";
    restoreVersion(handle.doc, state, ySyncPluginKey);
    await handle.flush();
    return "restored";
  } catch {
    return "failed";
  } finally {
    handle.release();
  }
}

export function ImportDialog({
  db,
  session,
  initialFiles,
  initialEntries,
  onOpenDocument,
  onClose,
}: {
  db: LibraryDb;
  session: WebDocSession;
  /** Files dropped on the library: the import starts at once. */
  initialFiles?: ImportFile[] | null;
  /** Dropped files and folders (`webkitGetAsEntry`), walked here. */
  initialEntries?: FileSystemEntry[] | null;
  onOpenDocument: (id: string) => void;
  onClose: () => void;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: "choose" });
  const [keeping, setKeeping] = useState(false);
  const controller = useRef<AbortController | null>(null);
  const filesInput = useRef<HTMLInputElement>(null);
  const folderInput = useRef<HTMLInputElement>(null);
  // Folder import is hidden on iOS, iPadOS and Android (by platform).
  const [folders] = useState(() =>
    folderImportAvailable(currentPhonePlatform()),
  );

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
    else if (initialEntries?.length)
      void filesOfEntries(initialEntries).then(run);
  }, [initialFiles, initialEntries, run]);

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
              {folders
                ? "TinyDocy documents (.tinydoc), Markdown, text, a backup zip or a backup folder. You can also drop files on My documents."
                : "TinyDocy documents (.tinydoc), Markdown, text or a backup zip."}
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
            {folders ? (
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
            ) : (
              // Phones and tablets have no folder picker (§2, §7, M24).
              <p className="text-muted-foreground text-sm">
                {FOLDER_IMPORT_HIDDEN}
              </p>
            )}
            <DialogFooter className="flex-wrap">
              {folders ? (
                <Button
                  variant="outline"
                  onClick={() => folderInput.current?.click()}
                >
                  Choose a folder…
                </Button>
              ) : null}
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
                        (outcome) => announce(RESTORE_TEXT[outcome]),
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
                    disabled={keeping}
                    onClick={() => {
                      setKeeping(true);
                      keepAsSeparateCopy(db, match)
                        .then((id) => {
                          announce("Kept as a separate copy.");
                          if (phase.matches.length === 1) onOpenDocument(id);
                          nextMatch(phase.matches);
                        })
                        .catch(() => announce(KEEP_FAILED_TEXT))
                        .finally(() => setKeeping(false));
                    }}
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
