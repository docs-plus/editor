/**
 * Server refusals an honest client recovers from by reconnecting, for the
 * web clients (the sandbox and library's `collab-session`, the `/s/` share
 * session). The desktop reducer keeps the same numbers in its own pure
 * module (`doc-sync-state.ts`).
 *
 * `update_overlap` (the guard's overlap rule): a client's sync step 2,
 * diffed against an older state vector, repeated clocks the server has
 * since collected or holds with another placement. The retry diffs against
 * the server's new vector and no longer overlaps, so an honest client
 * recovers in one reconnect, while a client that keeps sending the same
 * overlap runs out of tries and pauses until the person reloads or retries.
 * Five tries in about 30 s stay well under Throttle's 15 connections a
 * minute.
 */
export const RETRYABLE_CLOSE_REASONS: ReadonlySet<string> = new Set([
  "update_overlap",
  // Comments design §7.3–§7.4: an edit raced its own offline comments, or
  // it posted faster than the server's rate.
  "comments_unresolved",
  "comment_rate",
]);

/** Automatic reconnects after a retryable refusal before pausing. */
export const RETRYABLE_TRIES = 5;

/**
 * Synced this long without another retryable refusal, the tries start
 * over. Counted across syncs: the refusal comes right after each sync.
 */
export const RETRYABLE_STABLE_MS = 30_000;

const RETRYABLE_BASE_MS = 2_000;
const RETRYABLE_CAP_MS = 30_000;

/** The wait before retry `tries` (1-based): 2 s doubling to 30 s, jittered to [50%, 100%]. */
export function retryableDelayMs(
  tries: number,
  random: () => number = Math.random,
): number {
  const base = Math.min(
    RETRYABLE_BASE_MS * 2 ** Math.max(0, tries - 1),
    RETRYABLE_CAP_MS,
  );
  return Math.round(base * (0.5 + 0.5 * random()));
}
