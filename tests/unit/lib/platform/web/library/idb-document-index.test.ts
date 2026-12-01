/**
 * `IdbDocumentIndex` (web library §2.2, §4.1, §7.2): the shared
 * `LibraryIndex` contract on `fake-indexeddb`, with durability (settle,
 * then a second index over the same database), plus the web-only rules:
 * content columns are never written by the index, and other tabs reload.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { tagNameKey } from "@/lib/library/tag-rules";
import type { LibraryIndex } from "@/lib/platform/document-index";
import {
  IdbDocumentIndex,
  type IndexChannel,
  type LibraryRows,
  newDocRow,
  readLibraryRows,
} from "@/lib/platform/web/library/idb-document-index";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import {
  type DocRow,
  type FolderRow,
  NO_KEY,
  STORES,
} from "@/lib/platform/web/library/library-schema";
import { createFakeBrowser } from "@/tests/helpers/fake-idb";
import {
  describeLibraryIndexContract,
  type LibraryContractOptions,
} from "@/tests/unit/platform/document-index-contract";

const opened: Promise<LibraryDb>[] = [];
afterEach(async () => {
  for (const pending of opened.splice(0))
    (await pending.catch(() => null))?.close();
});

/** The contract's seed entries as stored rows. */
function seedRows(options: LibraryContractOptions): LibraryRows {
  const docs: DocRow[] = (options.items ?? []).map((entry) => ({
    ...newDocRow({
      id: entry.id,
      title: entry.title,
      folderId: entry.folderId ?? null,
      sortKey: entry.sortKey ?? "",
      now: entry.createdAt,
    }),
    opened_at: entry.openedAt ?? null,
    pin_key: entry.pinKey ?? null,
    pinned: entry.pinKey !== undefined,
    modified_at: entry.modifiedAt ?? entry.createdAt,
  }));
  const folders: FolderRow[] = (options.folders ?? []).map((folder) => ({
    id: folder.id,
    parent_id: folder.parentId,
    name: folder.name,
    sort_key: "",
    created_at: folder.createdAt,
    modified_at: folder.createdAt,
    trashed_at: null,
    trash_group: null,
    trashed_from: null,
    sort: null,
    view: null,
    group: null,
    parent_key: folder.parentId ?? NO_KEY,
  }));
  const tags = (options.tags ?? []).map((tag) => ({
    ...tag,
    name_key: tagNameKey(tag.name),
  }));
  const docTags = (options.items ?? []).flatMap((entry) =>
    (entry.tagIds ?? []).map((tagId) => ({ doc_id: entry.id, tag_id: tagId })),
  );
  return { docs, folders, tags, docTags, listViews: {} };
}

/** Writes `rows` as they would be on disk. */
function writeRows(library: LibraryDb, rows: LibraryRows): Promise<void> {
  return library.run<void>(
    [STORES.docs, STORES.folders, STORES.tags, STORES.docTags],
    "readwrite",
    "strict",
    (tx) => {
      for (const row of rows.docs) tx.objectStore(STORES.docs).put(row);
      for (const row of rows.folders) tx.objectStore(STORES.folders).put(row);
      for (const row of rows.tags) tx.objectStore(STORES.tags).put(row);
      for (const row of rows.docTags) tx.objectStore(STORES.docTags).put(row);
    },
  );
}

describeLibraryIndexContract("IdbDocumentIndex (fake-indexeddb)", (options) => {
  const browser = createFakeBrowser();
  const rows = seedRows(options);
  const db = browser.open();
  opened.push(db);
  // The index's first write waits until the seed is on disk.
  const seeded = db.then(async (library) => {
    await writeRows(library, rows);
    return library;
  });
  const index = new IdbDocumentIndex({
    library: seeded,
    rows: options.deferLoad ? null : rows,
    channel: null,
  });
  return {
    index,
    load: () => index.load(rows),
    purge: () => index.purgeTrash(),
    settle: (target: LibraryIndex) => (target as IdbDocumentIndex).settled(),
    reopen: async () =>
      IdbDocumentIndex.open({ library: await seeded, channel: null }),
  };
});

describe("IdbDocumentIndex: web rules", () => {
  async function library() {
    const db = createFakeBrowser().open();
    opened.push(db);
    return db;
  }

  it("never writes a document's content columns", async () => {
    const db = await library();
    const index = await IdbDocumentIndex.open({ library: db, channel: null });
    const entry = index.create({ title: "" });
    await index.settled();
    // The store saves a title and snippet meanwhile (an append).
    await db.run<void>([STORES.docs], "readwrite", "strict", (tx) => {
      const docs = tx.objectStore(STORES.docs);
      const request = docs.get(entry?.id ?? "");
      request.onsuccess = () =>
        docs.put({
          ...request.result,
          title: "Saved title",
          snippet: "Saved body",
          modified_at: 99,
        });
    });
    index.pin(entry?.id ?? "");
    index.markOpened(entry?.id ?? "");
    await index.settled();
    const rows = await readLibraryRows(db);
    const row = rows.docs.find((doc) => doc.id === entry?.id);
    expect(row?.title).toBe("Saved title");
    expect(row?.snippet).toBe("Saved body");
    expect(row?.modified_at).toBe(99);
    expect(row?.pin_key).not.toBeNull();
    index.destroy();
  });

  it("reloads when another tab announces a write", async () => {
    const db = await library();
    const hub = new Set<IndexChannel>();
    const channel = (): IndexChannel => {
      const self: IndexChannel = {
        onmessage: null,
        postMessage: (data) => {
          for (const other of hub)
            if (other !== self)
              queueMicrotask(() => other.onmessage?.({ data }));
        },
        close: () => hub.delete(self),
      };
      hub.add(self);
      return self;
    };
    const first = await IdbDocumentIndex.open({
      library: db,
      channel: channel(),
    });
    const second = await IdbDocumentIndex.open({
      library: db,
      channel: channel(),
    });
    const folder = first.createFolder({ name: "Shared" });
    await first.settled();
    for (let i = 0; i < 200; i++) {
      if (second.snapshot().folders.some((f) => f.id === folder?.id)) break;
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    expect(second.snapshot().folders.map((f) => f.name)).toEqual(["Shared"]);
    first.destroy();
    second.destroy();
  });

  it("reports writes not yet stored, for the unload guard", async () => {
    const db = await library();
    const index = await IdbDocumentIndex.open({ library: db, channel: null });
    index.createFolder({ name: "Pending" });
    expect(index.hasPendingWrites).toBe(true);
    await index.settled();
    expect(index.hasPendingWrites).toBe(false);
    index.destroy();
  });

  it("purges the Trash with each document's content rows", async () => {
    const db = await library();
    const index = await IdbDocumentIndex.open({ library: db, channel: null });
    const entry = index.create({ title: "Gone" });
    await index.trash([entry?.id ?? ""]);
    index.purgeTrash();
    expect(index.snapshot().trashCount).toBe(0);
    await index.settled();
    expect((await readLibraryRows(db)).docs).toEqual([]);
    index.destroy();
  });

  it("reports purged documents once their rows are gone", async () => {
    const db = await library();
    const purged: string[] = [];
    const index = await IdbDocumentIndex.open({
      library: db,
      channel: null,
      onPurged: (ids) => purged.push(...ids),
    });
    const entry = index.create({ title: "Gone" });
    await index.trash([entry?.id ?? ""]);
    index.purgeTrash();
    await index.settled();
    await Promise.resolve();
    expect(purged).toEqual([entry?.id ?? ""]);
    expect((await readLibraryRows(db)).docs).toEqual([]);
    index.destroy();
  });

  it("starts Untitled documents with an empty stored title", async () => {
    const db = await library();
    const index = await IdbDocumentIndex.open({ library: db, channel: null });
    const entry = index.create();
    expect(entry?.title).toBe("Untitled");
    await index.settled();
    const rows = await readLibraryRows(db);
    expect(rows.docs[0]?.title).toBe("");
    expect(rows.docs[0]?.opened_at).not.toBeNull();
    index.destroy();
  });
});
