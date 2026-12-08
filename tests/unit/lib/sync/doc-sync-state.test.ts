/**
 * The sync reducer (architecture §6.1, plan §5.5, P4.0): one row per
 * transition of the §6.1 state diagram, the backoff, persistence, and the
 * editability priority.
 */
import { describe, expect, test } from "bun:test";

import {
  HEALTHY,
  healthWarns,
  JOINING,
  LOCAL,
  persistedRemote,
  RETRY_BASE_MS,
  RETRY_CAP_MS,
  readOnlyReasonOf,
  reduceSync,
  refusalOf,
  retriesOnItsOwn,
  retryDelayFor,
  retryDelayMs,
  SYNC_STABLE_MS,
  type SyncEvent,
  type SyncState,
  syncStateFromRemote,
  TRANSIENT_RETRY_CAP_MS,
  TRANSIENT_RETRY_TRIES,
  wantsConnection,
} from "@/lib/sync/doc-sync-state";

const connecting: SyncState = {
  kind: "live",
  connection: "connecting",
  attempt: 0,
};
const online: SyncState = { kind: "live", connection: "online", attempt: 0 };
const offline: SyncState = { kind: "live", connection: "offline", attempt: 1 };
const sharing: SyncState = { kind: "sharing" };
const viewOnly: SyncState = { kind: "view_only", forkedEdits: false };
const busy: SyncState = { kind: "paused", reason: "busy", attempt: 2 };
const paused = (
  reason: Extract<SyncState, { kind: "paused" }>["reason"],
): SyncState => ({ kind: "paused", reason, attempt: 1 });
const ended = (
  reason: Extract<SyncState, { kind: "ended" }>["reason"],
): SyncState => ({ kind: "ended", reason });
const refused = (reason: string): SyncEvent => ({ type: "REFUSED", reason });

type Row = [name: string, from: SyncState, event: SyncEvent, to: SyncState];

/** Every arrow of the §6.1 diagram, in its order. */
const TRANSITIONS: Row[] = [
  ["Local → Sharing", LOCAL, { type: "SHARE_CONFIRMED" }, sharing],
  ["Sharing → Live", sharing, { type: "SHARE_COMMITTED" }, connecting],
  [
    "Sharing → Local (failed)",
    sharing,
    { type: "SHARE_FAILED" },
    { kind: "local", shareFailed: true },
  ],
  ["Sharing → Local (cancelled)", sharing, { type: "SHARE_CANCELLED" }, LOCAL],
  ["Sharing → Local (restart)", sharing, { type: "APP_RESTART" }, LOCAL],
  [
    "Joining → Live",
    JOINING,
    { type: "SYNCED", role: "edit" },
    { kind: "live", connection: "online", attempt: 0 },
  ],
  ["Joining → ViewOnly", JOINING, { type: "SYNCED", role: "view" }, viewOnly],
  [
    "Joining → Ended (not_found)",
    JOINING,
    refused("not_found"),
    ended("not_found"),
  ],
  [
    "Joining → Ended (link_reset)",
    JOINING,
    refused("link_reset"),
    ended("link_reset"),
  ],
  [
    "Joining → Ended (sharing_stopped)",
    JOINING,
    refused("sharing_stopped"),
    ended("stopped"),
  ],
  [
    "Joining → Paused (client_outdated)",
    JOINING,
    refused("client_outdated"),
    { ...paused("update_needed"), joining: true } as SyncState,
  ],
  [
    "Joining → Paused (rate)",
    JOINING,
    refused("rate_limited"),
    { ...paused("busy"), joining: true } as SyncState,
  ],
  ["Connecting → Online", connecting, { type: "SYNCED", role: "edit" }, online],
  ["Online → Connecting", online, { type: "SOCKET_DOWN" }, connecting],
  [
    "Connecting → Offline (grace)",
    connecting,
    { type: "GRACE_ELAPSED" },
    { kind: "live", connection: "offline", attempt: 1 },
  ],
  [
    "Connecting → Offline (nav)",
    connecting,
    { type: "NAV_OFFLINE" },
    { kind: "live", connection: "offline", attempt: 1 },
  ],
  [
    "Connecting → Offline (captive portal)",
    connecting,
    { type: "CAPTIVE" },
    { kind: "live", connection: "offline", attempt: 1 },
  ],
  [
    "Offline → Connecting (nav)",
    offline,
    { type: "NAV_ONLINE" },
    { kind: "live", connection: "connecting", attempt: 1 },
  ],
  [
    "Offline → Connecting (retry)",
    offline,
    { type: "RETRY_NOW" },
    { kind: "live", connection: "connecting", attempt: 1 },
  ],
  [
    "Offline → Connecting (backoff)",
    offline,
    { type: "BACKOFF_TICK" },
    { kind: "live", connection: "connecting", attempt: 1 },
  ],
  [
    "Live → Paused (size)",
    online,
    refused("document_too_large"),
    paused("too_large"),
  ],
  ["Live → Paused (1009)", online, refused("1009"), paused("too_large")],
  [
    "Live → Paused (client_outdated)",
    online,
    refused("client_outdated"),
    paused("update_needed"),
  ],
  [
    "Live → Paused (schema_rejected)",
    online,
    refused("schema_rejected"),
    paused("refused"),
  ],
  ["Live → Paused (rate)", online, refused("rate_limited"), paused("busy")],
  [
    "Live → Paused (comments_full)",
    online,
    refused("comments_full"),
    paused("comments_full"),
  ],
  [
    "Paused busy → Live (backoff)",
    busy,
    { type: "BACKOFF_TICK" },
    { kind: "live", connection: "connecting", attempt: 2 },
  ],
  [
    "Paused update_needed → Live",
    paused("update_needed"),
    { type: "APP_VERSION_CHANGED" },
    { kind: "live", connection: "connecting", attempt: 1 },
  ],
  [
    "Paused too_large → Live",
    paused("too_large"),
    { type: "SIZE_BELOW_LIMIT" },
    { kind: "live", connection: "connecting", attempt: 1 },
  ],
  [
    "Paused comments_full → Live (retry)",
    paused("comments_full"),
    { type: "RETRY_NOW" },
    { kind: "live", connection: "connecting", attempt: 1 },
  ],
  [
    "Live → ViewOnly",
    online,
    { type: "ROLE_VIEW", forkedEdits: false },
    viewOnly,
  ],
  [
    "Live → ViewOnly (offline edits forked)",
    offline,
    { type: "ROLE_VIEW", forkedEdits: true },
    { kind: "view_only", forkedEdits: true },
  ],
  [
    "Live → Ended (stopped)",
    online,
    refused("sharing_stopped"),
    ended("stopped"),
  ],
  [
    "Live → Ended (link reset)",
    online,
    refused("link_reset"),
    ended("link_reset"),
  ],
  ["Live → Ended (expired)", online, refused("expired"), ended("expired")],
  [
    "ViewOnly → Ended (stopped)",
    viewOnly,
    refused("sharing_stopped"),
    ended("stopped"),
  ],
  [
    "ViewOnly → Ended (link reset)",
    viewOnly,
    refused("link_reset"),
    ended("link_reset"),
  ],
  [
    "ViewOnly → Ended (expired)",
    viewOnly,
    refused("expired"),
    ended("expired"),
  ],
  ["Live → Removed", online, refused("removed"), { kind: "removed" }],
  ["ViewOnly → Removed", viewOnly, refused("removed"), { kind: "removed" }],
  [
    "Live → SharesOff",
    online,
    { type: "FEATURES", shares: false },
    { kind: "shares_off", resume: online },
  ],
  [
    "SharesOff → Live",
    { kind: "shares_off", resume: online },
    { type: "FEATURES", shares: true },
    connecting,
  ],
  ["Live → Local (stop sharing)", online, { type: "STOP_SHARING" }, LOCAL],
  [
    "Live → Local (stop syncing here)",
    online,
    { type: "STOP_SYNCING_HERE" },
    LOCAL,
  ],
  ["Ended → Local", ended("stopped"), { type: "KEEP_AS_LOCAL" }, LOCAL],
  ["Removed → Local", { kind: "removed" }, { type: "KEEP_AS_LOCAL" }, LOCAL],
  ["Ended → Sharing", ended("expired"), { type: "SHARE_AGAIN" }, sharing],
];

describe("every §6.1 transition", () => {
  test.each(TRANSITIONS)("%s", (_name, from, event, to) => {
    expect(reduceSync(from, event)).toEqual(to);
  });
});

describe("what never moves", () => {
  const ALL_EVENTS: SyncEvent[] = [
    { type: "SHARE_CONFIRMED" },
    { type: "SHARE_COMMITTED" },
    { type: "SHARE_FAILED" },
    { type: "SHARE_CANCELLED" },
    { type: "APP_RESTART" },
    { type: "SHARE_AGAIN" },
    { type: "SYNCED", role: "edit" },
    { type: "SYNCED", role: "view" },
    { type: "SOCKET_DOWN" },
    { type: "GRACE_ELAPSED" },
    { type: "NAV_OFFLINE" },
    { type: "CAPTIVE" },
    { type: "NAV_ONLINE" },
    { type: "RETRY_NOW" },
    { type: "BACKOFF_TICK" },
    refused("sharing_stopped"),
    refused("removed"),
    { type: "ROLE_VIEW", forkedEdits: true },
    { type: "FEATURES", shares: false },
    { type: "FEATURES", shares: true },
    { type: "APP_VERSION_CHANGED" },
    { type: "SIZE_BELOW_LIMIT" },
    { type: "STOP_SHARING" },
    { type: "STOP_SYNCING_HERE" },
    { type: "KEEP_AS_LOCAL" },
  ];

  test("Local leaves only on Share (late provider events change nothing)", () => {
    for (const event of ALL_EVENTS) {
      const next = reduceSync(LOCAL, event);
      if (event.type === "SHARE_CONFIRMED") expect(next).toEqual(sharing);
      else expect(next).toBe(LOCAL);
    }
  });

  test("Removed never shares again", () => {
    const removed: SyncState = { kind: "removed" };
    expect(reduceSync(removed, { type: "SHARE_AGAIN" })).toBe(removed);
    expect(reduceSync(removed, { type: "SHARE_CONFIRMED" })).toBe(removed);
  });

  test("an unknown reason pauses as refused and nothing but a new build retries it", () => {
    const state = reduceSync(online, refused("something_new"));
    expect(state).toEqual(paused("refused"));
    for (const event of ALL_EVENTS)
      if (event.type !== "APP_VERSION_CHANGED" && event.type !== "REFUSED")
        expect(
          ["paused", "shares_off", "local", "view_only"].includes(
            reduceSync(state, event).kind,
          ),
        ).toBe(true);
    expect(reduceSync(state, { type: "BACKOFF_TICK" })).toBe(state);
    expect(reduceSync(state, { type: "RETRY_NOW" })).toBe(state);
    expect(retriesOnItsOwn(state)).toBe(false);
  });

  test("share_unavailable is never terminal: it waits as busy and keeps its link", () => {
    const state = reduceSync(online, refused("share_unavailable"));
    expect(state).toEqual(paused("busy"));
    expect(retriesOnItsOwn(state)).toBe(true);
    expect(persistedRemote(state)).toEqual({
      status: "live",
      statusReason: null,
    });
  });

  test("server_busy (the server's memory budget) waits as busy, retrying on its own", () => {
    const state = reduceSync(online, refused("server_busy"));
    expect(state).toEqual(paused("busy"));
    expect(retriesOnItsOwn(state)).toBe(true);
  });

  test("refusal text that names an Object prototype key is still unknown", () => {
    expect(refusalOf("toString")).toEqual({ to: "paused", reason: "refused" });
    expect(refusalOf("__proto__")).toEqual({ to: "paused", reason: "refused" });
  });

  test("a view-only document ignores pause reasons (it pushes nothing)", () => {
    expect(reduceSync(viewOnly, refused("document_too_large"))).toBe(viewOnly);
  });

  test("a size refusal keeps the sizes for the popover", () => {
    expect(
      reduceSync(online, {
        type: "REFUSED",
        reason: "document_too_large",
        size: { bytes: 2_300_000, limit: 2_000_000 },
      }),
    ).toEqual({
      kind: "paused",
      reason: "too_large",
      attempt: 1,
      size: { bytes: 2_300_000, limit: 2_000_000 },
    });
  });

  test("repeated busy refusals count attempts; a sync resets them", () => {
    let state: SyncState = online;
    for (let i = 0; i < 3; i++) {
      state = reduceSync(state, refused("rate_limited"));
      state = reduceSync(state, { type: "BACKOFF_TICK" });
    }
    expect(state).toEqual({
      kind: "live",
      connection: "connecting",
      attempt: 3,
    });
    expect(reduceSync(state, { type: "SYNCED", role: "edit" })).toEqual(online);
  });
});

describe("backoff (2 s base, doubling, 5 min cap, ±50%)", () => {
  test("the midpoint doubles and caps", () => {
    const mid = () => 0.5;
    expect(retryDelayMs(1, mid)).toBe(RETRY_BASE_MS);
    expect(retryDelayMs(2, mid)).toBe(4_000);
    expect(retryDelayMs(5, mid)).toBe(32_000);
    expect(retryDelayMs(9, mid)).toBe(RETRY_CAP_MS);
    expect(retryDelayMs(1_000, mid)).toBe(RETRY_CAP_MS);
  });

  test("jitter spans ±50%", () => {
    expect(retryDelayMs(1, () => 0)).toBe(1_000);
    expect(retryDelayMs(1, () => 0.999_999)).toBe(3_000);
    expect(retryDelayMs(20, () => 0)).toBe(RETRY_CAP_MS / 2);
  });

  test("only Offline and Paused(busy) retry on their own", () => {
    expect(retriesOnItsOwn(offline)).toBe(true);
    expect(retriesOnItsOwn(busy)).toBe(true);
    for (const state of [
      LOCAL,
      online,
      connecting,
      paused("too_large"),
      paused("comments_full"),
      ended("stopped"),
      { kind: "shares_off", resume: online } as SyncState,
    ])
      expect(retriesOnItsOwn(state)).toBe(false);
  });
});

describe("persistence in remotes", () => {
  test("Local, Sharing and Joining store no row", () => {
    expect(persistedRemote(LOCAL)).toBeNull();
    expect(persistedRemote(sharing)).toBeNull();
    expect(persistedRemote(JOINING)).toBeNull();
  });

  test("paused reasons persist except busy; a restart never redials them", () => {
    for (const reason of [
      "too_large",
      "update_needed",
      "refused",
      "comments_full",
    ] as const) {
      const stored = persistedRemote(paused(reason));
      expect(stored).toEqual({ status: "paused", statusReason: reason });
      const reopened = syncStateFromRemote(stored);
      expect(reopened).toEqual({ kind: "paused", reason, attempt: 0 });
      expect(wantsConnection(reopened)).toBe(false);
    }
  });

  test("every stored state round-trips", () => {
    for (const state of [
      viewOnly,
      ended("stopped"),
      ended("link_reset"),
      ended("expired"),
      { kind: "removed" } as SyncState,
    ])
      expect(syncStateFromRemote(persistedRemote(state))).toEqual(state);
    expect(syncStateFromRemote(persistedRemote(online))).toEqual(connecting);
    expect(syncStateFromRemote(persistedRemote(busy))).toEqual(connecting);
    expect(syncStateFromRemote(null)).toEqual(LOCAL);
  });

  test("a row this build can't read pauses as refused instead of dialling", () => {
    const state = syncStateFromRemote({
      status: "teleported",
      statusReason: null,
    });
    expect(state).toEqual({ kind: "paused", reason: "refused", attempt: 0 });
    expect(
      syncStateFromRemote({ status: "paused", statusReason: "weird" }),
    ).toEqual({ kind: "paused", reason: "refused", attempt: 0 });
  });
});

describe("editability (§6.1, highest priority first)", () => {
  const none = { libraryTooNew: false, docTooNew: false, unrepairable: false };
  test("library, document, repair, then view-only", () => {
    expect(readOnlyReasonOf(none, online)).toBeNull();
    expect(readOnlyReasonOf(none, viewOnly)).toBe("view_only");
    expect(readOnlyReasonOf({ ...none, unrepairable: true }, viewOnly)).toBe(
      "unrepairable",
    );
    expect(
      readOnlyReasonOf(
        { ...none, docTooNew: true, unrepairable: true },
        viewOnly,
      ),
    ).toBe("doc_too_new");
    expect(
      readOnlyReasonOf(
        { libraryTooNew: true, docTooNew: true, unrepairable: true },
        viewOnly,
      ),
    ).toBe("library_too_new");
  });

  test("Ended, Removed and Paused stay editable (your copy is kept)", () => {
    for (const state of [
      ended("stopped"),
      { kind: "removed" } as SyncState,
      busy,
    ])
      expect(readOnlyReasonOf(none, state)).toBeNull();
  });

  test("app health is apart from both", () => {
    expect(healthWarns(HEALTHY)).toBe(false);
    expect(healthWarns({ ...HEALTHY, cantSave: true })).toBe(true);
  });
});

describe("sharing turned off on the server keeps what it interrupted (#276 review)", () => {
  const off: SyncEvent = { type: "FEATURES", shares: false };
  const on: SyncEvent = { type: "FEATURES", shares: true };

  test("a view-only document stays view-only, and read-only, through it", () => {
    const stopped = reduceSync(viewOnly, off);
    expect(stopped).toEqual({
      kind: "shares_off",
      resume: viewOnly,
    } as SyncState);
    expect(persistedRemote(stopped)).toEqual({
      status: "view_only",
      statusReason: null,
    });
    const none = {
      libraryTooNew: false,
      docTooNew: false,
      unrepairable: false,
    };
    const back = reduceSync(stopped, on);
    expect(back).toEqual(viewOnly);
    expect(readOnlyReasonOf(none, back)).toBe("view_only");
  });

  test("a refused or too-large pause survives it and a restart", () => {
    for (const reason of [
      "refused",
      "too_large",
      "update_needed",
      "comments_full",
    ] as const) {
      const stopped = reduceSync(paused(reason), off);
      expect(stopped).toEqual({
        kind: "shares_off",
        resume: paused(reason),
      } as SyncState);
      expect(persistedRemote(stopped)).toEqual({
        status: "paused",
        statusReason: reason,
      });
      expect(reduceSync(stopped, on)).toEqual(paused(reason));
      expect(
        wantsConnection(syncStateFromRemote(persistedRemote(stopped))),
      ).toBe(false);
    }
  });

  test("a live one redials when sharing comes back, and late refusals are ignored", () => {
    const stopped = reduceSync(offline, off);
    expect(reduceSync(stopped, refused("rate_limited"))).toBe(stopped);
    expect(reduceSync(stopped, { type: "BACKOFF_TICK" })).toBe(stopped);
    expect(retriesOnItsOwn(stopped)).toBe(false);
    expect(reduceSync(stopped, on)).toEqual({
      kind: "live",
      connection: "connecting",
      attempt: 1,
    });
  });
});

describe("joining (#276 review)", () => {
  test("an offline join backs off, counts attempts and can be cancelled", () => {
    let state = reduceSync(JOINING, { type: "GRACE_ELAPSED" });
    expect(state).toEqual({
      kind: "joining",
      connection: "offline",
      attempt: 1,
    });
    expect(retriesOnItsOwn(state)).toBe(true);
    expect(wantsConnection(state)).toBe(false);
    state = reduceSync(state, { type: "BACKOFF_TICK" });
    expect(state).toEqual({
      kind: "joining",
      connection: "connecting",
      attempt: 1,
    });
    state = reduceSync(state, { type: "SOCKET_DOWN" });
    expect(state).toEqual({
      kind: "joining",
      connection: "offline",
      attempt: 2,
    });
    expect(reduceSync(state, { type: "JOIN_CANCELLED" })).toEqual(LOCAL);
    expect(reduceSync(JOINING, { type: "CAPTIVE" }).kind).toBe("joining");
  });

  test("a join refused as busy or outdated stores nothing and resumes as a join", () => {
    const busyJoin = reduceSync(JOINING, refused("rate_limited"));
    expect(busyJoin).toEqual({
      kind: "paused",
      reason: "busy",
      attempt: 1,
      joining: true,
    });
    expect(persistedRemote(busyJoin)).toBeNull();
    expect(reduceSync(busyJoin, { type: "BACKOFF_TICK" })).toEqual({
      kind: "joining",
      connection: "connecting",
      attempt: 1,
    });
    const outdated = reduceSync(JOINING, refused("client_outdated"));
    expect(persistedRemote(outdated)).toBeNull();
    expect(reduceSync(outdated, { type: "JOIN_CANCELLED" })).toEqual(LOCAL);
    // A join has no share to stop or turn off yet.
    expect(reduceSync(outdated, { type: "FEATURES", shares: false })).toBe(
      outdated,
    );
    // Ends still end it.
    expect(reduceSync(busyJoin, refused("link_reset"))).toEqual(
      ended("link_reset"),
    );
  });
});

describe("update_overlap is transient (the guard's overlap rule)", () => {
  const online: SyncState = { kind: "live", connection: "online", attempt: 0 };
  const run = (state: SyncState, ...events: SyncEvent[]) =>
    events.reduce(reduceSync, state);
  const refused = (reason: string): SyncEvent => ({ type: "REFUSED", reason });

  test.each(["update_overlap", "comments_unresolved", "comment_rate"])(
    "%s pauses as transient and retries on its own",
    (reason) => {
      const paused = run(online, refused(reason));
      expect(paused).toEqual({
        kind: "paused",
        reason: "transient",
        attempt: 1,
      });
      expect(retriesOnItsOwn(paused)).toBe(true);
      expect(persistedRemote(paused)).toEqual({
        status: "live",
        statusReason: null,
      });
    },
  );

  test("counts across syncs, stops after five tries, and Retry starts over", () => {
    let state: SyncState = online;
    // Each try: refused right after the sync that follows the backoff.
    for (let tries = 1; tries <= TRANSIENT_RETRY_TRIES + 1; tries++) {
      state = run(state, refused("update_overlap"));
      expect(state).toMatchObject({ reason: "transient", attempt: tries });
      expect(retriesOnItsOwn(state)).toBe(tries <= TRANSIENT_RETRY_TRIES);
      if (tries <= TRANSIENT_RETRY_TRIES)
        state = run(
          state,
          { type: "BACKOFF_TICK" },
          { type: "SYNCED", role: "edit" },
        );
    }
    // Waiting for the person: a tick does nothing.
    expect(run(state, { type: "BACKOFF_TICK" })).toBe(state);
    const retried = run(state, { type: "RETRY_NOW" });
    expect(retried).toEqual(connecting);
    expect(run(retried, refused("update_overlap"))).toMatchObject({
      attempt: 1,
    });
  });

  test("a stable stretch clears the count; a socket drop keeps it", () => {
    const after = run(
      online,
      refused("update_overlap"),
      { type: "BACKOFF_TICK" },
      { type: "SYNCED", role: "edit" },
    );
    expect(after).toEqual({
      kind: "live",
      connection: "online",
      attempt: 0,
      transientTries: 1,
    });
    expect(run(after, { type: "SOCKET_DOWN" })).toMatchObject({
      transientTries: 1,
    });
    expect(run(after, { type: "SYNC_STABLE" })).toEqual(online);
    expect(run(online, { type: "SYNC_STABLE" })).toBe(online);
  });

  test("backs off 2 s doubling to 30 s, under Throttle's 15 a minute", () => {
    const mid = () => 0.5;
    const delays = [1, 2, 3, 4, 5].map((attempt) =>
      retryDelayFor({ kind: "paused", reason: "transient", attempt }, mid),
    );
    expect(delays).toEqual([2000, 4000, 8000, 16000, TRANSIENT_RETRY_CAP_MS]);
    // Even at the shortest jitter, five tries take 30 s: six dials in
    // half a minute.
    const fastest = [1, 2, 3, 4, 5].reduce(
      (sum, attempt) =>
        sum +
        retryDelayFor(
          { kind: "paused", reason: "transient", attempt },
          () => 0,
        ),
      0,
    );
    expect(fastest).toBeGreaterThanOrEqual(30_000);
    expect(
      retryDelayFor({ kind: "paused", reason: "busy", attempt: 9 }, mid),
    ).toBe(retryDelayMs(9, mid));
  });
});

describe("transient retry count across other refusals and SYNC_STABLE", () => {
  const online: SyncState = { kind: "live", connection: "online", attempt: 0 };
  const run = (state: SyncState, ...events: SyncEvent[]) =>
    events.reduce(reduceSync, state);
  const refused = (reason: string): SyncEvent => ({ type: "REFUSED", reason });
  const resync: SyncEvent[] = [
    { type: "BACKOFF_TICK" },
    { type: "SYNCED", role: "edit" },
  ];

  test("alternating busy and transient refusals still reach the cap", () => {
    let state: SyncState = online;
    for (let tries = 1; tries <= TRANSIENT_RETRY_TRIES; tries++) {
      state = run(state, refused("update_overlap"));
      expect(state).toMatchObject({ reason: "transient", attempt: tries });
      // A busy refusal in between keeps the count.
      state = run(state, ...resync, refused("rate_limited"));
      expect(state).toMatchObject({ reason: "busy", transientTries: tries });
      state = run(state, ...resync);
    }
    state = run(state, refused("update_overlap"));
    expect(state).toMatchObject({
      reason: "transient",
      attempt: TRANSIENT_RETRY_TRIES + 1,
    });
    expect(retriesOnItsOwn(state)).toBe(false);
  });

  test("syncs alone never clear the count; SYNC_STABLE does (the driver sends it)", () => {
    expect(SYNC_STABLE_MS).toBe(30_000);
    const after = run(online, refused("update_overlap"), ...resync);
    // Many quiet syncs later, the count is still there…
    const later = run(after, ...resync, ...resync);
    expect(later).toMatchObject({ transientTries: 1 });
    // …until the stable stretch is reported.
    expect(run(later, { type: "SYNC_STABLE" })).toEqual(online);
  });
});
