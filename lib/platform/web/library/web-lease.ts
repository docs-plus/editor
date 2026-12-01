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
 * A held lock is a promise the callback keeps pending; `release()` settles
 * it. When another tab steals the lock, the browser rejects the holder's
 * `request()` with `AbortError` (Web Locks §"steal"), which {@link HeldLock}
 * reports as `stolen`.
 *
 * Without `navigator.locks` (Lockdown Mode, Safari before 15.4) every tab
 * is a writer and maintenance never runs (§4.3).
 */

/** The part of `LockManager` the lease uses; tests pass a fake. */
export type LocksLike = Pick<LockManager, "request">;

/** The lock naming one document's writer (§4.1). */
export function docLockName(docId: string): string {
  return `tinydocy-lib/doc/${docId}`;
}

/** Trash purge and backup-folder writes (§4.1). */
export const MAINTENANCE_LOCK = "tinydocy-lib/maintenance";

/** This browser's lock manager, or null without Web Locks. */
export function browserLocks(): LocksLike | null {
  if (typeof navigator === "undefined") return null;
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  return locks && typeof locks.request === "function" ? locks : null;
}

/** A lock this tab holds until `release()`, or until another tab steals it. */
export type HeldLock = {
  /** Settles once, when another tab steals the lock; never after `release()`. */
  readonly stolen: Promise<void>;
  release(): void;
};

/**
 * Requests `name` and holds it. Resolves with the lock once granted, or
 * with null when `ifAvailable` finds it taken. Rejects (`AbortError`) when
 * `signal` aborts before the grant.
 */
function hold(
  locks: LocksLike,
  name: string,
  options: LockOptions,
): Promise<HeldLock | null> {
  return new Promise((resolveGrant, rejectGrant) => {
    let granted = false;
    let released = false;
    let markStolen: () => void = () => {};
    const stolen = new Promise<void>((resolve) => {
      markStolen = resolve;
    });
    locks
      .request(name, { mode: "exclusive", ...options }, (lock) => {
        if (!lock) {
          resolveGrant(null);
          return undefined;
        }
        granted = true;
        return new Promise<void>((releaseHold) => {
          resolveGrant({
            stolen,
            release() {
              released = true;
              releaseHold();
            },
          });
        });
      })
      .catch((error: unknown) => {
        if (!granted) rejectGrant(error);
        else if (!released) markStolen();
      });
  });
}

/** Takes `name` if no tab holds it; null otherwise. */
export function tryLock(
  locks: LocksLike,
  name: string,
): Promise<HeldLock | null> {
  return hold(locks, name, { ifAvailable: true });
}

/**
 * Queues for `name`; resolves when granted. A mirror queues only while
 * visible (§4.2), and aborts through `signal` when hidden.
 */
export async function queueLock(
  locks: LocksLike,
  name: string,
  signal: AbortSignal,
): Promise<HeldLock> {
  const held = await hold(locks, name, { signal });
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
  const held = await hold(locks, name, { steal: true });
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
