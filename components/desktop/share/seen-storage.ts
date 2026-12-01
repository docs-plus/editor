/**
 * Where the desktop keeps the New dot's record (comments §11.9): each
 * document's `seen_sv` and its threads still New, on this device only
 * (`tinydocy-seen` in the app's own storage; never in the Y.Doc, a backup
 * or the server). Stands in for P4.0's `meta` row until identity moves
 * there. The most recent {@link MAX_SEEN_DOCS} documents are kept; a
 * document past them simply counts as read on its next open.
 */
import {
  parseSeenRecord,
  type SeenRecord,
  type SeenStorage,
} from "@/lib/comments/seen";

export const SEEN_KEY = "tinydocy-seen";
export const MAX_SEEN_DOCS = 100;
/** A state vector past this many clients isn't stored (a damaged document). */
const MAX_CLIENTS = 4_096;

type Slot = { v: 1; docs: Record<string, SeenRecord & { at: number }> };

function readSlot(): Slot {
  try {
    const parsed = JSON.parse(localStorage.getItem(SEEN_KEY) ?? "null");
    if (parsed?.v === 1 && typeof parsed.docs === "object" && parsed.docs)
      return parsed as Slot;
  } catch {
    // Blocked or damaged: start again.
  }
  return { v: 1, docs: {} };
}

export function seenStorageFor(
  docId: string,
  now: () => number = Date.now,
): SeenStorage {
  return {
    read() {
      const entry = readSlot().docs[docId];
      return entry ? parseSeenRecord(entry) : null;
    },
    write(record) {
      if (Object.keys(record.sv).length > MAX_CLIENTS) return;
      const slot = readSlot();
      slot.docs[docId] = { ...record, at: now() };
      const ids = Object.keys(slot.docs);
      if (ids.length > MAX_SEEN_DOCS) {
        ids
          .sort((a, b) => (slot.docs[a]?.at ?? 0) - (slot.docs[b]?.at ?? 0))
          .slice(0, ids.length - MAX_SEEN_DOCS)
          .forEach((id) => {
            delete slot.docs[id];
          });
      }
      try {
        localStorage.setItem(SEEN_KEY, JSON.stringify(slot));
      } catch {
        // Full or blocked: the dots last for this session.
      }
    },
  };
}
