/**
 * Backup reminders for the web library (web library §6.2, W7): when the
 * sidebar shows **"Back up your documents"**, what the storage card offers,
 * and the one-time first-run nudge. The rules are pure
 * ({@link reminderState}, {@link firstRunNudgeDue}); the state they read
 * lives in the library's `meta` store ({@link readReminderMeta} and the
 * writers below), so every tab of the library agrees.
 *
 * | Condition                                        | Interval |
 * |--------------------------------------------------|----------|
 * | Backup folder connected and healthy (§6.3)       | none     |
 * | `persisted()` true, not Safari                   | 14 days  |
 * | Best-effort (`persisted()` false), not Safari    | 7 days   |
 * | Safari tab (any `persisted()` value)             | 3 days   |
 *
 * A Safari tab is WebKit outside an installed app; the installed app is
 * exempt from Safari's 7-day cap and follows the `persisted()` rows.
 *
 * A reminder shows only when a document changed since the last full
 * export, and the interval has passed since that export (or since the
 * library was created). "Remind me in a week" snoozes it; "Don't remind me
 * again" is offered only when storage is persistent or a folder is
 * connected (never in a Safari tab), and only then does it stick.
 *
 * The first live share (W10, §8.2) makes the reminder due at once: its
 * secrets are never in a backup, and the content should be. Only a snooze
 * chosen after that share postpones it.
 *
 * The state is in `meta`, which no change feed covers: the UI re-reads it
 * on focus and after its own writes, so another tab's snooze shows on the
 * next focus.
 */
import type { LibraryDb } from "./library-db";
import { META_KEYS, type MetaRow, STORES } from "./library-schema";
import type { BrowserEngine } from "./storage-health";

const DAY = 24 * 60 * 60 * 1000;

export const REMINDER_INTERVALS = {
  safari: 3 * DAY,
  bestEffort: 7 * DAY,
  persisted: 14 * DAY,
} as const;

/** "Remind me in a week". */
export const REMINDER_SNOOZE_MS = 7 * DAY;

/** The first-run nudge: when the library first holds this many documents… */
export const NUDGE_DOCUMENTS = 3;
/** …or after this much editing in all. */
export const NUDGE_EDITING_MS = 30 * 60 * 1000;

/** `meta` keys (the library's own; nothing else writes them). */
export const REMINDER_META_KEYS = {
  /** Set by a successful Export all (§6.1). */
  lastFullExportAt: "last_full_export_at",
  snoozedUntil: "backup_reminder_snoozed_until",
  /** "Don't remind me again". */
  off: "backup_reminder_off",
  /** When the first-run nudge opened the storage card. */
  nudgedAt: "first_run_nudge_at",
  /** Total editing time, for the nudge. */
  editingMs: "editing_ms",
  /** When this library first shared a document live (W10). */
  firstSharedAt: "first_shared_at",
} as const;

/** Fired on `window` when a tab changed the reminder's state itself. */
export { REMINDER_CHANGED_EVENT } from "./reminder-events";

export type ReminderMeta = {
  libraryCreatedAt: number;
  lastFullExportAt: number | null;
  snoozedUntil: number | null;
  off: boolean;
  nudgedAt: number | null;
  editingMs: number;
  firstSharedAt: number | null;
};

export type ReminderInput = {
  now: number;
  meta: ReminderMeta;
  /** The newest `modified_at` of any document, or null with none. */
  lastModifiedAt: number | null;
  engine: BrowserEngine;
  /** Running as an installed app (`display-mode: standalone`). */
  standalone: boolean;
  /** `navigator.storage.persisted()`; null when the browser can't say. */
  persisted: boolean | null;
  /** A backup folder (§6.3, W8) is connected and its last write worked. */
  folderHealthy: boolean;
};

export type ReminderState = {
  /** The sidebar pill shows. */
  show: boolean;
  /** The interval in force, or null when reminders are off for this setup. */
  intervalMs: number | null;
  /** When the pill will show next (if nothing changes), or null. */
  dueAt: number | null;
  /** The card offers "Don't remind me again". */
  offerDontRemind: boolean;
};

/**
 * A Safari tab: WebKit (Safari, and every iOS browser) outside an installed
 * app. Its script-written storage is deleted after 7 days of browsing
 * without a visit, whatever `persisted()` says; a Home Screen or Dock app
 * is exempt from that cap (web library §3.1).
 */
export function isSafariTab(
  input: Pick<ReminderInput, "engine" | "standalone">,
): boolean {
  return input.engine === "webkit" && !input.standalone;
}

/** The interval in force, or null when a healthy folder makes reminders moot. */
export function reminderInterval(
  input: Pick<
    ReminderInput,
    "engine" | "standalone" | "persisted" | "folderHealthy"
  >,
): number | null {
  if (input.folderHealthy) return null;
  if (isSafariTab(input)) return REMINDER_INTERVALS.safari;
  return input.persisted === true
    ? REMINDER_INTERVALS.persisted
    : REMINDER_INTERVALS.bestEffort;
}

export function reminderState(input: ReminderInput): ReminderState {
  const { now, meta } = input;
  // Never in a Safari tab: its 7-day cap applies even when persisted.
  const offerDontRemind =
    !isSafariTab(input) && (input.persisted === true || input.folderHealthy);
  const intervalMs = reminderInterval(input);
  // "Don't remind me again" sticks only while it could have been offered:
  // a library that lost persistence (or its folder) is reminded again.
  if (intervalMs === null || (meta.off && offerDontRemind)) {
    return { show: false, intervalMs, dueAt: null, offerDontRemind };
  }
  // Times from a clock that ran ahead must not silence reminders: an
  // export "in the future" counts as none, and a snooze longer than a
  // snooze can be is ignored.
  const lastExport =
    meta.lastFullExportAt !== null && meta.lastFullExportAt <= now
      ? meta.lastFullExportAt
      : null;
  const snoozedUntil =
    meta.snoozedUntil !== null && meta.snoozedUntil <= now + REMINDER_SNOOZE_MS
      ? meta.snoozedUntil
      : null;
  // A creation time "in the future" gives no age: count from the start.
  const since =
    lastExport ?? (meta.libraryCreatedAt <= now ? meta.libraryCreatedAt : 0);
  const changed =
    input.lastModifiedAt !== null &&
    (lastExport === null || input.lastModifiedAt > lastExport);
  if (!changed) {
    return { show: false, intervalMs, dueAt: null, offerDontRemind };
  }
  // The first share since the last export is due at once (§8.2); a snooze
  // counts only if it was chosen after that share.
  const sharedAt =
    meta.firstSharedAt !== null &&
    meta.firstSharedAt <= now &&
    (lastExport === null || meta.firstSharedAt > lastExport)
      ? meta.firstSharedAt
      : null;
  if (sharedAt !== null) {
    const snoozedAfter =
      snoozedUntil !== null && snoozedUntil - REMINDER_SNOOZE_MS >= sharedAt
        ? snoozedUntil
        : 0;
    const dueAt = Math.max(sharedAt, snoozedAfter);
    return { show: now >= dueAt, intervalMs, dueAt, offerDontRemind };
  }
  const dueAt = Math.max(since + intervalMs, snoozedUntil ?? 0);
  return { show: now >= dueAt, intervalMs, dueAt, offerDontRemind };
}

/**
 * Whether the storage card should open once, inline, now: the library
 * first holds {@link NUDGE_DOCUMENTS} documents, or {@link NUDGE_EDITING_MS}
 * of editing in all, and it never opened before.
 */
export function firstRunNudgeDue(input: {
  meta: Pick<ReminderMeta, "nudgedAt" | "editingMs">;
  documentCount: number;
}): boolean {
  if (input.meta.nudgedAt !== null) return false;
  return (
    input.documentCount >= NUDGE_DOCUMENTS ||
    input.meta.editingMs >= NUDGE_EDITING_MS
  );
}

// ---------------------------------------------------------------------------
// The state in `meta`

const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

export function readReminderMeta(library: LibraryDb): Promise<ReminderMeta> {
  return library.run<ReminderMeta>(
    [STORES.meta],
    "readonly",
    null,
    (tx, { done, guard }) => {
      const request = tx.objectStore(STORES.meta).getAll();
      request.onsuccess = guard(() => {
        const values = new Map(
          (request.result as MetaRow[]).map((row) => [row.key, row.value]),
        );
        done({
          libraryCreatedAt: num(values.get(META_KEYS.createdAt)) ?? 0,
          lastFullExportAt: num(
            values.get(REMINDER_META_KEYS.lastFullExportAt),
          ),
          snoozedUntil: num(values.get(REMINDER_META_KEYS.snoozedUntil)),
          off: values.get(REMINDER_META_KEYS.off) === true,
          nudgedAt: num(values.get(REMINDER_META_KEYS.nudgedAt)),
          editingMs: num(values.get(REMINDER_META_KEYS.editingMs)) ?? 0,
          firstSharedAt: num(values.get(REMINDER_META_KEYS.firstSharedAt)),
        });
      });
    },
  );
}

/** The newest `modified_at` of any document (one step of `by_modified`). */
export function readLastModifiedAt(library: LibraryDb): Promise<number | null> {
  return library.run<number | null>(
    [STORES.docs],
    "readonly",
    null,
    (tx, { done, guard }) => {
      done(null);
      const cursor = tx
        .objectStore(STORES.docs)
        .index("by_modified")
        .openKeyCursor(null, "prev");
      cursor.onsuccess = guard(() => done(num(cursor.result?.key)));
    },
  );
}

async function putMeta(
  library: LibraryDb,
  rows: readonly MetaRow[],
): Promise<void> {
  library.assertWritable();
  await library.run([STORES.meta], "readwrite", "relaxed", (tx, { done }) => {
    const meta = tx.objectStore(STORES.meta);
    for (const row of rows) meta.put(row);
    done(undefined);
  });
}

/** "Remind me in a week". */
export function snoozeReminder(library: LibraryDb, now: number): Promise<void> {
  return putMeta(library, [
    { key: REMINDER_META_KEYS.snoozedUntil, value: now + REMINDER_SNOOZE_MS },
  ]);
}

/** "Don't remind me again" (only offered when `offerDontRemind`). */
export function turnRemindersOff(library: LibraryDb): Promise<void> {
  return putMeta(library, [{ key: REMINDER_META_KEYS.off, value: true }]);
}

/**
 * Claims the first-run nudge: in one transaction, records `now` unless a
 * tab already opened it. Resolves true only for the claiming tab, so two
 * tabs never both open the card.
 */
export async function claimNudge(
  library: LibraryDb,
  now: number,
): Promise<boolean> {
  library.assertWritable();
  return library.run<boolean>(
    [STORES.meta],
    "readwrite",
    "relaxed",
    (tx, { done, guard }) => {
      done(false);
      const meta = tx.objectStore(STORES.meta);
      const current = meta.get(REMINDER_META_KEYS.nudgedAt);
      current.onsuccess = guard(() => {
        if (num((current.result as MetaRow | undefined)?.value) !== null)
          return;
        meta.put({ key: REMINDER_META_KEYS.nudgedAt, value: now });
        done(true);
      });
    },
  );
}

/**
 * The library's first live share (W10): records `now` once, in one
 * transaction, so a later share never moves it. True when it wrote.
 */
export async function recordFirstShare(
  library: LibraryDb,
  now: number,
): Promise<boolean> {
  library.assertWritable();
  return library.run<boolean>(
    [STORES.meta],
    "readwrite",
    "relaxed",
    (tx, { done, guard }) => {
      done(false);
      const meta = tx.objectStore(STORES.meta);
      const current = meta.get(REMINDER_META_KEYS.firstSharedAt);
      current.onsuccess = guard(() => {
        if (num((current.result as MetaRow | undefined)?.value) !== null)
          return;
        meta.put({ key: REMINDER_META_KEYS.firstSharedAt, value: now });
        done(true);
      });
    },
  );
}

/**
 * A successful Export all: the reminder clock restarts, and a snooze is
 * over (there is nothing to remind about until the next change).
 *
 * `startedAt` is when the export **started reading** the library, never
 * when it finished: a document edited while the export ran has a later
 * `modified_at`, so it still counts as changed since the backup.
 */
export function recordFullExport(
  library: LibraryDb,
  startedAt: number,
): Promise<void> {
  return putMeta(library, [
    { key: REMINDER_META_KEYS.lastFullExportAt, value: startedAt },
    { key: REMINDER_META_KEYS.snoozedUntil, value: null },
  ]);
}

/**
 * Adds editing time (the writer tab reports it in batches, say once a
 * minute while typing). Read and written in one transaction, so tabs add
 * up instead of overwriting each other.
 */
export async function addEditingTime(
  library: LibraryDb,
  ms: number,
): Promise<void> {
  if (!(ms > 0)) return;
  library.assertWritable();
  await library.run(
    [STORES.meta],
    "readwrite",
    "relaxed",
    (tx, { done, guard }) => {
      done(undefined);
      const meta = tx.objectStore(STORES.meta);
      const current = meta.get(REMINDER_META_KEYS.editingMs);
      current.onsuccess = guard(() => {
        const before = num((current.result as MetaRow | undefined)?.value) ?? 0;
        meta.put({ key: REMINDER_META_KEYS.editingMs, value: before + ms });
      });
    },
  );
}
