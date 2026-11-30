"use client";

/**
 * Settings › Storage (UX §7; preferences design §4.1): where the library
 * is, and its daily snapshots (D-A6), the Local release's restore points.
 * "Back up now" takes today's snapshot at once in the storage worker's
 * copy thread; the pane follows it until it lands. The readable backup
 * folder and "Restore from backup…" arrive with P2.8b's files; a single
 * document is restored from its Document menu (UX §5.5).
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";

import { dayLabel, revealLabel } from "@/components/desktop/file-words";
import { Button } from "@/components/ui/button";
import type {
  BackupStatus,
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

export function StoragePane({ bridge }: { bridge: TinydocyBridge }) {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [spinner, setSpinner] = useState(false);
  const waiting = useRef(false);
  const lineId = useId();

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
    if (!next || next.running || !waiting.current) return;
    waiting.current = false;
    setSpinner(false);
    // The one announcement: the status line isn't a live region.
    announce(
      next.failed
        ? "The snapshot couldn't be taken. TinyDocy tries again soon."
        : "Snapshot taken.",
      { done: !next.failed },
    );
  }, []);

  // Follow a running copy until it lands, then say so.
  useEffect(() => {
    if (!status?.running) return;
    const timer = window.setInterval(() => {
      void refresh().then(settle);
    }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [status?.running, refresh, settle]);

  const backUpNow = async () => {
    const spin = window.setTimeout(() => setSpinner(true), SPINNER_AFTER_MS);
    const result = await bridge.invoke("backup.now", {});
    window.clearTimeout(spin);
    if (!result.ok || !result.value.started) {
      setSpinner(false);
      announce(
        status?.running
          ? "A snapshot is already being taken."
          : "The snapshot couldn't be started.",
      );
      return;
    }
    waiting.current = true;
    setSpinner(true);
    settle(await refresh());
  };

  const showLibrary = async () => {
    const result = await bridge.invoke("shell.reveal", { target: "library" });
    if (!result.ok || !result.value.shown)
      announce("The library folder couldn't be opened.");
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
        label="Daily snapshots"
        hint="TinyDocy keeps one snapshot a day for the last 7 days, inside the library folder."
      >
        {({ hintId }) => (
          <>
            <p className="st-status" id={lineId}>
              {status ? snapshotLine(status) : "…"}
            </p>
            <div className="st-buttons">
              <Button
                variant="outline"
                size="sm"
                aria-describedby={`${lineId} ${hintId}`}
                disabled={!status || status.readOnly || status.running}
                aria-busy={spinner || undefined}
                onClick={() => void backUpNow()}
              >
                {spinner ? (
                  <span className="st-spinner" aria-hidden="true" />
                ) : null}
                Back up now
              </Button>
              <Button
                variant="outline"
                size="sm"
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
    </>
  );
}
