/**
 * P2.7b's `LibraryIndex` contract over the packaged app's whole library
 * path, minus Electron: `RpcLibraryIndex` → `createIpcLibraryCall` (the
 * renderer adapter) → a bridge that structured-clones like IPC →
 * `doc-handlers.dispatch` (main's guards and forwarding) → the worker's
 * `dispatch` → the engine on `bun:sqlite`. A guard that refuses something
 * the port sends fails a contract case here, not in the packaged app.
 *
 * The contract's rename (G4) goes through storage directly, as the
 * harness's other runs do: on desktop it is a title edit through the
 * session (`renameThroughSession`, tested in
 * `tests/unit/components/desktop-root.test.ts`).
 */
import { afterEach } from "bun:test";

import { openBunSqlite } from "@/desktop/dev/bun-sqlite-driver";
import { createDocHandlers } from "@/desktop/main/doc-handlers";
import { OpenDocRegistry } from "@/desktop/main/registry";
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import { Library } from "@/desktop/storage/engine/library";
import { createNodeHost } from "@/desktop/storage/node-host";
import { createIpcLibraryCall } from "@/lib/platform/desktop/ipc-library-index";
import type { LibraryOp } from "@/lib/platform/desktop/library-index-rpc";
import {
  createLibraryContractFactory,
  inProcessTransport,
  type LibraryTransport,
  type StorageCall,
} from "@/tests/helpers/library-index-harness";
import { createTempDir } from "@/tests/helpers/storage-library";
import { describeLibraryIndexContract } from "@/tests/unit/platform/document-index-contract";

const WINDOW = 1;

const LIBRARY_OPS: ReadonlySet<string> = new Set<LibraryOp>([
  "sidebar",
  "trashList",
  "placeViews",
  "createDoc",
  "createFolder",
  "renameFolder",
  "setFolderView",
  "moveItems",
  "trashFolder",
  "restoreFolder",
  "purgeFolder",
  "trashDoc",
  "restoreDoc",
  "purgeDoc",
  "markOpened",
  "createTag",
  "renameTag",
  "mergeTags",
  "addTag",
  "removeTag",
  "pinDoc",
  "unpinDoc",
  "setPinKeys",
  "setSortKeys",
  "setPlaceView",
  "snippets",
  "searchTitles",
  "searchHeadings",
  "linkedFrom",
  "docHeadings",
  "linkPeek",
  "flush",
]);

/**
 * `transport` with every library op sent the way the packaged renderer
 * sends it: through main's handlers, cloned both ways. Other ops (the
 * contract's rename writes content) go to storage as before.
 */
async function overIpc(transport: LibraryTransport): Promise<LibraryTransport> {
  const handlers = createDocHandlers({
    registry: new OpenDocRegistry(),
    call: transport.call as never,
    focusWindow: () => undefined,
    windowDoc: () => null,
    build: "test-build",
  });
  await handlers.dispatch("app.hello", WINDOW, { build: "test-build" });
  const bridge: TinydocyBridge = {
    build: "test-build",
    platform: "darwin",
    invoke: (async (channel: string, args: unknown) =>
      structuredClone(
        await handlers.dispatch(
          channel as never,
          WINDOW,
          structuredClone(args),
        ),
      )) as TinydocyBridge["invoke"],
    on: () => () => undefined,
  };
  const ipc = createIpcLibraryCall(bridge);
  const call = ((op: string, args: unknown) =>
    LIBRARY_OPS.has(op)
      ? ipc(op as LibraryOp, args as never)
      : transport.call(op as never, args as never)) as StorageCall;
  return { ...transport, call };
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/**
 * The factory is synchronous; main's handlers need the window's hello
 * first, so the transport's calls wait for it.
 */
function attachOverIpc(library: Library): LibraryTransport {
  const direct = inProcessTransport(library);
  const ready = overIpc(direct);
  return {
    ...direct,
    call: (async (op: string, args: unknown) =>
      (await ready).call(op as never, args as never)) as StorageCall,
  };
}

describeLibraryIndexContract(
  "RpcLibraryIndex over IPC (main's guards, engine on bun:sqlite)",
  createLibraryContractFactory({
    tempDir() {
      const temp = createTempDir("tinydocy-index-ipc-");
      return { dir: temp.dir, remove: temp.cleanUp };
    },
    open: (dir, now) =>
      Library.open({
        dir,
        host: createNodeHost({ now }),
        openSqlite: openBunSqlite,
        fullfsync: false,
      }),
    attach(_dir, seeded) {
      if (!seeded) throw new Error("the in-process backend needs the library");
      return attachOverIpc(seeded);
    },
    track: (cleanup) => cleanups.push(cleanup),
  }),
);
