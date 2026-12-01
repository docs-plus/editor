/**
 * P4.4d: a live document's missing images, the window's half. Requests in
 * one microtask are one call; 404s and failed connections retry at 2 s,
 * 4 s, 8 s … up to 5 min, at once on `asset_available` or a reconnect, and
 * stop after 24 h; removed, ended and invalid are final. Views follow the
 * reason and refresh once the bytes are stored.
 */
import { describe, expect, test } from "bun:test";

import type { AssetHex } from "@/lib/assets/asset-ref";
import {
  createLiveAssets,
  type FetchOutcome,
  GIVE_UP_MS,
  RETRY_FIRST_MS,
  RETRY_MAX_MS,
  withLiveAssets,
} from "@/lib/platform/desktop/live-assets";
import { createRpcBlobStore } from "@/lib/platform/desktop/rpc-blob-store";

const DOC = "doc-1";
const A = "a".repeat(64) as AssetHex;
const B = "b".repeat(64) as AssetHex;

/** A fake clock whose timers run when time is advanced. */
function fakeClock() {
  let now = 0;
  let timers: { at: number; run: () => void }[] = [];
  return {
    now: () => now,
    setTimer(ms: number, run: () => void) {
      const timer = { at: now + ms, run };
      timers.push(timer);
      return () => {
        timers = timers.filter((t) => t !== timer);
      };
    },
    async advance(ms: number) {
      now += ms;
      const due = timers.filter((t) => t.at <= now);
      timers = timers.filter((t) => t.at > now);
      // One timer at a time, with microtasks between, as real timers run:
      // a per-image timer would then send a call each (#343 re-review).
      for (const timer of due) {
        timer.run();
        await Promise.resolve();
        await Promise.resolve();
      }
      await flush();
    },
    pending: () => timers.map((t) => t.at - now),
  };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function harness(
  answer: (hex: string) => FetchOutcome,
  refuse: () => boolean = () => false,
) {
  const clock = fakeClock();
  const calls: string[][] = [];
  const warmed: string[] = [];
  const live = createLiveAssets({
    fetch: async (_docId, hexes) => {
      calls.push([...hexes]);
      if (refuse()) return "rate_limited" as const;
      return hexes.map((hex) => ({ hex, outcome: answer(hex) }));
    },
    warm: async (hexes) => {
      warmed.push(...hexes);
    },
    clock,
  });
  return { clock, calls, warmed, live };
}

describe("live assets", () => {
  test("a Local document never asks", async () => {
    const { live, calls } = harness(() => "stored");
    expect(await live.request(DOC, A)).toBe(false);
    expect(calls).toEqual([]);
  });

  test("one call per microtask, warmed before it answers", async () => {
    const { live, calls, warmed } = harness(() => "stored");
    live.attach(DOC);
    const [a, b, again] = await Promise.all([
      live.request(DOC, A),
      live.request(DOC, B),
      live.request(DOC, A),
    ]);
    expect([a, b, again]).toEqual([true, true, true]);
    expect(calls).toEqual([[A, B]]);
    expect(warmed).toEqual([A, B]);
  });

  test("a 404 backs off 2 s, 4 s, 8 s … to 5 min, and gives up after 24 h", async () => {
    const { live, calls, clock } = harness(() => "not_uploaded");
    live.attach(DOC);
    expect(await live.request(DOC, A)).toBe(false);
    expect(live.reasonOf(A)).toBe("not_uploaded");
    expect(clock.pending()).toEqual([RETRY_FIRST_MS]);
    await clock.advance(RETRY_FIRST_MS);
    expect(calls).toHaveLength(2);
    expect(clock.pending()).toEqual([2 * RETRY_FIRST_MS]);
    for (let i = 0; i < 12; i++) await clock.advance(RETRY_MAX_MS);
    expect(Math.max(...clock.pending())).toBe(RETRY_MAX_MS);
    // Past a day: no more timers, and the placeholder stays.
    await clock.advance(GIVE_UP_MS);
    await clock.advance(RETRY_MAX_MS);
    expect(clock.pending()).toEqual([]);
    expect(live.reasonOf(A)).toBe("not_uploaded");
  });

  test("asset_available and a reconnect retry at once", async () => {
    let outcome: FetchOutcome = "not_uploaded";
    const { live, calls } = harness((hex) => (hex === A ? outcome : "offline"));
    live.attach(DOC);
    const seen: boolean[] = [];
    live.watch(A, (present) => seen.push(present));
    await live.request(DOC, A);
    await live.request(DOC, B);
    outcome = "stored";
    live.available(A);
    await flush();
    expect(calls.at(-1)).toEqual([A]);
    expect(seen).toEqual([false, true]);
    expect(live.reasonOf(A)).toBeNull();
    live.reconnected(DOC);
    await flush();
    expect(calls.at(-1)).toEqual([B]);
  });

  test("removed, ended and invalid are final", async () => {
    const { live, clock } = harness((hex) => (hex === A ? "removed" : "ended"));
    live.attach(DOC);
    await live.request(DOC, A);
    await live.request(DOC, B);
    expect(live.reasonOf(A)).toBe("removed");
    expect(live.reasonOf(B)).toBe("ended");
    expect(clock.pending()).toEqual([]);
  });

  test("100 images that 404 retry as one call, never one per image (#343 review)", async () => {
    let outcome: FetchOutcome = "not_uploaded";
    const { live, calls, clock } = harness(() => outcome);
    live.attach(DOC);
    const hexes = Array.from(
      { length: 100 },
      (_, i) => i.toString(16).padStart(64, "0") as AssetHex,
    );
    live.prefetch(DOC, hexes);
    await flush();
    expect(calls).toHaveLength(1);
    expect(live.timers()).toBe(1);
    await clock.advance(RETRY_FIRST_MS);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toHaveLength(100);
    outcome = "stored";
    await clock.advance(2 * RETRY_FIRST_MS);
    expect(calls).toHaveLength(3);
    expect(live.timers()).toBe(0);
  });

  test("a refused call keeps each image's reason and retries; never offline", async () => {
    let refused = false;
    const { live, calls, clock } = harness(
      () => "not_uploaded",
      () => refused,
    );
    live.attach(DOC);
    await live.request(DOC, A);
    expect(live.reasonOf(A)).toBe("not_uploaded");
    refused = true;
    await clock.advance(RETRY_FIRST_MS);
    expect(calls).toHaveLength(2);
    expect(live.reasonOf(A)).toBe("not_uploaded");
    // A first answer that is a refusal is pending, not offline.
    await live.request(DOC, B);
    expect(live.reasonOf(B)).toBe("pending");
    expect(live.timers()).toBe(1);
  });

  test("a view asking again during the backoff makes no call", async () => {
    const { live, calls } = harness(() => "not_uploaded");
    live.attach(DOC);
    await live.request(DOC, A);
    expect(await live.request(DOC, A)).toBe(false);
    expect(calls).toHaveLength(1);
    live.reconnected(DOC);
    await flush();
    expect(calls).toHaveLength(2);
  });

  test("detach stops every retry of the document", async () => {
    const { live, clock } = harness(() => "offline");
    live.attach(DOC);
    await live.request(DOC, A);
    expect(clock.pending()).toHaveLength(1);
    live.detach(DOC);
    expect(live.timers()).toBe(0);
    expect(clock.pending()).toEqual([]);
    expect(live.reasonOf(A)).toBeNull();
  });

  test("a failed call counts as offline, never stored", async () => {
    const clock = fakeClock();
    const live = createLiveAssets({
      fetch: async () => null,
      warm: async () => undefined,
      clock,
    });
    live.attach(DOC);
    expect(await live.request(DOC, A)).toBe(false);
    expect(live.reasonOf(A)).toBe("offline");
  });
});

describe("withLiveAssets", () => {
  test("a live miss is fetched before it counts as missing", async () => {
    const present = new Set<string>();
    const store = createRpcBlobStore({
      call: (async (op: string, args: { hexes: string[] }) =>
        op === "has"
          ? args.hexes.filter((h) => present.has(h))
          : null) as never,
      urlOf: (hex) => `app://tinydocy/_asset/${hex}`,
      read: async () => null,
    });
    const clock = fakeClock();
    const live = createLiveAssets({
      fetch: async (_doc, hexes) =>
        hexes.map((hex) => {
          if (hex === A) present.add(hex);
          return { hex, outcome: hex === A ? "stored" : "not_uploaded" };
        }),
      warm: (hexes) => store.has(hexes),
      clock,
    });
    const wrapped = withLiveAssets(store, live);
    // Not live: missing at once, no fetch.
    expect(await wrapped.ensure(A, DOC)).toBeNull();
    live.attach(DOC);
    expect(await wrapped.ensure(A, DOC)).toBe(`app://tinydocy/_asset/${A}`);
    expect(wrapped.url(A)).toBe(`app://tinydocy/_asset/${A}`);
    expect(await wrapped.ensure(B, DOC)).toBeNull();
    expect(wrapped.missingReason?.(B)).toBe("not_uploaded");
  });
});
