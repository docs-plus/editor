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
const started: Array<{ focused?: boolean }> = [];
mock.module("@/lib/links/derive-worker-host", () => ({
  ...realHost,
  startDeriveWorker: (_storage: unknown, options: { focused?: boolean }) => {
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
  return {
    bridge: {
      build: "test",
      invoke: async () => ({ ok: true, value: null }),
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
