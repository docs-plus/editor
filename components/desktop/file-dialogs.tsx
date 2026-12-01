"use client";

/**
 * The desktop file dialogs (P2.8b), in the same lazy chunk as
 * `file-actions.ts`:
 * - **Import problems** (UX §5.4 "Import, some failed" and "all failed").
 * - **Daily snapshots** (UX §5.5): the days TinyDocy kept a copy of the
 *   library, and a read-only preview of this document on the chosen day.
 *   "Restore This Version" joins it in P2.9b; the preview is a static
 *   render, never a second editor.
 * - **Export with comments?** (comments §6.4, §11.10): Send a copy ›
 *   TinyDocy document strips comments unless "Include comments (12)" is
 *   ticked. Asked only when the document has threads.
 */
import type { JSONContent } from "@tiptap/core";
import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import type { DesktopFiles } from "@/lib/platform/desktop-files";

import {
  dayLabel,
  type ImportProblem,
  loadSnapshotDays,
  renderPreview,
  type SnapshotDay,
} from "./file-actions";

export function ImportProblemsDialog({
  problems,
  total,
  onClose,
}: {
  problems: readonly ImportProblem[];
  /** Files in the import. */
  total: number;
  onClose: () => void;
}) {
  const single = total === 1 && problems.length === 1;
  const title = single
    ? `“${problems[0].name}” wasn't imported.`
    : `${problems.length} of ${total} files weren't imported.`;
  const copy = () => {
    const text = problems.map((p) => `${p.name}: ${p.message}`).join("\n");
    void navigator.clipboard?.writeText(text).catch(() => undefined);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="lib-dialog dk-import-report"
        showCloseButton={false}
        data-testid="import-problems"
      >
        <DialogTitle>
          <bdi dir="auto">{title}</bdi>
        </DialogTitle>
        {single ? (
          <DialogDescription>{problems[0].message}</DialogDescription>
        ) : (
          <ul className="dk-import-problems">
            {problems.map((problem) => (
              <li key={problem.name}>
                <bdi dir="auto" className="dk-import-name">
                  {problem.name}
                </bdi>
                : {problem.message}
              </li>
            ))}
          </ul>
        )}
        <DialogFooter className="lib-dialog-footer">
          {single ? null : (
            <Button variant="outline" onClick={copy}>
              Copy List
            </Button>
          )}
          <Button autoFocus onClick={onClose}>
            OK
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The checkbox's label (§11.10 "Send a copy"). */
export function includeCommentsLabel(threads: number): string {
  return `Include comments (${threads})`;
}

export function ExportCommentsDialog({
  title,
  threads,
  onAnswer,
}: {
  title: string;
  threads: number;
  /** `true` with comments, `false` without, `null` cancelled. */
  onAnswer: (include: boolean | null) => void;
}) {
  const [include, setInclude] = useState(false);
  const boxId = useId();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onAnswer(null);
      }}
    >
      <DialogContent
        className="lib-dialog"
        showCloseButton={false}
        data-testid="export-comments"
      >
        <DialogTitle>
          <bdi dir="auto">Export “{title || "Untitled"}”</bdi>
        </DialogTitle>
        <DialogDescription>
          A copy leaves out its comments unless you include them.
        </DialogDescription>
        <label htmlFor={boxId} className="dk-export-comments">
          <input
            id={boxId}
            type="checkbox"
            checked={include}
            onChange={(event) => setInclude(event.target.checked)}
          />
          {includeCommentsLabel(threads)}
        </label>
        <DialogFooter className="lib-dialog-footer">
          <Button variant="outline" onClick={() => onAnswer(null)}>
            Cancel
          </Button>
          <Button autoFocus onClick={() => onAnswer(include)}>
            Export…
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function Preview({ day }: { day: SnapshotDay | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    if (day?.json) renderPreview(day.json, container);
    else container.replaceChildren();
  }, [day]);
  return (
    <div
      ref={ref}
      className="dk-snap-preview tiptap"
      data-testid="snapshot-preview"
      aria-label="Read-only preview"
      role="document"
    />
  );
}

export function SnapshotsDialog({
  files,
  docId,
  title,
  onClose,
  onRestore,
}: {
  files: DesktopFiles;
  docId: string;
  title: string;
  onClose: () => void;
  /**
   * Restore This Version (P2.9b, UX §5.5): the chosen day's content
   * becomes the document's again, with Undo. The dialog closes first.
   */
  onRestore?: (day: { date: string; json: JSONContent }) => void;
}) {
  const [days, setDays] = useState<SnapshotDay[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [selected, setSelected] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let cancelled = false;
    loadSnapshotDays(files, docId).then(
      (loaded) => {
        if (cancelled) return;
        setDays(loaded);
        const first = loaded.findIndex((day) => day.json && !day.unchanged);
        setSelected(Math.max(first, 0));
      },
      () => {
        if (!cancelled) setFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [files, docId]);

  const usable = (day: SnapshotDay) => day.json !== null && !day.unchanged;
  const move = (from: number, step: number) => {
    if (!days) return;
    for (let i = from + step; i >= 0 && i < days.length; i += step) {
      if (usable(days[i])) {
        setSelected(i);
        listRef.current
          ?.querySelector<HTMLElement>(`[data-index="${i}"]`)
          ?.focus();
        return;
      }
    }
  };

  const current = days?.[selected] ?? null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        className="lib-dialog dk-snap-dialog"
        showCloseButton={false}
        data-testid="snapshots-dialog"
      >
        <DialogTitle>
          <bdi dir="auto">{`Daily snapshots of “${title || "Untitled"}”`}</bdi>
        </DialogTitle>
        {failed ? (
          <p className="lib-muted">Couldn&apos;t read the daily snapshots.</p>
        ) : days === null ? (
          <p className="lib-muted" role="status">
            Reading the daily snapshots…
          </p>
        ) : days.length === 0 ? (
          <p className="lib-muted" role="status">
            No daily snapshots yet. TinyDocy takes one each day you use it.
          </p>
        ) : (
          <div className="dk-snap-body">
            <div
              ref={listRef}
              id={listId}
              className="dk-snap-days"
              role="listbox"
              aria-label="Daily snapshots"
            >
              {days.map((day, i) => {
                const note =
                  day.json === null
                    ? "(not yet created)"
                    : day.unchanged
                      ? "(no change)"
                      : null;
                return (
                  <div
                    key={day.date}
                    role="option"
                    data-index={i}
                    tabIndex={i === selected ? 0 : -1}
                    aria-selected={i === selected}
                    aria-disabled={usable(day) ? undefined : true}
                    className="dk-snap-day"
                    onClick={() => usable(day) && setSelected(i)}
                    onKeyDown={(event) => {
                      if (event.key === "ArrowDown") {
                        event.preventDefault();
                        move(i, 1);
                      } else if (event.key === "ArrowUp") {
                        event.preventDefault();
                        move(i, -1);
                      }
                    }}
                  >
                    <span>{dayLabel(day.date)}</span>
                    {note ? <span className="lib-muted"> {note}</span> : null}
                  </div>
                );
              })}
            </div>
            <Preview day={current && usable(current) ? current : null} />
          </div>
        )}
        <p className="lib-muted dk-snap-note">
          TinyDocy keeps one snapshot a day for the last 7 days.
        </p>
        <DialogFooter className="lib-dialog-footer">
          {onRestore ? (
            <>
              <Button variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button
                autoFocus
                disabled={!current || !usable(current)}
                onClick={() => {
                  if (!current?.json || current.unchanged) return;
                  onClose();
                  onRestore({ date: current.date, json: current.json });
                }}
              >
                Restore This Version
              </Button>
            </>
          ) : (
            <Button autoFocus onClick={onClose}>
              Close
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
