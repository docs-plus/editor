/**
 * A fixed-window rate limiter per key (SEC-005 deep-link windows, SEC-010
 * CSP reports). Pure: the clock is injected.
 *
 * `take(key)` answers `"ok"` while the key is under `limit` in the current
 * window, then `"first_drop"` once (log one summary there) and `"dropped"`
 * for the rest of that window. `take(key, cost)` spends `cost` units at
 * once (a library write counts its rows); a refused take still spends,
 * so a flood stays refused until the window ends.
 */
export type TakeResult = "ok" | "first_drop" | "dropped";

type Bucket = { start: number; count: number };

export class FixedWindowLimiter {
  private readonly buckets = new Map<string | number, Bucket>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly now: () => number = () => Date.now(),
  ) {}

  take(key: string | number, cost = 1): TakeResult {
    const now = this.now();
    let bucket = this.buckets.get(key);
    if (!bucket || now - bucket.start >= this.windowMs) {
      bucket = { start: now, count: 0 };
      this.buckets.set(key, bucket);
      this.prune(now);
    }
    const before = bucket.count;
    bucket.count += cost;
    if (bucket.count <= this.limit) return "ok";
    return before <= this.limit ? "first_drop" : "dropped";
  }

  /** What `key` has spent in the current window (0 once it ended). */
  used(key: string | number): number {
    const bucket = this.buckets.get(key);
    if (!bucket || this.now() - bucket.start >= this.windowMs) return 0;
    return bucket.count;
  }

  /** The key is gone (a window closed). */
  forget(key: string | number): void {
    this.buckets.delete(key);
  }

  /** Keys idle for two windows are dropped, so the map stays small. */
  private prune(now: number): void {
    for (const [key, bucket] of this.buckets)
      if (now - bucket.start >= this.windowMs * 2) this.buckets.delete(key);
  }
}
