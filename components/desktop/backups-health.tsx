"use client";

/**
 * App health `backups_failing` in a document window (plan §5.5 "Backups
 * failing", UX §5.1 and §6.1): a ⚠ in the sidebar footer's health slot
 * (the row always exists, it holds Trash, so the ⚠ moves nothing), a
 * popover with the detail and [Open Settings], and the once-a-day pill
 * main asks one window to show. The chip's ⚠ dot waits for the desktop
 * Local chip, which isn't built yet.
 *
 * Main owns the state (`app.backupHealth`, `app.backupHealthChanged`) and
 * the day (`app.backupsPill`); this only renders it.
 */
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { BackupHealth } from "@/desktop/shared/ipc-contract";
import { announce } from "@/lib/announce";
import { TriangleAlertIcon } from "@/lib/icons";

import { BACKUP_PROBLEM_REASONS, backupTime } from "./file-words";
import type { WindowChrome } from "./window-chrome";

/** The pill (UX §5.1), once a day. */
export const BACKUPS_PILL =
  "Backups aren't being written. Your documents are safe.";

/** The popover's lines (UX §5.1 "Popover and Settings"). */
export function backupsHealthLines(
  health: BackupHealth,
  now = new Date(),
): string[] {
  return [
    `Backups aren't being written to ${health.folder}. Your documents are safe in the library.`,
    ...(health.lastBackup === null
      ? []
      : [`Last backup: ${backupTime(health.lastBackup, now)}.`]),
    `Reason: ${BACKUP_PROBLEM_REASONS[health.problem]}`,
  ];
}

/**
 * The once-a-day pill, wherever this window is (the sidebar may be
 * hidden): main picks one window and remembers the day.
 */
export function useBackupsPill(chrome: WindowChrome | null | undefined): void {
  useEffect(
    () =>
      chrome?.onBackupsPill?.(() =>
        announce(BACKUPS_PILL, {
          action: {
            label: "Open Settings",
            run: () => chrome.openSettings("storage"),
          },
        }),
      ),
    [chrome],
  );
}

/** Pills main asks for (the reinstall restore's result, UX §5.1). */
export function useMainNotices(chrome: WindowChrome | null | undefined): void {
  useEffect(
    () => chrome?.onNotice?.((message, done) => announce(message, { done })),
    [chrome],
  );
}

/** The ⚠ in the sidebar footer, with its popover. */
export function BackupsHealth({
  chrome,
}: {
  chrome: WindowChrome | null | undefined;
}) {
  const [health, setHealth] = useState<BackupHealth | null>(null);

  useEffect(() => chrome?.onBackupHealth?.(setHealth), [chrome]);

  if (!chrome || !health) return null;
  const [title, ...detail] = backupsHealthLines(health);
  return (
    <Popover>
      <PopoverTrigger
        className="dk-health"
        aria-label="Backups aren't being written"
        title="Backups aren't being written"
        data-testid="backups-health"
      >
        <TriangleAlertIcon aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="start"
        className="dk-health-popover"
        data-testid="backups-health-popover"
      >
        <p className="dk-health-title">{title}</p>
        {detail.map((line) => (
          <p key={line} className="dk-health-detail">
            {line}
          </p>
        ))}
        <div className="dk-health-actions">
          <Button size="sm" onClick={() => chrome.openSettings("storage")}>
            Open Settings
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
