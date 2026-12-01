/**
 * The `/s/` view's images with the joiner's retry schedule (P4.4d-3; image
 * store spec §5.3, §7): the share's verified `ShareBlobStore` (P4.3+), run
 * through the same `LiveAssets` scheduler as the desktop joiner.
 *
 * - An image the server doesn't have yet (404), or can't serve right now
 *   (offline, 5xx), retries at 2 s, 4 s … up to 5 min, every image due in
 *   one wave, at once on the server's `asset_available` or a reconnect,
 *   and never after 24 h. A 429 keeps the image's previous reason.
 * - The placeholder reads the reason (`missingReason`) and follows it
 *   (`watchMissing`): "not shared yet" and "not downloaded yet" are quiet
 *   labels, removed and ended are errors.
 * - Bytes a retry fetched are handed to the next `get` for that image
 *   once, so the view's refresh never downloads it twice, even with the
 *   cache off. Untaken bytes (the image left the document meanwhile) are
 *   dropped after {@link FETCHED_TTL_MS}, and at most
 *   {@link MAX_FETCHED} are held.
 * - When the share ends, `stop` ends the retries only: each image is then
 *   asked for once, so cached ones still show (an owner decision, P4.3)
 *   and the rest read as ended.
 *
 * The share's token never comes here: the store reads it per request and
 * sends it only in `Authorization`.
 */
import type { AssetHex } from "@/lib/assets/asset-ref";
import {
  createLiveAssets,
  type FetchOutcome,
  type LiveAssets,
  type LiveAssetsClock,
} from "@/lib/assets/live-assets";
import type { BlobStore } from "@/lib/platform/blob-store";
import type {
  ShareAssetMiss,
  ShareBlobStore,
} from "@/lib/platform/web/share-blob-store";

/** The scheduler's outcome for a store miss. */
export function outcomeOf(miss: ShareAssetMiss | null): FetchOutcome {
  switch (miss) {
    case "not_shared":
      return "not_uploaded";
    case "removed":
    case "ended":
    case "invalid":
    case "rate_limited":
    case "offline":
      return miss;
    default:
      return "offline";
  }
}

export type ShareImages = {
  store: BlobStore;
  live: LiveAssets;
  /** The server announced an image (`asset_available`). */
  available(hex: AssetHex): void;
  /** The view synced again: retry what still waits. */
  reconnected(): void;
  /** The share ended: no more retries; images still load from the cache. */
  stop(): void;
  destroy(): void;
};

/** How long fetched bytes wait for their view to take them. */
export const FETCHED_TTL_MS = 60_000;
/** At most this many fetched images wait at once. */
export const MAX_FETCHED = 16;

const defaultClock: LiveAssetsClock = {
  now: () => Date.now(),
  setTimer: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

export function withShareRetries(
  store: ShareBlobStore,
  docId: string,
  clock: LiveAssetsClock = defaultClock,
): ShareImages {
  /** Bytes a retry fetched, for the next `get` of that image. */
  const fetched = new Map<AssetHex, { blob: Blob; expire: () => void }>();
  let stopped = false;
  const drop = (hex: AssetHex) => {
    fetched.get(hex)?.expire();
    fetched.delete(hex);
  };
  const hold = (hex: AssetHex, blob: Blob) => {
    drop(hex);
    // Oldest first: a Map keeps insertion order.
    while (fetched.size >= MAX_FETCHED) {
      const oldest = fetched.keys().next().value as AssetHex;
      drop(oldest);
    }
    fetched.set(hex, {
      blob,
      expire: clock.setTimer(FETCHED_TTL_MS, () => fetched.delete(hex)),
    });
  };
  const live = createLiveAssets({
    fetch: async (_docId, hexes) =>
      Promise.all(
        hexes.map(async (hex) => {
          const blob = await store.get(hex);
          if (blob) {
            hold(hex, blob);
            return { hex, outcome: "stored" as const };
          }
          return { hex, outcome: outcomeOf(store.missReason(hex)) };
        }),
      ),
    // Nothing to warm: the next `get` takes the fetched bytes.
    warm: async () => undefined,
    clock,
  });
  live.attach(docId);
  const take = (hex: AssetHex) => {
    const blob = fetched.get(hex)?.blob ?? null;
    drop(hex);
    return blob;
  };
  const wrapped: BlobStore = {
    put: (id, bytes, mime, origin) => store.put(id, bytes, mime, origin),
    url: () => null,
    async get(hex) {
      const ready = take(hex);
      if (ready) return ready;
      if (stopped) return store.get(hex);
      return (await live.request(docId, hex)) ? take(hex) : null;
    },
    has: (hexes) => store.has(hexes),
    recount: (id, hexes) => store.recount(id, hexes),
    gc: (now) => store.gc(now),
    missingReason: (hex) => live.reasonOf(hex),
    watchMissing: (hex, listener) => live.watch(hex, listener),
  };
  function stop() {
    if (stopped) return;
    stopped = true;
    live.detach(docId);
  }
  return {
    store: wrapped,
    live,
    available: (hex) => live.available(hex),
    reconnected: () => live.reconnected(docId),
    stop,
    destroy: () => {
      stop();
      for (const hex of [...fetched.keys()]) drop(hex);
    },
  };
}
