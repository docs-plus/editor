/**
 * The New dot (comments design §11.9, desktop only): a thread with a
 * message whose Yjs item the stored `seen_sv` doesn't cover, and whose
 * author isn't this device's id, is New until it has been on screen for a
 * second or opened. Deleted-reply markers are never New: a deletion isn't
 * something to read.
 *
 * The stored record is the state vector when the document was last left,
 * plus the threads still New then (`pending`), so leaving a document
 * never marks unread threads read. Clearing a thread remembers its
 * message items, so a later reply makes it New again.
 *
 * Imports no Yjs at runtime: the lazy comments chunk reaches Yjs only
 * through the editor chunk (contract A16), so the state vector is read
 * from the struct store and a key's item from the map's own entries.
 */
import type * as Y from "yjs";

import {
  type CommentValue,
  type Id,
  isDeletedMessage,
  messageKey,
} from "@/lib/comments/model";
import type { Thread } from "@/lib/comments/threads";

/** Client id (decimal) → the next clock it will use. */
export type StateVector = Record<string, number>;

/** What the host stores per document (`seen_sv` and the unread threads). */
export interface SeenRecord {
  sv: StateVector;
  pending: Id[];
}

/** The host's store for one document's record (desktop: this device only). */
export interface SeenStorage {
  read(): SeenRecord | null;
  write(record: SeenRecord): void;
}

/** At most this many unread threads are kept (the thread cap, §7.3). */
export const MAX_PENDING = 320;

type ItemId = { client: number; clock: number };
type StructStore = { clients: Map<number, { id: ItemId; length: number }[]> };
type MapEntries = { _map: Map<string, { id: ItemId }> };

/** `Y.encodeStateVector`'s content, read from the doc's struct store. */
export function stateVectorOf(doc: Y.Doc): StateVector {
  const sv: StateVector = {};
  for (const [client, structs] of (doc.store as unknown as StructStore)
    .clients) {
    const last = structs.at(-1);
    if (last) sv[client] = last.id.clock + last.length;
  }
  return sv;
}

const covered = (sv: StateVector, { client, clock }: ItemId) =>
  clock < (sv[client] ?? 0);

const itemKey = ({ client, clock }: ItemId) => `${client}:${clock}`;

/** Each message's item in `map`, skipping markers and `me`'s messages. */
function othersItems(
  map: Y.Map<CommentValue>,
  thread: Thread,
  me: Id,
): ItemId[] {
  const entries = (map as unknown as MapEntries)._map;
  const items: ItemId[] = [];
  for (const message of thread.messages) {
    if (isDeletedMessage(message) || message.au.id === me) continue;
    const item = entries.get(messageKey(thread.tid, message.mid));
    if (item) items.push(item.id);
  }
  return items;
}

/** The New threads of one open document, from its stored record. */
export interface SeenTracker {
  /** The New thread ids among `threads`. */
  fresh(threads: readonly Thread[]): Set<Id>;
  /** Shown for a second, or opened: not New until another message. */
  markSeen(thread: Thread): void;
  /** The record to store now: the current state, and what's still New. */
  record(threads: readonly Thread[]): SeenRecord;
}

/**
 * `stored` is null the first time this device opens the document: what it
 * holds now counts as seen, and what arrives after is New.
 */
export function createSeenTracker(
  map: Y.Map<CommentValue>,
  me: Id,
  stored: SeenRecord | null,
): SeenTracker {
  const doc = map.doc as Y.Doc;
  const baseline = stored?.sv ?? stateVectorOf(doc);
  const pending = new Set(stored?.pending ?? []);
  const seenItems = new Set<string>();

  const isFresh = (thread: Thread) =>
    pending.has(thread.tid) ||
    othersItems(map, thread, me).some(
      (item) => !covered(baseline, item) && !seenItems.has(itemKey(item)),
    );

  const fresh = (threads: readonly Thread[]) => {
    const ids = new Set<Id>();
    for (const thread of threads) if (isFresh(thread)) ids.add(thread.tid);
    return ids;
  };

  return {
    fresh,
    markSeen(thread) {
      pending.delete(thread.tid);
      for (const item of othersItems(map, thread, me))
        seenItems.add(itemKey(item));
    },
    record(threads) {
      return {
        sv: stateVectorOf(doc),
        pending: [...fresh(threads)].slice(0, MAX_PENDING),
      };
    },
  };
}

/** A stored record, or null for anything that doesn't fit the shape. */
export function parseSeenRecord(value: unknown): SeenRecord | null {
  if (typeof value !== "object" || value === null) return null;
  const { sv, pending } = value as { sv?: unknown; pending?: unknown };
  if (typeof sv !== "object" || sv === null || !Array.isArray(pending))
    return null;
  const vector: StateVector = {};
  for (const [client, clock] of Object.entries(sv)) {
    if (!/^\d{1,10}$/.test(client)) return null;
    if (!Number.isSafeInteger(clock) || (clock as number) < 0) return null;
    vector[client] = clock as number;
  }
  const ids = pending
    .filter((id): id is Id => typeof id === "string" && id.length === 22)
    .slice(0, MAX_PENDING);
  return { sv: vector, pending: ids };
}
