/**
 * The unload journal (web library §2.3, #479): what the writer tab had not
 * saved when the page went away, kept in `localStorage` until the next
 * writer of that document appends it.
 *
 * Every content write is an IndexedDB transaction that settles later, and a
 * page that unloads first loses it: the browser aborts the transaction, and
 * the `pagehide` flush can't wait for it. A rename shows at once (sidebar
 * and title heading) while its append is still in flight, so a reload right
 * after it brought the old title back. `localStorage` is synchronous, so
 * `pagehide` can write the batcher's unacked updates there before the page
 * goes; `web-doc-session` applies them when it next becomes the writer and
 * appends whatever storage lacks. Yjs updates apply idempotently, so a
 * transaction that did commit after all costs nothing.
 *
 * - One key per document, overwritten by each `pagehide`. Only the writer
 *   journals, and at most `UNLOAD_JOURNAL_MAX_BYTES` per document: a bigger
 *   unsaved batch relies on the `beforeunload` guard, as before.
 * - An entry is removed once its content is stored (compared by value, so a
 *   newer entry is never removed), and after `UNLOAD_JOURNAL_MAX_AGE_MS`
 *   unopened (a purged document never takes its entry back).
 * - **Delete my library** removes every entry (`clearUnloadJournal`).
 *
 * `localStorage` can be missing or throw (private mode, blocked site data,
 * quota), so every access is guarded; a failure journals nothing.
 */

/** Every key starts with this; the document id follows. */
export const UNLOAD_JOURNAL_PREFIX = "tinydocy-library-unsaved:";
/** Largest update kept per document (bytes before base64). */
export const UNLOAD_JOURNAL_MAX_BYTES = 256 * 1024;
/** Entries older than this are dropped unread (14 days). */
export const UNLOAD_JOURNAL_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;

/** The part of `localStorage` the journal needs. */
export type JournalStorage = Pick<
  Storage,
  "getItem" | "setItem" | "removeItem" | "key" | "length"
>;

/** A journaled update and the stored text it came from (for `clear`). */
export type JournalEntry = { raw: string; update: Uint8Array };

export interface UnloadJournal {
  /** Keeps `update` for `docId`, replacing any older entry. */
  write(docId: string, update: Uint8Array): void;
  /** The entry for `docId`, or null (none, expired or unreadable). */
  read(docId: string): JournalEntry | null;
  /** Removes `docId`'s entry if it is still `raw`. */
  clear(docId: string, raw: string): void;
}

type Stored = { at: number; update: string };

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

function parse(raw: string): Stored | null {
  try {
    const value = JSON.parse(raw) as Partial<Stored> | null;
    return typeof value?.at === "number" && typeof value.update === "string"
      ? (value as Stored)
      : null;
  } catch {
    return null;
  }
}

/** Every journal key in `storage`. */
function journalKeys(storage: JournalStorage): string[] {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(UNLOAD_JOURNAL_PREFIX)) keys.push(key);
  }
  return keys;
}

/**
 * The journal over `storage` (none: a journal that keeps nothing). Drops
 * expired and unreadable entries once, here.
 */
export function createUnloadJournal(
  storage: JournalStorage | undefined,
  now: () => number = Date.now,
): UnloadJournal {
  const keyOf = (docId: string) => UNLOAD_JOURNAL_PREFIX + docId;
  const fresh = (stored: Stored | null): stored is Stored =>
    stored !== null && now() - stored.at <= UNLOAD_JOURNAL_MAX_AGE_MS;
  try {
    if (storage) {
      for (const key of journalKeys(storage)) {
        const raw = storage.getItem(key);
        if (raw === null || !fresh(parse(raw))) storage.removeItem(key);
      }
    }
  } catch {
    // Blocked site data: nothing to sweep.
  }
  return {
    write(docId, update) {
      if (!storage || update.byteLength > UNLOAD_JOURNAL_MAX_BYTES) return;
      try {
        const stored: Stored = { at: now(), update: toBase64(update) };
        storage.setItem(keyOf(docId), JSON.stringify(stored));
      } catch {
        // Quota or blocked: the `beforeunload` guard warned already.
      }
    },
    read(docId) {
      try {
        const raw = storage?.getItem(keyOf(docId)) ?? null;
        if (raw === null) return null;
        const stored = parse(raw);
        if (!fresh(stored)) {
          storage?.removeItem(keyOf(docId));
          return null;
        }
        return { raw, update: fromBase64(stored.update) };
      } catch {
        return null;
      }
    },
    clear(docId, raw) {
      try {
        if (storage?.getItem(keyOf(docId)) === raw)
          storage.removeItem(keyOf(docId));
      } catch {
        // Blocked: it expires.
      }
    },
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

/** Removes every journal entry (**Delete my library**). */
export function clearUnloadJournal(storage: JournalStorage | undefined): void {
  try {
    if (!storage) return;
    for (const key of journalKeys(storage)) storage.removeItem(key);
  } catch {
    // Blocked site data: there is nothing to remove.
  }
}
