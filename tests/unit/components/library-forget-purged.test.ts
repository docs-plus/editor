/**
 * The web library's `onPurged` (#479 review): a document purged from the
 * Trash loses its image references and its unload-journal entry, so an
 * import that brings its id back never replays the old entry into it.
 */
import { describe, expect, it } from "bun:test";

import { forgetPurged } from "@/components/library-web/forget-purged";
import { createUnloadJournal } from "@/lib/platform/web/library/unload-journal";
import { memoryStorage } from "@/tests/helpers/memory-storage";

describe("forgetPurged", () => {
  it("removes each purged document's journal entry and image references", async () => {
    const journal = createUnloadJournal(memoryStorage(), "lib");
    journal.write("gone", new Uint8Array([1]));
    journal.write("kept", new Uint8Array([2]));
    const recounted: [string, readonly unknown[]][] = [];
    const blobs = {
      recount: async (id: string, hexes: readonly never[]) => {
        recounted.push([id, hexes]);
      },
    };
    forgetPurged({ blobs, journal })(["gone"]);
    expect(journal.ids()).toEqual(["kept"]);
    expect(recounted).toEqual([["gone", []]]);
  });

  it("removes the entry even when the image recount fails", async () => {
    const journal = createUnloadJournal(memoryStorage(), "lib");
    journal.write("gone", new Uint8Array([1]));
    const blobs = { recount: () => Promise.reject(new Error("closed")) };
    forgetPurged({ blobs, journal })(["gone"]);
    await Promise.resolve();
    expect(journal.ids()).toEqual([]);
  });
});
