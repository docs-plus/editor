/**
 * Web Locks held for as long as a tab needs them: the web library's writer
 * lease (`lib/platform/web/library/web-lease.ts`) and the device locks on
 * collaborative client ids (`lib/sync/client-locks.ts`).
 *
 * A held lock is a promise the callback keeps pending; `release()` settles
 * it. When another tab steals the lock, the browser rejects the holder's
 * `request()` with `AbortError` (Web Locks §"steal"), which {@link HeldLock}
 * reports as `stolen`.
 */

/** The part of `LockManager` these helpers use; tests pass a fake. */
export type LocksLike = Pick<LockManager, "request">;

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
export function holdLock(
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
  return holdLock(locks, name, { ifAvailable: true });
}
