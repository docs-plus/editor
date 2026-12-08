import { statfsSync } from "node:fs";

import { logAbuseEvent } from "@/lib/security/abuse-log";
import { createAbuseLogLimiter } from "@/lib/security/abuse-log-limiter";

/**
 * Free space on the shared host's database volume (Gate 4 follow-up "Disk
 * on the shared host": 2,000 shares × 8 MiB is about 16 GiB, next to the
 * sandbox and its backups on the same disk). Checked every `intervalMs`:
 * - below `minFreeBytes`, `isLow()` is true and the share API refuses new
 *   shares (existing ones keep syncing and storing);
 * - below `warnFreePercent`, each check counts `disk_low` for the alerts.
 * A transition in or out of either state writes one log line. A failed
 * check keeps the last state (never refuses on an error alone).
 */
export type DiskUsage = { freeBytes: number; totalBytes: number };

export type DiskWatch = {
  check(): DiskUsage | null;
  /** Free space under `minFreeBytes` at the last check. */
  isLow(): boolean;
  start(): void;
  stop(): void;
};

export type DiskWatchOptions = {
  dir: string;
  minFreeBytes: number;
  warnFreePercent: number;
  intervalMs: number;
  onWarn?: () => void;
  /** A check failed (counted in the `disk_check_failed` alert). */
  onCheckFailed?: () => void;
  /** A failing check logs once per this window (`SHARE_ABUSE_LOG_WINDOW_SECONDS`). */
  logWindowMs?: number;
  stat?: (dir: string) => DiskUsage;
};

export function readDiskUsage(dir: string): DiskUsage {
  const stats = statfsSync(dir);
  return {
    freeBytes: Number(stats.bavail) * Number(stats.bsize),
    totalBytes: Number(stats.blocks) * Number(stats.bsize),
  };
}

export function createDiskWatch(options: DiskWatchOptions): DiskWatch {
  const stat = options.stat ?? readDiskUsage;
  let low = false;
  let warned = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  const failures = createAbuseLogLimiter({
    windowMs: options.logWindowMs ?? 60 * 60 * 1000,
    maxKeys: 1,
  });

  function check(): DiskUsage | null {
    let usage: DiskUsage;
    try {
      usage = stat(options.dir);
    } catch (err) {
      options.onCheckFailed?.();
      failures.log("share_disk_check_failed", "disk", {
        error: err instanceof Error ? err.message : "unknown_error",
      });
      return null;
    }
    const percent =
      usage.totalBytes > 0 ? (usage.freeBytes / usage.totalBytes) * 100 : 100;
    const nowLow = usage.freeBytes < options.minFreeBytes;
    const nowWarned = percent < options.warnFreePercent;
    if (nowLow !== low || nowWarned !== warned) {
      logAbuseEvent(nowLow || nowWarned ? "share_disk_low" : "share_disk_ok", {
        free_bytes: usage.freeBytes,
        free_percent: Math.round(percent * 10) / 10,
        refusing_new_shares: nowLow,
      });
    }
    low = nowLow;
    warned = nowWarned;
    if (warned || low) options.onWarn?.();
    return usage;
  }

  return {
    check,
    isLow: () => low,
    start() {
      if (timer) return;
      check();
      timer = setInterval(check, options.intervalMs);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
