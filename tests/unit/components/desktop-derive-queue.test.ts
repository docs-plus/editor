/**
 * DesktopRoot starts the derive queue's worker (LK4a): it follows app
 * focus (`app.focusChanged`), wakes on `index.changed` and on window
 * focus, and stops with the page.
 */
import { afterAll, expect, mock, test } from "bun:test";

import * as realHost from "@/lib/links/derive-worker-host";

const handle = {
  setFocused: mock((_focused: boolean) => undefined),
  wake: mock(() => undefined),
  stop: mock(() => undefined),
};
type Options = {
  focused?: boolean;
  onEvent?: (event: { type: string; code?: string | null }) => void;
};
const started: Options[] = [];
mock.module("@/lib/links/derive-worker-host", () => ({
  ...realHost,
  startDeriveWorker: (_storage: unknown, options: Options) => {
    started.push(options);
    return handle;
  },
}));
afterAll(() => {
  mock.module("@/lib/links/derive-worker-host", () => realHost);
});

const { startDeriveQueue } = await import("@/components/desktop/desktop-root");
// Warm the queue's lazy imports, so a stop can be ordered against them.
await import("@/lib/platform/desktop/derive-rpc");

type Listener = (payload: unknown) => void;

function fakeBridge() {
  const listeners = new Map<string, Set<Listener>>();
  const invoked: string[] = [];
  return {
    invoked,
    bridge: {
      build: "test",
      invoke: async (channel: string) => {
        invoked.push(channel);
        return { ok: true, value: null };
      },
      on(channel: string, listener: Listener) {
        const set = listeners.get(channel) ?? new Set();
        set.add(listener);
        listeners.set(channel, set);
        return () => set.delete(listener);
      },
    },
    emit(channel: string, payload: unknown) {
      for (const listener of listeners.get(channel) ?? []) listener(payload);
    },
    count: (channel: string) => listeners.get(channel)?.size ?? 0,
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

async function until(check: () => boolean, ms = 5000) {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await settle();
  }
}

test("follows app focus, wakes on changes and focus, and stops", async () => {
  const { bridge, emit, count } = fakeBridge();
  const stop = startDeriveQueue(bridge as never, false);
  await until(() => started.length > 0);
  expect(started).toEqual([expect.objectContaining({ focused: false })]);

  emit("index.changed", { rev: 2, changes: [] });
  window.dispatchEvent(new Event("focus"));
  expect(handle.wake).toHaveBeenCalledTimes(2);
  emit("app.focusChanged", { focused: true });
  expect(handle.setFocused).toHaveBeenLastCalledWith(true);

  stop();
  expect(handle.stop).toHaveBeenCalledTimes(1);
  expect(count("index.changed")).toBe(0);
  expect(count("app.focusChanged")).toBe(0);
  window.dispatchEvent(new Event("focus"));
  expect(handle.wake).toHaveBeenCalledTimes(2);
});

test("a stop before the worker loads starts nothing", async () => {
  const { bridge } = fakeBridge();
  const before = started.length;
  startDeriveQueue(bridge as never, true)();
  await settle();
  expect(started).toHaveLength(before);
});

test("a queue that ends releases it to the other windows and stops", async () => {
  for (const event of [
    { type: "halted" },
    { type: "refused", code: "library_read_only" },
    { type: "error", code: "worker_error" },
  ]) {
    const { bridge, invoked, count } = fakeBridge();
    const before = started.length;
    const stops = handle.stop.mock.calls.length;
    startDeriveQueue(bridge as never, true);
    await until(() => started.length > before);
    started.at(-1)?.onEvent?.(event);
    await settle();
    expect(invoked).toEqual(["derive.release"]);
    expect(handle.stop.mock.calls.length).toBe(stops + 1);
    expect(count("index.changed")).toBe(0);
  }
  // A passing failure keeps the queue (it waits for the next wake).
  const { bridge, invoked } = fakeBridge();
  const before = started.length;
  const stop = startDeriveQueue(bridge as never, true);
  await until(() => started.length > before);
  started.at(-1)?.onEvent?.({ type: "error", code: "timeout" });
  await settle();
  expect(invoked).toEqual([]);
  stop();
});

test("pagehide stops the queue that is running, not a placeholder", async () => {
  const { bridge, count } = fakeBridge();
  const before = started.length;
  const stops = handle.stop.mock.calls.length;
  startDeriveQueue(bridge as never, true);
  await until(() => started.length > before);
  window.dispatchEvent(new Event("pagehide"));
  expect(handle.stop.mock.calls.length).toBe(stops + 1);
  expect(count("index.changed")).toBe(0);
});

test("a quit or window close flush stops the queue and releases it", async () => {
  const { bridge, emit, invoked, count } = fakeBridge();
  const before = started.length;
  const stops = handle.stop.mock.calls.length;
  startDeriveQueue(bridge as never, true);
  await until(() => started.length > before);
  emit("app.flushRequested", { requestId: 1, reason: "quit" });
  await settle();
  // No new load goes ahead of the flush's saves on the storage thread.
  expect(handle.stop.mock.calls.length).toBe(stops + 1);
  expect(invoked).toEqual(["derive.release"]);
  expect(count("app.flushRequested")).toBe(0);
});
