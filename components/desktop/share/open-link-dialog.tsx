"use client";

/**
 * File › Open Link… (P4.5): paste a TinyDocy link you were sent and join
 * the live document. Main parses the link, asks before joining (a native
 * dialog) and explains any refusal, so this dialog only collects the text
 * and opens the document main answers. Loaded on demand.
 */
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";

/** What the dialog does with main's answer. */
export function joinOutcome(
  result: Awaited<ReturnType<TinydocyBridge["invoke"]>>,
): { open: string } | { close: true } | { stay: string | null } {
  if (result.ok) return { open: (result.value as { docId: string }).docId };
  switch (result.error.code) {
    // Main already said why in a native dialog: let them fix the paste.
    case "invalid_argument":
      return { stay: null };
    case "rate_limited":
      return { stay: "Too many links at once. Try again in a moment." };
    default:
      return { close: true };
  }
}

export function OpenLinkDialog({
  bridge,
  onOpen,
  onClose,
}: {
  bridge: TinydocyBridge;
  onOpen: (docId: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const inputId = useId();

  const submit = async () => {
    const url = text.trim();
    if (!url || busy) return;
    setBusy(true);
    setProblem(null);
    try {
      const outcome = joinOutcome(await bridge.invoke("share.join", { url }));
      if ("open" in outcome) {
        onClose();
        onOpen(outcome.open);
      } else if ("close" in outcome) onClose();
      else setProblem(outcome.stay);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="lib-dialog" showCloseButton={false}>
        <form
          className="grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="grid gap-2">
            <DialogTitle>Open Link</DialogTitle>
            <DialogDescription>
              Paste a link to a live document someone shared with you.
            </DialogDescription>
          </div>
          <label htmlFor={inputId} className="sr-only">
            Link
          </label>
          <Input
            id={inputId}
            autoFocus
            spellCheck={false}
            autoComplete="off"
            placeholder="https://tiny.docs.plus/s/…"
            value={text}
            maxLength={4096}
            onChange={(event) => setText(event.target.value)}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${inputId}-problem` : undefined}
          />
          {problem ? (
            <p id={`${inputId}-problem`} role="alert" className="text-sm">
              {problem}
            </p>
          ) : null}
          <DialogFooter className="lib-dialog-footer">
            <Button type="button" variant="outline" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || text.trim() === ""}>
              Open
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
