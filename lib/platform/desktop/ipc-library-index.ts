/**
 * The packaged app's `LibraryIndex` transport (P2.7 on desktop):
 * `RpcLibraryIndex`'s `LibraryCall` over the preload's `window.tinydocy`.
 * Each library op is the `index.<op>` channel main validates and forwards
 * to the storage worker (`flush` is `doc.flush`); a refusal comes back as
 * an `IpcResult`, which rejects with its code (`not_found` and the others
 * `RpcLibraryIndex` reads).
 *
 * `lib/` may import only types from `desktop/` (architecture §3.3), so the
 * op → channel map is repeated here; a unit test keeps it equal to
 * `LIBRARY_CHANNELS` in `desktop/shared/ipc-contract.ts`.
 */
import type {
  CallChannel,
  EventPayload,
  TinydocyBridge,
} from "@/desktop/shared/ipc-contract";

import { IpcCallError } from "./ipc-doc-store";
import type { LibraryCall, LibraryOp } from "./library-index-rpc";

export const IPC_LIBRARY_CHANNELS = {
  sidebar: "index.sidebar",
  trashList: "index.trashList",
  placeViews: "index.placeViews",
  createDoc: "index.createDoc",
  createFolder: "index.createFolder",
  renameFolder: "index.renameFolder",
  setFolderView: "index.setFolderView",
  moveItems: "index.moveItems",
  trashFolder: "index.trashFolder",
  restoreFolder: "index.restoreFolder",
  purgeFolder: "index.purgeFolder",
  trashDoc: "index.trashDoc",
  restoreDoc: "index.restoreDoc",
  purgeDoc: "index.purgeDoc",
  markOpened: "index.markOpened",
  createTag: "index.createTag",
  renameTag: "index.renameTag",
  mergeTags: "index.mergeTags",
  addTag: "index.addTag",
  removeTag: "index.removeTag",
  pinDoc: "index.pinDoc",
  unpinDoc: "index.unpinDoc",
  setPinKeys: "index.setPinKeys",
  setSortKeys: "index.setSortKeys",
  setPlaceView: "index.setPlaceView",
  snippets: "index.snippets",
  searchTitles: "index.searchTitles",
  searchHeadings: "index.searchHeadings",
  docHeadings: "index.docHeadings",
  // LK4: Linked from.
  linkedFrom: "index.linkedFrom",
  linkPeek: "index.linkPeek",
  flush: "doc.flush",
} as const satisfies Record<LibraryOp, CallChannel>;

export function createIpcLibraryCall(bridge: TinydocyBridge): LibraryCall {
  return (async (op: LibraryOp, args: unknown) => {
    const result = await bridge.invoke(IPC_LIBRARY_CHANNELS[op], args as never);
    if (!result.ok)
      throw new IpcCallError(result.error.code, result.error.retryable);
    return result.value;
  }) as LibraryCall;
}

/** Main's `index.changed` fan-out, for `RpcLibraryIndex.indexChanged`. */
export function onIndexChanged(
  bridge: TinydocyBridge,
  listener: (
    rev: number,
    changes: EventPayload<"index.changed">["changes"],
    fromRev: number,
  ) => void,
): () => void {
  return bridge.on("index.changed", ({ rev, changes, fromRev }) =>
    listener(rev, changes, fromRev),
  );
}
