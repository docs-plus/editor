/**
 * Where the desktop keeps the New dot's record (comments §11.9): each
 * document's `seen_sv` and its threads still New, on this device only,
 * never in the Y.Doc, a backup or the server. Stands in for P4.0's `meta`
 * row until identity moves there.
 *
 * Kept like "Continue where you left off" (`lib/continue-position.ts`):
 * the latest {@link MAX_SEEN_DOCS} documents for {@link SEEN_MAX_AGE_DAYS}
 * days; a document past them simply counts as read on its next open. Each
 * document's record is its own key (`tinydocy-seen:<id>`), so a write
 * rewrites only that record and the small index of when each was written.
 */
import {
  parseSeenRecord,
  type SeenRecord,
  type SeenStorage,
} from "@/lib/comments/seen";

/** The index: document id → when its record was written. */
export const SEEN_KEY = "tinydocy-seen";
export const SEEN_ENTRY_PREFIX = "tinydocy-seen:";
export const MAX_SEEN_DOCS = 30;
export const SEEN_MAX_AGE_DAYS = 14;
const MAX_AGE_MS = SEEN_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
/** A state vector past this many clients isn't stored (a damaged document). */
const MAX_CLIENTS = 4_096;

type Index = { v: 2; at: Record<string, number> };

const entryKey = (docId: string) => `${SEEN_ENTRY_PREFIX}${docId}`;

function readIndex(): Index {
  try {
    const parsed = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "null");
    if (parsed?.v === 2 && typeof parsed.at === "object" && parsed.at) {
      const at: Record<string, number> = {};
      for (const [id, time] of Object.entries(parsed.at))
        if (Number.isFinite(time)) at[id] = time as number;
      return { v: 2, at };
    }
  } catch {
    // Blocked or damaged: start again.
  }
  return { v: 2, at: {} };
}

function remove(docId: string) {
  try {
    localStorage.removeItem(entryKey(docId));
  } catch {
    // Blocked: nothing was kept.
  }
}

export function seenStorageFor(
  docId: string,
  now: () => number = Date.now,
): SeenStorage {
  return {
    read() {
      const at = readIndex().at[docId];
      if (at === undefined || now() - at > MAX_AGE_MS) return null;
      try {
        return parseSeenRecord(
          JSON.parse(localStorage.getItem(entryKey(docId)) ?? "null"),
        );
      } catch {
        return null;
      }
    },
    write(record) {
      if (Object.keys(record.sv).length > MAX_CLIENTS) return;
      const time = now();
      const index = readIndex();
      index.at[docId] = time;
      // Expired, then the oldest past the cap, lose their records.
      const keep = Object.entries(index.at)
        .filter(([, at]) => time - at <= MAX_AGE_MS)
        .sort((a, b) => b[1] - a[1])
        .slice(0, MAX_SEEN_DOCS);
      const kept = new Set(keep.map(([id]) => id));
      for (const id of Object.keys(index.at)) if (!kept.has(id)) remove(id);
      try {
        // The index first: a record is written only once the index lists
        // it, so a failed write never leaves a key nothing will remove.
        localStorage.setItem(
          SEEN_KEY,
          JSON.stringify({ v: 2, at: Object.fromEntries(keep) }),
        );
        if (kept.has(docId))
          localStorage.setItem(entryKey(docId), JSON.stringify(record));
      } catch {
        // Full or blocked: the dots last for this session.
      }
    },
  };
}
