"use client";

/**
 * Settings › Storage (UX §7; preferences design §4.1): where the library
 * is, the readable backup folder (plan §3.2: a `.md` and `.tinydoc` of
 * each document, rewritten when it changes) and the daily snapshots
 * (D-A6), the Local release's restore points. "Back up now" brings the
 * folder up to date and takes today's snapshot at once; the pane follows
 * both until they land. A single document is restored from its Document
 * menu (UX §5.5).
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { dayLabel, revealLabel } from "@/components/desktop/file-words";
import { Button } from "@/components/ui/button";
import type {
  BackupCloud,
  BackupProblem,
  BackupStatus,
  ExportStatus,
  RestoreFailure,
  RestoreReport,
  TinydocyBridge,
} from "@/desktop/shared/ipc-contract";
import { announce } from "@/lib/announce";

import { SettingRow } from "../controls";

/** Polls while a copy runs, at this interval. */
const POLL_MS = 1000;
/** A spinner only after this long (UX §7 "Back up now"). */
const SPINNER_AFTER_MS = 400;

/** The snapshot status line. */
export function snapshotLine(status: BackupStatus, now = new Date()): string {
  if (status.running) return "Taking a snapshot…";
  if (status.copies === 0 || !status.lastCopy)
    return "No daily snapshots yet. TinyDocy takes one each day you use it.";
  const day = dayLabel(status.lastCopy, now);
  // "Today" and "Yesterday" read lower-case mid-sentence; a date doesn't.
  const when = /^(Today|Yesterday)$/.test(day) ? day.toLowerCase() : day;
  const kept = `${status.copies} kept · last taken ${when}.`;
  return status.failed
    ? `${kept} The last snapshot couldn't be taken; TinyDocy tries again soon.`
    : kept;
}

/** "today, 09:12", "yesterday, 18:40" or "Wed 12 Nov, 09:12". */
export function backupTime(at: number, now = new Date()): string {
  const date = new Date(at);
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = dayLabel(
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    now,
  );
  const time = date.toLocaleTimeString(undefined, {
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${/^(Today|Yesterday)$/.test(day) ? day.toLowerCase() : day}, ${time}`;
}

const PROBLEM_REASONS: Record<BackupProblem, string> = {
  permission: "TinyDocy isn't allowed to write to this folder.",
  disk_full: "The disk is full.",
  missing:
    "The folder can't be found, or it isn't the one TinyDocy was backing up to. If it's back, choose it again with Change Folder….",
  unsafe:
    "Its Deleted or assets folder links to somewhere else, so TinyDocy won't write there.",
  unavailable: "TinyDocy couldn't read the library.",
};

/** The backup folder's status line (UX §5.1 "Backups failing"). */
export function backupLine(status: BackupStatus, now = new Date()): string {
  const last =
    status.lastBackup === null
      ? null
      : `Last backup: ${backupTime(status.lastBackup, now)}.`;
  if (status.backupProblem) {
    const reason = PROBLEM_REASONS[status.backupProblem];
    return [
      `Backups aren't being written to ${status.backupFolder}. Your documents are safe in the library.`,
      last,
      `Reason: ${reason}`,
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (status.backupRunning) return "Backing up…";
  return last ?? "No backup yet. TinyDocy writes one in a minute or two.";
}

const CLOUD_NAMES: Record<BackupCloud, string | null> = {
  icloud: "iCloud Drive",
  onedrive: "OneDrive",
  dropbox: "Dropbox",
  google_drive: "Google Drive",
  box: "Box",
  other: null,
};

/** "Backups in this folder will also be copied to iCloud Drive." (UX §5.1) */
export function cloudNote(cloud: BackupCloud | null): string | null {
  if (!cloud) return null;
  const name = CLOUD_NAMES[cloud];
  return name
    ? `Backups in this folder will also be copied to ${name}.`
    : "Backups in this folder will also be copied by your sync app.";
}

const FAILURE_WORDS: Record<RestoreFailure, string> = {
  unsupported: "not a TinyDocy backup",
  unreadable: "couldn't be read",
  damaged: "damaged",
  too_new: "made with a newer TinyDocy",
  too_large: "too large",
};

const documents = (n: number) => `${n} document${n === 1 ? "" : "s"}`;

/**
 * What Restore from backup… did (UX §5.1's reinstall copy). Never the
 * words of a single document's Restore This Version (UX §5.5).
 */
export function restoreLine(report: RestoreReport): string {
  const { restored, existing, inTrash, failed } = report;
  const total = restored + existing + inTrash + failed.length;
  const parts: string[] = [];
  if (failed.length > 0) {
    parts.push(
      restored > 0
        ? `${restored} of ${documents(total - existing - inTrash)} were restored.`
        : "Nothing was restored.",
    );
    const list = failed
      .map(({ name, reason }) => `${name} (${FAILURE_WORDS[reason]})`)
      .join(", ");
    parts.push(
      `${failed.length === 1 ? "1 backup file" : `${failed.length} backup files`} couldn't be restored: ${list}.`,
    );
  } else if (restored > 0) {
    parts.push(`Restored ${documents(restored)} from your backup.`);
  }
  if (existing > 0)
    parts.push(
      restored === 0 && failed.length === 0 && inTrash === 0
        ? existing === 1
          ? "This document is already in your library, so nothing was restored."
          : "These documents are already in your library, so nothing was restored."
        : existing === 1
          ? "1 was already in your library and was left as it is."
          : `${existing} were already in your library and were left as they are.`,
    );
  if (report.imagesMissing.length > 0)
    parts.push(
      `Some images couldn't be restored: ${report.imagesMissing
        .map(({ name, count }) => `${name} (${count})`)
        .join(", ")}.`,
    );
  if (inTrash > 0)
    parts.push(
      inTrash === 1
        ? "1 is in the Trash. Restore it from there."
        : `${inTrash} are in the Trash. Restore them from there.`,
    );
  return parts.join(" ");
}

/** The brake's note: files kept in place when many documents went at once. */
export function heldNote(held: number): string | null {
  if (held === 0) return null;
  const files =
    held === 1
      ? "1 document is gone from the library, but its backup files were kept in place"
      : `${held} documents are gone from the library, but their backup files were kept in place`;
  return `${files} because many went at once. TinyDocy moves them to Deleted after a few more backups if nothing else goes missing.`;
}

/** Export all's progress or result line (UX §5.4). */
export function exportLine(status: ExportStatus): string | null {
  if (status.running)
    return status.total === 0
      ? "Preparing the export…"
      : `Exporting ${status.done} of ${status.total}…`;
  const result = status.result;
  if (!result) return null;
  const where = status.folder ?? "the folder you chose";
  if (result.outcome === "failed")
    return `Couldn't export to ${where}. Reason: ${PROBLEM_REASONS[result.problem ?? "unavailable"]}`;
  if (result.outcome === "cancelled")
    return `Export stopped. ${result.exported} of ${documents(result.total)} were exported to ${where}.`;
  const markdown =
    result.markdownFailed > 0
      ? ` ${documents(result.markdownFailed)} couldn't be written as Markdown; ${result.markdownFailed === 1 ? "its .tinydoc file is" : "their .tinydoc files are"} there.`
      : "";
  const failed =
    result.failed > 0
      ? ` ${documents(result.failed)} couldn't be written at all.`
      : "";
  const skipped =
    result.skipped > 0
      ? ` ${documents(result.skipped)} ${result.skipped === 1 ? "was" : "were"} deleted while exporting.`
      : "";
  return `Exported ${documents(result.exported)} to ${where}.${markdown}${failed}${skipped}`;
}

/** Polls a running export at this interval (determinate progress). */
const EXPORT_POLL_MS = 250;

const IDLE_EXPORT: ExportStatus = {
  running: false,
  done: 0,
  total: 0,
  folder: null,
  result: null,
};

const isBusy = (status: BackupStatus | null) =>
  Boolean(status && (status.running || status.backupRunning));

export function StoragePane({ bridge }: { bridge: TinydocyBridge }) {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [spinner, setSpinner] = useState(false);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<"idle" | "busy" | "spinner">(
    "idle",
  );
  const [restoreResult, setRestoreResult] = useState<string | null>(null);
  const [exporting, setExporting] = useState<ExportStatus | null>(null);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportSpinner, setExportSpinner] = useState(false);

  // Replies can arrive out of order: only the newest request's answer counts.
  const exportSeq = useRef(0);
  const refreshExport = useCallback(async () => {
    const seq = ++exportSeq.current;
    const result = await bridge.invoke("backup.exportStatus", {});
    if (seq !== exportSeq.current) return null;
    // A failed first answer still enables Export all… (as idle).
    if (result.ok) setExporting(result.value);
    else setExporting((now) => now ?? IDLE_EXPORT);
    return result.ok ? result.value : null;
  }, [bridge]);

  useEffect(() => {
    // An export started earlier keeps running while Settings is closed.
    void refreshExport();
  }, [refreshExport]);

  const exportRunning = exporting?.running ?? false;
  useEffect(() => {
    if (!exportRunning) return;
    let live = true;
    let timer = 0;
    const spin = window.setTimeout(
      () => setExportSpinner(true),
      SPINNER_AFTER_MS,
    );
    // One request at a time: the next poll waits for the last answer.
    const poll = () => {
      timer = window.setTimeout(async () => {
        const next = await refreshExport();
        if (live && (next === null || next.running)) poll();
      }, EXPORT_POLL_MS);
    };
    poll();
    return () => {
      live = false;
      window.clearTimeout(spin);
      window.clearTimeout(timer);
      setExportSpinner(false);
    };
  }, [exportRunning, refreshExport]);

  // The summary is announced once, when an export this pane saw running ends.
  const followed = useRef(false);
  useEffect(() => {
    if (!exporting) return;
    if (exporting.running) {
      followed.current = true;
      return;
    }
    if (!followed.current || !exporting.result) return;
    followed.current = false;
    const line = exportLine(exporting);
    if (line) announce(line, { done: exporting.result.outcome === "done" });
  }, [exporting]);
  const waiting = useRef(false);
  const lineId = useId();
  const backupLineId = useId();

  const refresh = useCallback(async () => {
    const result = await bridge.invoke("backup.status", {});
    if (result.ok) setStatus(result.value);
    return result.ok ? result.value : null;
  }, [bridge]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Back up now ended (it may end before the first status check). */
  const settle = useCallback((next: BackupStatus | null) => {
    if (!next || isBusy(next) || !waiting.current) return;
    waiting.current = false;
    setSpinner(false);
    // The one announcement: the status lines aren't live regions.
    const failed = next.failed || next.backupProblem !== null;
    announce(
      next.backupProblem
        ? "Backups aren't being written. Your documents are safe."
        : next.failed
          ? "The snapshot couldn't be taken. TinyDocy tries again soon."
          : "Backed up.",
      { done: !failed },
    );
  }, []);

  // Follow a running backup until it lands, then say so.
  const busy = isBusy(status);
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => {
      void refresh().then(settle);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [busy, refresh, settle]);

  const backUpNow = async () => {
    waiting.current = true;
    const spin = window.setTimeout(() => {
      if (waiting.current) setSpinner(true);
    }, SPINNER_AFTER_MS);
    const result = await bridge.invoke("backup.now", {});
    if (!result.ok || !result.value.started) {
      window.clearTimeout(spin);
      waiting.current = false;
      setSpinner(false);
      announce("The backup couldn't be started.");
      return;
    }
    const next = await refresh();
    if (isBusy(next)) return;
    window.clearTimeout(spin);
    settle(next);
  };

  const changeFolder = async () => {
    setFolderError(null);
    const result = await bridge.invoke("backup.chooseFolder", {});
    if (!result.ok) {
      announce("The backup folder couldn't be changed.");
      return;
    }
    if (result.value.problem) {
      setFolderError(
        result.value.problem === "library"
          ? "Choose a folder outside TinyDocy's library."
          : "Choose a folder inside another folder, not the top of a disk.",
      );
      return;
    }
    // A new folder, or the same one taken again: follow its first pass.
    waiting.current = true;
    settle(await refresh());
  };

  const releaseHeld = async () => {
    const result = await bridge.invoke("backup.releaseHeld", {});
    if (!result.ok || !result.value.started) {
      announce("The backup files couldn't be moved.");
      return;
    }
    waiting.current = true;
    settle(await refresh());
  };

  const showFolder = async () => {
    const result = await bridge.invoke("backup.showFolder", {});
    if (!result.ok || !result.value.opened)
      announce("The backup folder couldn't be opened.");
  };

  const showLibrary = async () => {
    const result = await bridge.invoke("shell.reveal", { target: "library" });
    if (!result.ok || !result.value.shown)
      announce("The library folder couldn't be opened.");
  };

  const restore = async () => {
    setRestoreResult(null);
    setRestoring("busy");
    const spin = window.setTimeout(
      () => setRestoring((now) => (now === "busy" ? "spinner" : now)),
      SPINNER_AFTER_MS,
    );
    const result = await bridge.invoke("backup.restore", {});
    window.clearTimeout(spin);
    setRestoring("idle");
    if (!result.ok) {
      const line =
        "The backup couldn't be restored. Your library hasn't changed.";
      setRestoreResult(line);
      announce(line);
      return;
    }
    if (!result.value.picked) return;
    const line = restoreLine(result.value);
    setRestoreResult(line);
    announce(line, { done: result.value.failed.length === 0 });
  };

  const exportAll = async () => {
    setExportError(null);
    const result = await bridge.invoke("backup.exportAll", {});
    if (!result.ok) {
      announce("The export couldn't be started.");
      return;
    }
    if (result.value.problem) {
      setExportError(
        result.value.problem === "library"
          ? "Choose a folder outside TinyDocy's library."
          : "Choose a folder inside another folder, not the top of a disk.",
      );
      return;
    }
    if (!result.value.started) return;
    // A small library can finish before the first poll: still say so.
    followed.current = true;
    await refreshExport();
  };

  const cancelExport = async () => {
    await bridge.invoke("backup.exportCancel", {});
    await refreshExport();
  };

  const showExport = async () => {
    const result = await bridge.invoke("backup.showExport", {});
    if (!result.ok || !result.value.opened)
      announce("The export folder couldn't be opened.");
  };

  const showSnapshots = async () => {
    const result = await bridge.invoke("backup.showSnapshots", {});
    if (!result.ok || !result.value.opened)
      announce("There are no snapshots to show yet.");
  };

  const show = revealLabel();
  return (
    <>
      <SettingRow label="Library" hint="Where your documents are kept.">
        {({ hintId }) => (
          <div className="st-path-row">
            <span className="st-path">{status?.libraryPath ?? "…"}</span>
            <Button
              variant="outline"
              size="sm"
              aria-describedby={hintId}
              onClick={() => void showLibrary()}
            >
              {show}
            </Button>
          </div>
        )}
      </SettingRow>

      <SettingRow
        label="Backups"
        hint="A readable copy of each document you change, as Markdown and a .tinydoc file. Uninstalling TinyDocy doesn't delete it."
      >
        {({ hintId }) => {
          const note = status ? cloudNote(status.backupCloud) : null;
          return (
            <>
              <div className="st-path-row">
                <span className="st-path" data-testid="backup-folder">
                  {status?.backupFolder ?? "…"}
                </span>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!status}
                  onClick={() => void showFolder()}
                >
                  {show}
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  aria-describedby={hintId}
                  disabled={!status}
                  onClick={() => void changeFolder()}
                >
                  {status?.backupProblem ? "Change Folder…" : "Change…"}
                </Button>
              </div>
              {folderError ? (
                <p className="st-error" role="alert">
                  {folderError}
                </p>
              ) : null}
              {note ? <p className="st-hint">{note}</p> : null}
              {status && heldNote(status.backupHeld) ? (
                <div className="st-path-row">
                  <p className="st-hint st-grow" data-testid="backup-held">
                    {heldNote(status.backupHeld)}
                  </p>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void releaseHeld()}
                  >
                    Move to Deleted
                  </Button>
                </div>
              ) : null}
              <p
                className="st-status"
                id={backupLineId}
                data-testid="backup-status"
                data-problem={status?.backupProblem ?? undefined}
              >
                {status ? backupLine(status) : "…"}
              </p>
              <div className="st-buttons">
                <Button
                  variant="outline"
                  size="sm"
                  aria-describedby={`${backupLineId} ${hintId}`}
                  disabled={!status || busy}
                  aria-busy={spinner || undefined}
                  onClick={() => void backUpNow()}
                >
                  {spinner ? (
                    <span className="st-spinner" aria-hidden="true" />
                  ) : null}
                  {status?.backupProblem ? "Try Again" : "Back up now"}
                </Button>
              </div>
            </>
          );
        }}
      </SettingRow>

      <SettingRow
        label="Daily snapshots"
        hint="TinyDocy keeps one snapshot a day for the last 7 days, inside the library folder."
      >
        {({ hintId }) => (
          <>
            <p className="st-status" id={lineId} data-testid="snapshot-status">
              {status ? snapshotLine(status) : "…"}
            </p>
            <div className="st-buttons">
              <Button
                variant="outline"
                size="sm"
                aria-describedby={`${lineId} ${hintId}`}
                disabled={!status || status.copies === 0}
                onClick={() => void showSnapshots()}
              >
                Show snapshots
              </Button>
            </div>
            {status?.readOnly ? (
              <p className="st-hint">
                The library is read-only, so no snapshot can be taken.
              </p>
            ) : null}
          </>
        )}
      </SettingRow>

      <SettingRow
        label="Restore and export"
        hint="Restore from backup brings documents back from backup files (.tinydoc); documents already in your library are left as they are. Export all writes every document as Markdown and a .tinydoc file to a folder you choose."
      >
        {({ hintId }) => {
          const line = exporting ? exportLine(exporting) : null;
          return (
            <>
              <div className="st-buttons">
                <Button
                  variant="outline"
                  size="sm"
                  aria-describedby={hintId}
                  disabled={restoring !== "idle"}
                  aria-busy={restoring === "spinner" || undefined}
                  onClick={() => void restore()}
                >
                  {restoring === "spinner" ? (
                    <span className="st-spinner" aria-hidden="true" />
                  ) : null}
                  Restore from backup…
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  aria-describedby={hintId}
                  disabled={!exporting || exportRunning}
                  onClick={() => void exportAll()}
                >
                  Export all…
                </Button>
              </div>
              {restoreResult ? (
                <p className="st-status" data-testid="restore-status">
                  {restoreResult}
                </p>
              ) : null}
              {exportError ? (
                <p className="st-error" role="alert">
                  {exportError}
                </p>
              ) : null}
              {exportRunning && exporting ? (
                <div className="st-progress-row">
                  <progress
                    className="st-progress"
                    aria-label="Export all"
                    max={Math.max(1, exporting.total)}
                    value={exporting.done}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => void cancelExport()}
                  >
                    Cancel
                  </Button>
                </div>
              ) : null}
              {line ? (
                <div className="st-path-row">
                  <p
                    className="st-status st-grow"
                    data-testid="export-status"
                    data-outcome={
                      exporting?.running
                        ? "running"
                        : (exporting?.result?.outcome ?? undefined)
                    }
                  >
                    {exportSpinner ? (
                      <span className="st-spinner" aria-hidden="true" />
                    ) : null}
                    {line}
                  </p>
                  {!exportRunning &&
                  exporting?.result &&
                  exporting.result.exported > 0 ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => void showExport()}
                    >
                      {show}
                    </Button>
                  ) : null}
                </div>
              ) : null}
            </>
          );
        }}
      </SettingRow>
    </>
  );
}
