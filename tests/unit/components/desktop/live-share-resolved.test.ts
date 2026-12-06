/**
 * `useLiveShare().resolved` (#355 review): the share state is known only
 * once `share.info` answered and, for a shared document, the driver runs.
 * Comments mount on it, so "not loaded yet" is never Local.
 */
import { afterEach, describe, expect, mock, test } from "bun:test";

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import * as Y from "yjs";

import {
  type LiveShare,
  useLiveShare,
} from "@/components/desktop/share/use-live-share";
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import type { DocSession } from "@/lib/platform/doc-session";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const DOC = "0f8fad5b-d9cb-469f-a165-70867728950e";

type Answer = { ok: true; value: unknown } | { ok: false; error: object };
const ok = (value: unknown): Answer => ({ ok: true, value });
const refused = (code: string): Answer => ({
  ok: false,
  error: { code, retryable: false },
});

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
});

function Probe({
  bridge,
  session,
  seen,
}: {
  bridge: TinydocyBridge;
  session: DocSession;
  seen: { current: LiveShare | null };
}) {
  seen.current = useLiveShare(bridge, session, DOC);
  return null;
}

/** Handles opened and released, across a test. */
const handles = { opened: 0, released: 0 };

function harness(answers: Record<string, () => Answer>) {
  const listeners = new Map<string, (payload: unknown) => void>();
  const bridge = {
    invoke: async (channel: string) => {
      const answer = answers[channel];
      return answer ? answer() : refused("x");
    },
    on: (event: string, listener: (payload: unknown) => void) => {
      listeners.set(event, listener);
      return () => listeners.delete(event);
    },
  } as unknown as TinydocyBridge;
  const session = {
    open: () => (
      handles.opened++,
      {
        docId: DOC,
        doc: new Y.Doc(),
        awareness: {},
        provider: null,
        getState: () => ({
          ready: true,
          authoritative: true,
          readOnlyReason: null,
          error: null,
        }),
        subscribe: () => () => {},
        flush: async () => {},
        release: () => {
          handles.released++;
        },
      }
    ),
    flush: async () => {},
    setReadOnly: () => {},
    markSynced: () => {},
  } as unknown as DocSession;
  const seen: { current: LiveShare | null } = { current: null };
  root = createRoot(document.createElement("div"));
  act(() => root?.render(createElement(Probe, { bridge, session, seen })));
  return { seen, listeners };
}

/** Lets the hook's awaits (and dynamic imports) settle. */
async function settle() {
  for (let i = 0; i < 20; i++)
    await act(() => new Promise((resolve) => setTimeout(resolve, 5)));
}

// The live-share chunk, made to fail on demand (a chunk that didn't load).
const realLiveShare = await import("@/lib/platform/desktop/live-share");
// Captured before mocking: the mock replaces the namespace's bindings.
const realTrack = realLiveShare.trackOfflineEdits;
const chunk = { fail: false };
mock.module("@/lib/platform/desktop/live-share", () => ({
  ...realLiveShare,
  trackOfflineEdits: (...args: Parameters<typeof realTrack>) => {
    if (chunk.fail) throw new Error("chunk failed to load");
    return realTrack(...args);
  },
}));

describe("useLiveShare: resolved", () => {
  test("starts unresolved", () => {
    const { seen } = harness({ "share.info": () => ok({ shares: true }) });
    expect(seen.current?.resolved).toBe(false);
  });

  test("sharing off in main resolves at once, disabled", async () => {
    const { seen } = harness({ "share.info": () => refused("shares_off") });
    await settle();
    expect(seen.current?.resolved).toBe(true);
    expect(seen.current?.enabled).toBe(false);
  });

  test("Share that finds sharing off says why, and recovers once the server is back", async () => {
    // `share.info` never asks the server, so it answers on as it opens.
    const server = { shares: false };
    const { seen } = harness({
      "share.info": () => ok({ shares: true }),
      "share.state": () => ok(null),
      // Declined at consent: past the server's check.
      "share.start": () =>
        server.shares
          ? ok({ started: false, connection: null })
          : refused("shares_off"),
    });
    await settle();
    expect(seen.current?.serverOff).toBe(false);
    await act(async () => {
      await seen.current?.share();
    });
    await settle();
    expect(seen.current?.serverOff).toBe(true);
    expect(seen.current?.state.kind).toBe("local");
    expect(seen.current?.notice).toBeNull();
    // The kill switch turned back on: the next press asks again and the
    // reason goes, with no restart (#469 review).
    server.shares = true;
    await act(async () => {
      await seen.current?.share();
    });
    await settle();
    expect(seen.current?.serverOff).toBe(false);
    expect(seen.current?.state.kind).toBe("local");
  });

  test("a document with no share resolves as Local", async () => {
    const { seen } = harness({
      "share.info": () => ok({ shares: true }),
      "share.state": () => ok(null),
    });
    await settle();
    expect(seen.current?.resolved).toBe(true);
    expect(seen.current?.state.kind).toBe("local");
  });

  test("a share state that can't be read stays unresolved", async () => {
    const { seen } = harness({
      "share.info": () => ok({ shares: true }),
      "share.state": () => refused("io_error"),
    });
    await settle();
    expect(seen.current?.resolved).toBe(false);
  });

  test("a view-only share whose second read would fail is never Local (#355 review)", async () => {
    // The probe: the first share.state is a view-only row, any later read
    // is rate limited. One read now decides both.
    let reads = 0;
    const { seen } = harness({
      "share.info": () => ok({ shares: true }),
      "share.state": () =>
        ++reads === 1
          ? ok({
              shareId: "s",
              role: "view",
              owner: false,
              status: "view_only",
              statusReason: null,
            })
          : refused("rate_limited"),
    });
    await settle();
    expect(seen.current?.state.kind).toBe("view_only");
    expect(seen.current?.resolved).toBe(true);
    expect(seen.current?.owner).toBe(false);
  });

  test("a failed read is retried, unresolved until it answers", async () => {
    let reads = 0;
    const { seen } = harness({
      "share.info": () => ok({ shares: true }),
      "share.state": () => (++reads === 1 ? refused("rate_limited") : ok(null)),
    });
    await settle();
    expect(seen.current?.resolved).toBe(false);
    // The first retry waits 0.5 s.
    await act(() => new Promise((resolve) => setTimeout(resolve, 700)));
    await settle();
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(seen.current?.resolved).toBe(true);
    expect(seen.current?.state.kind).toBe("local");
  });

  test("share.stopped unresolves until the share is read again", async () => {
    let state: Answer = ok(null);
    const { seen, listeners } = harness({
      "share.info": () => ok({ shares: true }),
      "share.state": () => state,
    });
    await settle();
    expect(seen.current?.resolved).toBe(true);
    state = refused("io_error");
    act(() => listeners.get("share.stopped")?.({ docId: DOC }));
    await settle();
    expect(seen.current?.resolved).toBe(false);
  });
});

describe("useLiveShare: a failing goLive (#355 re-review)", () => {
  const viewOnlyRow = ok({
    shareId: "s",
    role: "view",
    owner: false,
    status: "view_only",
    statusReason: null,
  });

  test("a bridge call that throws is retried, never Local", async () => {
    let reads = 0;
    const { seen } = harness({
      "share.info": () => ok({ shares: true }),
      "share.state": () => {
        if (++reads === 1) throw new Error("bridge gone");
        return ok(null);
      },
    });
    await settle();
    expect(seen.current?.resolved).toBe(false);
    await act(() => new Promise((resolve) => setTimeout(resolve, 700)));
    await settle();
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(seen.current?.resolved).toBe(true);
  });

  test("a chunk that fails to load gives the handle back and retries", async () => {
    handles.opened = 0;
    handles.released = 0;
    chunk.fail = true;
    try {
      const { seen } = harness({
        "share.info": () => ok({ shares: true }),
        "share.state": () => viewOnlyRow,
      });
      await settle();
      expect(seen.current?.resolved).toBe(false);
      expect(handles.opened).toBeGreaterThan(0);
      expect(handles.released).toBe(handles.opened);
      chunk.fail = false;
      await act(() => new Promise((resolve) => setTimeout(resolve, 700)));
      await settle();
      expect(seen.current?.resolved).toBe(true);
      expect(seen.current?.state.kind).toBe("view_only");
    } finally {
      chunk.fail = false;
    }
  });
});
