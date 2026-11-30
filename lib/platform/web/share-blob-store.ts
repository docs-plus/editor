/**
 * Images in the `/s/` view (image store P4.3+): a read-only `BlobStore`
 * for one share. An `asset:sha256-<hex>` image's bytes come from the share
 * server (`GET /api/shares/:id/assets/:hex`, image store §4, either token
 * in `Authorization: Bearer`), are **verified** before they are drawn (the
 * SHA-256 must be the ref's `<hex>`, the magic bytes one of the four
 * types, the size under `MAX_ASSET_BYTES`), and are kept in IndexedDB so a
 * reload doesn't fetch them again. A hash names exactly one content, so the
 * cache is shared by every share on this origin and never goes stale.
 *
 * Nothing about the document is stored: only bytes keyed by their own hash.
 * The view never uploads (`put` refuses), so it holds no `doc_blobs` rows.
 * At most {@link MAX_CONCURRENT_FETCHES} requests run at once (R4: asset
 * fetch storms must never get a reader banned).
 */
import type { AssetHex } from "@/lib/assets/asset-ref";
import { sha256Hex } from "@/lib/assets/hash";
import { MAX_ASSET_BYTES } from "@/lib/assets/limits";
import { sniffImageType } from "@/lib/assets/sniff";
import { type BlobStore, BlobStoreError } from "@/lib/platform/blob-store";

export const SHARE_ASSET_DB = "tinydocy-share-assets";
const STORE = "blobs";
export const MAX_CONCURRENT_FETCHES = 2;

/** Why an image has no bytes, for the image box (spec §7 joiner rows). */
export type ShareAssetMiss =
  /** 404: the person who added it hasn't uploaded it yet. */
  | "not_shared"
  /** 410: removed by the operator. */
  | "removed"
  /** Network down, or a 5xx: try again later. */
  | "offline"
  /** The bytes weren't the ref's content, or not an image. */
  | "invalid";

export type ShareBlobStoreOptions = {
  /** The Hocus HTTP origin (`hocusHttpOrigin`). */
  origin: string;
  shareId: string;
  /** The current token (`auth_edit` or `auth_view`); read per request. */
  token: () => string;
  fetchFn?: typeof fetch;
  indexedDB?: IDBFactory;
};

export type ShareBlobStore = BlobStore & {
  /** Why `get(hex)` last came back empty, if it did. */
  missReason(hex: AssetHex): ShareAssetMiss | null;
};

type Row = { hex: AssetHex; type: string; bytes: Uint8Array };

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** Opens (or creates) the cache; null when IndexedDB is unavailable. */
function openCache(
  factory: IDBFactory | undefined,
): Promise<IDBDatabase | null> {
  if (!factory) return Promise.resolve(null);
  return new Promise((resolve) => {
    let open: IDBOpenDBRequest;
    try {
      open = factory.open(SHARE_ASSET_DB, 1);
    } catch {
      resolve(null);
      return;
    }
    open.onupgradeneeded = () => {
      open.result.createObjectStore(STORE, { keyPath: "hex" });
    };
    open.onsuccess = () => resolve(open.result);
    // Private windows and blocked storage: work without a cache.
    open.onerror = () => resolve(null);
    open.onblocked = () => resolve(null);
  });
}

/** Resolves `run`s at most `limit` at a time, in call order. */
function limiter(limit: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (active >= limit)
      await new Promise<void>((resolve) => queue.push(resolve));
    active++;
    try {
      return await run();
    } finally {
      active--;
      queue.shift()?.();
    }
  };
}

export function createShareBlobStore(
  options: ShareBlobStoreOptions,
): ShareBlobStore {
  const fetchFn = options.fetchFn ?? fetch;
  const cache = openCache(
    options.indexedDB ??
      (typeof indexedDB === "undefined" ? undefined : indexedDB),
  );
  const misses = new Map<AssetHex, ShareAssetMiss>();
  const inFlight = new Map<AssetHex, Promise<Blob | null>>();
  const limit = limiter(MAX_CONCURRENT_FETCHES);

  const readCached = async (hex: AssetHex): Promise<Row | null> => {
    const db = await cache;
    if (!db) return null;
    try {
      const row = await request<Row | undefined>(
        db.transaction(STORE, "readonly").objectStore(STORE).get(hex),
      );
      return row ?? null;
    } catch {
      return null;
    }
  };
  const writeCached = async (row: Row) => {
    const db = await cache;
    if (!db) return;
    try {
      await request(
        db.transaction(STORE, "readwrite").objectStore(STORE).put(row),
      );
    } catch {
      // Quota or a closed database: the image still shows, uncached.
    }
  };

  const fetchVerified = async (hex: AssetHex): Promise<Blob | null> => {
    let response: Response;
    try {
      response = await limit(() =>
        fetchFn(
          `${options.origin}/api/shares/${options.shareId}/assets/${hex}`,
          {
            headers: { Authorization: `Bearer ${options.token()}` },
            credentials: "omit",
            referrerPolicy: "no-referrer",
          },
        ),
      );
    } catch {
      misses.set(hex, "offline");
      return null;
    }
    if (!response.ok) {
      misses.set(
        hex,
        response.status === 404
          ? "not_shared"
          : response.status === 410
            ? "removed"
            : "offline",
      );
      return null;
    }
    const declared = Number(response.headers.get("content-length") ?? "0");
    if (declared > MAX_ASSET_BYTES) {
      misses.set(hex, "invalid");
      return null;
    }
    const bytes = new Uint8Array(await response.arrayBuffer());
    const type = sniffImageType(bytes);
    if (
      bytes.byteLength > MAX_ASSET_BYTES ||
      !type ||
      (await sha256Hex(bytes)) !== hex
    ) {
      misses.set(hex, "invalid");
      return null;
    }
    misses.delete(hex);
    await writeCached({ hex, type, bytes });
    return new Blob([bytes], { type });
  };

  return {
    missReason: (hex) => misses.get(hex) ?? null,
    async put() {
      throw new BlobStoreError(
        "io_error",
        "Images can't be added to a shared document in the browser yet.",
      );
    },
    url: () => null,
    async get(hex) {
      const cached = await readCached(hex);
      if (cached)
        return new Blob([new Uint8Array(cached.bytes)], { type: cached.type });
      let pending = inFlight.get(hex);
      if (!pending) {
        pending = fetchVerified(hex).finally(() => inFlight.delete(hex));
        inFlight.set(hex, pending);
      }
      return pending;
    },
    async has(hexes) {
      const present: AssetHex[] = [];
      for (const hex of hexes) if (await readCached(hex)) present.push(hex);
      return present;
    },
    // A reader holds no rows: nothing to count or collect.
    recount: async () => {},
    gc: async () => ({ deleted: 0, bytes: 0 }),
  };
}
