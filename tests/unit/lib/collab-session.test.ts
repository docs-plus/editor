import { afterEach, describe, expect, it, mock, vi } from "bun:test";

import * as hocuspocusProvider from "@hocuspocus/provider";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";

import * as serverGate from "@/lib/security/client-schema-gate";
import {
  SCHEMA_REJECTED,
  SERVER_BUSY,
} from "@/lib/security/hocus-document-guard";
import { encodeSyncChecked, parseSyncCheck } from "@/lib/sync/sync-check";

const created: FakeProvider[] = [];

class FakeProvider {
  /** Gives new providers an `onMessage`, so `verifyOnSync` holds (#428). */
  static withOnMessage = false;
  isSynced = false;
  isAttached = true;
  awareness = null;
  unsyncedChanges = 0;
  attach = vi.fn();
  detach = vi.fn();
  destroy = vi.fn();
  send = vi.fn();
  sendStateless = vi.fn();
  forceSync = vi.fn();
  incrementUnsyncedChanges = vi.fn();
  onMessage?: (event: { data: Uint8Array }) => void;
  effectiveName = "";
  configuration = {
    websocketProvider: { configuration: { providerMap: new Map() } },
  };
  private handlers = new Map<string, Set<(payload: unknown) => void>>();
  constructor() {
    created.push(this);
    if (FakeProvider.withOnMessage) this.onMessage = () => {};
  }
  on(event: string, handler: (payload: unknown) => void) {
    if (!this.handlers.has(event)) this.handlers.set(event, new Set());
    this.handlers.get(event)?.add(handler);
  }
  off(event: string, handler: (payload: unknown) => void) {
    this.handlers.get(event)?.delete(handler);
  }
  emit(event: string, payload: unknown) {
    for (const handler of this.handlers.get(event) ?? []) handler(payload);
  }
}

mock.module("@hocuspocus/provider", () => ({
  ...hocuspocusProvider,
  HocuspocusProvider: FakeProvider,
  HocuspocusProviderWebsocket: class {},
}));
// Loaded after the mock: static imports are hoisted above `mock.module`.
const {
  acquireCollabSession,
  CLIENT_OUTDATED_REASON,
  DOCUMENT_DELETED_REASON,
  DOCUMENT_TOO_LARGE_REASON,
  hasUnsyncedCollabChanges,
  liveSessionNames,
  OFFLINE_BUDGET_REASON,
  onSynced,
  releaseCollabSession,
  SCHEMA_REJECTED_REASON,
  SERVER_BUSY_REASON,
  subscribeUnsyncedChanges,
  UPDATE_OVERLAP_REASON,
} = await import("@/lib/collab-session");
const { RETRYABLE_STABLE_MS, RETRYABLE_TRIES } = await import(
  "@/lib/sync/retryable-refusals"
);
const { HOLD_RESYNCS, HOLD_TIMEOUT_MS } = await import(
  "@/lib/sync/held-deletes"
);

const unique = () => `doc-${crypto.randomUUID()}`;

/** The server acknowledged everything: the provider's count reached 0. */
const acknowledge = (provider: FakeProvider) =>
  provider.emit("unsyncedChanges", { number: 0 });

afterEach(() => {
  FakeProvider.withOnMessage = false;
  // Sessions are module state: leave none dirty for the next test.
  for (const provider of created) acknowledge(provider);
  vi.useRealTimers();
  created.length = 0;
});

describe("collab sessions", () => {
  it("reuses a live session when remounted within the release delay", () => {
    vi.useFakeTimers();
    const name = unique();
    const first = acquireCollabSession(name);
    releaseCollabSession(name);
    vi.advanceTimersByTime(500);
    const second = acquireCollabSession(name);
    expect(second.provider).toBe(first.provider);
    expect(created).toHaveLength(1);
    expect(created[0]?.destroy).not.toHaveBeenCalled();
  });

  it("destroys an unused session after the delay", () => {
    vi.useFakeTimers();
    const name = unique();
    acquireCollabSession(name);
    releaseCollabSession(name);
    vi.advanceTimersByTime(1001);
    expect(created[0]?.destroy).toHaveBeenCalledOnce();
    acquireCollabSession(name);
    expect(created).toHaveLength(2);
  });

  it("stops syncing a document the server refused for size", () => {
    const session = acquireCollabSession(unique());
    const provider = created[0] as FakeProvider;
    provider.emit("close", { event: { code: 1000, reason: "" } });
    expect(provider.detach).not.toHaveBeenCalled();

    provider.emit("close", { event: { reason: DOCUMENT_TOO_LARGE_REASON } });
    provider.emit("close", { event: { reason: DOCUMENT_TOO_LARGE_REASON } });
    expect(provider.detach).toHaveBeenCalledOnce();
    expect(session.rejectedReason).toBe(DOCUMENT_TOO_LARGE_REASON);
  });
});

describe("retryable refusals (update_overlap)", () => {
  const overlap = (provider: FakeProvider) =>
    provider.emit("close", { event: { reason: UPDATE_OVERLAP_REASON } });

  it("rejoins after a backoff: an honest client recovers in one retry", () => {
    vi.useFakeTimers();
    const session = acquireCollabSession(unique());
    const provider = created[0] as FakeProvider;
    const attached = provider.attach.mock.calls.length;
    session.doc.getText("t").insert(0, "typed");
    overlap(provider);
    expect(provider.detach).toHaveBeenCalledOnce();
    expect(provider.attach).toHaveBeenCalledTimes(attached);
    vi.advanceTimersByTime(2_000);
    // Attached again: it authenticates and its sync step 2 goes out.
    expect(provider.attach).toHaveBeenCalledTimes(attached + 1);
    provider.emit("synced", {});
    expect(session.rejectedReason).toBeNull();
    // Still dirty until the server acknowledges: nothing is dropped.
    expect(hasUnsyncedCollabChanges()).toBe(true);
  });

  it("rejoins a client whose offline budget ran out during the wait", () => {
    vi.useFakeTimers();
    const session = acquireCollabSession(unique());
    const provider = created[0] as FakeProvider;
    const attached = provider.attach.mock.calls.length;
    overlap(provider);
    // A big paste while detached: past the offline budget, so it pauses.
    session.doc.getText("t").insert(0, "x".repeat(600 * 1024));
    expect(session.rejectedReason).toBe(OFFLINE_BUDGET_REASON);
    vi.advanceTimersByTime(2_000);
    // Rejoined anyway: only a sync can lift the offline pause.
    expect(provider.attach).toHaveBeenCalledTimes(attached + 1);
    provider.emit("synced", {});
    expect(session.rejectedReason).toBeNull();
  });

  it("still stops after five tries while the offline budget is spent", () => {
    vi.useFakeTimers();
    const session = acquireCollabSession(unique());
    const provider = created[0] as FakeProvider;
    const attached = provider.attach.mock.calls.length;
    overlap(provider);
    session.doc.getText("t").insert(0, "x".repeat(600 * 1024));
    expect(session.rejectedReason).toBe(OFFLINE_BUDGET_REASON);
    for (let tries = 1; tries <= RETRYABLE_TRIES; tries++) {
      vi.advanceTimersByTime(30_000);
      expect(provider.attach).toHaveBeenCalledTimes(attached + tries);
      // Refused again before any sync: the offline pause stays.
      overlap(provider);
    }
    vi.advanceTimersByTime(60_000);
    expect(provider.attach).toHaveBeenCalledTimes(attached + RETRYABLE_TRIES);
    expect(session.rejectedReason).toBe(UPDATE_OVERLAP_REASON);
  });

  it("pauses a client that keeps being refused after five tries", () => {
    vi.useFakeTimers();
    const session = acquireCollabSession(unique());
    const provider = created[0] as FakeProvider;
    const attached = provider.attach.mock.calls.length;
    for (let tries = 1; tries <= RETRYABLE_TRIES; tries++) {
      overlap(provider);
      vi.advanceTimersByTime(30_000);
      expect(provider.attach).toHaveBeenCalledTimes(attached + tries);
      // The refusal comes right after each sync: tries still count.
      provider.emit("synced", {});
    }
    overlap(provider);
    vi.advanceTimersByTime(60_000);
    expect(provider.attach).toHaveBeenCalledTimes(attached + RETRYABLE_TRIES);
    expect(session.rejectedReason).toBe(UPDATE_OVERLAP_REASON);
    // Paused: later closes change nothing.
    overlap(provider);
    expect(provider.detach).toHaveBeenCalledTimes(RETRYABLE_TRIES + 1);
  });

  it("starts the count over after a stable stretch", () => {
    vi.useFakeTimers();
    const session = acquireCollabSession(unique());
    const provider = created[0] as FakeProvider;
    for (let round = 0; round < 3; round++)
      for (let tries = 1; tries <= RETRYABLE_TRIES; tries++) {
        overlap(provider);
        vi.advanceTimersByTime(30_000);
        provider.emit("synced", {});
        if (tries === RETRYABLE_TRIES)
          vi.advanceTimersByTime(RETRYABLE_STABLE_MS);
      }
    expect(session.rejectedReason).toBeNull();
  });
});

describe("unsynced edits", () => {
  const typeLocally = (doc: Y.Doc, text = "x") =>
    doc.getText("t").insert(0, text);

  it("marks a session dirty on a local edit", () => {
    const session = acquireCollabSession(unique());
    expect(hasUnsyncedCollabChanges()).toBe(false);
    typeLocally(session.doc);
    expect(hasUnsyncedCollabChanges()).toBe(true);
  });

  it("does not mark a session dirty on a remote update", () => {
    const session = acquireCollabSession(unique());
    const other = new Y.Doc();
    other.getText("t").insert(0, "remote");
    Y.applyUpdate(session.doc, Y.encodeStateAsUpdate(other), created[0]);
    expect(session.doc.getText("t").toString()).toBe("remote");
    expect(hasUnsyncedCollabChanges()).toBe(false);
  });

  it("keeps a released session with unsynced edits alive", () => {
    vi.useFakeTimers();
    const name = unique();
    const first = acquireCollabSession(name);
    const provider = created[0] as FakeProvider;
    typeLocally(first.doc);
    releaseCollabSession(name);
    vi.advanceTimersByTime(60_000);
    expect(provider.destroy).not.toHaveBeenCalled();

    const again = acquireCollabSession(name);
    expect(again.doc).toBe(first.doc);
    expect(created).toHaveLength(1);
  });

  it("releases the session once the server acknowledges the edits", () => {
    vi.useFakeTimers();
    const name = unique();
    const session = acquireCollabSession(name);
    const provider = created[0] as FakeProvider;
    typeLocally(session.doc);
    releaseCollabSession(name);
    vi.advanceTimersByTime(1001);

    provider.emit("unsyncedChanges", { number: 2 });
    expect(hasUnsyncedCollabChanges()).toBe(true);
    acknowledge(provider);
    expect(hasUnsyncedCollabChanges()).toBe(false);
    vi.advanceTimersByTime(5000);
    expect(provider.destroy).toHaveBeenCalledOnce();
  });

  it("stops waiting for a document the server refused", () => {
    vi.useFakeTimers();
    const name = unique();
    const session = acquireCollabSession(name);
    const provider = created[0] as FakeProvider;
    typeLocally(session.doc);
    provider.emit("authenticationFailed", { reason: "document_deleted" });
    expect(hasUnsyncedCollabChanges()).toBe(false);
    releaseCollabSession(name);
    vi.advanceTimersByTime(1001);
    expect(provider.destroy).toHaveBeenCalledOnce();
  });

  it("does not keep a document refused for size dirty", () => {
    const session = acquireCollabSession(unique());
    const provider = created[0] as FakeProvider;
    typeLocally(session.doc);
    provider.emit("close", { event: { reason: DOCUMENT_TOO_LARGE_REASON } });
    expect(hasUnsyncedCollabChanges()).toBe(false);
    typeLocally(session.doc);
    expect(hasUnsyncedCollabChanges()).toBe(false);
  });

  it("notifies subscribers once per transition", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeUnsyncedChanges(listener);
    const session = acquireCollabSession(unique());
    const provider = created[0] as FakeProvider;
    typeLocally(session.doc, "a");
    typeLocally(session.doc, "b");
    expect(listener).toHaveBeenCalledTimes(1);
    acknowledge(provider);
    acknowledge(provider);
    expect(listener).toHaveBeenCalledTimes(2);
    unsubscribe();
    typeLocally(session.doc);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("counts a reused session that synced before as synced while offline", () => {
    vi.useFakeTimers();
    const name = unique();
    const session = acquireCollabSession(name);
    const provider = created[0] as FakeProvider;
    provider.isSynced = true;
    provider.emit("synced", { state: true });
    // The provider resets isSynced when the socket closes.
    provider.isSynced = false;
    typeLocally(session.doc);
    releaseCollabSession(name);
    vi.advanceTimersByTime(10_000);

    const handler = vi.fn();
    const stop = onSynced(acquireCollabSession(name), handler);
    expect(handler).toHaveBeenCalledOnce();
    stop();
  });

  it("marks a document deleted while away as refused and stops syncing it", () => {
    const session = acquireCollabSession(unique());
    const provider = created.at(-1) as FakeProvider;
    provider.emit("authenticationFailed", { reason: "rate_limited" });
    expect(session.rejectedReason).toBeNull();

    provider.emit("authenticationFailed", { reason: DOCUMENT_DELETED_REASON });
    expect(session.rejectedReason).toBe(DOCUMENT_DELETED_REASON);
    expect(provider.detach).toHaveBeenCalledOnce();
  });
});

describe("schema refusals", () => {
  it("detaches but keeps the copy when the client is outdated", () => {
    const session = acquireCollabSession(unique());
    const provider = created[0] as FakeProvider;
    provider.emit("authenticationFailed", { reason: CLIENT_OUTDATED_REASON });
    expect(provider.detach).toHaveBeenCalledOnce();
    expect(provider.destroy).not.toHaveBeenCalled();
    expect(session.rejectedReason).toBe(CLIENT_OUTDATED_REASON);
    session.doc.getText("t").insert(0, "x");
    expect(hasUnsyncedCollabChanges()).toBe(false);
  });

  it("keeps an outdated client's unsynced edits protected", () => {
    vi.useFakeTimers();
    const name = unique();
    const session = acquireCollabSession(name);
    const provider = created[0] as FakeProvider;
    session.doc.getText("t").insert(0, "typed offline");
    provider.emit("authenticationFailed", { reason: CLIENT_OUTDATED_REASON });
    // Still unsynced: the reloaded bundle uploads them from the device copy.
    expect(hasUnsyncedCollabChanges()).toBe(true);
    releaseCollabSession(name);
    vi.advanceTimersByTime(60_000);
    expect(provider.destroy).not.toHaveBeenCalled();
    expect(liveSessionNames().has(name)).toBe(true);
  });

  it("stops syncing after a schema_rejected close", () => {
    const session = acquireCollabSession(unique());
    const provider = created[0] as FakeProvider;
    session.doc.getText("t").insert(0, "x");
    provider.emit("close", {
      event: { code: SCHEMA_REJECTED.code, reason: SCHEMA_REJECTED_REASON },
    });
    provider.emit("close", {
      event: { code: SCHEMA_REJECTED.code, reason: SCHEMA_REJECTED_REASON },
    });
    expect(provider.detach).toHaveBeenCalledOnce();
    expect(provider.destroy).not.toHaveBeenCalled();
    expect(session.rejectedReason).toBe(SCHEMA_REJECTED_REASON);
    expect(hasUnsyncedCollabChanges()).toBe(false);
  });

  it("stops syncing after a schema_rejected close while paused offline", () => {
    const session = acquireCollabSession(unique());
    const provider = created[0] as FakeProvider;
    session.doc.getText("t").insert(0, "x".repeat(600 * 1024));
    expect(session.rejectedReason).toBe(OFFLINE_BUDGET_REASON);
    provider.emit("close", { event: { reason: SCHEMA_REJECTED_REASON } });
    expect(provider.detach).toHaveBeenCalledOnce();
    expect(session.rejectedReason).toBe(SCHEMA_REJECTED_REASON);
  });

  it("shares reason strings with the server", () => {
    expect(CLIENT_OUTDATED_REASON).toBe(serverGate.CLIENT_OUTDATED_REASON);
    expect(SCHEMA_REJECTED_REASON).toBe(SCHEMA_REJECTED.reason);
  });
});

describe("server_busy (the server's memory budget)", () => {
  it("a refused load detaches, keeps the copy and never rejoins", () => {
    vi.useFakeTimers();
    const session = acquireCollabSession(unique());
    const provider = created[0] as FakeProvider;
    provider.emit("authenticationFailed", { reason: SERVER_BUSY_REASON });
    expect(provider.detach).toHaveBeenCalledOnce();
    expect(provider.destroy).not.toHaveBeenCalled();
    expect(session.rejectedReason).toBe(SERVER_BUSY_REASON);
    // No retry timer: nothing attaches again on its own.
    const attaches = provider.attach.mock.calls.length;
    vi.advanceTimersByTime(10 * 60_000);
    expect(provider.attach.mock.calls.length).toBe(attaches);
  });

  it("a refused edit stops syncing, as at the size cap", () => {
    vi.useFakeTimers();
    const session = acquireCollabSession(unique());
    const provider = created[0] as FakeProvider;
    session.doc.getText("t").insert(0, "x");
    const close = {
      event: { code: SERVER_BUSY.code, reason: SERVER_BUSY_REASON },
    };
    provider.emit("close", close);
    provider.emit("close", close);
    expect(provider.detach).toHaveBeenCalledOnce();
    expect(session.rejectedReason).toBe(SERVER_BUSY_REASON);
    expect(hasUnsyncedCollabChanges()).toBe(false);
    const attaches = provider.attach.mock.calls.length;
    vi.advanceTimersByTime(10 * 60_000);
    expect(provider.attach.mock.calls.length).toBe(attaches);
  });

  it("shares the reason string with the server", () => {
    expect(SERVER_BUSY_REASON).toBe(SERVER_BUSY.reason);
  });
});

describe("a re-send the server never answers (#428)", () => {
  /** The server's sync step 1, holding `doc`'s own clocks. */
  function serverStep1(doc: Y.Doc): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarString(encoder, "");
    encoding.writeVarUint(encoder, 0);
    encoding.writeVarUint(encoder, 0);
    encoding.writeVarUint8Array(encoder, Y.encodeStateVector(doc));
    return encoding.toUint8Array(encoder);
  }

  /** Hocus's frames: an acknowledgement, and a stateless payload. */
  function serverStatus(applied: boolean): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarString(encoder, "");
    encoding.writeVarUint(encoder, 8);
    encoding.writeVarInt(encoder, applied ? 1 : 0);
    return encoding.toUint8Array(encoder);
  }
  function serverStateless(payload: string): Uint8Array {
    const encoder = encoding.createEncoder();
    encoding.writeVarString(encoder, "");
    encoding.writeVarUint(encoder, 5);
    encoding.writeVarString(encoder, payload);
    return encoding.toUint8Array(encoder);
  }

  /** The session's own sync step 1s: sends without an update. */
  const resyncs = (provider: FakeProvider) =>
    provider.send.mock.calls.filter(
      ([, args]) => !(args as { update?: Uint8Array }).update,
    ).length;

  /** Each sync: the re-send, then a check nobody answers; `checks` before. */
  async function unanswered(provider: FakeProvider, doc: Y.Doc, checks = 0) {
    for (let round = 0; round <= HOLD_RESYNCS; round++) {
      provider.onMessage?.({ data: serverStep1(doc) });
      await Promise.resolve();
      expect(provider.sendStateless).toHaveBeenCalledTimes(checks + round + 1);
      expect(provider.detach).not.toHaveBeenCalled();
      vi.advanceTimersByTime(HOLD_TIMEOUT_MS * 2 ** round);
    }
  }

  it("pauses the document after the last re-sync, as a refusal's last try does", async () => {
    vi.useFakeTimers();
    FakeProvider.withOnMessage = true;
    const session = acquireCollabSession(unique());
    const provider = created[0] as FakeProvider;
    // Typed, sent, and never acknowledged: the server holds it.
    session.doc.getText("t").insert(0, "typed");
    expect(hasUnsyncedCollabChanges()).toBe(true);
    // The server echoes a check after refusing a frame: it answers checks,
    // and nothing is acknowledged.
    provider.onMessage?.({ data: serverStep1(session.doc) });
    await Promise.resolve();
    const nonce = parseSyncCheck(provider.sendStateless.mock.calls[0][0]);
    provider.onMessage?.({ data: serverStatus(false) });
    provider.onMessage?.({
      data: serverStateless(encodeSyncChecked(nonce as string)),
    });
    await unanswered(provider, session.doc, 1);
    expect(resyncs(provider)).toBe(HOLD_RESYNCS);
    expect(provider.forceSync).not.toHaveBeenCalled();
    expect(provider.detach).toHaveBeenCalledOnce();
    expect(session.rejectedReason).toBe(UPDATE_OVERLAP_REASON);
    // The device copy keeps the edits; the session can be released.
    expect(hasUnsyncedCollabChanges()).toBe(false);
  });

  it("doesn't pause on a server that never echoes, older than #434 (#443)", async () => {
    vi.useFakeTimers();
    FakeProvider.withOnMessage = true;
    const session = acquireCollabSession(unique());
    const provider = created[0] as FakeProvider;
    session.doc.getText("t").insert(0, "typed");
    await unanswered(provider, session.doc);
    // One more sync, after which deletes apply as they come.
    expect(resyncs(provider)).toBe(HOLD_RESYNCS + 1);
    expect(provider.detach).not.toHaveBeenCalled();
    expect(session.rejectedReason).toBeNull();
  });
});
