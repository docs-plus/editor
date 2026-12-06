/**
 * The unload journal (#479): the writer's unsaved updates, kept in
 * `localStorage` across an unload until a writer stores them.
 */
import { describe, expect, it } from "bun:test";

import {
  clearUnloadJournal,
  createUnloadJournal,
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

  it("removes every entry for Delete my library, and nothing else", () => {
    const storage = memoryStorage();
    const journal = createUnloadJournal(storage, LIB);
    journal.write("a", bytes(1));
    journal.write("b", bytes(2));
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
      clearUnloadJournal(storage);
    }
  });
});
