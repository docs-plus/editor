/**
 * Each window's share of the storage worker (architecture §7 "Library
 * budget"). The worker is one thread and runs requests in order, so every
 * window's saves (`doc.append`) wait behind whatever is ahead of them. A
 * window's library work (`index.*`, `doc.open`, `doc.flush`) therefore:
 * - runs one call at a time per window, so at most one of its calls is
 *   ever ahead of another window's save;
 * - waits in a short queue, refused past `maxPending`;
 * - spends a row budget before it runs (a call's rows, at least 1);
 * - spends a time budget after it runs (the call's measured time), and is
 *   refused while the window has none left. Rows alone don't price the
 *   work: a sidebar read or a folder trash touches the whole library or
 *   subtree whatever the request names.
 * Saves themselves (`doc.append`, `doc.compact`, `doc.close`) never queue
 * here. Pure: the clock is injected.
 */
import { FixedWindowLimiter } from "./rate-limit";

export const REFUSED: unique symbol = Symbol("window-work-refused");

export type WindowWorkOptions = {
  /** Calls a window may have queued or running. */
  maxPending: number;
  /** Rows per window of time. */
  rows: number;
  /** Measured milliseconds per window of time. */
  timeMs: number;
  windowMs: number;
  now?: () => number;
  /** Once per window of time, when a window is first refused. */
  onRefused?: (windowId: number, reason: "pending" | "rows" | "time") => void;
};

export class WindowWork {
  private readonly chains = new Map<number, Promise<void>>();
  private readonly pending = new Map<number, number>();
  private readonly rows: FixedWindowLimiter;
  private readonly time: FixedWindowLimiter;
  private readonly now: () => number;
  private readonly logged: FixedWindowLimiter;

  constructor(private readonly options: WindowWorkOptions) {
    this.now = options.now ?? (() => performance.now());
    this.rows = new FixedWindowLimiter(
      options.rows,
      options.windowMs,
      this.now,
    );
    this.time = new FixedWindowLimiter(
      options.timeMs,
      options.windowMs,
      this.now,
    );
    this.logged = new FixedWindowLimiter(1, options.windowMs, this.now);
  }

  /** Calls the window has queued or running. */
  pendingOf(windowId: number): number {
    return this.pending.get(windowId) ?? 0;
  }

  /**
   * Runs `task` after the window's earlier calls, or answers
   * {@link REFUSED} at once (queue full, rows or time spent) or when its
   * turn comes (time spent meanwhile).
   */
  run<T>(
    windowId: number,
    rows: number,
    task: () => Promise<T>,
  ): Promise<T | typeof REFUSED> {
    if (this.pendingOf(windowId) >= this.options.maxPending)
      return Promise.resolve(this.refuse(windowId, "pending"));
    if (this.rows.take(windowId, rows) !== "ok")
      return Promise.resolve(this.refuse(windowId, "rows"));
    if (!this.hasTime(windowId))
      return Promise.resolve(this.refuse(windowId, "time"));
    this.pending.set(windowId, this.pendingOf(windowId) + 1);
    const before = this.chains.get(windowId) ?? Promise.resolve();
    const result = before.then(async () => {
      if (!this.hasTime(windowId)) return this.refuse(windowId, "time");
      const start = this.now();
      try {
        return await task();
      } finally {
        this.time.take(windowId, Math.max(0, this.now() - start));
      }
    });
    const settled = result.then(
      () => {},
      () => {},
    );
    this.chains.set(windowId, settled);
    void settled.then(() => {
      const left = this.pendingOf(windowId) - 1;
      if (left > 0) this.pending.set(windowId, left);
      else {
        this.pending.delete(windowId);
        if (this.chains.get(windowId) === settled) this.chains.delete(windowId);
      }
    });
    return result;
  }

  /** Some of this window of time's milliseconds are left. */
  private hasTime(windowId: number): boolean {
    return this.time.used(windowId) < this.options.timeMs;
  }

  private refuse(
    windowId: number,
    reason: "pending" | "rows" | "time",
  ): typeof REFUSED {
    if (this.logged.take(windowId) === "ok")
      this.options.onRefused?.(windowId, reason);
    return REFUSED;
  }
}
