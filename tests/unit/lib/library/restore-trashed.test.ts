import { describe, expect, it } from "bun:test";

import {
  RESTORE_FAILED,
  restoreTrashedItems,
} from "@/lib/library/restore-trashed";
import type {
  FolderRestoreResult,
  LibraryIndex,
  RestoreResult,
  TrashedItem,
} from "@/lib/platform/document-index";

/**
 * The one Restore announcement (Trash list and the link card's Restore):
 * where it went, several items, or why nothing came back.
 */
type Index = Pick<LibraryIndex, "restore" | "restoreFolder" | "snapshot">;

function fakeIndex(
  docs: Record<string, RestoreResult>,
  folders: Record<string, FolderRestoreResult> = {},
): Index {
  return {
    restore: async (entries) =>
      Object.fromEntries(entries.map((entry) => [entry.id, docs[entry.id]])),
    restoreFolder: async (id) => folders[id] ?? "gone",
    snapshot: () =>
      ({
        items: [{ id: "d1", title: "Plans", createdAt: 1, folderId: "w" }],
        folders: [{ id: "w", name: "Work", parentId: null, createdAt: 1 }],
      }) as unknown as ReturnType<Index["snapshot"]>,
  };
}

const doc = (id: string, title: string): TrashedItem => ({
  kind: "doc",
  id,
  title,
  trashedAt: 0,
  folderId: null,
});

describe("restoreTrashedItems", () => {
  it("names the document and the folder it is back in", async () => {
    expect(
      await restoreTrashedItems(fakeIndex({ d1: "restored" }), [
        doc("d1", "Plans"),
      ]),
    ).toBe("Restored “Plans” to Work.");
  });

  it("says why when nothing came back", async () => {
    expect(
      await restoreTrashedItems(fakeIndex({ d1: "gone" }), [
        doc("d1", "Plans"),
      ]),
    ).toBe(RESTORE_FAILED);
  });

  it("counts several", async () => {
    expect(
      await restoreTrashedItems(fakeIndex({ d1: "restored", d2: "restored" }), [
        doc("d1", "Plans"),
        doc("d2", "Notes"),
      ]),
    ).toBe("Restored 2 items.");
  });

  it("says a folder went to Library when its own folder is gone", async () => {
    const folder: TrashedItem = {
      kind: "folder",
      id: "f",
      name: "Trips",
      trashedAt: 0,
      parentId: "gone",
      docCount: 0,
      trashGroup: "g",
    };
    expect(
      await restoreTrashedItems(fakeIndex({}, { f: "restored_to_root" }), [
        folder,
      ]),
    ).toBe("Restored “Trips” to Library because its folder was deleted.");
  });
});
