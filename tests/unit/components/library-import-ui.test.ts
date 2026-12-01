/**
 * Dropped folders (W7 import UI): the file tree under dropped entries
 * comes back with paths relative to the drop, in batches as
 * `readEntries` gives them, and unreadable files are skipped.
 */
import { describe, expect, it } from "bun:test";

import { filesOfEntries } from "@/components/library-web/import-dialog";

type Fake = FileSystemEntry;

const nameOf = (fullPath: string) => fullPath.split("/").pop() ?? "f";

function file(fullPath: string, readable = true): Fake {
  return {
    name: nameOf(fullPath),
    isFile: true,
    isDirectory: false,
    fullPath,
    file: (ok: (file: File) => void, fail: (error: unknown) => void) =>
      readable
        ? ok(new File(["x"], fullPath.split("/").pop() ?? "f"))
        : fail(new Error("gone")),
  } as unknown as Fake;
}

function folder(fullPath: string, batches: Fake[][]): Fake {
  return {
    name: nameOf(fullPath),
    isFile: false,
    isDirectory: true,
    fullPath,
    createReader: () => {
      const queue = [...batches, []];
      return {
        readEntries: (ok: (entries: Fake[]) => void) => ok(queue.shift() ?? []),
      };
    },
  } as unknown as Fake;
}

describe("filesOfEntries", () => {
  it("walks a dropped folder tree in batches, keeping paths", async () => {
    const tree = folder("/Backups", [
      [
        file("/Backups/library.json"),
        folder("/Backups/Documents", [[file("/Backups/Documents/a.tinydoc")]]),
      ],
      [file("/Backups/Documents2.md"), file("/Backups/broken.md", false)],
    ]);
    const { files, stopped } = await filesOfEntries([tree, file("/loose.md")]);
    expect(stopped).toBe(false);
    // IM4's walk reads level by level: a folder's files after the level above.
    expect(files.map((f) => f.path).sort()).toEqual([
      "Backups/Documents/a.tinydoc",
      "Backups/Documents2.md",
      "Backups/library.json",
      "loose.md",
    ]);
  });
});
