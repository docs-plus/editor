import { logAbuseEvent } from "@/lib/security/abuse-log";

/**
 * One abuse line per refusal episode (Gate 4 follow-up "One abuse line per
 * 429"). A flood of refused requests from one key writes one line per
 * `windowMs`, not one per request; the next line carries how many refusals
 * were left out (`suppressed`). Keys are bounded: past `maxKeys`, keys not
 * seen yet share one `overflow` key, so the table never grows without
 * bound and a flood rotating keys still writes at most one line per window
 * per event.
 *
 * A key that several callers share (`overflow`, or one the caller marks
 * `shared`, such as a server-wide limit) gets a summary line with only the
 * key and the count: the first caller's address or origin would be
 * misattributed to everyone counted after it.
 */
export type AbuseLogLimiter = {
  log(
    event: string,
    key: string,
    payload: Record<string, unknown>,
    options?: { shared?: boolean },
  ): boolean;
  size(): number;
};

const OVERFLOW_KEY = "overflow";

type Entry = {
  event: string;
  key: string;
  /** Counts refusals from more than one caller. */
  shared: boolean;
  /** The logged line's payload, reused for the summary line. */
  payload: Record<string, unknown>;
  lastLoggedAt: number;
  /** The last refusal, logged or not. */
  lastSeenAt: number;
  suppressed: number;
};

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
      // Quiet for a whole window: report what was left out, then forget
      // it, so keys that stop never hold the table (and push new keys
      // into `overflow`) for good.
      if (current - entry.lastSeenAt < windowMs) continue;
      if (entry.suppressed > 0) {
        write(entry.event, {
          ...(entry.shared ? { key: entry.key } : entry.payload),
          suppressed: entry.suppressed,
          summary: true,
        });
      }
      entries.delete(key);
    }
  }

  return {
    log(event, key, payload, { shared = false } = {}) {
      const current = now();
      sweep(current);
      let id = `${event}\u0000${key}`;
      let entryKey = key;
      let entryShared = shared;
      if (!entries.has(id) && entries.size >= maxKeys) {
        id = `${event}\u0000${OVERFLOW_KEY}`;
        entryKey = OVERFLOW_KEY;
        entryShared = true;
      }
      const entry = entries.get(id);
      if (entry && current - entry.lastLoggedAt < windowMs) {
        entry.suppressed += 1;
        entry.lastSeenAt = current;
        return false;
      }
      write(event, {
        ...payload,
        ...(entry?.suppressed ? { suppressed: entry.suppressed } : {}),
      });
      entries.set(id, {
        event,
        key: entryKey,
        shared: entryShared,
        payload,
        lastLoggedAt: current,
        lastSeenAt: current,
        suppressed: 0,
      });
      return true;
    },
    size: () => entries.size,
  };
}
