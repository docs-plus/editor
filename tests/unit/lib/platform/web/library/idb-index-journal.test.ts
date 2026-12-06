/**
 * The index's unload journal (#484): a folder rename, move, Trash or
 * restore whose IndexedDB write the unloading page cut off is replayed
 * when the next page opens the index, unless something newer was stored.
 * A "page" is one connection and one index; its write is "cut off" when
 * the transaction never runs (an unload aborts it), or "acked late" when
 * it commits but the page dies before it hears so.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { IdbDocumentIndex } from "@/lib/platform/web/library/idb-document-index";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import {
  createIndexJournal,
  INDEX_JOURNAL_PREFIX,
} from "@/lib/platform/web/library/unload-journal";
import { createFakeBrowser, type FakeBrowser } from "@/tests/helpers/fake-idb";
import { memoryStorage } from "@/tests/helpers/memory-storage";
import { FakeLifecycle } from "@/tests/helpers/web-lease-fakes";

type WriteMode = "stored" | "cut" | "acked_late";

const connections: LibraryDb[] = [];
const indexes: IdbDocumentIndex[] = [];
afterEach(() => {
  for (const index of indexes.splice(0)) index.destroy();
  for (const db of connections.splice(0)) db.close();
});

/**
 * One page: its own connection, wrapped so a test can make its next
 * writes never run (`cut`) or commit unheard (`acked_late`).
 */
async function openPage(
  browser: FakeBrowser,
  storage: ReturnType<typeof memoryStorage>,
) {
  const db = await browser.open();
  connections.push(db);
  let mode: WriteMode = "stored";
  const library = new Proxy(db, {
    get(target, prop) {
      if (prop === "run") {
        const run: LibraryDb["run"] = (stores, txMode, durability, body) => {
          if (txMode !== "readwrite" || mode === "stored")
            return target.run(stores, txMode, durability, body);
          if (mode === "acked_late")
            void target.run(stores, txMode, durability, body).catch(() => {});
          return new Promise(() => {});
        };
        return run;
      }
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  const lifecycle = new FakeLifecycle();
  const index = await IdbDocumentIndex.open({
    library,
    channel: null,
    journal: createIndexJournal(storage, "lib"),
    lifecycle,
  });
  indexes.push(index);
  return {
    index,
    writes: (next: WriteMode) => {
      mode = next;
    },
    /** The page unloads: `pagehide`, then nothing more from it. */
    unload: () => {
      lifecycle.pageHide();
      index.destroy();
    },
  };
}

const folderNames = (index: IdbDocumentIndex) =>
  index
    .snapshot()
    .folders.map((folder) => folder.name)
    .sort();
const folderOf = (index: IdbDocumentIndex, id: string) =>
  index.snapshot().items.find((item) => item.id === id)?.folderId ?? null;
const isListed = (index: IdbDocumentIndex, id: string) =>
  index.snapshot().items.some((item) => item.id === id);

describe("IdbDocumentIndex: unload journal (#484)", () => {
  it("keeps a folder rename whose write the unloading page cut off", async () => {
    const browser = createFakeBrowser();
    const storage = memoryStorage();
    const a = await openPage(browser, storage);
    const folder = a.index.createFolder({ name: "Work" });
    await a.index.settled();

    a.writes("cut");
    a.index.renameFolder(folder?.id ?? "", "Projects");
    expect(folderNames(a.index)).toEqual(["Projects"]);
    a.unload();

    const b = await openPage(browser, storage);
    expect(folderNames(b.index)).toEqual(["Projects"]);
    expect(storage.values.size).toBe(0);
    // Stored, not only shown: a third page reads it from disk.
    const c = await openPage(browser, storage);
    expect(folderNames(c.index)).toEqual(["Projects"]);
  });

  it("replays a move, Trash and restore in their order", async () => {
    const browser = createFakeBrowser();
    const storage = memoryStorage();
    const a = await openPage(browser, storage);
    const folder = a.index.createFolder({ name: "Work" });
    const kept = a.index.create({ title: "Kept" });
    const binned = a.index.create({ title: "Binned" });
    await a.index.settled();

    a.writes("cut");
    a.index.moveItems([{ kind: "doc", id: kept?.id ?? "" }], folder?.id ?? "");
    const first = await a.index.trash([kept?.id ?? ""]);
    await a.index.restore(first.trashed);
    await a.index.trash([binned?.id ?? ""]);
    a.unload();

    const b = await openPage(browser, storage);
    expect(folderOf(b.index, kept?.id ?? "")).toBe(folder?.id ?? null);
    expect(isListed(b.index, kept?.id ?? "")).toBe(true);
    expect(isListed(b.index, binned?.id ?? "")).toBe(false);
    expect(b.index.snapshot().trashCount).toBe(1);
  });

  it("never brings back a folder another tab purged meanwhile", async () => {
    const browser = createFakeBrowser();
    const storage = memoryStorage();
    const a = await openPage(browser, storage);
    const folder = a.index.createFolder({ name: "Work" });
    await a.index.settled();
    a.writes("cut");
    a.index.renameFolder(folder?.id ?? "", "Projects");

    // Another tab, which never saw the rename, deletes the folder for good.
    const other = await openPage(browser, memoryStorage());
    await other.index.trashFolder(folder?.id ?? "");
    other.index.purgeTrash();
    await other.index.settled();
    a.unload();

    const b = await openPage(browser, storage);
    expect(folderNames(b.index)).toEqual([]);
    expect(b.index.snapshot().trash).toEqual([]);
    expect(storage.values.size).toBe(0);
  });

  it("never moves a document over a newer move from another tab", async () => {
    const browser = createFakeBrowser();
    const storage = memoryStorage();
    const a = await openPage(browser, storage);
    const mine = a.index.createFolder({ name: "Mine" });
    const theirs = a.index.createFolder({ name: "Theirs" });
    const doc = a.index.create({ title: "Doc" });
    await a.index.settled();
    a.writes("cut");
    a.index.moveItems([{ kind: "doc", id: doc?.id ?? "" }], mine?.id ?? "");

    const other = await openPage(browser, memoryStorage());
    other.index.moveItems(
      [{ kind: "doc", id: doc?.id ?? "" }],
      theirs?.id ?? "",
    );
    await other.index.settled();
    a.unload();

    const b = await openPage(browser, storage);
    expect(folderOf(b.index, doc?.id ?? "")).toBe(theirs?.id ?? null);
  });

  it("replays only what came after a write that committed unheard", async () => {
    const browser = createFakeBrowser();
    const storage = memoryStorage();
    const a = await openPage(browser, storage);
    const folder = a.index.createFolder({ name: "Work" });
    await a.index.settled();

    // The create commits but the page never hears; the rename is cut off.
    a.writes("acked_late");
    const doc = a.index.create({ title: "Late" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    a.writes("cut");
    a.index.renameFolder(folder?.id ?? "", "Projects");
    a.unload();

    const b = await openPage(browser, storage);
    // Adding the document again would abort the replay.
    expect(folderNames(b.index)).toEqual(["Projects"]);
    expect(
      b.index.snapshot().items.filter((item) => item.id === doc?.id),
    ).toHaveLength(1);
  });

  it("opens over a corrupt entry, drops it and still replays the others", async () => {
    const browser = createFakeBrowser();
    const storage = memoryStorage();
    const a = await openPage(browser, storage);
    const folder = a.index.createFolder({ name: "Work" });
    await a.index.settled();
    a.writes("cut");
    a.index.renameFolder(folder?.id ?? "", "Projects");
    a.unload();
    // A minute older than `a`'s entry (fresh, so replayed, and first).
    const corrupt = (tab: string, data: unknown) =>
      storage.setItem(
        `${INDEX_JOURNAL_PREFIX}lib/${tab}`,
        JSON.stringify({ at: Date.now() - 60_000, data }),
      );
    corrupt("bad-docs", {
      v: 1,
      base: 0,
      changes: [{ seq: 1, change: { docs: [1] } }],
    });
    corrupt("bad-drops", {
      v: 1,
      base: 0,
      changes: [{ seq: 1, change: { dropDocs: 7 } }],
    });
    corrupt("bad-root", { docs: [1] });

    const b = await openPage(browser, storage);
    expect(folderNames(b.index)).toEqual(["Projects"]);
    expect(storage.values.size).toBe(0);
  });

  it("drops an entry of another journal version unapplied", async () => {
    const browser = createFakeBrowser();
    const storage = memoryStorage();
    const a = await openPage(browser, storage);
    const folder = a.index.createFolder({ name: "Work" });
    await a.index.settled();
    a.writes("cut");
    a.index.renameFolder(folder?.id ?? "", "Projects");
    a.unload();
    const [key, raw] = [...storage.values][0] ?? ["", "{}"];
    const stored = JSON.parse(raw) as { data: { v: number } };
    stored.data.v = 2;
    storage.setItem(key, JSON.stringify(stored));

    const b = await openPage(browser, storage);
    expect(folderNames(b.index)).toEqual(["Work"]);
    expect(storage.values.size).toBe(0);
  });

  it("opens and stores as usual where localStorage throws", async () => {
    const browser = createFakeBrowser();
    const broken = memoryStorage(true);
    const a = await openPage(browser, broken);
    const folder = a.index.createFolder({ name: "Work" });
    await a.index.settled();
    a.writes("cut");
    a.index.renameFolder(folder?.id ?? "", "Projects");
    expect(() => a.unload()).not.toThrow();

    const b = await openPage(browser, broken);
    // Nothing journaled: the cut-off rename is lost, as before #484.
    expect(folderNames(b.index)).toEqual(["Work"]);
  });

  it("journals nothing when every write is stored", async () => {
    const browser = createFakeBrowser();
    const storage = memoryStorage();
    const a = await openPage(browser, storage);
    a.index.createFolder({ name: "Work" });
    await a.index.settled();
    a.unload();
    expect(storage.values.size).toBe(0);
  });
});
