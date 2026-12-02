/**
 * The sync driver (P4.4b; architecture §6.1 "Live rules"): the one place
 * that turns time, the network and a connection's signals into reducer
 * events, and the reducer's state into connect and disconnect calls.
 *
 * - **State** comes only from `reduceSync` (`doc-sync-state.ts`); the
 *   driver never sets one itself.
 * - **Retries** are jittered (`retryDelayFor`: 2 s base, doubling, 5 min
 *   cap, 30 s for a transient pause, ±50%) and happen only where the
 *   reducer says a state retries on its own (Offline, Paused busy, the
 *   first tries of Paused transient). The redial floor below still
 *   applies, so a transient retry right after socket drops can wait
 *   longer than 30 s.
 * - **Redials back off** (#309 review): at least {@link MIN_REDIAL_MS}
 *   between any two dials, and after a drop at least `retryDelayMs(drops)`,
 *   where `drops` counts drops since a connection last stayed up for
 *   {@link STABLE_MS}. A drop before the first sync is an attempt that
 *   failed (Offline). A refusal that leaves the state as it was (a
 *   view-only document refused a write) stops dialling until the state
 *   changes. Without all three, an accept-then-drop server or a refusing
 *   one would be redialled every few seconds, and Throttle bans the
 *   address (15 in 60 s) for the sandbox too.
 * - **Grace:** a connection still not synced after {@link GRACE_MS} counts
 *   as Offline (`GRACE_ELAPSED`).
 * - **Persistence:** every change that alters `persistedRemote` is handed
 *   to `persist`, so a restart opens in the right state.
 *
 * Electron-free and DOM-free: the clock, timers, randomness and the
 * connection are injected, so tests drive it step by step.
 */
import type {
  SyncAttachOptions,
  SyncSignal,
} from "@/lib/platform/sync-attachment";

import {
  type PersistedRemote,
  persistedRemote,
  reduceSync,
  retriesOnItsOwn,
  retryDelayFor,
  retryDelayMs,
  SYNC_STABLE_MS,
  type SyncEvent,
  type SyncState,
  wantsConnection,
} from "./doc-sync-state";

/** The least time between two dials of the same document. */
export const MIN_REDIAL_MS = 4_000;
/**
 * How long a connection must stay up before its drop counts as a fresh
 * start: until then every drop backs off further (`retryDelayMs`), so an
 * accept-then-drop server is dialled less and less often. Then the driver
 * also sends `SYNC_STABLE`, which clears the reducer's transient retry
 * count (`update_overlap`, comment refusals).
 */
export const STABLE_MS = SYNC_STABLE_MS;
/** How long a dial may take to sync before it counts as Offline. */
export const GRACE_MS = 10_000;

export type DriverClock = {
  now(): number;
  setTimer(ms: number, run: () => void): () => void;
};

export type SyncDriverDeps = {
  initial: SyncState;
  clock: DriverClock;
  random: () => number;
  /**
   * Opens the connection (the provider, P4.4b). Its signals come back
   * through `onSignal`; the returned function closes it.
   */
  connect: (onSignal: (signal: SyncSignal) => void) => () => void;
  /** Stores what a restart needs (`remotes.status`); null means no row. */
  persist?: (stored: PersistedRemote | null) => void;
  /** Every state change, for the chip. */
  onState?: (state: SyncState) => void;
};

export type { SyncAttachOptions };

export class SyncDriver {
  private state: SyncState;
  private close: (() => void) | null = null;
  private lastDial = Number.NEGATIVE_INFINITY;
  private cancelRetry: (() => void) | null = null;
  private cancelGrace: (() => void) | null = null;
  private cancelDial: (() => void) | null = null;
  private stopped = false;
  /** Drops since a connection last stayed up for {@link STABLE_MS}. */
  private drops = 0;
  private lastDrop = Number.NEGATIVE_INFINITY;
  private cancelStable: (() => void) | null = null;
  /** A refusal changed nothing: no dial until the state changes. */
  private suspended = false;
  private stored: string;

  constructor(private readonly deps: SyncDriverDeps) {
    this.state = deps.initial;
    this.stored = JSON.stringify(persistedRemote(this.state));
    this.settle();
  }

  getState(): SyncState {
    return this.state;
  }

  /** Feeds one event (user actions, `navigator` online and offline, features). */
  dispatch(event: SyncEvent): void {
    if (this.stopped) return;
    const next = reduceSync(this.state, event);
    if (next === this.state) return;
    this.state = next;
    this.suspended = false;
    const stored = JSON.stringify(persistedRemote(next));
    if (stored !== this.stored) {
      this.stored = stored;
      this.deps.persist?.(persistedRemote(next));
    }
    this.deps.onState?.(next);
    this.settle();
  }

  /** The document closed: every timer and the connection go. */
  stop(): void {
    this.stopped = true;
    this.disconnect();
    this.cancelRetry?.();
    this.cancelRetry = null;
    this.cancelDial?.();
    this.cancelDial = null;
    this.cancelStable?.();
    this.cancelStable = null;
  }

  /** Brings timers and the connection in line with the state. */
  private settle(): void {
    if (this.stopped) return;
    const wanted = wantsConnection(this.state);
    if (!wanted) this.disconnect();
    else if (!this.close && !this.cancelDial && !this.suspended)
      this.dialSoon();
    this.cancelRetry?.();
    this.cancelRetry = null;
    if (retriesOnItsOwn(this.state)) {
      this.cancelRetry = this.deps.clock.setTimer(
        retryDelayFor(this.state, this.deps.random),
        () => {
          this.cancelRetry = null;
          this.dispatch({ type: "BACKOFF_TICK" });
        },
      );
    }
  }

  /** Dials now, or once {@link MIN_REDIAL_MS} has passed since the last dial. */
  private dialSoon(): void {
    const now = this.deps.clock.now();
    const floor = this.lastDial + MIN_REDIAL_MS - now;
    // Counted from the drop: a retry timer that already waited counts.
    const backoff =
      this.drops > 0
        ? this.lastDrop + retryDelayMs(this.drops, this.deps.random) - now
        : 0;
    const wait = Math.max(floor, backoff);
    if (wait <= 0) {
      this.dial();
      return;
    }
    this.cancelDial = this.deps.clock.setTimer(wait, () => {
      this.cancelDial = null;
      if (!this.stopped && wantsConnection(this.state) && !this.close)
        this.dial();
    });
  }

  private dial(): void {
    this.lastDial = this.deps.clock.now();
    let live = true;
    let synced = false;
    const closeConnection = this.deps.connect((signal) => {
      if (!live || this.stopped) return;
      if (signal.type === "SYNCED") {
        synced = true;
        this.cancelGrace?.();
        this.cancelGrace = null;
        // Only a connection that stays up clears the backoff.
        this.cancelStable?.();
        this.cancelStable = this.deps.clock.setTimer(STABLE_MS, () => {
          this.cancelStable = null;
          this.drops = 0;
          this.dispatch({ type: "SYNC_STABLE" });
        });
      }
      if (
        signal.type === "SOCKET_DOWN" ||
        signal.type === "REFUSED" ||
        signal.type === "CAPTIVE"
      ) {
        // This connection is done; the state decides whether to redial.
        live = false;
        this.drops += 1;
        this.lastDrop = this.deps.clock.now();
        this.cancelStable?.();
        this.cancelStable = null;
        this.dropConnection();
      }
      const before = this.state;
      // A drop before the first sync is a failed attempt: Offline, backoff.
      this.dispatch(
        signal.type === "SOCKET_DOWN" && !synced && before.kind === "live"
          ? { type: "GRACE_ELAPSED" }
          : signal,
      );
      if (signal.type === "REFUSED" && this.state === before)
        this.suspended = true;
      if (!live) this.settle();
    });
    this.close = () => {
      live = false;
      closeConnection();
    };
    this.cancelGrace = this.deps.clock.setTimer(GRACE_MS, () => {
      this.cancelGrace = null;
      if (!live || this.stopped) return;
      live = false;
      this.dropConnection();
      this.dispatch({ type: "GRACE_ELAPSED" });
      this.settle();
    });
  }

  private dropConnection(): void {
    this.cancelGrace?.();
    this.cancelGrace = null;
    const close = this.close;
    this.close = null;
    close?.();
  }

  private disconnect(): void {
    this.cancelDial?.();
    this.cancelDial = null;
    this.dropConnection();
  }
}
