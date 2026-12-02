/**
 * Daily copies (D-A6; architecture §5.4 `daily-copy.ts`): once a local day,
 * on the first idle moment, `VACUUM INTO daily/library-<date>.sqlite`,
 * keeping the newest 7. They are the Local release's restore points
 * ("Restore from a daily snapshot"), and its protection against a corrupt
 * library.
 *
 * Each copy is written to `<name>.partial` and renamed, so a kill mid-copy
 * never leaves a half file under a real name; the next open sweeps it and
 * its `-journal`, and no copy starts while either is still there.
 * Retention is by count, so a clock jump can't delete good copies early.
 *
 * The copy itself is `copy-library.ts`: batched, from one read-only snapshot,
 * verified before it is kept. The worker runs it in a second thread
 * (`copy-worker.ts`) so the writer never waits on it, and stops that thread
 * on quit.
 */
import type { SqliteDriver } from "./driver";
import type { StorageHost } from "./host";
import { readMeta, writeMeta } from "./sql";

export const DAILY_DIR = "daily";
export const DAILY_KEEP = 7;
const DAILY = /^library-\d{4}-\d{2}-\d{2}\.sqlite$/;

/** `YYYY-MM-DD` in local time: "today" is the person's day, not UTC's. */
export function localDate(ms: number): string {
  const date = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function dailyCopyName(date: string): string {
  return `library-${date}.sqlite`;
}

/**
 * The day's first copy, kept when Back up now replaces the day's copy
 * (#216 review): the day's first restore point (usually the morning's)
 * and its latest survive, whatever happened in between. It is not a
 * restore day of its own (Daily Snapshots… lists the latest); Settings ›
 * Storage › Show snapshots reveals it, and it goes when its day does.
 */
export function previousCopyName(date: string): string {
  return `library-${date}.prev.sqlite`;
}

export function listDailyCopies(host: StorageHost, dir: string): string[] {
  return host
    .list(host.join(dir, DAILY_DIR))
    .filter((file) => DAILY.test(file))
    .sort();
}

export function isDailyCopyDue(db: SqliteDriver, now: number): boolean {
  return readMeta(db, "last_daily_copy") !== localDate(now);
}

/** One daily copy in flight. */
export type DailyCopyJob = {
  date: string;
  /** Back up now: today's existing copy is kept as the day's `.prev`. */
  forced?: boolean;
  /** The library file the copy reads. */
  source: string;
  /** Where the batched copy writes; renamed to `target` once complete. */
  partial: string;
  target: string;
};

/**
 * The files a copy in flight writes: the partial database and, while its
 * transaction is open, SQLite's rollback journal next to it. A copy that is
 * killed or terminated mid-transaction can leave both (#223).
 */
export function partialCopyFiles(partial: string): [string, string] {
  return [partial, `${partial}-journal`];
}

const PARTIAL = /\.partial(-journal)?$/;

/**
 * Deletes leftover partial copies and their journals (a killed copy). Best
 * effort; each database goes before its journal, and a journal stays while
 * its database is still held, as in every other cleanup path.
 */
export function sweepPartialCopies(host: StorageHost, dir: string) {
  const folder = host.join(dir, DAILY_DIR);
  const held = new Set<string>();
  for (const file of host
    .list(folder)
    .filter((f) => PARTIAL.test(f))
    .sort()) {
    if (held.has(file.replace(/-journal$/, ""))) continue;
    try {
      host.remove(host.join(folder, file));
    } catch {
      // Still open elsewhere (Windows); the next open sweeps it.
      held.add(file);
    }
  }
}

/**
 * {@link planDailyCopy}'s answer when today's copy is due but a leftover of
 * today's partial copy can't be deleted yet: the caller records
 * {@link DAILY_COPY_BLOCKED}, so Settings shows the copy as failing instead
 * of quietly ageing.
 */
export type DailyCopyBlocked = { blocked: true; date: string };

/** `lastDailyCopyError` while a held leftover blocks today's copy. */
export const DAILY_COPY_BLOCKED = "daily_copy_blocked: leftover partial held";

/**
 * Today's copy job; null when today's copy exists; {@link DailyCopyBlocked}
 * when a leftover of today's partial copy can't be deleted yet. `force`
 * (Settings › Storage › Back up now) plans one anyway: it replaces today's
 * copy.
 */
export function planDailyCopy(
  db: SqliteDriver,
  host: StorageHost,
  dir: string,
  source: string,
  now: number,
  force = false,
): DailyCopyJob | DailyCopyBlocked | null {
  if (!force && !isDailyCopyDue(db, now)) return null;
  const date = localDate(now);
  const folder = host.join(dir, DAILY_DIR);
  host.mkdirp(folder);
  sweepPartialCopies(host, dir);
  const target = host.join(folder, dailyCopyName(date));
  // A leftover still held on Windows (a crashed copy thread not yet let
  // go of it): never copy into it. The next idle pass tries again.
  if (partialCopyFiles(`${target}.partial`).some((file) => host.exists(file)))
    return { blocked: true, date };
  return {
    date,
    source,
    partial: `${target}.partial`,
    target,
    ...(force ? { forced: true } : {}),
  };
}

/**
 * Publishes a finished copy: rename into place, record the day, keep the
 * newest {@link DAILY_KEEP}, then a passive checkpoint, since the copy's
 * long read held the WAL from shrinking.
 */
export function finishDailyCopy(
  db: SqliteDriver,
  host: StorageHost,
  dir: string,
  job: DailyCopyJob,
): string {
  const folder = host.join(dir, DAILY_DIR);
  if (host.exists(job.target)) {
    const first = host.join(folder, previousCopyName(job.date));
    // Back up now keeps the day's first copy as `.prev`; a copy in between
    // goes.
    if (job.forced && !host.exists(first)) host.rename(job.target, first);
    else host.remove(job.target);
  }
  host.rename(job.partial, job.target);
  writeMeta(db, "last_daily_copy", job.date);
  for (const old of listDailyCopies(host, dir).slice(0, -DAILY_KEEP)) {
    host.remove(host.join(folder, old));
    const previous = host.join(
      folder,
      previousCopyName(old.slice("library-".length, -".sqlite".length)),
    );
    if (host.exists(previous)) host.remove(previous);
  }
  db.exec("PRAGMA wal_checkpoint(PASSIVE)");
  return dailyCopyName(job.date);
}
