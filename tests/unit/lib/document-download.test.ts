import { afterEach, describe, expect, it } from "bun:test";

import { Editor } from "@tiptap/core";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { buildDocumentEditorExtensions } from "@/components/document-editor/document-editor-config";
import { documentFile, newLineage } from "@/lib/document-download";
import { yDocToJSON } from "@/lib/headless/headless-schema";
import { convertImportFile } from "@/lib/import/single-file";
import { decodeTinydoc } from "@/lib/tinydoc/format";

/**
 * Web Download (P2.10): the files made in the page from the production
 * editor. The `.tinydoc` goes through the shared codec (seam S8) and the
 * single-file import (P2.8b) back to the same document; both are named by
 * the shared filename rule.
 */
let editor: Editor | undefined;
let ydoc: Y.Doc | undefined;

afterEach(() => {
  editor?.destroy();
  editor = undefined;
});

function openEditor(title = "Title"): Editor {
  ydoc = new Y.Doc();
  // Mounted: the Yjs binding lives in the sync plugin's view.
  editor = new Editor({
    element: document.createElement("div"),
    extensions: buildDocumentEditorExtensions({
      documentId: "download",
      ydoc,
      awareness: {} as Awareness,
      getProvider: () => null,
      canWrite: () => true,
      onFoldChange() {},
      onFilterChange() {},
      onTocUpdate() {},
    }).filter((extension) => extension.name !== "collaborationCaret"),
  });
  editor.commands.setContent({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: title }],
      },
      {
        type: "paragraph",
        content: [{ type: "text", text: "hello world" }],
      },
    ],
  });
  return editor;
}

const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());

describe("documentFile", () => {
  it("makes a TINYDOC2 file the import reads back to the same document", async () => {
    const target = openEditor();
    const before = Date.now();
    const file = documentFile(target, "tinydoc");
    const after = Date.now();
    if (!file || !ydoc) throw new Error("no file");
    expect(file.name).toBe("Title.tinydoc");
    const bytes = await bytesOf(file.blob);
    const decoded = decodeTinydoc(bytes);
    if (!decoded.ok) throw new Error(decoded.error);
    expect(decoded.file.header).toMatchObject({
      v: 2,
      minReader: 2,
      enc: null,
      assets: [],
    });
    // When it was written, as the desktop export records it.
    const savedAt = decoded.file.header.savedAt ?? 0;
    expect(savedAt).toBeGreaterThanOrEqual(before);
    expect(after).toBeGreaterThanOrEqual(savedAt);
    const copy = new Y.Doc();
    Y.applyUpdate(copy, decoded.file.state);
    expect(yDocToJSON(copy)).toEqual(yDocToJSON(ydoc));
    // The desktop and library import path (P2.8b).
    const imported = convertImportFile(file.name, bytes);
    if (!imported.ok) throw new Error(imported.failure);
    expect(imported.file.title).toBe("Title");
    expect(imported.file.lineage).toBe(decoded.file.header.lineage);
  });

  it("leaves comments out of the copy (comments §6.4)", async () => {
    const target = openEditor();
    if (!ydoc) throw new Error("no doc");
    ydoc
      .getMap("comments")
      .set(`t:${"A".repeat(22)}`, { q: "a private review note" });
    const file = documentFile(target, "tinydoc");
    const decoded = decodeTinydoc(await bytesOf(file?.blob ?? new Blob()));
    if (!decoded.ok) throw new Error(decoded.error);
    const copy = new Y.Doc();
    Y.applyUpdate(copy, decoded.file.state);
    expect(copy.share.has("comments")).toBe(false);
    expect(yDocToJSON(copy)).toEqual(yDocToJSON(ydoc));
  });

  it("mints a new lineage for every download", async () => {
    const target = openEditor();
    const lineages = new Set<string | null>();
    for (let i = 0; i < 2; i++) {
      const file = documentFile(target, "tinydoc");
      const decoded = decodeTinydoc(await bytesOf(file?.blob ?? new Blob()));
      if (decoded.ok) lineages.add(decoded.file.header.lineage);
    }
    expect(lineages.size).toBe(2);
    expect([...lineages].every((lineage) => lineage !== null)).toBe(true);
  });

  it("makes the Markdown export with front matter", async () => {
    const file = documentFile(openEditor(), "md");
    expect(file?.name).toBe("Title.md");
    expect(await file?.blob.text()).toBe(
      '---\ntitle: "Title"\ntags: []\n---\n\n# Title\n\nhello world\n',
    );
  });

  it("names the file by the filename rule", () => {
    const target = openEditor("Q4: plan/notes?");
    expect(documentFile(target, "md")?.name).toBe("Q4 plan notes.md");
    expect(documentFile(target, "tinydoc")?.name).toBe("Q4 plan notes.tinydoc");
  });
});

describe("newLineage", () => {
  const UUID_V4 =
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

  it("is a v4 UUID without crypto.randomUUID (a non-secure context)", () => {
    const original = crypto.randomUUID;
    Object.defineProperty(crypto, "randomUUID", {
      value: undefined,
      configurable: true,
    });
    try {
      const ids = new Set([newLineage(), newLineage()]);
      expect(ids.size).toBe(2);
      for (const id of ids) expect(id).toMatch(UUID_V4);
    } finally {
      Object.defineProperty(crypto, "randomUUID", {
        value: original,
        configurable: true,
      });
    }
  });
});
