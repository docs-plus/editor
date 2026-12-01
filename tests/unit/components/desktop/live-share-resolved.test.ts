/**
 * `useLiveShare().resolved` (#355 review): the share state is known only
 * once `share.info` answered and, for a shared document, the driver runs.
 * Comments mount on it, so "not loaded yet" is never Local.
 */
import { afterEach, describe, expect, test } from "bun:test";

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

function harness(answers: Record<string, () => Answer>) {
  const listeners = new Map<string, (payload: unknown) => void>();
  const bridge = {
    invoke: async (channel: string) => answers[channel]?.() ?? refused("x"),
    on: (event: string, listener: (payload: unknown) => void) => {
      listeners.set(event, listener);
      return () => listeners.delete(event);
    },
  } as unknown as TinydocyBridge;
  const session = {
    open: () => ({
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
      release: () => {},
    }),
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
