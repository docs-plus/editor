/**
 * A `BlobStore` over request/reply calls to the storage worker (image store
 * spec §3.1, §3.2; P2.6b). `IpcBlobStore` passes a `call` through
 * `window.tinydocy` (`asset.*`); tests pass one that dispatches to the
 * engine in-process, so the `BlobStore` contract runs on SQLite.
 *
 * - `put` snapshots the bytes, hashes them and sends the digest along: the
 *   worker sniffs and rehashes, and refuses a mismatch. It resolves once the
 *   bytes are durable, so the caller inserts the node after.
 * - `url(hex)` is synchronous for blobs this window knows are present (it
 *   stored them, or `has`/`ensure` said so); `ensure` checks the others,
 *   batched per microtask, so a document opening with 200 images makes one
 *   call, not 200.
 * - `get` reads the bytes through `read` (desktop: the app URL); nothing
 *   ever becomes a `blob:` URL, which the desktop CSP doesn't allow.
 * - `gc` is the worker's idle job; this store reports nothing collected
 *   unless the caller wires one (tests).
 */
import type { AssetHex } from "@/lib/assets/asset-ref";
import { sha256Hex } from "@/lib/assets/hash";
import {
  type AssetMime,
  isAssetMime,
  MAX_ASSET_BYTES,
} from "@/lib/assets/limits";
import {
  BLOB_STORE_ERROR_CODES,
  type BlobOrigin,
  type BlobStore,
  BlobStoreError,
  type BlobStoreErrorCode,
} from "@/lib/platform/blob-store";

/** What a renderer may store: imports and fetches are main's own. */
export type RendererBlobOrigin = Extract<BlobOrigin, "insert" | "migration">;

export type BlobStoreCalls = {
  put: [
    {
      docId: string;
      bytes: Uint8Array;
      mime: AssetMime;
      hex: AssetHex;
      origin: RendererBlobOrigin;
    },
    { hex: AssetHex },
  ];
  has: [{ hexes: AssetHex[] }, AssetHex[]];
  recount: [{ docId: string; hexes: AssetHex[] }, null];
};

export type BlobStoreCall = <K extends keyof BlobStoreCalls>(
  op: K,
  args: BlobStoreCalls[K][0],
) => Promise<BlobStoreCalls[K][1]>;

export type RpcBlobStoreOptions = {
  call: BlobStoreCall;
  /** The URL an `<img>` loads for a present blob. */
  urlOf(hex: AssetHex): string;
  /** A present blob's bytes, typed (desktop: a fetch of `urlOf(hex)`). */
  read(hex: AssetHex): Promise<Blob | null>;
  /** Tests only: the engine's GC. The worker collects on its own otherwise. */
  gc?(now: number): Promise<{ deleted: number; bytes: number }>;
};

const CODES: ReadonlySet<string> = new Set(BLOB_STORE_ERROR_CODES);

/** A refusal's `code` as a `BlobStoreError` (`io_error` for anything else). */
export function toBlobStoreError(error: unknown): BlobStoreError {
  if (error instanceof BlobStoreError) return error;
  const code = (error as { code?: unknown } | null)?.code;
  const message = error instanceof Error ? error.message : String(error);
  return new BlobStoreError(
    typeof code === "string" && CODES.has(code)
      ? (code as BlobStoreErrorCode)
      : "io_error",
    message,
  );
}

export type RpcBlobStore = BlobStore &
  Required<Pick<BlobStore, "ensure">> & {
    /** Hashes this window knows are present (tests). */
    readonly known: ReadonlySet<AssetHex>;
  };

export function createRpcBlobStore(options: RpcBlobStoreOptions): RpcBlobStore {
  const { call, urlOf } = options;
  const known = new Set<AssetHex>();
  let batch: Map<AssetHex, Array<(url: string | null) => void>> | null = null;

  const has = async (hexes: readonly AssetHex[]): Promise<AssetHex[]> => {
    if (hexes.length === 0) return [];
    const present = await call("has", { hexes: [...hexes] });
    for (const hex of present) known.add(hex);
    return present;
  };

  /** One `has` for every `ensure` made in this microtask. */
  const flushBatch = () => {
    const waiting = batch;
    batch = null;
    if (!waiting) return;
    void has([...waiting.keys()]).then(
      (present) => {
        const found = new Set(present);
        for (const [hex, resolves] of waiting)
          for (const resolve of resolves)
            resolve(found.has(hex) ? urlOf(hex) : null);
      },
      // The worker restarting or gone: shown as missing until a refresh.
      () => {
        for (const resolves of waiting.values())
          for (const resolve of resolves) resolve(null);
      },
    );
  };

  const ensure = (hex: AssetHex): Promise<string | null> => {
    if (known.has(hex)) return Promise.resolve(urlOf(hex));
    return new Promise((resolve) => {
      if (!batch) {
        batch = new Map();
        queueMicrotask(flushBatch);
      }
      const resolves = batch.get(hex) ?? [];
      resolves.push(resolve);
      batch.set(hex, resolves);
    });
  };

  return {
    known,
    async put(docId, bytes, mime, origin = "insert") {
      // Snapshot first: the caller may reuse its buffer while we hash.
      const copy = bytes.slice();
      if (copy.byteLength > MAX_ASSET_BYTES)
        throw new BlobStoreError("too_large");
      if (!isAssetMime(mime)) throw new BlobStoreError("invalid_image");
      if (origin !== "insert" && origin !== "migration")
        throw new BlobStoreError("io_error", "origin is main's");
      const hex = await sha256Hex(copy);
      try {
        const stored = await call("put", {
          docId,
          bytes: copy,
          mime,
          hex,
          origin,
        });
        known.add(stored.hex);
        return { hex: stored.hex };
      } catch (error) {
        throw toBlobStoreError(error);
      }
    },
    url: (hex) => (known.has(hex) ? urlOf(hex) : null),
    ensure,
    async get(hex) {
      return (await ensure(hex)) ? options.read(hex) : null;
    },
    has,
    async recount(docId, hexes) {
      await call("recount", { docId, hexes: [...hexes] });
    },
    gc: (now) => options.gc?.(now) ?? Promise.resolve({ deleted: 0, bytes: 0 }),
  };
}
