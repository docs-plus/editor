/**
 * Linked from's read (LK4) over the packaged app's library path, minus
 * Electron: `RpcLibraryIndex.backlinks` → `createIpcLibraryCall` → main's
 * `index.linkedFrom` guard and forwarding → the engine on `bun:sqlite`.
 * Rows come back as the port's `Backlink`, with the source's title and
 * section heading; a key that isn't 32 hex characters never reaches
 * storage.
 */
import { afterEach, expect, test } from "bun:test";

import * as Y from "yjs";

import { openBunSqlite } from "@/desktop/dev/bun-sqlite-driver";
import { createDocHandlers } from "@/desktop/main/doc-handlers";
import { OpenDocRegistry } from "@/desktop/main/registry";
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import { Library } from "@/desktop/storage/engine/library";
import { createNodeHost } from "@/desktop/storage/node-host";
import { linkDetails } from "@/lib/links/link-details";
import { createIpcLibraryCall } from "@/lib/platform/desktop/ipc-library-index";
import { RpcLibraryIndex } from "@/lib/platform/desktop/library-index-rpc";
import { inProcessTransport } from "@/tests/helpers/library-index-harness";
import { createTempDir } from "@/tests/helpers/storage-library";

const TARGET = "ab".repeat(16);
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

async function setup() {
  const temp = createTempDir("tinydocy-backlinks-");
  const library = Library.open({
    dir: temp.dir,
    host: createNodeHost({}),
    openSqlite: openBunSqlite,
    fullfsync: false,
  });
  const transport = inProcessTransport(library);
  cleanups.push(() => {
    void transport.close();
    temp.cleanUp();
  });
  const handlers = createDocHandlers({
    registry: new OpenDocRegistry(),
    call: transport.call as never,
    focusWindow: () => undefined,
    windowDoc: () => null,
    build: "b",
  });
  await handlers.dispatch("app.hello", 1, { build: "b" });
  const seen: string[] = [];
  const bridge: TinydocyBridge = {
    build: "b",
    platform: "darwin",
    invoke: (async (channel: string, args: unknown) => {
      seen.push(channel);
      return structuredClone(
        await handlers.dispatch(channel as never, 1, structuredClone(args)),
      );
    }) as TinydocyBridge["invoke"],
    on: () => () => undefined,
  };
  const index = new RpcLibraryIndex({
    call: createIpcLibraryCall(bridge),
    renameTitle: async () => {},
    retryDelaysMs: [],
  });
  return { library, index, seen };
}

function linkFrom(library: Library, heading: string | null) {
  const { id } = library.createDoc();
  library.load(id, "w");
  const doc = new Y.Doc();
  doc.getText("t").insert(0, "x");
  const seq = library.append(id, "w", {
    origin: "local",
    update: Y.encodeStateAsUpdate(doc),
  });
  library.putDerived(id, seq, {
    links: [
      {
        ord: 0,
        src_toc_id: heading ? "h1" : "",
        target_key: TARGET,
        target_toc_id: "",
        text: "the budget",
        context: "Travel follows the budget for Q4.",
      },
    ],
    headings: heading
      ? [{ ord: 0, toc_id: "h1", level: 2, text: heading }]
      : [],
    title: "Board notes",
    snippet: "",
  });
  return id;
}

test("reads backlinks through main's guard as the port's rows", async () => {
  const { library, index, seen } = await setup();
  const id = linkFrom(library, "Decisions");
  expect(await index.backlinks(TARGET)).toEqual({
    links: [
      {
        srcDocId: id,
        srcTitle: "Board notes",
        srcTocId: "h1",
        srcHeading: "Decisions",
        text: "the budget",
        context: "Travel follows the budget for Q4.",
      },
    ],
    documents: 1,
    capped: false,
  });
  expect(seen).toContain("index.linkedFrom");
});

test("a link before the first heading has no section", async () => {
  const { library, index } = await setup();
  linkFrom(library, null);
  const [row] = (await index.backlinks(TARGET)).links;
  expect(row?.srcTocId).toBeNull();
  expect(row?.srcHeading).toBeNull();
});

test("main refuses a key that isn't 32 hex characters", async () => {
  const { index } = await setup();
  await expect(index.backlinks("not-a-key")).rejects.toThrow();
});

test("linkPeek reads a closed document's heading through main's guard", async () => {
  const { library, index, seen } = await setup();
  const id = linkFrom(library, "Decisions");
  expect(await index.linkPeek(id, "h1")).toEqual({
    snippet: "",
    heading: "Decisions",
  });
  expect(await index.linkPeek(id, "missing")).toEqual({
    snippet: "",
    heading: null,
  });
  expect(seen).toContain("index.linkPeek");
});

test("a heading link's card names the closed document's heading (Q10)", async () => {
  const { library, index } = await setup();
  const id = linkFrom(library, "Decisions");
  await index.load();
  const entry = index.snapshot().items.find((doc) => doc.id === id);
  if (!entry?.linkKey) throw new Error("no link key");
  const details = await linkDetails(
    index.snapshot(),
    {
      state: "resolves",
      docId: id,
      title: "Board notes",
      path: [],
      tocId: "h1",
    },
    (docId, tocId) => index.linkPeek(docId, tocId),
  );
  expect(details?.heading).toBe("Decisions");
});
