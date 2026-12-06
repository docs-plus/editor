import { OFFLINE_DOC_MAX_AGE_DAYS } from "@/lib/offline/local-doc-store";

/**
 * A synchronous record of the highest clock of each client id handed to an
 * open socket on this device, per document (#442): what lets a page load
 * that takes an id in from the device copy tell clocks no session sent
 * from frames that landed. Without it a reload or a discarded tab while
 * offline leaves a squat at those clocks to the re-send's check, which a
 * plant with the person's placement and deleted content passes.
 *
 * Why not the device copy: its save is debounced, the frames a session
 * queued offline go out when the socket reconnects, after the last save,
 * and another tab can save (or send) a copy holding this one's text before
 * this one saves. So the record is written synchronously, in
 * `localStorage`, whenever a clock can go out, by every session that sends
 * it, the id's owner or not (`deviceClocks` in `acknowledged-clocks.ts`).
 *
 * One key per id, session ("writer") and document,
 * `tinydocy-sent/<client>/<writer>/<document>` = `<clock>:<written at>`
 * (the numbers first, as names hold "/"): each key has one writer, which
 * only ever raises it, so two tabs never race on a key and a stale lower
 * value can't come back. An id's record is the highest of its writers'.
 * Removing part of an id's record could leave a lower one standing, which
 * would re-issue landed text, so it goes whole: a write that fails removes
 * every writer's key for that id, and an id expires only once its newest
 * key is older than the copies ({@link OFFLINE_DOC_MAX_AGE_DAYS}).
 * Removing a document's copy, or all of them, removes its records too.
 *
 * A writer holds a Web Lock while its session lives (`client-locks.ts`);
 * a page load that takes ids in folds the keys of writers that are gone
 * into its own ({@link absorbSentClocks}), so a document keeps about one
 * key per id and open session.
 */

const PREFIX = "tinydocy-sent/";
const MAX_AGE_MS = OFFLINE_DOC_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;

const keyOf = (document: string, client: number, writer: number) =>
  `${PREFIX}${client}/${writer}/${document}`;

type Entry = {
  key: string;
  client: number;
  writer: number;
  document: string;
  clock: number;
  at: number;
};

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

const ID = /^(\d{1,10})\/(\d{1,10})\/([\s\S]+)$/;
const VALUE = /^(\d{1,16}):(\d{1,16})$/;

/** A key's parts and value, or null when it's malformed. */
function parse(key: string, raw: string | null): Entry | null {
  const id = ID.exec(key.slice(PREFIX.length));
  const value = raw === null ? null : VALUE.exec(raw);
  if (!id || !value) return null;
  const clock = Number(value[1]);
  const at = Number(value[2]);
  if (!Number.isSafeInteger(clock) || !Number.isSafeInteger(at)) return null;
  return {
    key,
    client: Number(id[1]),
    writer: Number(id[2]),
    document: id[3],
    clock,
    at,
  };
}

/** Every record key, parsed (null for a malformed one). */
function entries(store: Storage): [key: string, entry: Entry | null][] {
  const keys: string[] = [];
  for (let index = 0; index < store.length; index++) {
    const key = store.key(index);
    if (key?.startsWith(PREFIX)) keys.push(key);
  }
  return keys.map((key) => [key, parse(key, store.getItem(key))]);
}

/** `document`'s entries for `client` (any writer), when given, or all of it. */
function documentEntries(
  store: Storage,
  document: string,
  client?: number,
): Entry[] {
  return entries(store).flatMap(([, entry]) =>
    entry &&
    entry.document === document &&
    (client === undefined || entry.client === client)
      ? [entry]
      : [],
  );
}

/**
 * The highest clock any session (but `except`, a writer) recorded sending
 * for `client` in `document`, or null without a live record.
 */
export function readSentClock(
  document: string,
  client: number,
  { now = Date.now(), except }: { now?: number; except?: number } = {},
): number | null {
  try {
    const store = storage();
    if (!store) return null;
    const group = documentEntries(store, document, client);
    if (group.length === 0) return null;
    if (now - Math.max(...group.map((entry) => entry.at)) >= MAX_AGE_MS)
      return null;
    const others = group.filter((entry) => entry.writer !== except);
    return others.length > 0
      ? Math.max(...others.map((entry) => entry.clock))
      : null;
  } catch {
    return null;
  }
}

/** Removes `client`'s whole record in `document`: never part of it. */
function dropRecord(store: Storage, document: string, client: number): void {
  try {
    for (const entry of documentEntries(store, document, client))
      store.removeItem(entry.key);
  } catch {
    // Storage gone: nothing reads it either.
  }
}

/**
 * Sets `writer`'s record of `client` in `document` to `clock`. The caller
 * only ever raises it; a write that fails removes the id's whole record.
 */
export function writeSentClock(
  document: string,
  client: number,
  writer: number,
  clock: number,
  now = Date.now(),
): void {
  const store = storage();
  if (!store) return;
  const key = keyOf(document, client, writer);
  try {
    store.setItem(key, `${clock}:${now}`);
  } catch {
    dropRecord(store, document, client);
    try {
      store.removeItem(key); // Ours, even when its old value was malformed.
    } catch {
      // Storage gone: nothing reads it either.
    }
  }
}

/** The writers with a record in `document`. */
export function sentClockWriters(document: string): Set<number> {
  const store = storage();
  if (!store) return new Set();
  try {
    return new Set(documentEntries(store, document).map((e) => e.writer));
  } catch {
    return new Set();
  }
}

/**
 * Folds `from`'s keys in `document` into `into`'s (a writer that is gone,
 * into a live one) and returns what `into` now holds per id it took.
 */
export function absorbSentClocks(
  document: string,
  from: number,
  into: number,
  now = Date.now(),
): Map<number, number> {
  const absorbed = new Map<number, number>();
  const store = storage();
  if (!store || from === into) return absorbed;
  try {
    const mine = new Map(
      documentEntries(store, document)
        .filter((entry) => entry.writer === into)
        .map((entry) => [entry.client, entry.clock]),
    );
    for (const entry of documentEntries(store, document)) {
      if (entry.writer !== from) continue;
      const clock = Math.max(entry.clock, mine.get(entry.client) ?? -1);
      writeSentClock(document, entry.client, into, clock, now);
      if (store.getItem(keyOf(document, entry.client, into)) === null) continue; // The write failed and took the id's record with it.
      store.removeItem(entry.key);
      absorbed.set(entry.client, clock);
    }
  } catch {
    // Storage gone: nothing reads it either.
  }
  return absorbed;
}

/**
 * Removes malformed keys, ids whose newest key expired, and every id's
 * record that `keep` rejects (default: all).
 */
export function forgetSentClocks(
  keep: (document: string, client: number) => boolean = () => false,
  now = Date.now(),
): void {
  const store = storage();
  if (!store) return;
  try {
    const groups = new Map<string, Entry[]>();
    for (const [key, entry] of entries(store)) {
      if (!entry) {
        store.removeItem(key);
        continue;
      }
      const id = `${entry.client}/${entry.document}`;
      const group = groups.get(id) ?? [];
      group.push(entry);
      groups.set(id, group);
    }
    for (const group of groups.values()) {
      const { document, client } = group[0];
      const newest = Math.max(...group.map((entry) => entry.at));
      if (now - newest < MAX_AGE_MS && keep(document, client)) continue;
      for (const entry of group) store.removeItem(entry.key);
    }
  } catch {
    // Storage gone: nothing reads it either.
  }
}
