/**
 * Images in the web library's live documents (W10; image store spec §5.3):
 * the shared `LiveAssets` scheduler over the share host's
 * `share.fetchAssets`, which fetches what a share already has, verifies
 * each hash and stores it in the library. The web never uploads, so this
 * is the joiner's half only: images already in a shared document still
 * show (HOCUS_ASSETS `readonly`).
 *
 * The web's `BlobStore.get` has no document id, so a miss asks for each
 * live document open in this tab (normally one); `useLiveShare` also
 * prefetches every image of a document on each sync.
 */
import type { AssetHex } from "@/lib/assets/asset-ref";
import {
  createLiveAssets,
  type LiveAssets,
  type LiveAssetsClock,
} from "@/lib/assets/live-assets";
import type { BlobStore } from "@/lib/platform/blob-store";
import type { ShareBridge } from "@/lib/platform/share-bridge";

const systemClock: LiveAssetsClock = {
  now: () => Date.now(),
  setTimer: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};

export function createLibraryLiveAssets(
  bridge: ShareBridge,
  store: BlobStore,
  clock: LiveAssetsClock = systemClock,
): { live: LiveAssets; store: BlobStore } {
  const live = createLiveAssets({
    fetch: async (docId, hexes) => {
      const result = await bridge.invoke("share.fetchAssets", {
        docId,
        hexes,
      });
      if (result.ok) return result.value;
      return result.error.code === "rate_limited" ? "rate_limited" : null;
    },
    // `get` reads the library each time: nothing to warm.
    warm: async () => undefined,
    clock,
  });
  const wrapped: BlobStore = {
    put: (docId, bytes, mime, origin) => store.put(docId, bytes, mime, origin),
    url: (hex) => store.url(hex),
    async get(hex: AssetHex) {
      const blob = await store.get(hex);
      if (blob) return blob;
      for (const docId of live.liveDocs())
        if (await live.request(docId, hex)) return store.get(hex);
      return null;
    },
    has: (hexes) => store.has(hexes),
    recount: (docId, hexes) => store.recount(docId, hexes),
    gc: (now) => store.gc(now),
    missingReason: (hex) => live.reasonOf(hex),
    watchMissing: (hex, listener) => live.watch(hex, listener),
  };
  return { live, store: wrapped };
}
