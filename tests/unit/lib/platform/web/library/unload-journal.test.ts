/**
 * The unload journal (#479): the writer's unsaved updates, kept in
 * `localStorage` across an unload until a writer stores them.
 */
import { describe, expect, it } from "bun:test";

import {
  clearUnloadJournal,
  createIndexJournal,
  createUnloadJournal,
  INDEX_JOURNAL_PREFIX,
  UNLOAD_JOURNAL_MAX_AGE_MS,
  UNLOAD_JOURNAL_MAX_BYTES,
  UNLOAD_JOURNAL_PREFIX,
} from "@/lib/platform/web/library/unload-journal";
import { memoryStorage } from "@/tests/helpers/memory-storage";

const bytes = (...values: number[]) => new Uint8Array(values);
const LIB = "library-1";

describe("unload journal", () => {
  it("keeps an update per document across a new page", () => {
    const storage = memoryStorage();
    createUnloadJournal(storage, LIB).write("a", bytes(1, 2, 255));
    const journal = createUnloadJournal(storage, LIB);
    expect(journal.read("a")?.update).toEqual(bytes(1, 2, 255));
    expect(journal.read("b")).toBeNull();
    expect(journal.ids()).toEqual(["a"]);
    expect([...storage.values.keys()]).toEqual([
      `${UNLOAD_JOURNAL_PREFIX}${LIB}/a`,
    ]);
  });

  it("round-trips an update bigger than one encoding chunk", () => {
    const journal = createUnloadJournal(memoryStorage(), LIB);
    const update = new Uint8Array(100_000).map((_, i) => i % 256);
    journal.write("a", update);
    expect(journal.read("a")?.update).toEqual(update);
  });

  it("clears an entry only while it is the one read, and removes it outright", () => {
    const journal = createUnloadJournal(memoryStorage(), LIB);
    journal.write("a", bytes(1));
    const first = journal.read("a");
    journal.write("a", bytes(2));
    journal.clear("a", first?.raw ?? "");
    expect(journal.read("a")?.update).toEqual(bytes(2));
    journal.clear("a", journal.read("a")?.raw ?? "");
    expect(journal.read("a")).toBeNull();
    journal.write("b", bytes(3));
    journal.remove("b");
    expect(journal.ids()).toEqual([]);
  });

  it("skips an update over the cap", () => {
    const storage = memoryStorage();
    const journal = createUnloadJournal(storage, LIB);
    journal.write("a", new Uint8Array(UNLOAD_JOURNAL_MAX_BYTES + 1));
    expect(storage.values.size).toBe(0);
  });

  it("drops expired and unreadable entries", () => {
    const storage = memoryStorage();
    let now = 1_000;
    createUnloadJournal(storage, LIB, () => now).write("old", bytes(1));
    storage.setItem(`${UNLOAD_JOURNAL_PREFIX}${LIB}/bad`, "{not json");
    storage.setItem("tinydocy-other", "kept");
    now += UNLOAD_JOURNAL_MAX_AGE_MS + 1;
    const journal = createUnloadJournal(storage, LIB, () => now);
    expect([...storage.values.keys()]).toEqual(["tinydocy-other"]);
    expect(journal.read("old")).toBeNull();
  });

  it("drops another library's entries unread (deleted meanwhile)", () => {
    const storage = memoryStorage();
    createUnloadJournal(storage, "old-library").write("a", bytes(1));
    const journal = createUnloadJournal(storage, LIB);
    expect(journal.ids()).toEqual([]);
    expect(storage.values.size).toBe(0);
  });

  it("removes every entry, documents' and index's, for Delete my library, and nothing else", () => {
    const storage = memoryStorage();
    const journal = createUnloadJournal(storage, LIB);
    journal.write("a", bytes(1));
    journal.write("b", bytes(2));
    createIndexJournal(storage, LIB).write("tab-1", { base: 0 });
    storage.setItem("tinydocy-library-id", "lib");
    clearUnloadJournal(storage);
    expect([...storage.values.keys()]).toEqual(["tinydocy-library-id"]);
  });

  it("journals nothing where storage is missing or throws", () => {
    for (const storage of [undefined, memoryStorage(true)]) {
      const journal = createUnloadJournal(storage, LIB);
      journal.write("a", bytes(1));
      expect(journal.read("a")).toBeNull();
      expect(journal.ids()).toEqual([]);
      journal.clear("a", "x");
      journal.remove("a");
      const index = createIndexJournal(storage, LIB);
      index.write("tab-1", { base: 0 });
      expect(index.readAll()).toEqual([]);
      index.clear("tab-1", "x");
      clearUnloadJournal(storage);
    }
  });
});

describe("index journal (#484)", () => {
  it("keeps one entry per tab, read back oldest first", () => {
    const storage = memoryStorage();
    let now = 1_000;
    const journal = createIndexJournal(storage, LIB, () => now);
    journal.write("late", { n: 1 });
    now -= 500;
    journal.write("early", { n: 2 });
    journal.write("early", { n: 3 });
    expect(journal.readAll().map(({ tab, data }) => [tab, data])).toEqual([
      ["early", { n: 3 }],
      ["late", { n: 1 }],
    ]);
    expect([...storage.values.keys()].sort()).toEqual([
      `${INDEX_JOURNAL_PREFIX}${LIB}/early`,
      `${INDEX_JOURNAL_PREFIX}${LIB}/late`,
    ]);
  });

  it("removes an entry only while it is the one read", () => {
    const journal = createIndexJournal(memoryStorage(), LIB);
    journal.write("tab", { n: 1 });
    const [first] = journal.readAll();
    journal.write("tab", { n: 2 });
    journal.clear("tab", first?.raw ?? "");
    expect(journal.readAll().map(({ data }) => data)).toEqual([{ n: 2 }]);
  });

  it("skips an entry over the cap (in characters of JSON)", () => {
    const storage = memoryStorage();
    createIndexJournal(storage, LIB).write("tab", {
      text: "x".repeat(UNLOAD_JOURNAL_MAX_BYTES),
    });
    expect(storage.values.size).toBe(0);
  });

  it("drops another library's index entries unread", () => {
    const storage = memoryStorage();
    createIndexJournal(storage, "old-library").write("tab", { n: 1 });
    expect(createIndexJournal(storage, LIB).readAll()).toEqual([]);
    expect(storage.values.size).toBe(0);
  });
});
