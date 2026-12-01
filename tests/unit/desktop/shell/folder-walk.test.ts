/**
 * The folder walk (IM2; onboarding §4.7): links never followed, dot
 * folders skipped, Obsidian detected, the file cap and the depth limit.
 */
import { expect, test } from "bun:test";

import {
  type DirEntry,
  MAX_WALK_DEPTH,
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
    readdir: async (path: string): Promise<DirEntry[]> => {
      const node = at(path);
      if (!node) throw new Error("ENOTDIR");
      return Object.entries(node).map(([name, child]) => ({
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

test("past the cap files are counted, not listed", async () => {
  const tree: Tree = {};
  for (let i = 0; i < 25; i += 1)
    tree[`${String(i).padStart(2, "0")}.md`] = "x";
  const walk = await walkFolder(fsOf(tree), "/r", { maxFiles: 10 });
  expect(walk.files).toHaveLength(10);
  expect(walk.total).toBe(25);
  const stopped = await walkFolder(fsOf(tree), "/r", {
    maxFiles: 10,
    countLimit: 12,
  });
  expect(stopped.total).toBe(12);
});

test("folders deeper than the limit are not entered", async () => {
  let tree: Tree = { "deep.md": "x" };
  for (let i = 0; i < MAX_WALK_DEPTH + 2; i += 1) tree = { d: tree };
  const walk = await walkFolder(fsOf({ "top.md": "x", ...tree }), "/r", {
    maxFiles: 100,
  });
  expect(walk.files.map((f) => f.relPath)).toEqual(["top.md"]);
});
