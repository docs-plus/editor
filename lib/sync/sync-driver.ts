/**
 * The sync driver (P4.4b; architecture §6.1 "Live rules"): the one place
 * that turns time, the network and a connection's signals into reducer
 * events, and the reducer's state into connect and disconnect calls.
 *
 * - **State** comes only from `reduceSync` (`doc-sync-state.ts`); the
 *   driver never sets one itself.
 * - **Retries** are jittered (`retryDelayMs`: 2 s base, doubling, 5 min
 *   cap, ±50%) and happen only where the reducer says a state retries on
 *   its own (Offline, Paused busy).
 * - **A minimum redial delay** ({@link MIN_REDIAL_MS}) holds between any
 *   two dials, whatever the state: a server that accepts and drops at
 *   once moves Online → Connecting with no refusal and resets `attempt`
 *   on every sync, so without a floor that loop would redial as fast as
 *   the socket opens (and get the address banned by Throttle).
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
  retryDelayMs,
  type SyncEvent,
  type SyncState,
  wantsConnection,
} from "./doc-sync-state";

/** The least time between two dials of the same document. */
export const MIN_REDIAL_MS = 1_000;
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
  }

  /** Brings timers and the connection in line with the state. */
  private settle(): void {
    if (this.stopped) return;
    const wanted = wantsConnection(this.state);
    if (!wanted) this.disconnect();
    else if (!this.close && !this.cancelDial) this.dialSoon();
    this.cancelRetry?.();
    this.cancelRetry = null;
    if (retriesOnItsOwn(this.state)) {
      const attempt =
        "attempt" in this.state ? Math.max(1, this.state.attempt) : 1;
      this.cancelRetry = this.deps.clock.setTimer(
        retryDelayMs(attempt, this.deps.random),
        () => {
          this.cancelRetry = null;
          this.dispatch({ type: "BACKOFF_TICK" });
        },
      );
    }
  }

  /** Dials now, or once {@link MIN_REDIAL_MS} has passed since the last dial. */
  private dialSoon(): void {
    const wait = this.lastDial + MIN_REDIAL_MS - this.deps.clock.now();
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
    const closeConnection = this.deps.connect((signal) => {
      if (!live || this.stopped) return;
      if (signal.type === "SYNCED") {
        this.cancelGrace?.();
        this.cancelGrace = null;
      }
      if (
        signal.type === "SOCKET_DOWN" ||
        signal.type === "REFUSED" ||
        signal.type === "CAPTIVE"
      ) {
        // This connection is done; the state decides whether to redial.
        live = false;
        this.dropConnection();
      }
      this.dispatch(signal);
      // Still wanted after a drop (Online → Connecting): redial, no sooner
      // than the floor.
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
