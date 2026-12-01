"use client";

/**
 * "Copy received" (web library §5.2 step 3, §9): a document sent from the
 * public sandbox is stored only after the person says Add. The content
 * came from another origin, and a click there isn't consent to store it
 * here. Cancel is the default button; Add is never destructive.
 */
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { entryTitle } from "@/lib/library/tree-rows";

export function copyQuestion(title: string): string {
  return `Add “${entryTitle({ title })}” to My documents?`;
}

export const COPY_EXPLANATION =
  "It becomes a private copy in this browser. Later changes in the sandbox won’t reach it.";

export function CopyDialog({
  title,
  busy,
  onAdd,
  onCancel,
}: {
  /** The title the sandbox sent: shown as text only. */
  title: string | null;
  busy: boolean;
  onAdd: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog
      open={title !== null}
      onOpenChange={(open) => {
        if (!open && !busy) onCancel();
      }}
    >
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle dir="auto">{copyQuestion(title ?? "")}</DialogTitle>
          <DialogDescription>{COPY_EXPLANATION}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button
            variant="outline"
            onClick={onCancel}
            disabled={busy}
            autoFocus
          >
            Cancel
          </Button>
          <Button onClick={onAdd} disabled={busy}>
            {busy ? "Adding…" : "Add"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
