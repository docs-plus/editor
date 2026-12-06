"use client";

/**
 * Backups in the web library (web library §6.1, §6.2, W7):
 * - **Export all…** with its progress pill ("Exporting 34 of 120…"
 *   [Cancel], a `progressbar` with text) and the done message. The export
 *   module, the zip writer and `fflate` load only when an export starts.
 * - The **"Back up your documents"** pill in the sidebar footer (§6.2):
 *   it opens the storage card, which then leads with the reminder and its
 *   [Remind me in a week] and, when offered, [Don't remind me again]. It
 *   is announced politely once per session and never steals focus.
 * - The **first-run nudge**: the storage card opens once when the library
 *   first holds 3 documents (one tab claims it), on the next list or home
 *   view, never while a document is being written.
 *
 * The rules are `backup-reminders.ts` and `storage-states.ts`; this holds
 * their state for the root.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { announce } from "@/lib/announce";
import type { ReminderState } from "@/lib/platform/web/library/backup-reminders";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import { phoneExportDoneText } from "@/lib/platform/web/library/phone-share";
import { REMINDER_CHANGED_EVENT } from "@/lib/platform/web/library/reminder-events";
import type { StateCopy } from "@/lib/platform/web/library/storage-states";
import type { WebDocSession } from "@/lib/platform/web/library/web-doc-session";

/** The reminder rules and their `meta` state load right after first paint. */
const loadReminders = () =>
  import("@/lib/platform/web/library/backup-reminders");

import { canPickFolder } from "./backup-folder-ui";
import { currentPhonePlatform } from "./phone-platform";
import { isStandalone } from "./standalone";

// ---------------------------------------------------------------------------
// Export all

/** The export run, the zip sink and the file name, loaded together. */
const loadExport = () =>
  Promise.all([
    import("@/lib/platform/web/library/export-all"),
    import("@/lib/platform/web/library/export-sink"),
    import("@/lib/archive/backup-layout"),
  ]);

/**
 * Starts loading the export before the click (the storage card or the
 * delete dialog opened), so the click reaches `showSaveFilePicker` while
 * the browser still counts it as the person's gesture.
 */
export function prefetchExport(): void {
  void loadExport().catch(() => {});
}

export type ExportStatus =
  | { kind: "idle" }
  | { kind: "running"; done: number; total: number }
  | { kind: "done"; text: string }
  | { kind: "failed"; text: string };

/** Proposed copy (not in §6.1): owner to confirm. */
export const EXPORT_FAILED_TEXT =
  "Couldn't finish the export. Nothing was recorded as backed up; try again.";

export function useExportAll(
  db: LibraryDb,
  session: WebDocSession,
  onExported: () => void,
) {
  const [status, setStatus] = useState<ExportStatus>({ kind: "idle" });
  const controller = useRef<AbortController | null>(null);

  const start = useCallback(async () => {
    if (controller.current) return;
    const abort = new AbortController();
    controller.current = abort;
    try {
      const [
        {
          exportAll,
          exportDoneText,
          ExportTooLargeError,
          EXPORT_TOO_LARGE_TEXT,
        },
        { openExportSink },
        { backupZipName },
      ] = await loadExport();
      // The picker (where there is one) comes first, from the click.
      const sink = await openExportSink(backupZipName(new Date()));
      setStatus({ kind: "running", done: 0, total: 0 });
      // This tab's own edits first; other tabs are at most a batch (about
      // 1 s) behind, and the done message doesn't claim otherwise.
      await session.flush().catch(() => {});
      try {
        const result = await exportAll({
          library: db,
          sink,
          signal: abort.signal,
          onProgress: (progress) => setStatus({ kind: "running", ...progress }),
        });
        // The pill is a `status`: it announces this once.
        // A phone always downloads; iOS says where it went (§3.5, M24).
        setStatus({
          kind: "done",
          text: phoneExportDoneText(
            exportDoneText(result),
            currentPhonePlatform(),
          ),
        });
        onExported();
      } catch (error) {
        if (error instanceof ExportTooLargeError) {
          setStatus({ kind: "failed", text: EXPORT_TOO_LARGE_TEXT });
          return;
        }
        throw error;
      }
    } catch (error) {
      // A closed picker or Cancel: nothing to say.
      if ((error as { name?: string }).name === "AbortError") {
        setStatus({ kind: "idle" });
        return;
      }
      setStatus({ kind: "failed", text: EXPORT_FAILED_TEXT });
    } finally {
      controller.current = null;
    }
  }, [db, session, onExported]);

  const cancel = useCallback(() => controller.current?.abort(), []);
  const dismiss = useCallback(() => setStatus({ kind: "idle" }), []);
  return { status, start, cancel, dismiss };
}

/** The export's pill: progress with [Cancel], then the outcome. */
export function ExportPill({
  status,
  onCancel,
  onDismiss,
}: {
  status: ExportStatus;
  onCancel: () => void;
  onDismiss: () => void;
}) {
  useEffect(() => {
    if (status.kind !== "done") return;
    const timer = setTimeout(onDismiss, 8000);
    return () => clearTimeout(timer);
  }, [status, onDismiss]);

  if (status.kind === "idle") return null;
  if (status.kind === "running") {
    const { done, total } = status;
    const text =
      total === 0
        ? "Preparing the export…"
        : `Exporting ${Math.min(done + 1, total)} of ${total}…`;
    return (
      <div className="lw-export-pill" data-export="running">
        <span
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={total}
          aria-valuenow={done}
          aria-valuetext={text}
        >
          {text}
        </span>
        <Button size="sm" variant="outline" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    );
  }
  return (
    <div
      className="lw-export-pill"
      data-export={status.kind}
      role={status.kind === "failed" ? "alert" : "status"}
    >
      <span>{status.text}</span>
      <Button size="sm" variant="outline" onClick={onDismiss}>
        OK
      </Button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Reminders

export type Reminder = {
  state: ReminderState;
  /** The card's copy and actions while the pill shows, else null. */
  card: StateCopy | null;
  snooze: () => void;
  dontRemind: () => void;
  /** Re-reads the state (after an export, on focus). */
  refresh: () => void;
};

const ANNOUNCED = "tinydocy-backup-reminder-announced";

/** A backup folder is connected, allowed and its last mirror worked. */
async function isFolderHealthy(db: LibraryDb): Promise<boolean> {
  if (!canPickFolder()) return false;
  const { folderStatus, metaFolderStore } = await import(
    "@/lib/platform/web/library/backup-folder"
  );
  return (await folderStatus(metaFolderStore(db))).kind === "connected";
}

export function useBackupReminder(db: LibraryDb): Reminder {
  const [state, setState] = useState<ReminderState>({
    show: false,
    intervalMs: null,
    dueAt: null,
    offerDontRemind: false,
  });
  const [card, setCard] = useState<StateCopy | null>(null);

  const refresh = useCallback(() => {
    void (async () => {
      const [
        { readReminderMeta, readLastModifiedAt, reminderState },
        { detectEngine, readPersisted },
      ] = await Promise.all([
        loadReminders(),
        import("@/lib/platform/web/library/storage-health"),
      ]);
      const [meta, lastModifiedAt, persisted] = await Promise.all([
        readReminderMeta(db),
        readLastModifiedAt(db),
        readPersisted(navigator.storage),
      ]);
      const next = reminderState({
        now: Date.now(),
        meta,
        lastModifiedAt,
        engine: detectEngine(navigator.userAgent),
        standalone: isStandalone(),
        persisted,
        // A healthy backup folder makes reminders moot (§6.2, W8).
        folderHealthy: await isFolderHealthy(db),
      });
      setState(next);
      if (!next.show) {
        setCard(null);
        return;
      }
      // The card's copy loads only when a reminder is due.
      const { countChangedSince, reminderCardCopy } = await import(
        "@/lib/platform/web/library/storage-states"
      );
      const changed = await countChangedSince(db, meta.lastFullExportAt);
      setCard(
        reminderCardCopy({
          changed,
          lastExportAt: meta.lastFullExportAt,
          offerDontRemind: next.offerDontRemind,
        }),
      );
    })().catch(() => {});
  }, [db]);

  useEffect(() => {
    refresh();
    const onVisible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisible);
    // This tab changed it itself (a first share, W10).
    window.addEventListener(REMINDER_CHANGED_EVENT, refresh);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener(REMINDER_CHANGED_EVENT, refresh);
    };
  }, [refresh]);

  // Announced politely once per session (§6.2).
  useEffect(() => {
    if (!state.show) return;
    try {
      if (sessionStorage.getItem(ANNOUNCED)) return;
      sessionStorage.setItem(ANNOUNCED, "1");
    } catch {
      // No session storage: announce anyway, once in this page.
    }
    announce("Back up your documents");
  }, [state.show]);

  return {
    state,
    card,
    refresh,
    snooze: () =>
      void loadReminders()
        .then(({ snoozeReminder }) => snoozeReminder(db, Date.now()))
        .then(refresh),
    dontRemind: () =>
      void loadReminders()
        .then(({ turnRemindersOff }) => turnRemindersOff(db))
        .then(refresh),
  };
}

/** The sidebar footer pill; opens the storage card. */
export function ReminderPill({
  reminder,
  onOpen,
}: {
  reminder: Reminder;
  onOpen: () => void;
}) {
  if (!reminder.state.show) return null;
  return (
    <button type="button" className="lw-reminder-pill" onClick={onOpen}>
      Back up your documents
    </button>
  );
}

/**
 * The first-run nudge (§6.2): once the library first holds 3 documents,
 * the storage card opens once, inline. One tab claims it.
 */
export function useFirstRunNudge(
  db: LibraryDb,
  documentCount: number,
  open: () => void,
  /** False while a document is open: the card waits for a list or home. */
  enabled = true,
) {
  const tried = useRef(false);
  useEffect(() => {
    if (tried.current || !enabled || documentCount < 3) return;
    tried.current = true;
    void (async () => {
      const { claimNudge, firstRunNudgeDue, readReminderMeta } =
        await loadReminders();
      const meta = await readReminderMeta(db);
      if (!firstRunNudgeDue({ meta, documentCount })) return;
      if (await claimNudge(db, Date.now())) open();
    })().catch(() => {});
  }, [db, documentCount, open, enabled]);
}
