import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import type { JSONContent } from "@tiptap/core";
import type * as Y from "yjs";

import { jsonToYDoc, yDocToJSON } from "@/lib/headless/headless-schema";
import { importMarkdown } from "@/lib/headless/markdown-import";
import type { ImportedNote } from "@/lib/links/import-links";
import { linkImportSummary } from "@/lib/links/import-links";
import {
  LINK_IMPORT_ORIGIN,
  linkImportedNotes,
} from "@/lib/links/link-imported-notes";

/**
 * Link Imported Notes over the Obsidian fixture vault (search-linking
 * §4.9, §8; LK5): each note imported as Markdown into its own Y.Doc, the
 * importer's heading ids assigned, then the forward edit.
 */
const VAULT = join(import.meta.dir, "../../../fixtures/obsidian-vault");

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });
}

/**
 * The single-file importer (P2.8b) promotes `Other.md` to `https://Other.md`;
 * IM1 keeps Markdown links as written (§4.9), so the fixture reads as IM1
 * leaves it.
 */
function asIm1Leaves(node: JSONContent): JSONContent {
  const marks = node.marks?.map((mark) => {
    const href = mark.attrs?.href;
    return mark.type === "hyperlink" &&
      typeof href === "string" &&
      /^https:\/\/.+\.md(#|$)/.test(href)
      ? { ...mark, attrs: { ...mark.attrs, href: href.slice(8) } }
      : mark;
  });
  return {
    ...node,
    ...(marks ? { marks } : {}),
    ...(node.content ? { content: node.content.map(asIm1Leaves) } : {}),
  };
}

let tocSerial = 0;
/** Heading ids, as the importer assigns them (UUIDs, as the plugin does). */
function withIds(doc: JSONContent): JSONContent {
  return {
    ...doc,
    content: doc.content?.map((block) =>
      block.type === "heading"
        ? {
            ...block,
            attrs: {
              ...block.attrs,
              "data-toc-id": `00000000-0000-4000-8000-${String(++tocSerial).padStart(12, "0")}`,
            },
          }
        : block,
    ),
  };
}

function loadVault() {
  const docs = new Map<string, Y.Doc>();
  const notes: ImportedNote[] = files(VAULT).map((path, n) => {
    const relativePath = relative(VAULT, path).split("\\").join("/");
    const imported = importMarkdown(readFileSync(path, "utf8"), {
      fileName: relativePath.split("/").at(-1),
    });
    const json = withIds(asIm1Leaves(imported.doc));
    docs.set(relativePath, jsonToYDoc(json));
    return {
      docId: relativePath,
      linkKey: (n + 1).toString(16).padStart(32, "0"),
      relativePath,
      headings: (json.content ?? [])
        .filter((block) => block.type === "heading")
        .map((block) => ({
          tocId: String(block.attrs?.["data-toc-id"]),
          text: (block.content ?? []).map((child) => child.text ?? "").join(""),
        })),
    };
  });
  return { docs, notes };
}

function hrefs(json: JSONContent): string[] {
  const out: string[] = [];
  const walk = (node: JSONContent) => {
    for (const mark of node.marks ?? []) {
      if (mark.type === "hyperlink")
        out.push(`${node.text} → ${mark.attrs?.href}`);
    }
    node.content?.forEach(walk);
  };
  walk(json);
  return out;
}

describe("linkImportedNotes over the fixture vault", () => {
  it("links with the §8 counts and writes outside undo", async () => {
    const { docs, notes } = loadVault();
    const keyOf = (path: string) =>
      notes.find((n) => n.relativePath === path)?.linkKey;
    const origins = new Set<unknown>();
    for (const ydoc of docs.values())
      ydoc.on("afterTransaction", (tr) => origins.add(tr.origin));

    const result = await linkImportedNotes(notes, {
      open: async (docId) => {
        const ydoc = docs.get(docId);
        return ydoc ? { ydoc, release: () => {} } : null;
      },
    });

    expect(result.counts).toEqual({
      total: 12,
      linked: 9,
      notImported: 3,
      blocks: 1,
      embeds: 1,
    });
    expect(linkImportSummary(result.counts)).toEqual([
      "Linked 9 of 12 links between notes.",
      "3 point to notes that weren't imported. They stay as text.",
      "1 link to a block now points to its note.",
      "Embedded notes became links.",
    ]);
    expect([...result.changed].sort()).toEqual([
      "Home.md",
      "Work/Plans.md",
      "Work/Q4 budget.md",
    ]);
    expect(result.skipped).toEqual([]);
    expect([...origins]).toEqual([LINK_IMPORT_ORIGIN]);

    const home = yDocToJSON(docs.get("Home.md") as Y.Doc);
    const homeLinks = hrefs(home).map((line) =>
      line.replace(/[0-9a-f]{32}/, "<key>"),
    );
    expect(homeLinks).toEqual([
      "Q4 budget → tinydocy:doc/<key>",
      expect.stringMatching(
        /^travel plan → tinydocy:doc\/<key>#[0-9a-f-]{36}$/,
      ),
      "Plans → tinydocy:doc/<key>",
      "Notes → tinydocy:doc/<key>",
      "Plans → tinydocy:doc/<key>",
      expect.stringMatching(/^Later → tinydocy:here#[0-9a-f-]{36}$/),
      expect.stringMatching(
        /^the archive → tinydocy:doc\/<key>#[0-9a-f-]{36}$/,
      ),
    ]);
    // `![[Plans]]` goes to the shortest path; the unknown ones stay text.
    expect(hrefs(home)[4]).toBe(
      `Plans → tinydocy:doc/${keyOf("Work/Plans.md")}`,
    );
    const homeText = JSON.stringify(home);
    expect(homeText).toContain("[[Missing note]]");
    expect(homeText).toContain("[[#Nowhere]]");
    expect(homeText).toContain("![[diagram.png]]");
    expect(homeText).toContain("[[Not a link]]");
    // A relative link to a note that wasn't imported keeps the text it was
    // written as (the importer keeps relative links as text, §4.9).
    expect(homeText).toContain("[gone](Gone.md)");
    // The code block in Plans is never rewritten.
    expect(
      JSON.stringify(yDocToJSON(docs.get("Work/Plans.md") as Y.Doc)),
    ).toContain("[[Home]] stays in code");
  });

  it("skips a note it can't open and leaves it as it was", async () => {
    const { docs, notes } = loadVault();
    const result = await linkImportedNotes(notes, {
      open: async (docId) =>
        docId === "Home.md"
          ? null
          : { ydoc: docs.get(docId) as Y.Doc, release: () => {} },
    });
    expect(result.skipped).toEqual(["Home.md"]);
    expect(
      hrefs(yDocToJSON(docs.get("Home.md") as Y.Doc)).every(
        (l) => !l.includes("tinydocy"),
      ),
    ).toBe(true);
  });

  it("counts a note's links only once its write succeeded", async () => {
    const { docs, notes } = loadVault();
    const result = await linkImportedNotes(notes, {
      open: async (docId) => {
        const ydoc = docs.get(docId) as Y.Doc;
        // A note whose rewrite can't be written (read fine, write fails).
        if (docId === "Home.md") {
          const transact = ydoc.transact.bind(ydoc);
          ydoc.transact = ((
            fn: (tr: Y.Transaction) => unknown,
            origin?: unknown,
          ) => {
            if (origin === LINK_IMPORT_ORIGIN) throw new Error("refused");
            return transact(fn, origin);
          }) as typeof ydoc.transact;
        }
        return { ydoc, release: () => {} };
      },
    });
    expect(result.skipped).toEqual(["Home.md"]);
    // Only Work/Q4 budget's [[Home]] and Work/Plans' ../Home.md remain.
    expect(result.counts).toEqual({
      total: 2,
      linked: 2,
      notImported: 0,
      blocks: 0,
      embeds: 0,
    });
  });
});
