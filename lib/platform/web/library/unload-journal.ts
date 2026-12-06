/**
 * The unload journal (web library §2.3, #479): what the writer tab had not
 * saved when the page went away, kept in `localStorage` until a writer of
 * that document appends it.
 *
 * Every content write is an IndexedDB transaction that settles later, and a
 * page that unloads first loses it: the browser aborts the transaction, and
 * the `pagehide` flush can't wait for it. A rename shows at once (sidebar
 * and title heading) while its append is still in flight, so a reload right
 * after it brought the old title back. `localStorage` is synchronous, so
 * `pagehide` can write the batcher's unacked updates there before the page
 * goes. When the library starts, `web-doc-session` opens every journaled
 * document the index lists (open or not, as a rename of a closed document
 * does); as the writer it applies the entry and appends whatever storage
 * lacks. Yjs updates apply idempotently, so a transaction that did commit
 * after all costs nothing.
 *
 * - Keys are scoped by the library's id (`library_id`): one key per
 *   document, overwritten by each `pagehide`. An entry another library
 *   wrote (a tab still open on a library deleted meanwhile) is dropped
 *   unread. Only the writer journals, and at most
 *   `UNLOAD_JOURNAL_MAX_BYTES` per document: a bigger unsaved batch relies
 *   on the `beforeunload` guard, as before.
 * - An entry is removed once its content is stored (compared by value, so a
 *   newer entry is never removed), when its document is purged or isn't in
 *   the library, and after `UNLOAD_JOURNAL_MAX_AGE_MS` unread.
 * - **Delete my library** removes every entry (`clearUnloadJournal`).
 *
 * The library index journals the same way (#484): `createIndexJournal`
 * keeps one tab's index writes not yet stored, under a key of their own,
 * which `IdbDocumentIndex` replays when the next page opens the index.
 *
 * `localStorage` can be missing or throw (private mode, blocked site data,
 * quota), so every access is guarded; a failure journals nothing.
 */

/**
 * Every key starts with this; the library's id, `/` and the document's id
 * follow.
 */
export const UNLOAD_JOURNAL_PREFIX = "tinydocy-library-unsaved:";
/** Every index entry's key starts with this; the library's id, `/` and the tab's id follow. */
export const INDEX_JOURNAL_PREFIX = "tinydocy-library-index-unsaved:";
/**
 * Largest entry kept: a document's update in bytes (before base64), or an
 * index entry in characters.
 */
export const UNLOAD_JOURNAL_MAX_BYTES = 256 * 1024;
/** Entries older than this are dropped unread (14 days). */
export const UNLOAD_JOURNAL_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/** The part of `localStorage` the journal needs. */
export type JournalStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem" | "key" | "length"
>;

/** One tab's index entry: `data` as the index wrote it. */
export type IndexJournalEntry = { tab: string; raw: string; data: unknown };

export interface IndexJournal {
  /** Keeps `data` (JSON) for `tab`, replacing any older entry. */
  write(tab: string, data: unknown): void;
  /** Every tab's entry, oldest first. */
  readAll(): IndexJournalEntry[];
  /** Removes `tab`'s entry if it is still `raw`. */
  clear(tab: string, raw: string): void;
}

/** A journaled update and the stored text it came from (for `clear`). */
export type JournalEntry = { raw: string; update: Uint8Array };

export interface UnloadJournal {
  /** Keeps `update` for `docId`, replacing any older entry. */
  write(docId: string, update: Uint8Array): void;
  /** The entry for `docId`, or null (none, expired or unreadable). */
  read(docId: string): JournalEntry | null;
  /** Removes `docId`'s entry if it is still `raw`. */
  clear(docId: string, raw: string): void;
  /** Removes `docId`'s entry, whatever it holds (a purged document). */
  remove(docId: string): void;
  /** The documents with an entry. */
  ids(): string[];
}

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/**
 * An entry as stored: when it was written, and its payload under the
 * journal's own field (`update` for documents, `data` for the index).
 */
type Stored = { at: number; payload: unknown };

function parse(raw: string, field: string): Stored | null {
  try {
    const value = JSON.parse(raw) as Record<string, unknown> | null;
    return typeof value?.at === "number" && value[field] !== undefined
      ? { at: value.at, payload: value[field] }
      : null;
  } catch {
    return null;
  }
}

/** Every key in `storage` that starts with `prefix`. */
function keysWith(storage: JournalStorage, prefix: string): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  return keys;
}

type Keyed = {
  write(id: string, payload: unknown): void;
  read(id: string): { raw: string; stored: Stored } | null;
  ids(): string[];
  clear(id: string, raw: string): void;
  remove(id: string): void;
};

/**
 * One journal's entries in `storage`: a key per id under `prefix` and the
 * library's `scope`, each `{ at, [field]: payload }`. Drops expired and
 * unreadable entries, and other libraries' entries, once, here.
 */
function keyedJournal(
  prefix: string,
  field: string,
  storage: JournalStorage | undefined,
  scope: string,
  now: () => number,
): Keyed {
  const own = `${prefix}${scope}/`;
  const keyOf = (id: string) => own + id;
  const fresh = (stored: Stored | null): stored is Stored =>
    stored !== null && now() - stored.at <= UNLOAD_JOURNAL_MAX_AGE_MS;
  try {
    if (storage) {
      for (const key of keysWith(storage, prefix)) {
        const raw = storage.getItem(key);
        if (!key.startsWith(own) || raw === null || !fresh(parse(raw, field)))
          storage.removeItem(key);
      }
    }
  } catch {
    // Blocked site data: nothing to sweep.
  }
  return {
    write(id, payload) {
      try {
        const raw = JSON.stringify({ at: now(), [field]: payload });
        storage?.setItem(keyOf(id), raw);
      } catch {
        // Quota or blocked: the `beforeunload` guard warned already.
      }
    },
    read(id) {
      try {
        const raw = storage?.getItem(keyOf(id)) ?? null;
        if (raw === null) return null;
        const stored = parse(raw, field);
        if (fresh(stored)) return { raw, stored };
        storage?.removeItem(keyOf(id));
        return null;
      } catch {
        return null;
      }
    },
    ids() {
      try {
        return storage
          ? keysWith(storage, own).map((key) => key.slice(own.length))
          : [];
      } catch {
        return [];
      }
    },
    clear(id, raw) {
      try {
        if (storage?.getItem(keyOf(id)) === raw) storage.removeItem(keyOf(id));
      } catch {
        // Blocked: it expires.
      }
    },
    remove(id) {
      try {
        storage?.removeItem(keyOf(id));
      } catch {
        // Blocked: it expires.
      }
    },
  };
}

/**
 * The document journal over `storage` (none: one that keeps nothing), for
 * the library whose `library_id` is `scope`.
 */
export function createUnloadJournal(
  storage: JournalStorage | undefined,
  scope: string,
  now: () => number = Date.now,
): UnloadJournal {
  const keyed = keyedJournal(
    UNLOAD_JOURNAL_PREFIX,
    "update",
    storage,
    scope,
    now,
  );
  return {
    write(docId, update) {
      if (update.byteLength <= UNLOAD_JOURNAL_MAX_BYTES)
        keyed.write(docId, toBase64(update));
    },
    read(docId) {
      const entry = keyed.read(docId);
      if (!entry || typeof entry.stored.payload !== "string") return null;
      try {
        return { raw: entry.raw, update: fromBase64(entry.stored.payload) };
      } catch {
        return null;
      }
    },
    clear: (docId, raw) => keyed.clear(docId, raw),
    remove: (docId) => keyed.remove(docId),
    ids: () => keyed.ids(),
  };
}

/**
 * The index journal over `storage` (none: one that keeps nothing), for the
 * library whose `library_id` is `scope`.
 */
export function createIndexJournal(
  storage: JournalStorage | undefined,
  scope: string,
  now: () => number = Date.now,
): IndexJournal {
  const keyed = keyedJournal(INDEX_JOURNAL_PREFIX, "data", storage, scope, now);
  return {
    write(tab, data) {
      if (JSON.stringify(data).length <= UNLOAD_JOURNAL_MAX_BYTES)
        keyed.write(tab, data);
    },
    readAll() {
      const entries: (IndexJournalEntry & { at: number })[] = [];
      for (const tab of keyed.ids()) {
        const entry = keyed.read(tab);
        if (entry)
          entries.push({
            tab,
            raw: entry.raw,
            data: entry.stored.payload,
            at: entry.stored.at,
          });
      }
      return entries
        .sort((a, b) => a.at - b.at)
        .map(({ tab, raw, data }) => ({ tab, raw, data }));
    },
    clear: (tab, raw) => keyed.clear(tab, raw),
  };
}

/** The page's `localStorage`, or undefined where the browser blocks it. */
export function browserJournalStorage(): JournalStorage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

/** Removes every journal entry, documents' and index's (**Delete my library**). */
export function clearUnloadJournal(storage: JournalStorage | undefined): void {
  try {
    if (!storage) return;
    for (const prefix of [UNLOAD_JOURNAL_PREFIX, INDEX_JOURNAL_PREFIX]) {
      for (const key of keysWith(storage, prefix)) storage.removeItem(key);
    }
  } catch {
    // Blocked site data: there is nothing to remove.
  }
}
