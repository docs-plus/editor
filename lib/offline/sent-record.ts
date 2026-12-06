import { OFFLINE_DOC_MAX_AGE_DAYS } from "@/lib/offline/local-doc-store";

/**
 * A synchronous record, per document and client id, of the highest clock
 * a session handed to an open socket (#442): what lets a page load that
 * takes an id in from the device copy tell clocks the earlier load never
 * sent from frames that landed. Without it a reload or a discarded tab
 * while offline leaves a squat at those clocks to the re-send's check,
 * which a plant with the person's placement and deleted content passes.
 *
 * Why not the device copy: its save is debounced, the frames a session
 * queued offline go out when the socket reconnects, after the last save,
 * and another tab can save a copy holding this one's live text before this
 * one saves (it then dies, and a reload must not re-issue that text). So
 * the record is written synchronously, in `localStorage`, whenever a clock
 * can go out:
 *
 * - on every transaction sent while the socket is open, before the
 *   provider sends it (`afterTransactionCleanup` runs before `update`);
 * - when the socket flushes its offline queue (`connect`);
 * - as each copy save captures the document, with 0 for the session's
 *   current id when it sent nothing, so a load that never connected still
 *   bounds that id.
 *
 * One key per document and id, written only by the session whose id it
 * is: its current id (never another session's), or an earlier load's id
 * it holds the Web Lock for (`client-locks.ts`). Values are only ever
 * raised: two tabs never write one key, and a stale lower value can't come
 * back. Without Web Locks nothing is written, since no load takes an id
 * in there. A write
 * that fails removes the key, since a missing record only falls back to
 * the re-send's check, while a stale low one would re-issue landed text.
 *
 * Records carry the time they were written and expire with the copies
 * ({@link OFFLINE_DOC_MAX_AGE_DAYS}); removing a document's copy, or all
 * of them, removes its records too.
 */

const PREFIX = "tinydocy-sent/";
const MAX_AGE_MS = OFFLINE_DOC_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;

/** `tinydocy-sent/<client>/<document>`: the id first, as names hold "/". */
const keyOf = (document: string, client: number) =>
  `${PREFIX}${client}/${document}`;

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** A record's clock and write time, or null when it's absent or malformed. */
function parse(raw: string | null): { clock: number; at: number } | null {
  if (raw === null) return null;
  const match = /^(\d{1,16}):(\d{1,16})$/.exec(raw);
  if (!match) return null;
  const clock = Number(match[1]);
  const at = Number(match[2]);
  return Number.isSafeInteger(clock) && Number.isSafeInteger(at)
    ? { clock, at }
    : null;
}

/** The clock recorded for `client` in `document`, or null without one. */
export function readSentClock(
  document: string,
  client: number,
  now = Date.now(),
): number | null {
  try {
    const record = parse(storage()?.getItem(keyOf(document, client)) ?? null);
    return record && now - record.at < MAX_AGE_MS ? record.clock : null;
  } catch {
    return null;
  }
}

/** Raises each id's record in `document` to its clock (never lowers it). */
export function recordSentClocks(
  document: string,
  clocks: Iterable<readonly [client: number, clock: number]>,
  now = Date.now(),
): void {
  const store = storage();
  if (!store) return;
  for (const [client, clock] of clocks) {
    const key = keyOf(document, client);
    try {
      const recorded = readSentClock(document, client, now) ?? 0;
      store.setItem(key, `${Math.max(recorded, clock)}:${now}`);
    } catch {
      try {
        store.removeItem(key);
      } catch {
        // Storage gone: nothing reads it either.
      }
    }
  }
}

/** Removes expired records, and every record `keep` rejects (default: all). */
export function forgetSentClocks(
  keep: (document: string, client: number) => boolean = () => false,
  now = Date.now(),
): void {
  const store = storage();
  if (!store) return;
  try {
    const keys: string[] = [];
    for (let index = 0; index < store.length; index++) {
      const key = store.key(index);
      if (key?.startsWith(PREFIX)) keys.push(key);
    }
    for (const key of keys) {
      const rest = key.slice(PREFIX.length);
      const slash = rest.indexOf("/");
      const client = Number(rest.slice(0, slash));
      const name = rest.slice(slash + 1);
      const record = parse(store.getItem(key));
      const expired = !record || now - record.at >= MAX_AGE_MS;
      if (slash <= 0 || expired || !keep(name, client)) store.removeItem(key);
    }
  } catch {
    // Storage gone: nothing reads it either.
  }
}
