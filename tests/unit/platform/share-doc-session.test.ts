/**
 * The `/s/` view's session keeps the share server's client contract
 * (plan §6, as built): `share_unavailable` and `busy` retry with backoff,
 * `view_only` rejoins read-only with `auth_view`, end reasons and an
 * outdated client stop for good.
 */
import { describe, expect, it } from "bun:test";
import { EventEmitter } from "node:events";

import * as Y from "yjs";

import {
  CLIENT_OUTDATED_REASON,
  createShareSession,
  DOCUMENT_TOO_LARGE_REASON,
  RETRY_MAX_MS,
  retryDelay,
  SCHEMA_REJECTED_REASON,
  SERVER_BUSY_REASON,
  type ShareProvider,
  STABLE_SYNC_MS,
} from "@/lib/platform/web/share-doc-session";
import { CLIENT_OUTDATED_REASON as GATE_REASON } from "@/lib/security/client-schema-gate";
import type { ShareEndReason } from "@/lib/sharing/share-reasons";
import { RETRYABLE_TRIES } from "@/lib/sync/retryable-refusals";

const ID = "7f3a2c1e-9b4d-4e8f-a1b2-c3d4e5f6a7b8";
const TOKENS = { role: "edit", token: "EDIT", viewToken: "VIEW" } as const;

function setup(
  tokens:
    | typeof TOKENS
    | { role: "view"; token: string; viewToken: string } = TOKENS,
  hooks: {
    onAssetAvailable?: (hex: string) => void;
    onSynced?: () => void;
  } = {},
) {
  const events = new EventEmitter();
  const calls: string[] = [];
  const timers: { run: () => void; ms: number }[] = [];
  let getToken: () => string = () => "";
  const provider = {
    on: (event: string, listener: (...args: unknown[]) => void) => {
      events.on(event, listener);
      return provider;
    },
    connect: async () => {
      calls.push(`connect:${getToken()}`);
    },
    disconnect: () => {
      calls.push("disconnect");
    },
    destroy: () => calls.push("destroy"),
    isSynced: false,
    hasUnsyncedChanges: false,
  } as unknown as ShareProvider;
  const share = createShareSession({
    wsUrl: "ws://127.0.0.1:4511",
    shareId: ID,
    tokens,
    random: () => 1,
    ...hooks,
    setTimer: (run, ms) => {
      timers.push({ run, ms });
      return () => {};
    },
    createProvider: (options) => {
      getToken = options.token;
      expect(options.name).toBe(`share:${ID}`);
      expect(options.url).toContain("schema=");
      return provider;
    },
  });
  const handle = share.session.open(share.docId);
  return { share, handle, events, calls, timers, token: () => getToken() };
}

describe("createShareSession", () => {
  it("connects with the link's token and turns ready on the first sync", () => {
    const { share, handle, events, token } = setup();
    expect(token()).toBe("EDIT");
    expect(handle.getState().ready).toBe(false);
    events.emit("authenticated", { scope: "read-write" });
    events.emit("synced", {});
    expect(handle.getState()).toMatchObject({
      ready: true,
      authoritative: true,
      readOnlyReason: null,
    });
    expect(share.getConnection()).toEqual({ kind: "live", readOnly: false });
  });

  it("a view link is read-only from the start", () => {
    const { handle, events } = setup({
      role: "view",
      token: "VIEW",
      viewToken: "VIEW",
    });
    events.emit("authenticated", { scope: "readonly" });
    events.emit("synced", {});
    expect(handle.getState().readOnlyReason).toBe("view_only");
  });

  it("retries share_unavailable and busy with growing backoff, never giving up", () => {
    const { share, events, timers, calls } = setup();
    for (let i = 0; i < 6; i++)
      events.emit("authenticationFailed", {
        reason: i % 2 ? "busy" : "share_unavailable",
      });
    expect(timers.map((t) => t.ms)).toEqual([
      2000, 4000, 8000, 16000, 30000, 30000,
    ]);
    expect(share.getConnection()).toMatchObject({ kind: "retrying" });
    timers[0].run();
    expect(calls.at(-1)).toBe("connect:EDIT");
    // Joining alone doesn't reset the backoff…
    events.emit("authenticated", { scope: "read-write" });
    events.emit("authenticationFailed", { reason: "share_unavailable" });
    expect(timers.at(-1)?.ms).toBe(30000);
    // …staying synced for STABLE_SYNC_MS does.
    events.emit("authenticated", { scope: "read-write" });
    events.emit("synced", {});
    const stable = timers.at(-1);
    expect(stable?.ms).toBe(STABLE_SYNC_MS);
    stable?.run();
    events.emit("authenticationFailed", { reason: "share_unavailable" });
    expect(timers.at(-1)?.ms).toBe(2000);
  });

  it("view_only rejoins once with auth_view, read-only", () => {
    const { share, handle, events, timers, calls, token } = setup();
    events.emit("authenticationFailed", { reason: "view_only" });
    expect(token()).toBe("VIEW");
    expect(timers.at(-1)?.ms).toBe(0);
    timers.at(-1)?.run();
    expect(calls.at(-1)).toBe("connect:VIEW");
    expect(handle.getState().readOnlyReason).toBe("view_only");
    expect(share.getConnection()).toEqual({ kind: "connecting" });
  });

  for (const reason of [
    "sharing_stopped",
    "link_reset",
    "expired",
    "removed",
  ]) {
    it(`${reason} is terminal: read-only, disconnected, no retry`, () => {
      const { share, handle, events, timers, calls } = setup();
      events.emit("authenticated", { scope: "read-write" });
      events.emit("authenticationFailed", { reason });
      expect(share.getConnection()).toEqual({
        kind: "ended",
        reason: reason as ShareEndReason,
      });
      expect(handle.getState().readOnlyReason).toBe("view_only");
      expect(calls.at(-1)).toBe("disconnect");
      events.emit("authenticationFailed", { reason: "share_unavailable" });
      expect(timers).toEqual([]);
    });
  }

  it("an outdated client stops; an unknown refusal stops too", () => {
    const outdated = setup();
    outdated.events.emit("authenticationFailed", {
      reason: CLIENT_OUTDATED_REASON,
    });
    expect(outdated.share.getConnection()).toEqual({ kind: "outdated" });
    const other = setup();
    other.events.emit("authenticationFailed", { reason: "something_new" });
    expect(other.share.getConnection()).toEqual({
      kind: "refused",
      reason: "something_new",
    });
  });

  it("opens only its own document", () => {
    const { share } = setup();
    expect(() => share.session.open("playground")).toThrow();
  });

  it("matches the server gate's outdated reason", () => {
    expect(CLIENT_OUTDATED_REASON).toBe(GATE_REASON);
  });
});

describe("retryDelay", () => {
  it("doubles from 2 s to the 30 s cap, jittered down to half", () => {
    expect(retryDelay(0, () => 1)).toBe(2000);
    expect(retryDelay(0, () => 0)).toBe(1000);
    expect(retryDelay(10, () => 1)).toBe(RETRY_MAX_MS);
  });
});

describe("a close from the server", () => {
  it("rejoins after a backoff, ignoring the closes its own reconnect causes", () => {
    const { share, events, timers, calls } = setup();
    events.emit("authenticated", { scope: "read-write" });
    events.emit("close", { event: { code: 1000, reason: "" } });
    expect(share.getConnection()).toEqual({ kind: "connecting" });
    expect(timers.map((t) => t.ms)).toEqual([2000]);
    // The disconnect it ran may echo a close: no second timer.
    events.emit("close", { event: { code: 1000, reason: "" } });
    expect(timers).toHaveLength(1);
    timers[0].run();
    expect(calls.at(-1)).toBe("connect:EDIT");
    // The server now says why.
    events.emit("authenticationFailed", { reason: "sharing_stopped" });
    expect(share.getConnection()).toEqual({
      kind: "ended",
      reason: "sharing_stopped",
    });
  });

  it("does nothing once stopped", () => {
    const { events, timers } = setup();
    events.emit("authenticationFailed", { reason: "removed" });
    events.emit("close", { event: { code: 1000, reason: "" } });
    expect(timers).toEqual([]);
  });
});

describe("closes the server would repeat (no reconnect loop)", () => {
  for (const reason of [DOCUMENT_TOO_LARGE_REASON, SCHEMA_REJECTED_REASON]) {
    it(`${reason} stops syncing for good, read-only, with no reconnect`, () => {
      const { share, handle, events, timers, calls } = setup();
      events.emit("authenticated", { scope: "read-write" });
      events.emit("synced", {});
      const before = timers.length;
      events.emit("close", { event: { code: 1000, reason } });
      expect(share.getConnection()).toEqual({ kind: "refused", reason });
      expect(handle.getState().readOnlyReason).toBe("view_only");
      expect(calls.at(-1)).toBe("disconnect");
      // Only the (cancelled) stable timer from the sync: no reconnect.
      expect(timers.length).toBe(before);
      events.emit("close", { event: { code: 1000, reason: "" } });
      expect(timers.length).toBe(before);
    });
  }

  it("a close right after every join backs off instead of looping", () => {
    const { events, timers } = setup();
    const delays: number[] = [];
    for (let i = 0; i < 6; i++) {
      events.emit("authenticated", { scope: "read-write" });
      events.emit("synced", {});
      events.emit("close", { event: { code: 1000, reason: "" } });
      const retry = timers.at(-1);
      delays.push(retry?.ms ?? -1);
      retry?.run();
    }
    expect(delays).toEqual([2000, 4000, 8000, 16000, 30000, 30000]);
  });

  it("matches collab-session's stop-sync reasons", async () => {
    const sandbox = await import("@/lib/collab-session");
    expect(DOCUMENT_TOO_LARGE_REASON).toBe(sandbox.DOCUMENT_TOO_LARGE_REASON);
    expect(SCHEMA_REJECTED_REASON).toBe(sandbox.SCHEMA_REJECTED_REASON);
  });
});

describe("images (P4.4d-3)", () => {
  it("passes the server's asset_available on, and nothing else", () => {
    const seen: string[] = [];
    const { events } = setup(TOKENS, { onAssetAvailable: (h) => seen.push(h) });
    const hex = "a".repeat(64);
    events.emit("stateless", {
      payload: JSON.stringify({ t: "asset_available", h: hex }),
    });
    events.emit("stateless", { payload: "not json" });
    events.emit("stateless", {
      payload: JSON.stringify({ t: "asset_available", h: "../x" }),
    });
    expect(seen).toEqual([hex]);
  });

  it("tells the images about every sync, never after it stopped", () => {
    let synced = 0;
    const { events } = setup(TOKENS, { onSynced: () => synced++ });
    events.emit("synced", {});
    events.emit("synced", {});
    expect(synced).toBe(2);
    events.emit("authenticationFailed", { reason: "sharing_stopped" });
    events.emit("synced", {});
    expect(synced).toBe(2);
  });
});

describe("server_busy (the server's memory budget)", () => {
  it("a refused load retries with backoff, never faster than 30 s", () => {
    const { share, events, timers } = setup();
    for (let i = 0; i < 6; i++)
      events.emit("authenticationFailed", { reason: SERVER_BUSY_REASON });
    expect(timers.map((t) => t.ms)).toEqual([
      2000, 4000, 8000, 16000, 30000, 30000,
    ]);
    expect(share.getConnection()).toMatchObject({
      kind: "retrying",
      reason: SERVER_BUSY_REASON,
    });
  });

  it("a refused edit retries five times, then pauses until retry()", () => {
    const { share, events, timers } = setup();
    const delays: number[] = [];
    for (let tries = 1; tries <= RETRYABLE_TRIES; tries++) {
      events.emit("synced", {});
      const before = timers.length;
      events.emit("close", { event: { reason: SERVER_BUSY_REASON } });
      const timer = timers[before];
      delays.push(timer?.ms ?? -1);
      timer?.run();
    }
    expect(delays).toEqual([2000, 4000, 8000, 16000, RETRY_MAX_MS]);
    events.emit("synced", {});
    const before = timers.length;
    events.emit("close", { event: { reason: SERVER_BUSY_REASON } });
    expect(timers.length).toBe(before);
    expect(share.getConnection()).toEqual({
      kind: "paused",
      reason: SERVER_BUSY_REASON,
    });
  });

  it("matches the server guard's reason", async () => {
    const { SERVER_BUSY } = await import("@/lib/security/hocus-document-guard");
    expect(SERVER_BUSY_REASON).toBe(SERVER_BUSY.reason);
  });
});

describe("retryable refusals (update_overlap)", () => {
  type Timer = { run: () => void; ms: number };
  /** Closes with `reason`; returns the timer that close scheduled, if any. */
  const closeWith = (events: EventEmitter, timers: Timer[], reason: string) => {
    const before = timers.length;
    events.emit("close", { event: { reason } });
    return timers.length > before ? timers[before] : undefined;
  };
  const dials = (calls: string[]) =>
    calls.filter((call) => call.startsWith("connect")).length;
  const reason = "update_overlap";

  it("retries 2 s doubling to 30 s, five times across syncs, then pauses", () => {
    const { share, events, calls, timers } = setup();
    const delays: number[] = [];
    for (let tries = 1; tries <= RETRYABLE_TRIES; tries++) {
      events.emit("synced", {});
      const timer = closeWith(events, timers, reason);
      expect(share.getConnection()).toMatchObject({ kind: "retrying", reason });
      delays.push(timer?.ms ?? -1);
      timer?.run();
    }
    expect(delays).toEqual([2000, 4000, 8000, 16000, RETRY_MAX_MS]);
    const before = dials(calls);
    events.emit("synced", {});
    // Paused: no timer, no dial of its own.
    expect(closeWith(events, timers, reason)).toBeUndefined();
    expect(share.getConnection()).toEqual({ kind: "paused", reason });
    expect(dials(calls)).toBe(before);
    share.retry();
    expect(share.getConnection()).toEqual({ kind: "connecting" });
    timers.at(-1)?.run();
    expect(dials(calls)).toBe(before + 1);
    // Retry starts the count over.
    expect(closeWith(events, timers, reason)?.ms).toBe(2000);
  });

  it("a squatted clock: re-issues under a fresh id, then rejoins (#414)", () => {
    const { handle, events, calls, timers } = setup();
    const { doc, awareness } = handle;
    doc.getText("t").insert(0, "mine");
    const before = doc.clientID;
    events.emit("synced", {});
    events.emit("stateless", {
      payload: JSON.stringify({
        type: "tinydocy:update_overlap",
        client: before,
        clock: 0,
      }),
    });
    const dialed = dials(calls);
    const timer = closeWith(events, timers, reason);
    // Re-issued at the close, before the rejoin dials.
    expect(doc.clientID).not.toBe(before);
    timer?.run();
    expect(dials(calls)).toBe(dialed + 1);
    expect(awareness.clientID).toBe(doc.clientID);
    expect(doc.getText("t").toString()).toBe("mine");
    expect(Y.getState(doc.store, before)).toBe(0);
  });

  it("an honest client's one refusal is followed by a live sync", () => {
    const { share, events, timers } = setup();
    events.emit("synced", {});
    closeWith(events, timers, reason)?.run();
    events.emit("authenticated", { scope: "read-write" });
    events.emit("synced", {});
    expect(share.getConnection()).toEqual({ kind: "live", readOnly: false });
  });

  it("a stable stretch clears the count", () => {
    const { share, events, timers } = setup();
    events.emit("synced", {});
    closeWith(events, timers, reason)?.run();
    events.emit("synced", {});
    timers.at(-1)?.run(); // the stable stretch
    closeWith(events, timers, reason);
    expect(share.getConnection()).toMatchObject({
      kind: "retrying",
      retryInMs: 2000,
    });
  });

  it("retry does nothing unless paused", () => {
    const { share, calls } = setup();
    const before = calls.length;
    share.retry();
    expect(calls).toHaveLength(before);
  });

  it.each(["comments_unresolved", "comment_rate"])(
    "%s retries and pauses the same way (comments design §7.3–§7.4)",
    (comment) => {
      const { share, events, timers } = setup();
      for (let tries = 1; tries <= RETRYABLE_TRIES; tries++) {
        events.emit("synced", {});
        closeWith(events, timers, comment)?.run();
      }
      events.emit("synced", {});
      expect(closeWith(events, timers, comment)).toBeUndefined();
      expect(share.getConnection()).toEqual({
        kind: "paused",
        reason: comment,
      });
    },
  );
});
