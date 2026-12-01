import { describe, expect, it } from "bun:test";

import {
  assetArchivePath,
  assetHexOfPath,
  BackupPaths,
  backupZipName,
} from "@/lib/archive/backup-layout";
import { checkArchivePath } from "@/lib/archive/zip";

const ID_A = "1a2b3c4d-0000-4000-8000-000000000001";
const ID_B = "1a2b3c4d-0000-4000-8000-000000000002";

describe("backup layout", () => {
  it("names the zip by the local date", () => {
    expect(backupZipName(new Date(2026, 10, 30, 23, 59))).toBe(
      "TinyDocy backup 2026-11-30.zip",
    );
  });

  it("places documents under their folder path, with clean names", () => {
    const paths = new BackupPaths([
      { id: "f1", parent_id: null, name: "Work" },
      { id: "f2", parent_id: "f1", name: "Q4: plans/notes" },
    ]);
    const files = paths.document({
      id: ID_A,
      title: "Plan <draft>",
      folder_id: "f2",
      trashed_at: null,
    });
    expect(files).toEqual({
      tinydoc: "Documents/Work/Q4 plans notes/Plan draft-1a2b3c4d.tinydoc",
      md: "Documents/Work/Q4 plans notes/Plan draft-1a2b3c4d.md",
    });
    expect(checkArchivePath(files.tinydoc)).toBeNull();
  });

  it("keeps two documents with the same title and short id apart", () => {
    const paths = new BackupPaths([]);
    const a = paths.document({
      id: ID_A,
      title: "Notes",
      folder_id: null,
      trashed_at: null,
    });
    const b = paths.document({
      id: ID_B,
      title: "NOTES",
      folder_id: null,
      trashed_at: null,
    });
    expect(a.tinydoc).toBe("Documents/Notes-1a2b3c4d.tinydoc");
    // The second one gets the whole id (hex, no dashes).
    expect(b.tinydoc).toBe(
      "Documents/NOTES-1a2b3c4d000040008000000000000002.tinydoc",
    );
  });

  it("puts Trash flat, and survives folder cycles and hostile names", () => {
    const paths = new BackupPaths([
      { id: "x", parent_id: "y", name: ".." },
      { id: "y", parent_id: "x", name: "CON" },
    ]);
    const trashed = paths.document({
      id: ID_A,
      title: "../../etc",
      folder_id: "x",
      trashed_at: 5,
    });
    expect(trashed.tinydoc).toBe("Trash/etc-1a2b3c4d.tinydoc");
    const looped = paths.document({
      id: ID_B,
      title: "t",
      folder_id: "x",
      trashed_at: null,
    });
    expect(checkArchivePath(looped.tinydoc)).toBeNull();
    expect(looped.tinydoc.startsWith("Documents/")).toBe(true);
    expect(looped.tinydoc.length).toBeLessThanOrEqual(240);
  });

  it("names each image once by its digest and type", () => {
    const hex = "a".repeat(64);
    expect(assetArchivePath(hex, "image/jpeg")).toBe(`assets/${hex}.jpg`);
    expect(assetHexOfPath(`assets/${hex}.webp`)).toBe(hex);
    expect(assetHexOfPath(`assets/${hex}.svg`)).toBeNull();
    expect(assetHexOfPath(`Documents/assets/${hex}.png`)).toBeNull();
    expect(() => assetArchivePath("../x", "image/png")).toThrow();
  });
});
