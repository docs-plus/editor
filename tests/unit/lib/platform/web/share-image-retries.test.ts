/**
 * P4.4d-3: the `/s/` view's images retry like the desktop joiner's. A 404
 * shows "not shared yet" (a quiet label) and is asked again on the
 * backoff, every image due in one wave, at once on asset_available or a
 * sync; a 429 keeps the reason; removed and ended are final; bytes a retry
 * fetched are handed to the view once, so nothing downloads twice.
 */
import { describe, expect, test } from "bun:test";

import type { AssetHex } from "@/lib/assets/asset-ref";
import { RETRY_FIRST_MS } from "@/lib/assets/live-assets";
import type {
  ShareAssetMiss,
  ShareBlobStore,
} from "@/lib/platform/web/share-blob-store";
import {
  outcomeOf,
  withShareRetries,
} from "@/lib/platform/web/share-image-retries";

const DOC = "share:7f3a2c1e-9b4d-4e8f-a1b2-c3d4e5f6a7b8";
const A = "a".repeat(64) as AssetHex;
const B = "b".repeat(64) as AssetHex;

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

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
      for (const timer of due) {
        timer.run();
        await Promise.resolve();
        await Promise.resolve();
      }
      await flush();
    },
  };
}

/** A share store whose answers the test sets per hash. */
function fakeStore() {
  const answers = new Map<AssetHex, Blob | ShareAssetMiss>();
  const misses = new Map<AssetHex, ShareAssetMiss>();
  const gets: AssetHex[] = [];
  const store = {
    missReason: (hex: AssetHex) => misses.get(hex) ?? null,
    async get(hex: AssetHex) {
      gets.push(hex);
      const answer = answers.get(hex) ?? "not_shared";
      if (answer instanceof Blob) return answer;
      misses.set(hex, answer);
      return null;
    },
    put: async () => {
      throw new Error("read only");
    },
    url: () => null,
    has: async () => [],
    recount: async () => {},
    gc: async () => ({ deleted: 0, bytes: 0 }),
  } as unknown as ShareBlobStore;
  return { store, answers, gets };
}

describe("withShareRetries", () => {
  test("a 404 is not shared yet, retried on the backoff, then drawn once", async () => {
    const clock = fakeClock();
    const { store, answers, gets } = fakeStore();
    const images = withShareRetries(store, DOC, clock);
    const changes: boolean[] = [];
    images.store.watchMissing?.(A, (present) => changes.push(present));
    expect(await images.store.get(A)).toBeNull();
    expect(images.store.missingReason?.(A)).toBe("not_uploaded");
    // A view asking again during the backoff makes no request.
    expect(await images.store.get(A)).toBeNull();
    expect(gets).toEqual([A]);
    const png = new Blob([new Uint8Array([1])], { type: "image/png" });
    answers.set(A, png);
    await clock.advance(RETRY_FIRST_MS);
    expect(changes).toEqual([false, true]);
    expect(images.store.missingReason?.(A)).toBeNull();
    // The refresh takes the fetched bytes without a second request.
    expect(await images.store.get(A)).toBe(png);
    expect(gets).toEqual([A, A]);
    images.destroy();
  });

  test("asset_available and a sync retry at once, every waiting image together", async () => {
    const clock = fakeClock();
    const { store, answers, gets } = fakeStore();
    const images = withShareRetries(store, DOC, clock);
    await Promise.all([images.store.get(A), images.store.get(B)]);
    const png = new Blob([new Uint8Array([1])], { type: "image/png" });
    answers.set(A, png);
    images.available(A);
    await flush();
    expect(gets).toEqual([A, B, A]);
    images.reconnected();
    await flush();
    expect(gets.slice(3)).toEqual([B]);
    images.destroy();
  });

  test("a 429 keeps the reason; removed and ended are final", async () => {
    const clock = fakeClock();
    const { store, answers } = fakeStore();
    const images = withShareRetries(store, DOC, clock);
    answers.set(A, "rate_limited");
    await images.store.get(A);
    expect(images.store.missingReason?.(A)).toBe("pending");
    answers.set(B, "removed");
    await images.store.get(B);
    expect(images.store.missingReason?.(B)).toBe("removed");
    images.destroy();
  });

  test("maps every store miss", () => {
    expect(outcomeOf("not_shared")).toBe("not_uploaded");
    expect(outcomeOf("removed")).toBe("removed");
    expect(outcomeOf("ended")).toBe("ended");
    expect(outcomeOf("invalid")).toBe("invalid");
    expect(outcomeOf("rate_limited")).toBe("rate_limited");
    expect(outcomeOf(null)).toBe("offline");
  });
});
