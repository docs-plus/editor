/**
 * The web library's writer lease (web library §4, W3): Web Locks decide
 * which tab edits a document, and which tab runs maintenance. Correctness
 * never depends on them (W-D3: storage stays right with any number of
 * writers); they only pick who **edits**.
 *
 * - `tinydocy-lib/doc/<id>`: the writer of one document (exclusive).
 * - `tinydocy-lib/maintenance`: Trash purge and backup-folder writes, taken
 *   with `ifAvailable` (§4.1).
 *
 * Holding, releasing and stealing a lock are in `lib/web-locks.ts`.
 *
 * Without `navigator.locks` (Lockdown Mode, Safari before 15.4) every tab
 * is a writer and maintenance never runs (§4.3).
 */

import {
  type HeldLock,
  holdLock,
  type LocksLike,
  tryLock,
} from "@/lib/web-locks";

/** The lock naming one document's writer (§4.1). */
export function docLockName(docId: string): string {
  return `tinydocy-lib/doc/${docId}`;
}

/**
 * Held by the tab uploading a document's pending share, from its begin (or
 * reset) until its commit or cancel (W10). Edit here anyway moves the
 * writer lock, never this one: a new writer can't stop an upload under way.
 */
export function shareUploadLockName(docId: string): string {
  return `tinydocy-lib/share-upload/${docId}`;
}

/** Trash purge and backup-folder writes (§4.1). */
export const MAINTENANCE_LOCK = "tinydocy-lib/maintenance";

/**
 * Queues for `name`; resolves when granted. A mirror queues only while
 * visible (§4.2), and aborts through `signal` when hidden.
 */
export async function queueLock(
  locks: LocksLike,
  name: string,
  signal: AbortSignal,
): Promise<HeldLock> {
  const held = await holdLock(locks, name, { signal });
  // Without `ifAvailable` the callback always gets a lock.
  if (!held) throw new DOMException("not granted", "AbortError");
  return held;
}

/**
 * Takes `name` from whoever holds it (**Edit here anyway**, only after the
 * handoff timeout and a click, §4.2). The old holder sees `stolen`.
 */
export async function stealLock(
  locks: LocksLike,
  name: string,
): Promise<HeldLock> {
  const held = await holdLock(locks, name, { steal: true });
  if (!held) throw new DOMException("not granted", "AbortError");
  return held;
}

/** What {@link withLockIfAvailable} did. */
export type LockedRun<T> =
  | { ran: true; value: T }
  /** `busy`: another tab holds it; `unsupported`: no Web Locks here. */
  | { ran: false; reason: "busy" | "unsupported" };

/**
 * Runs `fn` while holding `name`, if no tab holds it now. Used for
 * maintenance and for work on a closed document (purge, rename) that must
 * not run beside its writer (§4.1, §4.2). Without Web Locks it never runs:
 * maintenance can then never race a writer (§4.3).
 */
export async function withLockIfAvailable<T>(
  locks: LocksLike | null,
  name: string,
  fn: () => Promise<T> | T,
): Promise<LockedRun<T>> {
  if (!locks) return { ran: false, reason: "unsupported" };
  const held = await tryLock(locks, name);
  if (!held) return { ran: false, reason: "busy" };
  try {
    return { ran: true, value: await fn() };
  } finally {
    held.release();
  }
}

/** Runs `fn` as this browser's maintenance tab, if no other tab is (§4.1). */
export function withMaintenance<T>(
  locks: LocksLike | null,
  fn: () => Promise<T> | T,
): Promise<LockedRun<T>> {
  return withLockIfAvailable(locks, MAINTENANCE_LOCK, fn);
}
