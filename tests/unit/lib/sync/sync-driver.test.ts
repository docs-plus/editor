/**
 * P4.4b: the sync driver over the reducer. Dials only where the state wants
 * a connection, never twice within the redial floor (an accept-then-drop
 * server can't make it spin), retries with jitter only where the reducer
 * says so, counts a silent dial as Offline after the grace, and persists
 * only what a restart needs.
 */
import { describe, expect, test } from "bun:test";

import type { SyncSignal } from "@/lib/platform/sync-attachment";
import {
  JOINING,
  LOCAL,
  RETRY_BASE_MS,
  type SyncState,
  TRANSIENT_RETRY_CAP_MS,
  TRANSIENT_RETRY_TRIES,
} from "@/lib/sync/doc-sync-state";
import {
  GRACE_MS,
  MIN_REDIAL_MS,
  STABLE_MS,
  SyncDriver,
} from "@/lib/sync/sync-driver";

function fakeClock() {
  let now = 0;
  const timers = new Set<{ at: number; run: () => void }>();
  return {
    now: () => now,
    setTimer(ms: number, run: () => void) {
      const timer = { at: now + ms, run };
      timers.add(timer);
      return () => timers.delete(timer);
    },
    /** Moves time on, firing due timers in order. */
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const due = [...timers]
          .filter((t) => t.at <= until)
          .sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        timers.delete(due);
        now = due.at;
        due.run();
      }
      now = until;
    },
    pending: () => timers.size,
  };
}

function setup(initial: SyncState) {
  const clock = fakeClock();
  const dials: number[] = [];
  const open: { signal: (s: SyncSignal) => void; closed: boolean }[] = [];
  const persisted: unknown[] = [];
  const driver = new SyncDriver({
    initial,
    clock,
    random: () => 0.5,
    connect(onSignal) {
      dials.push(clock.now());
      const connection = { signal: onSignal, closed: false };
      open.push(connection);
      return () => {
        connection.closed = true;
      };
    },
    persist: (stored) => persisted.push(stored),
  });
  const last = () => open.at(-1) as (typeof open)[number];
  return { clock, dials, open, last, persisted, driver };
}

const live: SyncState = { kind: "live", connection: "connecting", attempt: 0 };

describe("the sync driver", () => {
  test("a Local document never dials", () => {
    const { dials, clock } = setup(LOCAL);
    clock.advance(60_000);
    expect(dials).toEqual([]);
  });

  test("a live document dials, syncs, and redials after a drop no sooner than the floor", () => {
    const { dials, last, clock, driver } = setup(live);
    expect(dials).toEqual([0]);
    last().signal({ type: "SYNCED", role: "edit" });
    expect(driver.getState()).toEqual({
      kind: "live",
      connection: "online",
      attempt: 0,
    });
    // The server accepts and drops at once, again and again.
    for (let i = 0; i < 5; i++) {
      clock.advance(10);
      last().signal({ type: "SOCKET_DOWN" });
      last().signal({ type: "SYNCED", role: "edit" });
      clock.advance(MIN_REDIAL_MS);
      last().signal({ type: "SYNCED", role: "edit" });
    }
    for (let i = 1; i < dials.length; i++)
      expect(dials[i] - dials[i - 1]).toBeGreaterThanOrEqual(MIN_REDIAL_MS);
  });

  test("a dial that never syncs is Offline after the grace, then retries with backoff", () => {
    const { dials, open, clock, driver } = setup(live);
    clock.advance(GRACE_MS);
    expect(driver.getState()).toEqual({
      kind: "live",
      connection: "offline",
      attempt: 1,
    });
    expect(open[0]?.closed).toBe(true);
    // random 0.5 is the midpoint: the first retry is exactly the base.
    clock.advance(RETRY_BASE_MS - 1);
    expect(dials).toHaveLength(1);
    clock.advance(1);
    expect(dials).toHaveLength(2);
    expect(driver.getState()).toMatchObject({ connection: "connecting" });
  });

  test("a refusal pauses and closes the connection; only busy retries on its own", () => {
    const busy = setup(live);
    busy.last().signal({ type: "REFUSED", reason: "rate_limited" });
    expect(busy.driver.getState()).toMatchObject({
      kind: "paused",
      reason: "busy",
    });
    expect(busy.last().closed).toBe(true);
    // The retry fires at the base; the 4 s redial floor holds it a little.
    busy.clock.advance(RETRY_BASE_MS);
    expect(busy.dials).toHaveLength(1);
    busy.clock.advance(MIN_REDIAL_MS - RETRY_BASE_MS);
    expect(busy.dials).toHaveLength(2);

    const refused = setup(live);
    refused.last().signal({ type: "REFUSED", reason: "schema_rejected" });
    refused.clock.advance(10 * 60_000);
    expect(refused.dials).toHaveLength(1);
    expect(refused.persisted.at(-1)).toEqual({
      status: "paused",
      statusReason: "refused",
    });
  });

  test("a captive portal is Offline, never a refusal", () => {
    const { last, driver } = setup(live);
    last().signal({ type: "CAPTIVE" });
    expect(driver.getState()).toMatchObject({
      kind: "live",
      connection: "offline",
    });
  });

  test("an end stops dialling for good and is persisted", () => {
    const { last, clock, dials, driver, persisted } = setup(live);
    last().signal({ type: "REFUSED", reason: "sharing_stopped" });
    expect(driver.getState()).toEqual({ kind: "ended", reason: "stopped" });
    expect(persisted.at(-1)).toEqual({
      status: "ended",
      statusReason: "stopped",
    });
    clock.advance(60 * 60_000);
    expect(dials).toHaveLength(1);
  });

  test("a server down before any sync goes Offline and backs off, never dialling at the floor (#309 review)", () => {
    const { dials, last, clock, driver } = setup(live);
    for (let i = 0; i < 6; i++) {
      last().signal({ type: "SOCKET_DOWN" });
      expect(driver.getState()).toMatchObject({
        kind: "live",
        connection: "offline",
      });
      clock.advance(10 * 60_000);
    }
    const gaps = dials.slice(1).map((at, i) => at - (dials[i] as number));
    for (let i = 1; i < gaps.length; i++)
      expect(gaps[i] as number).toBeGreaterThanOrEqual(gaps[i - 1] as number);
    // Each silent redial also times out (grace), so attempts only grow.
    const state = driver.getState();
    expect(state.kind === "live" && state.attempt).toBeGreaterThanOrEqual(6);
    // Five minutes of a dead server: a handful of dials, not hundreds.
    const five = setup(live);
    for (let t = 0; t < 5 * 60; t++) {
      five.last().signal({ type: "SOCKET_DOWN" });
      five.clock.advance(1000);
    }
    expect(five.dials.length).toBeLessThan(15);
  });

  test("accept-then-drop after a sync backs off until a connection stays up (#309 review)", () => {
    const { dials, last, clock } = setup(live);
    for (let t = 0; t < 60; t++) {
      last().signal({ type: "SYNCED", role: "edit" });
      last().signal({ type: "SOCKET_DOWN" });
      clock.advance(1000);
    }
    // One minute: Throttle bans at 15 a minute; this stays far under.
    expect(dials.length).toBeLessThan(10);
    // A connection that stays up resets the backoff.
    clock.advance(10 * 60_000);
    last().signal({ type: "SYNCED", role: "edit" });
    clock.advance(STABLE_MS);
    const before = dials.length;
    last().signal({ type: "SOCKET_DOWN" });
    clock.advance(MIN_REDIAL_MS);
    expect(dials.length).toBe(before + 1);
  });

  test("a refusal that changes nothing stops dialling until the state changes (#309 review)", () => {
    const { dials, last, clock, driver } = setup({
      kind: "view_only",
      forkedEdits: false,
    });
    last().signal({ type: "SYNCED", role: "view" });
    last().signal({ type: "REFUSED", reason: "schema_rejected" });
    expect(driver.getState()).toEqual({
      kind: "view_only",
      forkedEdits: false,
    });
    clock.advance(10 * 60_000);
    expect(dials).toHaveLength(1);
    driver.dispatch({ type: "FEATURES", shares: false });
    driver.dispatch({ type: "FEATURES", shares: true });
    clock.advance(MIN_REDIAL_MS);
    expect(dials).toHaveLength(2);
  });

  test("stop() ends the connection and every timer", () => {
    const { driver, last, clock, dials } = setup(live);
    driver.stop();
    expect(last().closed).toBe(true);
    clock.advance(60 * 60_000);
    expect(dials).toHaveLength(1);
    expect(clock.pending()).toBe(0);
  });

  test("a join that syncs as view role becomes view-only and stores it", () => {
    const { last, driver, persisted } = setup(JOINING);
    expect(persisted).toEqual([]);
    last().signal({ type: "SYNCED", role: "view" });
    expect(driver.getState()).toEqual({
      kind: "view_only",
      forkedEdits: false,
    });
    expect(persisted.at(-1)).toEqual({
      status: "view_only",
      statusReason: null,
    });
  });
});

describe("transient refusals (update_overlap, comment refusals)", () => {
  const overlap: SyncSignal = { type: "REFUSED", reason: "update_overlap" };

  /** Refused, backed off, redialled and synced again. */
  function refuseAndRecover(
    harness: ReturnType<typeof setup>,
    synced = true,
  ): void {
    harness.last().signal(overlap);
    harness.clock.advance(TRANSIENT_RETRY_CAP_MS + MIN_REDIAL_MS);
    if (synced) harness.last().signal({ type: "SYNCED", role: "edit" });
  }

  test("a stable stretch sends SYNC_STABLE and clears the count", () => {
    const harness = setup(live);
    harness.last().signal({ type: "SYNCED", role: "edit" });
    refuseAndRecover(harness);
    expect(harness.driver.getState()).toMatchObject({ transientTries: 1 });
    harness.clock.advance(STABLE_MS);
    expect(harness.driver.getState()).toEqual({
      kind: "live",
      connection: "online",
      attempt: 0,
    });
  });

  test("honest overlaps spread over a session never reach the pause", () => {
    const harness = setup(live);
    harness.last().signal({ type: "SYNCED", role: "edit" });
    for (let round = 0; round < TRANSIENT_RETRY_TRIES * 3; round++) {
      refuseAndRecover(harness);
      harness.clock.advance(STABLE_MS);
    }
    expect(harness.driver.getState()).toMatchObject({
      kind: "live",
      connection: "online",
    });
  });

  test("a client refused after every sync pauses after five tries", () => {
    const harness = setup(live);
    harness.last().signal({ type: "SYNCED", role: "edit" });
    for (let tries = 1; tries <= TRANSIENT_RETRY_TRIES; tries++)
      refuseAndRecover(harness);
    harness.last().signal(overlap);
    expect(harness.driver.getState()).toMatchObject({
      kind: "paused",
      reason: "transient",
      attempt: TRANSIENT_RETRY_TRIES + 1,
    });
    const dials = harness.dials.length;
    harness.clock.advance(60 * 60_000);
    expect(harness.dials).toHaveLength(dials);
  });

  test("the transient backoff is capped at 30 s", () => {
    const { clock, driver } = setup({
      kind: "paused",
      reason: "transient",
      attempt: TRANSIENT_RETRY_TRIES,
    });
    // 2 s doubling would be 32 s by the fifth try; random 0.5 is no jitter.
    clock.advance(TRANSIENT_RETRY_CAP_MS - 1);
    expect(driver.getState()).toMatchObject({ kind: "paused" });
    clock.advance(1);
    expect(driver.getState()).toMatchObject({
      kind: "live",
      connection: "connecting",
    });
  });
});
