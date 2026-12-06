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
import {
  docLockName,
  MAINTENANCE_LOCK,
} from "@/lib/platform/web/library/web-lease";
import { tryLock } from "@/lib/web-locks";
import { createFakeBrowser } from "@/tests/helpers/fake-idb";
import { FakeLocks } from "@/tests/helpers/web-lease-fakes";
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

  it("answers a document's lineage before its row is saved, and after", async () => {
    const db = await library();
    const index = await IdbDocumentIndex.open({ library: db, channel: null });
    const entry = index.create({ title: "" });
    const id = entry?.id ?? "";
    // Comments mount as the new document opens, before the write settles.
    const lineage = index.lineageOf(id);
    expect(lineage).toMatch(/^[0-9a-f-]{36}$/);
    await index.settled();
    const row = (await readLibraryRows(db)).docs.find((doc) => doc.id === id);
    expect(row?.lineage).toBe(lineage ?? "");
    await index.trash([id]);
    expect(index.lineageOf(id)).toBe(lineage);
    expect(index.lineageOf("missing")).toBeNull();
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

  it("patches entries from an append and tells other tabs, without re-reading", async () => {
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
    const writer = await IdbDocumentIndex.open({
      library: db,
      channel: channel(),
    });
    const entry = writer.create({ title: "" });
    await writer.settled();
    const other = await IdbDocumentIndex.open({
      library: db,
      channel: channel(),
    });
    // A deleted row would show if `other` re-read the library.
    await db.run<void>([STORES.docs], "readwrite", "strict", (tx) => {
      tx.objectStore(STORES.docs).delete(entry?.id ?? "");
    });
    const before = writer.snapshot().rev;
    writer.noteContentChange({
      id: entry?.id ?? "",
      title: "Typed title",
      snippet: "Typed body",
      modifiedAt: 5,
    });
    expect(writer.snapshot().rev).toBe(before + 1);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const seen = other.snapshot().items.find((doc) => doc.id === entry?.id);
    expect(seen?.title).toBe("Typed title");
    expect(seen?.snippet).toBe("Typed body");

    // The same title and snippet again: nothing to publish or send.
    const rev = writer.snapshot().rev;
    writer.noteContentChange({
      id: entry?.id ?? "",
      title: "Typed title",
      snippet: "Typed body",
      modifiedAt: 6,
    });
    expect(writer.snapshot().rev).toBe(rev);
    writer.destroy();
    other.destroy();
  });

  it("purges every row a document owns", async () => {
    const db = await library();
    const index = await IdbDocumentIndex.open({ library: db, channel: null });
    const entry = index.create({ title: "Gone" });
    const id = entry?.id ?? "";
    await index.settled();
    await db.run<void>(
      [
        STORES.links,
        STORES.headings,
        STORES.docBlobs,
        STORES.importSources,
        STORES.remotes,
        STORES.md,
        STORES.docView,
      ],
      "readwrite",
      "strict",
      (tx) => {
        tx.objectStore(STORES.links).put({
          src_doc_id: id,
          ord: 0,
          src_toc_id: "",
          target_key: "k",
          target_toc_id: "",
          text: "",
          context: "",
        });
        tx.objectStore(STORES.headings).put({
          doc_id: id,
          ord: 0,
          toc_id: "t",
          level: 1,
          text: "x",
          text_key: "x",
        });
        tx.objectStore(STORES.docBlobs).put({
          doc_id: id,
          hash: "ab",
          kind: "current",
          dropped_at: null,
        });
        tx.objectStore(STORES.importSources).put({
          doc_id: id,
          source_hash: "s",
        });
        tx.objectStore(STORES.remotes).put({ doc_id: id, share_id: "x" });
        tx.objectStore(STORES.md).put({ doc_id: id, md: "", at: 1 });
        tx.objectStore(STORES.docView).put({ doc_id: id, width: "wide" });
      },
    );
    await index.trash([id]);
    await index.emptyTrash(null);
    const counts = await db.run<number[]>(
      [
        STORES.docs,
        STORES.links,
        STORES.headings,
        STORES.docBlobs,
        STORES.importSources,
        STORES.remotes,
        STORES.md,
        STORES.docView,
        STORES.docTags,
      ],
      "readonly",
      null,
      (tx, { done }) => {
        const names = [
          STORES.docs,
          STORES.links,
          STORES.headings,
          STORES.docBlobs,
          STORES.importSources,
          STORES.remotes,
          STORES.md,
          STORES.docView,
          STORES.docTags,
        ];
        const results: number[] = [];
        names.forEach((name, at) => {
          const request = tx.objectStore(name).count();
          request.onsuccess = () => {
            results[at] = request.result;
            if (results.filter((n) => n !== undefined).length === names.length)
              done(results);
          };
        });
      },
    );
    expect(counts).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0]);
    index.destroy();
  });

  it("empties the Trash as the maintenance tab and skips documents open anywhere", async () => {
    const db = await library();
    const locks = new FakeLocks();
    const purged: string[] = [];
    const index = await IdbDocumentIndex.open({
      library: db,
      channel: null,
      onPurged: (ids) => purged.push(...ids),
    });
    const open = index.create({ title: "Open" });
    const closed = index.create({ title: "Closed" });
    await index.trash([open?.id ?? "", closed?.id ?? ""]);
    // Another tab holds "Open".
    const held = await tryLock(locks, docLockName(open?.id ?? ""));
    const result = await index.emptyTrash(locks);
    expect(result).toEqual({
      purged: [closed?.id ?? ""],
      skipped: [open?.id ?? ""],
    });
    expect(index.snapshot().trashCount).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(purged).toEqual([closed?.id ?? ""]);

    // Another tab is the maintenance tab: nothing runs here.
    const maintenance = await tryLock(locks, MAINTENANCE_LOCK);
    held?.release();
    expect((await index.emptyTrash(locks)).purged).toEqual([]);
    maintenance?.release();
    index.destroy();
  });

  it("never reports a purge whose write failed", async () => {
    const db = await library();
    const purged: string[] = [];
    const index = await IdbDocumentIndex.open({
      library: db,
      channel: null,
      onPurged: (ids) => purged.push(...ids),
    });
    const entry = index.create({ title: "Kept" });
    await index.trash([entry?.id ?? ""]);
    await index.settled();
    db.close();
    index.purgeTrash();
    await index.settled();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(purged).toEqual([]);
    index.destroy();
  });
});
