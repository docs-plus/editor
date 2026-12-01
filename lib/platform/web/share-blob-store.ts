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
 * The cache is bounded like offline document copies: an image unused for
 * {@link SHARE_ASSET_MAX_AGE_DAYS} days is dropped, and past
 * {@link SHARE_ASSET_MAX_ENTRIES} images or {@link SHARE_ASSET_MAX_BYTES}
 * the least recently used go first. Small `meta` rows (last use, size) are
 * kept apart from the bytes, so expiry and eviction never read an image.
 * "Delete offline copies" and `NEXT_PUBLIC_OFFLINE_CACHE=0` delete it
 * (`lib/sharing/share-asset-db.ts`). A cached image is drawn without asking
 * the server again, so an operator's removal (410) reaches only readers
 * who hadn't cached it (an owner decision, P4.3 PR).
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
import {
  SHARE_ASSET_DB,
  SHARE_ASSET_MAX_AGE_DAYS,
  SHARE_ASSET_MAX_BYTES,
  SHARE_ASSET_MAX_ENTRIES,
} from "@/lib/sharing/share-asset-db";

const BLOBS = "blobs";
const META = "meta";
const DAY_MS = 24 * 60 * 60 * 1000;
export const MAX_CONCURRENT_FETCHES = 2;

/** Why an image has no bytes, for the image box (spec §7 joiner rows). */
export type ShareAssetMiss =
  /** 404: the person who added it hasn't uploaded it yet. */
  | "not_shared"
  /** 410 `removed`: removed by the operator. */
  | "removed"
  /** 410 with the share's end reason: sharing ended before it came. */
  | "ended"
  /** 429: the server's per-address limit; never shown as a reason. */
  | "rate_limited"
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
  /** False: no cache (`NEXT_PUBLIC_OFFLINE_CACHE=0`); the caller deletes it. */
  cache?: boolean;
  now?: () => number;
  /** Limits, for tests. */
  maxEntries?: number;
  maxBytes?: number;
};

export type ShareBlobStore = BlobStore & {
  /** Why `get(hex)` last came back empty, if it did. */
  missReason(hex: AssetHex): ShareAssetMiss | null;
};

type BlobRow = { hex: AssetHex; type: string; bytes: Uint8Array };
type MetaRow = { hex: AssetHex; at: number; size: number };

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
      open.result.createObjectStore(BLOBS, { keyPath: "hex" });
      open.result
        .createObjectStore(META, { keyPath: "hex" })
        .createIndex("at", "at");
    };
    open.onsuccess = () => resolve(open.result);
    // Private windows and blocked storage: work without a cache.
    open.onerror = () => resolve(null);
    open.onblocked = () => resolve(null);
  });
}

/**
 * The body's bytes, or null past `MAX_ASSET_BYTES`: read as a stream, so a
 * body with no (or a false) `Content-Length` can't fill memory.
 */
async function readCapped(
  response: Response,
): Promise<Uint8Array<ArrayBuffer> | null> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_ASSET_BYTES) {
      void reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** Why a refused GET has no bytes (the wire contract's statuses and codes). */
async function missOf(response: Response): Promise<ShareAssetMiss> {
  if (response.status === 404) return "not_shared";
  if (response.status === 429) return "rate_limited";
  if (response.status !== 410) return "offline";
  try {
    const body = (await response.json()) as { error?: unknown };
    return body.error === "removed" ? "removed" : "ended";
  } catch {
    return "removed";
  }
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
  const now = options.now ?? Date.now;
  const maxEntries = options.maxEntries ?? SHARE_ASSET_MAX_ENTRIES;
  const maxBytes = options.maxBytes ?? SHARE_ASSET_MAX_BYTES;
  const maxAgeMs = SHARE_ASSET_MAX_AGE_DAYS * DAY_MS;
  const cache = openCache(
    options.cache === false
      ? undefined
      : (options.indexedDB ??
          (typeof indexedDB === "undefined" ? undefined : indexedDB)),
  );
  const misses = new Map<AssetHex, ShareAssetMiss>();
  const inFlight = new Map<AssetHex, Promise<Blob | null>>();
  const limit = limiter(MAX_CONCURRENT_FETCHES);

  const remove = (tx: IDBTransaction, hex: AssetHex) => {
    tx.objectStore(BLOBS).delete(hex);
    tx.objectStore(META).delete(hex);
  };
  /** A live (unexpired) cached image, marked used now; null otherwise. */
  const readCached = async (
    hex: AssetHex,
    touch: boolean,
  ): Promise<BlobRow | null> => {
    const db = await cache;
    if (!db) return null;
    try {
      const tx = db.transaction([BLOBS, META], "readwrite");
      const meta = await request<MetaRow | undefined>(
        tx.objectStore(META).get(hex),
      );
      if (!meta) return null;
      if (now() - meta.at > maxAgeMs) {
        remove(tx, hex);
        return null;
      }
      const row = await request<BlobRow | undefined>(
        tx.objectStore(BLOBS).get(hex),
      );
      if (row && touch) tx.objectStore(META).put({ ...meta, at: now() });
      return row ?? null;
    } catch {
      return null;
    }
  };
  /** Drops expired images, then the least recently used past the caps. */
  const evict = async (db: IDBDatabase) => {
    const tx = db.transaction([BLOBS, META], "readwrite");
    // Newest first: keep while within both caps.
    const metas = await request<MetaRow[]>(
      tx.objectStore(META).index("at").getAll(),
    );
    let entries = 0;
    let bytes = 0;
    for (const meta of metas.reverse()) {
      entries += 1;
      bytes += meta.size;
      if (
        now() - meta.at > maxAgeMs ||
        entries > maxEntries ||
        bytes > maxBytes
      )
        remove(tx, meta.hex);
    }
  };
  const writeCached = async (row: BlobRow) => {
    const db = await cache;
    if (!db) return;
    try {
      const tx = db.transaction([BLOBS, META], "readwrite");
      tx.objectStore(BLOBS).put(row);
      await request(
        tx
          .objectStore(META)
          .put({ hex: row.hex, at: now(), size: row.bytes.byteLength }),
      );
      await evict(db);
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
      misses.set(hex, await missOf(response));
      return null;
    }
    const declared = Number(response.headers.get("content-length") ?? "0");
    const bytes =
      declared > MAX_ASSET_BYTES ? null : await readCapped(response);
    const type = bytes && sniffImageType(bytes);
    if (!bytes || !type || (await sha256Hex(bytes)) !== hex) {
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
    get(hex) {
      // Registered before the first await, so a second call for the same
      // hash joins this one even if the cache read is slow; registering
      // after it let a finished fetch clear its entry and a late caller
      // fetch again.
      let pending = inFlight.get(hex);
      if (!pending) {
        pending = (async () => {
          const cached = await readCached(hex, true);
          if (cached)
            return new Blob([new Uint8Array(cached.bytes)], {
              type: cached.type,
            });
          return fetchVerified(hex);
        })().finally(() => inFlight.delete(hex));
        inFlight.set(hex, pending);
      }
      return pending;
    },
    async has(hexes) {
      const present: AssetHex[] = [];
      for (const hex of hexes)
        if (await readCached(hex, false)) present.push(hex);
      return present;
    },
    // A reader holds no rows: nothing to count or collect.
    recount: async () => {},
    gc: async () => ({ deleted: 0, bytes: 0 }),
  };
}
