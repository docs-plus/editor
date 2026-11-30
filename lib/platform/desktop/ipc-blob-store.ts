/**
 * `IpcBlobStore`: the packaged app's `BlobStore` (image store spec §3.1,
 * §3.2; P2.6b): `createRpcBlobStore` over the preload's `window.tinydocy`.
 * Main checks the guard (size, the four types) and that this window holds
 * the document; the worker sniffs, rehashes and writes the file durably.
 * Images load from `app://tinydocy/_asset/<hex>`, served by main's protocol
 * handler from the library's `assets/` folder.
 *
 * `lib/` may import only types from `desktop/` (architecture §3.3), so the
 * channel map and the app origin are repeated here; a unit test keeps them
 * equal to `desktop/shared`.
 */
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";

import { IpcCallError } from "./ipc-doc-store";
import {
  type BlobStoreCall,
  createRpcBlobStore,
  type RpcBlobStore,
} from "./rpc-blob-store";

export const IPC_BLOB_STORE_CHANNELS = {
  put: "asset.put",
  has: "asset.has",
  recount: "asset.recount",
} as const;

/** `APP_ORIGIN` plus the protocol handler's `/_asset/` route. */
export const ASSET_URL_PREFIX = "app://tinydocy/_asset/";

export function createIpcBlobStore(bridge: TinydocyBridge): RpcBlobStore {
  const call: BlobStoreCall = async (op, args) => {
    const result = await bridge.invoke(
      IPC_BLOB_STORE_CHANNELS[op],
      args as never,
    );
    if (!result.ok)
      throw new IpcCallError(result.error.code, result.error.retryable);
    return result.value as never;
  };
  const urlOf = (hex: string) => `${ASSET_URL_PREFIX}${hex}`;
  return createRpcBlobStore({
    call,
    urlOf,
    async read(hex) {
      try {
        const response = await fetch(urlOf(hex));
        return response.ok ? await response.blob() : null;
      } catch {
        return null;
      }
    },
  });
}
