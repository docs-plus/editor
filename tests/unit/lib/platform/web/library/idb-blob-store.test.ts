import { afterEach, describe, expect, it } from "bun:test";

import { formatAssetRef } from "@/lib/assets/asset-ref";
import { createAssetResolver } from "@/lib/assets/asset-resolver";
import { createObjectUrlCache } from "@/lib/assets/object-url-cache";
import { ASSET_GC_GRACE_MS } from "@/lib/platform/blob-store";
import {
  BLOB_GC_INTERVAL_MS,
  BLOB_GC_META_KEY,
  type BlobRow,
  IdbBlobStore,
  QUOTA_EXCEEDED_MESSAGE,
} from "@/lib/platform/web/library/idb-blob-store";
import { LibraryDb } from "@/lib/platform/web/library/library-db";
import { createLibraryDoc } from "@/lib/platform/web/library/library-docs";
import {
  type MetaRow,
  STORES,
  type UpdateRow,
} from "@/lib/platform/web/library/library-schema";
import {
  contractImage,
  defineBlobStoreContract,
} from "@/tests/helpers/blob-store-contract";
import {
  createFakeBrowser,
  type FakeBrowser,
  injectQuotaFault,
} from "@/tests/helpers/fake-idb";
import { FakeClock } from "@/tests/helpers/platform-fakes";

defineBlobStoreContract(
  { describe, it },
  "BlobStore contract: IdbBlobStore (fake-indexeddb)",
  {
    versions: true,
    async createStore(now) {
      const browser = createFakeBrowser();
      const library = await browser.open();
      const store = new IdbBlobStore({
        library,
        keyRange: browser.keyRange,
        now,
      });
      return {
        store,
        addVersionRef: (docId, hex) => store.addVersionRef(docId, hex),
        dispose: async () => library.close(),
      };
    },
  },
);

const START = Date.UTC(2026, 10, 30);

let disarm: (() => void) | null = null;
const open: LibraryDb[] = [];
afterEach(() => {
  disarm?.();
  disarm = null;
  for (const library of open.splice(0)) library.close();
});

async function tab(browser: FakeBrowser, now = () => START) {
  const library = await browser.open();
  open.push(library);
  const store = new IdbBlobStore({
    library,
    keyRange: browser.keyRange,
    now,
  });
  return { library, store };
}

function rawPut(library: LibraryDb, store: string, row: unknown) {
  return library.run(
    [store as typeof STORES.meta],
    "readwrite",
    null,
    (tx, { done }) => {
      tx.objectStore(store).put(row);
      done(undefined);
    },
  );
}

function rawGet<T>(library: LibraryDb, store: string, key: IDBValidKey) {
  return library.run<T | undefined>(
    [store as typeof STORES.meta],
    "readonly",
    null,
    (tx, { done, guard }) => {
      const request = tx.objectStore(store).get(key);
      request.onsuccess = guard(() => done(request.result as T | undefined));
    },
  );
}

describe("IdbBlobStore: rows", () => {
  it("stores the blob with its sniffed facts and a provisional row, in one transaction", async () => {
    const browser = createFakeBrowser();
    const { library, store } = await tab(browser);
    const bytes = contractImage(1);
    const { hex } = await store.put("doc", bytes, "image/png", "migration");
    const row = await rawGet<BlobRow>(library, STORES.blobs, hex);
    expect(row).toMatchObject({
      hash: hex,
      mime: "image/png",
      size: bytes.byteLength,
      width: 2,
      height: 1,
      created_at: START,
      origin: "migration",
    });
    expect(row?.data).toEqual(bytes);
    expect(await store.rows("doc")).toEqual([
      { doc_id: "doc", hash: hex, kind: "provisional", dropped_at: null },
    ]);
  });

  it("keeps the first created_at and origin on a dedupe", async () => {
    const browser = createFakeBrowser();
    let now = START;
    const { library, store } = await tab(browser, () => now);
    const { hex } = await store.put("a", contractImage(1), "image/png");
    now += 5_000;
    await store.put("b", contractImage(1), "image/png", "fetched");
    const row = await rawGet<BlobRow>(library, STORES.blobs, hex);
    expect(row).toMatchObject({ created_at: START, origin: "insert" });
  });

  it("recount keys rows by (doc_id, hash, kind) and never touches another document", async () => {
    const browser = createFakeBrowser();
    const { store } = await tab(browser);
    const { hex } = await store.put("d", contractImage(1), "image/png");
    await store.put("d2", contractImage(1), "image/png");
    await store.recount("d", [hex]);
    expect(await store.rows("d")).toEqual([
      { doc_id: "d", hash: hex, kind: "current", dropped_at: null },
      { doc_id: "d", hash: hex, kind: "provisional", dropped_at: START },
    ]);
    expect(await store.rows("d2")).toEqual([
      { doc_id: "d2", hash: hex, kind: "provisional", dropped_at: null },
    ]);
  });

  it("a document id that prefixes another stays in its own range", async () => {
    const browser = createFakeBrowser();
    const { store } = await tab(browser);
    await store.put("doc", contractImage(1), "image/png");
    await store.put("doc-2", contractImage(2), "image/png");
    await store.recount("doc", []);
    expect((await store.rows("doc-2"))[0]?.dropped_at).toBeNull();
  });

  it("refuses an invalid hash in has and get without reading", async () => {
    const browser = createFakeBrowser();
    const { store } = await tab(browser);
    expect(await store.has(["../x", "A".repeat(64)])).toEqual([]);
    expect(await store.get("../x")).toBeNull();
  });

  it("totals counts stored blobs and bytes", async () => {
    const browser = createFakeBrowser();
    const { store } = await tab(browser);
    await store.put("d", contractImage(1), "image/png");
    await store.put("d", contractImage(2), "image/png");
    await store.put("e", contractImage(1), "image/png");
    expect(await store.totals()).toEqual({
      count: 2,
      bytes: contractImage(1).byteLength + contractImage(2).byteLength,
    });
  });
});

describe("IdbBlobStore: quota and failures", () => {
  it("a full origin rejects as quota_exceeded with the spec copy and stores nothing", async () => {
    const browser = createFakeBrowser();
    const { store } = await tab(browser);
    const bytes = contractImage(1);
    disarm = injectQuotaFault(1, "put");
    const error = await store
      .put("doc", bytes, "image/png")
      .catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: "quota_exceeded",
      message: QUOTA_EXCEEDED_MESSAGE,
    });
    // The transaction rolled back: no blob and no row.
    expect(await store.totals()).toEqual({ count: 0, bytes: 0 });
    expect(await store.rows("doc")).toEqual([]);
    disarm();
    disarm = null;
    const { hex } = await store.put("doc", bytes, "image/png");
    expect(await store.has([hex])).toEqual([hex]);
  });

  it("a library written by a newer bundle refuses writes but still reads", async () => {
    const browser = createFakeBrowser();
    const { store: writer } = await tab(browser);
    const { hex } = await writer.put("d", contractImage(1), "image/png");
    const { library } = await tab(browser);
    // What `openLibraryDb` hands out for a newer `format_version`.
    const tooNew = new LibraryDb(library.db, true, browser.keyRange, () => {});
    const reader = new IdbBlobStore({
      library: tooNew,
      keyRange: browser.keyRange,
    });
    await expect(
      reader.put("d", contractImage(2), "image/png"),
    ).rejects.toMatchObject({ code: "io_error", message: "library_too_new" });
    await expect(reader.recount("d", [])).rejects.toMatchObject({
      code: "io_error",
    });
    expect(await reader.has([hex])).toEqual([hex]);
  });

  it("a library that never opened rejects every call as io_error", async () => {
    const store = new IdbBlobStore({
      library: Promise.reject(new Error("no IndexedDB")),
    });
    await expect(
      store.put("d", contractImage(1), "image/png"),
    ).rejects.toMatchObject({ code: "io_error" });
  });
});

describe("IdbBlobStore: GC (spec §3.4)", () => {
  it("keeps a dropped blob that a stored update still names (rows lag content)", async () => {
    const browser = createFakeBrowser();
    let now = START;
    const { library, store } = await tab(browser, () => now);
    await createLibraryDoc(library, { id: "doc", schema: 1 });
    const { hex } = await store.put("doc", contractImage(1), "image/png");
    const gone = (await store.put("doc", contractImage(2), "image/png")).hex;
    await store.recount("doc", []);
    // The update was stored, but its recount never ran (a crash).
    const update: Omit<UpdateRow, "seq"> = {
      doc_id: "doc",
      data: new TextEncoder().encode(`\u0003src${formatAssetRef(hex)}\u0000`),
      origin: "local",
      created_at: now,
      writer: "w",
    };
    await rawPut(library, STORES.updates, update);
    now += ASSET_GC_GRACE_MS * 2;
    expect(await store.gc(now)).toEqual({
      deleted: 1,
      bytes: contractImage(2).byteLength,
    });
    expect(await store.has([hex, gone])).toEqual([hex]);
  });

  it("judges a blob with no rows by its age", async () => {
    const browser = createFakeBrowser();
    const { library, store } = await tab(browser);
    const { hex } = await store.put("d", contractImage(1), "image/png");
    // A row-less blob (an older bundle's write, say): only its age counts.
    await library.run([STORES.docBlobs], "readwrite", null, (tx, { done }) => {
      tx.objectStore(STORES.docBlobs).clear();
      done(undefined);
    });
    expect(await store.gc(START + ASSET_GC_GRACE_MS - 1)).toEqual({
      deleted: 0,
      bytes: 0,
    });
    expect((await store.gc(START + ASSET_GC_GRACE_MS)).deleted).toBe(1);
    expect(await store.has([hex])).toEqual([]);
  });

  it("deletes in batches across more than one transaction", async () => {
    const browser = createFakeBrowser();
    const { store } = await tab(browser);
    for (let n = 0; n < 105; n++) {
      await store.put("d", contractImage(n), "image/png");
    }
    await store.recount("d", []);
    const result = await store.gc(START + ASSET_GC_GRACE_MS);
    expect(result.deleted).toBe(105);
    expect(await store.totals()).toEqual({ count: 0, bytes: 0 });
    expect(await store.rows("d")).toEqual([]);
  });

  it("another tab's put between picking candidates and deleting keeps the bytes", async () => {
    const browser = createFakeBrowser();
    const b = await tab(browser);
    let hex = "";
    const library = await browser.open();
    open.push(library);
    const a = new IdbBlobStore({
      library,
      keyRange: browser.keyRange,
      now: () => START,
      // Deterministic: the other tab writes after the candidates are picked.
      beforeCollect: async (candidates) => {
        expect(candidates).toEqual([hex]);
        await b.store.put("e", contractImage(1), "image/png");
      },
    });
    hex = (await a.put("d", contractImage(1), "image/png")).hex;
    await a.recount("d", []);
    expect(await a.gc(START + ASSET_GC_GRACE_MS * 2)).toEqual({
      deleted: 0,
      bytes: 0,
    });
    expect(await b.store.has([hex])).toEqual([hex]);
  });

  it("another tab's update naming a pasted ref between picking and deleting keeps the bytes", async () => {
    const browser = createFakeBrowser();
    const b = await tab(browser);
    await createLibraryDoc(b.library, { id: "doc", schema: 1 });
    let hex = "";
    const library = await browser.open();
    open.push(library);
    const a = new IdbBlobStore({
      library,
      keyRange: browser.keyRange,
      now: () => START,
      // A ref pasted into another document, stored with no put (no row).
      beforeCollect: async () => {
        const update: Omit<UpdateRow, "seq"> = {
          doc_id: "doc",
          data: new TextEncoder().encode(formatAssetRef(hex)),
          origin: "local",
          created_at: START,
          writer: "b",
        };
        await rawPut(b.library, STORES.updates, update);
      },
    });
    hex = (await a.put("d", contractImage(1), "image/png")).hex;
    await a.recount("d", []);
    expect((await a.gc(START + ASSET_GC_GRACE_MS * 2)).deleted).toBe(0);
    expect(await b.store.has([hex])).toEqual([hex]);
  });

  it("gcIfDue runs at most once a day across tabs", async () => {
    const browser = createFakeBrowser();
    const a = await tab(browser);
    const b = await tab(browser);
    await a.store.put("d", contractImage(1), "image/png");
    await a.store.recount("d", []);
    const day = START + ASSET_GC_GRACE_MS;
    const [first, second] = await Promise.all([
      a.store.gcIfDue(day),
      b.store.gcIfDue(day),
    ]);
    // Exactly one tab ran it.
    expect([first, second].filter((r) => r !== null)).toEqual([
      { deleted: 1, bytes: contractImage(1).byteLength },
    ]);
    expect(
      (await rawGet<MetaRow>(a.library, STORES.meta, BLOB_GC_META_KEY))?.value,
    ).toBe(day);
    expect(await a.store.gcIfDue(day + BLOB_GC_INTERVAL_MS - 1)).toBeNull();
    expect(await a.store.gcIfDue(day + BLOB_GC_INTERVAL_MS)).toEqual({
      deleted: 0,
      bytes: 0,
    });
  });
});

describe("IdbBlobStore: serving images (spec §3.3, R2)", () => {
  it("renders through object URLs and revokes every one after views and editors go", async () => {
    const browser = createFakeBrowser();
    const { store } = await tab(browser);
    const a = (await store.put("d", contractImage(1), "image/png")).hex;
    const b = (await store.put("d", contractImage(2), "image/png")).hex;
    const missing = "f".repeat(64);

    let created = 0;
    let revoked = 0;
    const clock = new FakeClock();
    const resolver = createAssetResolver(
      createObjectUrlCache({
        clock,
        urls: {
          create: (blob) => {
            expect(blob.type).toBe("image/png");
            return `blob:test/${++created}`;
          },
          revoke: () => {
            revoked += 1;
          },
        },
      }),
    );
    const destroyers: (() => void)[] = [];
    const editor = {
      on: (_: "destroy", listener: () => void) => destroyers.push(listener),
    };
    resolver.track(editor);
    const scope = { store, docId: "d" };

    // Views come and go, as node views on scroll, undo and tab switches.
    for (let round = 0; round < 5; round++) {
      const views = [a, b, a, missing].map((hex) => ({
        hex,
        controller: new AbortController(),
      }));
      const urls = await Promise.all(
        views.map((v) => resolver.load(scope, v.hex, v.controller.signal)),
      );
      expect(urls[3]).toBeNull();
      expect(urls[0]).toBe(urls[2]);
      for (const view of views) view.controller.abort();
    }
    expect(created).toBe(2);
    expect(store.url(a)).toBeNull();

    // The last editor goes: every URL is revoked, none twice.
    for (const destroy of destroyers) destroy();
    await clock.advance(60_000);
    expect(revoked).toBe(created);
  });
});
