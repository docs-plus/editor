"use client";

/**
 * Settings › Page: "N documents have their own width. [Reset them]"
 * (preferences design §4.3, §4.6, §5.8). Shown only when at least one
 * document keeps a width of its own. Reset clears them all in one
 * transaction, says so on the pill with Undo, and main tells every open
 * document window. The count is read when the pane shows and whenever
 * the Settings window comes forward (a document window may have changed
 * one meanwhile).
 */
import { useCallback, useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import { announce } from "@/lib/announce";

const bridge = (): TinydocyBridge | null =>
  (window as { tinydocy?: TinydocyBridge }).tinydocy ?? null;

const documents = (count: number) =>
  count === 1 ? "1 document" : `${count} documents`;

/** "3 documents have their own width." (§4.6) */
export const ownWidthLine = (count: number) =>
  `${documents(count)} ${count === 1 ? "has its" : "have their"} own width.`;

/** The pill after Reset them (§4.6). */
export const resetPill = (count: number) =>
  `${documents(count)} now use${count === 1 ? "s" : ""} your default width.`;

export function DocWidthsRow() {
  const [count, setCount] = useState(0);
  /** A reset or its Undo is in flight: Reset them waits (a double click). */
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(() => {
    const desktop = bridge();
    if (!desktop) return;
    void desktop.invoke("view.widthCount", {}).then((result) => {
      if (result.ok) setCount(result.value?.count ?? 0);
    });
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [refresh]);

  if (count === 0) return null;

  const reset = async () => {
    const desktop = bridge();
    if (!desktop || busy) return;
    setBusy(true);
    const result = await desktop
      .invoke("view.resetWidths", {})
      .finally(() => setBusy(false));
    refresh();
    if (!result.ok) {
      announce("Couldn’t reset the documents’ widths.");
      return;
    }
    announce(resetPill(result.value?.count ?? 0), {
      done: true,
      action: {
        label: "Undo",
        run: () => {
          setBusy(true);
          void desktop
            .invoke("view.undoResetWidths", {})
            .finally(() => setBusy(false))
            .then(refresh);
        },
      },
    });
  };

  return (
    <div className="st-doc-widths">
      <p className="st-hint">{ownWidthLine(count)}</p>
      <Button variant="outline" size="sm" disabled={busy} onClick={reset}>
        Reset them
      </Button>
    </div>
  );
}
