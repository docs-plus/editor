"use client";

/**
 * The import sheets and the progress pill (IM1; onboarding design §5.2,
 * §5.3), shared by the desktop window and the web library. Native-sheet
 * semantics come from `components/ui/dialog` (a `dialog` with its title
 * and description); every string comes from `lib/import/report.ts`.
 */
import "./import.css";

import { useEffect, useId, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  cancelledLines,
  type ImportReport,
  type PreflightCounts,
  preflightLines,
  reportLines,
  reportText,
} from "@/lib/import/report";

function Sheet({
  testId,
  title,
  description,
  children,
  footer,
  onDismiss,
}: {
  testId: string;
  title: string;
  description?: string;
  children?: React.ReactNode;
  footer: React.ReactNode;
  onDismiss: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onDismiss();
      }}
    >
      <DialogContent
        className="lib-dialog imp-sheet"
        showCloseButton={false}
        data-testid={testId}
      >
        <DialogTitle>
          <bdi dir="auto">{title}</bdi>
        </DialogTitle>
        {description ? (
          <DialogDescription>
            <bdi dir="auto">{description}</bdi>
          </DialogDescription>
        ) : null}
        {children}
        <DialogFooter className="lib-dialog-footer">{footer}</DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** §5.2 "Preflight": what will happen, before anything is written. */
export function PreflightSheet({
  counts,
  onCancel,
  onImport,
}: {
  counts: PreflightCounts;
  onCancel: () => void;
  onImport: (reimport: boolean) => void;
}) {
  const lines = preflightLines(counts);
  const [again, setAgain] = useState(false);
  const checkId = useId();
  return (
    <Sheet
      testId="import-preflight"
      title={lines.title}
      description={lines.message}
      onDismiss={onCancel}
      footer={
        <>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button autoFocus onClick={() => onImport(again)}>
            Import
          </Button>
        </>
      }
    >
      <ul className="imp-list">
        {lines.bullets.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
      {lines.duplicates ? (
        <div className="imp-again">
          <label htmlFor={checkId}>
            <input
              id={checkId}
              type="checkbox"
              checked={again}
              onChange={(event) => setAgain(event.target.checked)}
            />{" "}
            {lines.duplicates}
          </label>
          <p className="lib-muted">{lines.duplicatesNote}</p>
        </div>
      ) : null}
    </Sheet>
  );
}

/** §5.2 "Done with notes": what changed and what wasn't imported. */
export function ReportSheet({
  report,
  onShowFolder,
  onClose,
}: {
  report: ImportReport;
  onShowFolder?: () => void;
  onClose: () => void;
}) {
  const { title, changed, notImported } = reportLines(report);
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard
      ?.writeText(reportText(report))
      .then(() => setCopied(true))
      .catch(() => undefined);
  };
  return (
    <Sheet
      testId="import-report"
      title={title}
      onDismiss={onClose}
      footer={
        <>
          <Button variant="outline" onClick={copy}>
            {copied ? "Copied" : "Copy Report"}
          </Button>
          {onShowFolder ? (
            <Button variant="outline" onClick={onShowFolder}>
              Show Folder
            </Button>
          ) : null}
          <Button autoFocus onClick={onClose}>
            OK
          </Button>
        </>
      }
    >
      <div className="imp-report">
        {changed.length > 0 ? (
          <>
            <p>Some things were changed to fit TinyDocy:</p>
            <ul className="imp-list">
              {changed.map((line) => (
                <li key={line}>
                  <bdi dir="auto">{line}</bdi>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {notImported.length > 0 ? (
          <>
            <p>Not imported:</p>
            <ul className="imp-list">
              {notImported.map((line) => (
                <li key={line}>
                  <bdi dir="auto">{line}</bdi>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </Sheet>
  );
}

/** §5.2 "Cancelled" (and an import stopped by the disk or the library). */
export function CancelledSheet({
  report,
  reason,
  onTrash,
  onKeep,
}: {
  report: ImportReport;
  /** Why it stopped, when it wasn't Cancel. */
  reason?: string;
  onTrash: () => void;
  onKeep: () => void;
}) {
  const lines = cancelledLines(report);
  const nothing = report.imported.length === 0;
  return (
    <Sheet
      testId="import-cancelled"
      title={reason ?? lines.title}
      description={lines.message}
      onDismiss={onKeep}
      footer={
        nothing ? (
          <Button autoFocus onClick={onKeep}>
            OK
          </Button>
        ) : (
          <>
            <Button variant="outline" onClick={onTrash}>
              Move Them to Trash
            </Button>
            <Button autoFocus onClick={onKeep}>
              Keep Them
            </Button>
          </>
        )
      }
    />
  );
}

/** A one-button sheet: refusals, "Nothing to import", read-only library. */
export function NoticeSheet({
  testId,
  title,
  message,
  onClose,
}: {
  testId: string;
  title: string;
  message: string;
  onClose: () => void;
}) {
  return (
    <Sheet
      testId={testId}
      title={title}
      description={message}
      onDismiss={onClose}
      footer={
        <Button autoFocus onClick={onClose}>
          OK
        </Button>
      }
    />
  );
}

/** §5.2 "Already imported, single file". */
export function AlreadyImportedSheet({
  title,
  message,
  onOpen,
  onImportAgain,
  onClose,
}: {
  title: string;
  message: string;
  onOpen: () => void;
  onImportAgain: () => void;
  onClose: () => void;
}) {
  return (
    <Sheet
      testId="import-already"
      title={title}
      description={message}
      onDismiss={onClose}
      footer={
        <>
          <Button variant="outline" onClick={onImportAgain}>
            Import Again
          </Button>
          <Button autoFocus onClick={onOpen}>
            Open It
          </Button>
        </>
      }
    />
  );
}

/** Announce at the start, every 25 % and at the end (§5.3), never per file. */
function milestone(done: number, total: number): number {
  if (total <= 0) return 0;
  return Math.floor((done / total) * 4);
}

/**
 * The sticky pill (§5.2 "Scanning", "Importing"): shown after 400 ms, with
 * a determinate bar while importing and Cancel. Never takes focus.
 */
export function ProgressPill({
  text,
  done,
  total,
  onCancel,
}: {
  text: string;
  /** Null while scanning (indeterminate). */
  done: number | null;
  total: number;
  onCancel: () => void;
}) {
  const [shown, setShown] = useState(false);
  const [spoken, setSpoken] = useState(text);
  const stage = useRef(-1);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), 400);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    const next = done === null ? 0 : milestone(done, total);
    if (next !== stage.current) {
      stage.current = next;
      setSpoken(text);
    }
  }, [done, total, text]);
  if (!shown) return null;
  return (
    <div className="imp-pill" data-testid="import-progress" data-roving-skip="">
      <span className="imp-pill-text" aria-hidden="true">
        {text}
      </span>
      <span className="sr-only" role="status" aria-live="polite">
        {spoken}
      </span>
      {done !== null ? (
        <div
          className="imp-bar"
          role="progressbar"
          aria-label="Import progress"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done}
          aria-valuetext={`${done} of ${total}`}
        >
          <div
            className="imp-bar-fill"
            style={{ width: `${total ? (done / total) * 100 : 0}%` }}
          />
        </div>
      ) : null}
      <Button type="button" variant="ghost" size="xs" onClick={onCancel}>
        Cancel
      </Button>
    </div>
  );
}
