/**
 * The folder walk (IM2; onboarding §4.7): links never followed, dot
 * folders skipped, Obsidian detected, the file cap and the depth limit.
 */
import { describe, expect, test } from "bun:test";

import {
  type DirEntry,
  MAX_WALK_DEPTH,
  type WalkFs,
  walkBudget,
  walkFolder,
} from "@/desktop/main/folder-walk";

/** A tree: a string is a file, an object a folder, "LINK" a symlink. */
type Tree = { [name: string]: Tree | string };

function fsOf(tree: Tree) {
  const at = (path: string): Tree | null => {
    let node: Tree | string = tree;
    // The first segment is the chosen folder itself.
    for (const part of path.split("/").filter(Boolean).slice(1)) {
      if (typeof node === "string") return null;
      node = node[part];
      if (node === undefined) return null;
    }
    return typeof node === "string" ? null : node;
  };
  return {
    readdir: async (path: string, max: number): Promise<DirEntry[]> => {
      const node = at(path);
      if (!node) throw new Error("ENOTDIR");
      return Object.entries(node)
        .slice(0, max)
        .map(([name, child]) => ({
          name,
          isFile: typeof child === "string" && child !== "LINK",
          isDirectory: typeof child !== "string",
          isSymbolicLink: child === "LINK",
        }));
    },
    join: (...parts: string[]) => parts.join("/"),
  };
}

test("paths relative to the folder; links, dot folders and litter skipped", async () => {
  const walk = await walkFolder(
    fsOf({
      "a.md": "x",
      Notes: { "b.md": "x", "c.png": "x", "escape.md": "LINK" },
      linked: "LINK",
      ".obsidian": { "app.json": "x" },
      ".trash": { "old.md": "x" },
      __MACOSX: { "a.md": "x" },
      "Thumbs.db": "x",
    }),
    "/root",
    { maxFiles: 100 },
  );
  expect(walk.files.map((f) => f.relPath)).toEqual([
    "a.md",
    "Notes/b.md",
    "Notes/c.png",
  ]);
  expect(walk.files[1].path).toBe("/root/Notes/b.md");
  expect(walk.obsidian).toBe(true);
  expect(walk.total).toBe(3);
});

test("past the file cap files are counted, not listed", async () => {
  const tree: Tree = {};
  for (let i = 0; i < 25; i += 1)
    tree[`${String(i).padStart(2, "0")}.md`] = "x";
  const walk = await walkFolder(fsOf(tree), "/r", { maxFiles: 10 });
  expect(walk.files).toHaveLength(10);
  expect(walk.total).toBe(25);
  expect(walk.stopped).toBe(false);
});

describe("bounded while it walks", () => {
  /** A wide tree of empty folders, built only as the walk reads it. */
  function emptyFolders(width: number): WalkFs & { reads: number } {
    const fs = {
      reads: 0,
      readdir: async (_path: string, max: number): Promise<DirEntry[]> => {
        fs.reads += 1;
        return Array.from({ length: Math.min(width, max) }, (_, i) => ({
          name: `d${i}`,
          isFile: false,
          isDirectory: true,
          isSymbolicLink: false,
        }));
      },
      join: (...parts: string[]) => parts.join("/"),
    };
    return fs;
  }

  test("a deep tree of empty folders stops at the folder bound", async () => {
    const fs = emptyFolders(4);
    const walk = await walkFolder(fs, "/r", {
      maxFiles: 10,
      budget: walkBudget({ limits: { maxFolders: 500 } }),
    });
    expect(walk.stopped).toBe(true);
    expect(fs.reads).toBe(500);
    expect(walk.files).toEqual([]);
  });

  test("entries read are bounded, even inside one huge folder", async () => {
    const fs = emptyFolders(1_000_000);
    const walk = await walkFolder(fs, "/r", {
      maxFiles: 10,
      budget: walkBudget({ limits: { maxEntries: 1000 } }),
    });
    expect(walk.stopped).toBe(true);
    expect(fs.reads).toBe(1);
  });

  test("time is bounded", async () => {
    let clock = 0;
    const fs = emptyFolders(3);
    const slow: WalkFs = {
      ...fs,
      readdir: (path, max) => {
        clock += 100;
        return fs.readdir(path, max);
      },
    };
    const walk = await walkFolder(slow, "/r", {
      maxFiles: 10,
      budget: walkBudget({ limits: { maxMs: 1000 }, now: () => clock }),
    });
    expect(walk.stopped).toBe(true);
    expect(clock).toBeLessThanOrEqual(1200);
  });

  test("a read that hangs is given up at the deadline, or on abort", async () => {
    const hang: WalkFs = {
      readdir: () => new Promise(() => undefined),
      join: (...parts) => parts.join("/"),
    };
    // Never resolves: only the deadline ends this walk (or the test times out).
    const timed = await walkFolder(hang, "/r", {
      maxFiles: 10,
      budget: walkBudget({ limits: { maxMs: 50 } }),
    });
    expect(timed.stopped).toBe(true);
    const controller = new AbortController();
    const walking = walkFolder(hang, "/r", {
      maxFiles: 10,
      budget: walkBudget({ signal: controller.signal }),
    });
    controller.abort();
    expect((await walking).stopped).toBe(true);
  });

  test("the folders of one pick share one budget", async () => {
    const budget = walkBudget({ limits: { maxFolders: 300 } });
    const first = await walkFolder(emptyFolders(4), "/a", {
      maxFiles: 10,
      budget,
    });
    expect(first.stopped).toBe(true);
    const second = await walkFolder(emptyFolders(4), "/b", {
      maxFiles: 10,
      budget,
    });
    expect(second.stopped).toBe(true);
    expect(budget.folders).toBe(300);
  });

  test("an abort stops it (the window closed)", async () => {
    const controller = new AbortController();
    const fs = emptyFolders(3);
    const walk = await walkFolder(
      {
        ...fs,
        readdir: (path, max) => {
          if (fs.reads === 5) controller.abort();
          return fs.readdir(path, max);
        },
      },
      "/r",
      { maxFiles: 10, budget: walkBudget({ signal: controller.signal }) },
    );
    expect(walk.stopped).toBe(true);
    expect(fs.reads).toBe(6);
  });
});

test("folders deeper than the limit are not entered", async () => {
  let tree: Tree = { "deep.md": "x" };
  for (let i = 0; i < MAX_WALK_DEPTH + 2; i += 1) tree = { d: tree };
  const walk = await walkFolder(fsOf({ "top.md": "x", ...tree }), "/r", {
    maxFiles: 100,
  });
  expect(walk.files.map((f) => f.relPath)).toEqual(["top.md"]);
});
