/**
 * Each window's share of the storage worker (architecture §7 "Library
 * budget"). The worker is one thread and runs requests in order, so every
 * window's saves (`doc.append`) wait behind whatever is ahead of them. A
 * window's library work (`index.*`, `doc.open`, `doc.flush`) therefore:
 * - runs one call at a time per window, so at most one of its calls is
 *   ever ahead of another window's save;
 * - waits in a short queue, refused past `maxPending`;
 * - is refused while the window has no time budget left; otherwise spends
 *   its rows (at least 1) from a row budget, refused past it;
 * - spends its time after it runs: the worker's own time on the request
 *   (the reply's `ms`, through the meter), so a call is never charged for
 *   the queue it waited in behind other windows' work; wall time only
 *   when no worker time comes back (tests, the dev host). Rows alone
 *   don't price the work: a sidebar read or a folder trash touches the
 *   whole library or subtree whatever the request names;
 * - gives up waiting after `timeoutMs`, so a reply that never comes (a
 *   hung worker) can't stop the window's queue forever. The caller gets
 *   {@link TIMED_OUT}; a late reply is dropped.
 * Saves themselves (`doc.append`, `doc.compact`, `doc.close`) never queue
 * here. Pure: the clock and timers are injected.
 */
import { FixedWindowLimiter } from "./rate-limit";

export const REFUSED: unique symbol = Symbol("window-work-refused");
export const TIMED_OUT: unique symbol = Symbol("window-work-timed-out");

/** The worker's own time on a call, filled in by the storage client. */
export type WorkMeter = { ms?: number };

export type WindowWorkOptions = {
  /** Calls a window may have queued or running. */
  maxPending: number;
  /** Rows per window of time. */
  rows: number;
  /** Measured milliseconds per window of time. */
  timeMs: number;
  windowMs: number;
  /** How long a running call may take before the queue moves on. */
  timeoutMs: number;
  now?: () => number;
  setTimer?: (ms: number, run: () => void) => () => void;
  /** Once per window of time, when a window is first refused. */
  onRefused?: (windowId: number, reason: "pending" | "rows" | "time") => void;
};

export class WindowWork {
  private readonly chains = new Map<number, Promise<void>>();
  private readonly pending = new Map<number, number>();
  private readonly rows: FixedWindowLimiter;
  private readonly time: FixedWindowLimiter;
  private readonly now: () => number;
  private readonly setTimer: (ms: number, run: () => void) => () => void;
  private readonly logged: FixedWindowLimiter;

  constructor(private readonly options: WindowWorkOptions) {
    this.now = options.now ?? (() => performance.now());
    this.setTimer =
      options.setTimer ??
      ((ms, run) => {
        const timer = setTimeout(run, ms);
        return () => clearTimeout(timer);
      });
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
   * Runs `task` after the window's earlier calls. Answers {@link REFUSED}
   * at once (queue full, no time left, rows spent) or when its turn comes
   * (time spent meanwhile), and {@link TIMED_OUT} when it ran too long.
   */
  run<T>(
    windowId: number,
    rows: number,
    task: (meter: WorkMeter) => Promise<T>,
  ): Promise<T | typeof REFUSED | typeof TIMED_OUT> {
    if (this.pendingOf(windowId) >= this.options.maxPending)
      return Promise.resolve(this.refuse(windowId, "pending"));
    if (!this.hasTime(windowId))
      return Promise.resolve(this.refuse(windowId, "time"));
    if (this.rows.take(windowId, rows) !== "ok")
      return Promise.resolve(this.refuse(windowId, "rows"));
    this.pending.set(windowId, this.pendingOf(windowId) + 1);
    const before = this.chains.get(windowId) ?? Promise.resolve();
    const result = before.then(async () => {
      if (!this.hasTime(windowId)) return this.refuse(windowId, "time");
      const start = this.now();
      const meter: WorkMeter = {};
      let cancel = () => {};
      const timedOut = new Promise<typeof TIMED_OUT>((resolve) => {
        cancel = this.setTimer(this.options.timeoutMs, () =>
          resolve(TIMED_OUT),
        );
      });
      try {
        return await Promise.race([task(meter), timedOut]);
      } finally {
        cancel();
        const wall = Math.max(0, this.now() - start);
        this.time.take(windowId, meter.ms ?? wall);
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
