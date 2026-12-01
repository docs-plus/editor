import { logAbuseEvent } from "@/lib/security/abuse-log";

/**
 * One abuse line per refusal episode (Gate 4 follow-up "One abuse line per
 * 429"). A flood of refused requests from one key writes one line per
 * `windowMs`, not one per request; the next line carries how many refusals
 * were left out (`suppressed`). Keys are bounded: past `maxKeys`, keys not
 * seen yet share one `overflow` key, so the table never grows without
 * bound and a flood rotating keys still writes at most one line per window
 * per event.
 */
export type AbuseLogLimiter = {
  log(event: string, key: string, payload: Record<string, unknown>): boolean;
  size(): number;
};

type Entry = { lastLoggedAt: number; suppressed: number };

export function createAbuseLogLimiter({
  windowMs,
  maxKeys = 10_000,
  now = Date.now,
  write = logAbuseEvent,
}: {
  windowMs: number;
  maxKeys?: number;
  now?: () => number;
  write?: (event: string, payload: Record<string, unknown>) => void;
}): AbuseLogLimiter {
  const entries = new Map<string, Entry>();
  let lastSweep = now();

  function sweep(current: number): void {
    if (current - lastSweep < windowMs) return;
    lastSweep = current;
    for (const [key, entry] of entries) {
      // Quiet for a whole window and nothing left to report: forget it.
      if (current - entry.lastLoggedAt >= windowMs && entry.suppressed === 0) {
        entries.delete(key);
      }
    }
  }

  return {
    log(event, key, payload) {
      const current = now();
      sweep(current);
      let id = `${event}\u0000${key}`;
      if (!entries.has(id) && entries.size >= maxKeys) {
        id = `${event}\u0000overflow`;
      }
      const entry = entries.get(id);
      if (entry && current - entry.lastLoggedAt < windowMs) {
        entry.suppressed += 1;
        return false;
      }
      write(event, {
        ...payload,
        ...(entry?.suppressed ? { suppressed: entry.suppressed } : {}),
      });
      entries.set(id, { lastLoggedAt: current, suppressed: 0 });
      return true;
    },
    size: () => entries.size,
  };
}
