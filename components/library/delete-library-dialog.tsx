"use client";

/**
 * **Delete my library from this browser…** (web library §6.5, W6). The one
 * place allowed to import `delete-library.ts` (`library-flag.test.ts`
 * keeps it so): the person's own, explicit delete, never the kill switch.
 *
 * - The question names how many documents go, with [Export all…] right
 *   there (when the host can export), so no typed confirmation is needed.
 * - [Delete everything] stays disabled for `DELETE_CONFIRM_DELAY_MS`,
 *   announced ("Available in 2 seconds"); it is never the default button.
 * - The dialog owns [Delete everything] and [Cancel]. The host's
 *   `onDelete` closes this tab's library connection and deletes; while
 *   another tab holds the library open, the dialog says so and waits.
 */
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { announce } from "@/lib/announce";
import type { DeleteLibraryResult } from "@/lib/platform/web/library/delete-library";
import {
  DELETE_CONFIRM_DELAY_MS,
  DELETE_ELSEWHERE_COPY,
  deleteLibraryCopy,
} from "@/lib/platform/web/library/storage-states";

/** The deleter, for the host's `onDelete` (only this module may import it). */
export {
  type DeleteLibraryResult,
  deleteLibrary,
} from "@/lib/platform/web/library/delete-library";

type Phase = "ask" | "deleting" | "blocked" | "failed";

/** Proposed copy (not in §6.5): owner to confirm. */
export const DELETE_WAITS_FOR_EXPORT_TEXT =
  "An export is running. Delete becomes available when it finishes.";

/** Proposed copy (not in §6.5): owner to confirm. */
export const DELETE_FAILED_TEXT =
  "Couldn't delete the library. Your documents are still in this browser.";

export function DeleteLibraryDialog({
  open,
  onOpenChange,
  documentCount,
  onExportAll,
  exporting = false,
  onDelete,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  documentCount: number;
  /** Absent until the host can export (W7). */
  onExportAll?: () => void;
  /** An export is running: Delete waits for it (it would close the library). */
  exporting?: boolean;
  /**
   * Closes this tab's library and deletes it; `onBlocked` fires while
   * another tab holds it open. Resolves with the outcome.
   */
  onDelete: (onBlocked: () => void) => Promise<DeleteLibraryResult>;
}) {
  const [ready, setReady] = useState(false);
  const [phase, setPhase] = useState<Phase>("ask");

  useEffect(() => {
    if (!open) return;
    setPhase("ask");
    setReady(false);
    announce(`Available in ${DELETE_CONFIRM_DELAY_MS / 1000} seconds`);
    const timer = setTimeout(() => setReady(true), DELETE_CONFIRM_DELAY_MS);
    return () => clearTimeout(timer);
  }, [open]);

  const copy = deleteLibraryCopy(documentCount);
  const busy = phase === "deleting" || phase === "blocked";

  const confirm = async () => {
    setPhase("deleting");
    const result = await onDelete(() => setPhase("blocked"));
    if (result === "failed") setPhase("failed");
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        // Once the delete has started, the dialog stays until it's done.
        if (!next && busy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent showCloseButton={false} data-testid="delete-library">
        <DialogTitle>Delete my library from this browser</DialogTitle>
        <DialogDescription>{copy.lines[0]}</DialogDescription>
        {phase === "blocked" ? (
          <p role="status" data-phase="blocked">
            {DELETE_ELSEWHERE_COPY.deleteBlocked.lines[0]}
          </p>
        ) : null}
        {exporting ? (
          <p role="status" data-phase="exporting">
            {DELETE_WAITS_FOR_EXPORT_TEXT}
          </p>
        ) : null}
        {phase === "failed" ? (
          <p role="alert" data-phase="failed">
            {DELETE_FAILED_TEXT}
          </p>
        ) : null}
        <DialogFooter>
          {onExportAll && copy.actions.includes("export_all") ? (
            <Button variant="outline" onClick={onExportAll} disabled={busy}>
              Export all…
            </Button>
          ) : null}
          <Button
            variant="destructive"
            disabled={!ready || busy || exporting}
            onClick={() => void confirm()}
          >
            Delete everything
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => onOpenChange(false)}
            autoFocus
          >
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
