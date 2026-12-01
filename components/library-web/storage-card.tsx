"use client";

/**
 * The storage card (web library §9, W6): what this browser promises about
 * the documents in it, how much they use, and what to do about it. It
 * shows in the **This browser** chip's popover. The decisions and copy
 * are `storageCard()` (`lib/platform/web/library/storage-states.ts`);
 * this only renders them and runs **Keep my documents** (`persist()` from
 * a click, §2.7).
 */
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  detectEngine,
  readPersisted,
  requestPersistence,
  StorageEstimator,
} from "@/lib/platform/web/library/storage-health";
import {
  FOLDER_COPY,
  type StateAction,
  type StateCopy,
  storageCard,
} from "@/lib/platform/web/library/storage-states";

import type { BackupFolder } from "./backup-folder-ui";
import { isStandalone } from "./standalone";

export type StorageCardActions = {
  /** Absent until the host can export (W7). */
  onExportAll?: () => void;
  onDeleteLibrary: () => void;
  /** Import… (W7): files, a backup zip or a folder. */
  onImport?: () => void;
  /** The backup reminder (§6.2), when one is due: it leads the card. */
  reminder?: {
    copy: StateCopy;
    onSnooze: () => void;
    onDontRemind: () => void;
  } | null;
  /** The backup folder (§6.3, W8); absent or unsupported, nothing shows. */
  folder?: BackupFolder;
};

const LABELS: Partial<Record<StateAction, string>> = {
  keep_my_documents: "Keep my documents",
  export_all: "Export all…",
  back_up_to_folder: "Back up to a folder…",
};

/** "Last backup at 14:02." (today) or "…on 2 Nov." */
export function lastBackupLine(at: number | null, now = Date.now()): string {
  if (at === null) return "Backing up now…";
  const date = new Date(at);
  const today = new Date(now).toDateString() === date.toDateString();
  return today
    ? `Last backup at ${new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(date)}.`
    : `Last backup on ${new Intl.DateTimeFormat(undefined, { day: "numeric", month: "short" }).format(date)}.`;
}

/** The folder row (§6.3): where backups go, or what they need. */
function FolderSection({ folder }: { folder: BackupFolder }) {
  const { status } = folder;
  let lines: string[] = [];
  let action: { label: string; run: () => void } | null = null;
  if (status.kind === "connected") {
    lines = [
      `Backing up to the folder “${status.name}”.`,
      lastBackupLine(status.lastOkAt),
    ];
    action = { label: "Choose another folder…", run: folder.choose };
  } else if (status.kind === "needs_permission") {
    lines = FOLDER_COPY.needsPermission.lines;
    action = { label: "Reconnect", run: folder.reconnect };
  } else if (status.kind === "failing") {
    lines = FOLDER_COPY.failing(status.name).lines;
    action = { label: "Choose another folder…", run: folder.choose };
  }
  if (lines.length === 0 && !folder.problem) return null;
  return (
    <div className="lw-folder" data-folder={status.kind}>
      {lines.map((line) => (
        <p key={line}>{line}</p>
      ))}
      {folder.problem ? <p role="alert">{folder.problem}</p> : null}
      {action ? (
        <div className="lw-actions">
          <Button size="sm" variant="outline" onClick={action.run}>
            {action.label}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function StorageCard({
  onExportAll,
  onDeleteLibrary,
  onImport,
  reminder,
  folder,
}: StorageCardActions) {
  const [persisted, setPersisted] = useState<boolean | null>(null);
  const [refused, setRefused] = useState(false);
  const [usage, setUsage] = useState<number | null>(null);
  const engine = detectEngine(navigator.userAgent);

  useEffect(() => {
    let live = true;
    void readPersisted(navigator.storage).then((value) => {
      if (live) setPersisted(value);
    });
    void new StorageEstimator(navigator.storage).estimate().then((value) => {
      if (live) setUsage(value?.usage ?? null);
    });
    return () => {
      live = false;
    };
  }, []);

  const card = storageCard({
    engine,
    standalone: isStandalone(),
    persisted: persisted === true,
    persistRefused: refused,
    usage,
    // Offered until one is connected; then the folder row says where.
    canPickFolder: folder?.supported === true && folder.status.kind === "none",
  });

  const keep = async () => {
    const granted = await requestPersistence(
      navigator.storage,
      engine,
      "click",
    );
    if (granted) setPersisted(true);
    else setRefused(true);
  };

  const run: Partial<Record<StateAction, (() => void) | undefined>> = {
    keep_my_documents: () => void keep(),
    // The reminder above offers it already.
    export_all: reminder ? undefined : onExportAll,
    back_up_to_folder: folder?.choose,
  };
  const actions = card.actions.filter(
    (action) => run[action] && LABELS[action],
  );

  return (
    <>
      {reminder ? (
        <section
          className="lw-storage-card lw-reminder-card"
          aria-labelledby="lw-reminder-title"
        >
          <h2 id="lw-reminder-title" className="lw-chip-heading">
            {reminder.copy.title}
          </h2>
          <p>{reminder.copy.lines[0]}</p>
          <div className="lw-actions">
            {onExportAll ? (
              <Button size="sm" onClick={onExportAll}>
                Export all…
              </Button>
            ) : null}
            <Button size="sm" variant="outline" onClick={reminder.onSnooze}>
              Remind me in a week
            </Button>
            {reminder.copy.actions.includes("dont_remind_again") ? (
              <Button
                size="sm"
                variant="outline"
                onClick={reminder.onDontRemind}
              >
                Don’t remind me again
              </Button>
            ) : null}
          </div>
        </section>
      ) : null}
      <section
        className="lw-storage-card"
        aria-labelledby="lw-storage-card-title"
        data-variant={card.variant}
      >
        <h2 id="lw-storage-card-title" className="lw-chip-heading">
          Where these documents are
        </h2>
        {card.lines.map((line) => (
          <p key={line}>{line}</p>
        ))}
        {actions.length > 0 ? (
          <div className="lw-actions">
            {actions.map((action, i) => (
              <Button
                key={action}
                size="sm"
                variant={i === 0 ? "default" : "outline"}
                onClick={run[action]}
              >
                {LABELS[action]}
              </Button>
            ))}
          </div>
        ) : null}
        {onImport ? (
          <div className="lw-actions">
            <Button size="sm" variant="outline" onClick={onImport}>
              Import…
            </Button>
          </div>
        ) : null}
        {folder?.supported ? <FolderSection folder={folder} /> : null}
        <p>
          <button
            type="button"
            className="lw-link-danger"
            onClick={onDeleteLibrary}
          >
            Delete my library from this browser…
          </button>
        </p>
      </section>
    </>
  );
}
