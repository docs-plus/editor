"use client";

/**
 * File › Export All…'s progress in this window (UX §5.4: "determinate
 * progress in the pill, then a summary"): a sticky pill, styled like the
 * status pill and in its place, with a progress bar, "Exporting 37 of
 * 214…" and Cancel, while main exports; then the summary through
 * `announce()` with Show in Finder. Desktop only: the status pill itself
 * (and the web's editor chunk) is unchanged.
 *
 * One pill at a time (UX §6.1): the start is spoken from a polite region
 * inside this pill, not as a second pill; the end is the summary pill.
 * The bar's value is there for anyone who looks for it.
 */
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import type { ExportStatus } from "@/desktop/shared/ipc-contract";
import { announce } from "@/lib/announce";

import { exportLine, revealLabel } from "./file-words";
import type { WindowChrome } from "./window-chrome";

export function ExportPill({
  chrome,
}: {
  chrome: WindowChrome | null | undefined;
}) {
  const [status, setStatus] = useState<ExportStatus | null>(null);
  const following = useRef(false);
  /** Filled after mount, so the region speaks it once. */
  const [spoken, setSpoken] = useState("");
  const running = status?.running ?? false;
  useEffect(() => {
    setSpoken(running ? "Exporting all documents…" : "");
  }, [running]);

  useEffect(
    () =>
      chrome?.onExportProgress?.((next) => {
        if (next.running && !following.current) following.current = true;
        if (!next.running && following.current && next.result) {
          following.current = false;
          const line = exportLine(next);
          if (line)
            announce(line, {
              done: next.result.outcome === "done",
              ...(next.result.exported > 0 && chrome.showExport
                ? {
                    action: {
                      label: revealLabel(),
                      run: () => chrome.showExport?.(),
                    },
                  }
                : {}),
            });
        }
        setStatus(next);
      }),
    [chrome],
  );

  if (!chrome || !status?.running) return null;
  const line = exportLine(status) ?? "Preparing the export…";
  return (
    <div
      data-export-pill=""
      className="dk-export-pill flex items-center gap-2 rounded-lg border border-border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md forced-colors:border-[CanvasText] forced-colors:bg-[Canvas] forced-colors:text-[CanvasText]"
    >
      <span className="sr-only" role="status" aria-live="polite">
        {spoken}
      </span>
      <span className="min-w-0 flex-1" aria-hidden="true">
        {line}
      </span>
      <progress
        className="dk-export-progress"
        aria-label="Export all"
        max={Math.max(1, status.total)}
        value={status.done}
      />
      <Button
        type="button"
        variant="ghost"
        size="xs"
        aria-label="Cancel export"
        onClick={() => chrome.cancelExport?.()}
      >
        Cancel
      </Button>
    </div>
  );
}
