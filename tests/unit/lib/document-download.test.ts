import { afterEach, describe, expect, it } from "bun:test";

import { Editor } from "@tiptap/core";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { buildDocumentEditorExtensions } from "@/components/document-editor/document-editor-config";
import { createStoreImages } from "@/components/document-editor/store-images";
import {
  documentFile,
  downloadImages,
  imageRefs,
  newLineage,
} from "@/lib/document-download";
import { imageDataUrl } from "@/lib/export/export-images";
import { yDocToJSON } from "@/lib/headless/headless-schema";
import { convertImportFile } from "@/lib/import/single-file";
import { MemoryBlobStore } from "@/lib/platform/memory-blob-store";
import { readTinydocAssets } from "@/lib/tinydoc/assets";
import { decodeTinydoc } from "@/lib/tinydoc/format";
import { ascii, buildPng, pngChunk } from "@/tests/helpers/image-bytes";
import {
  createClock,
  createTempDir,
  createTestHost,
  openTestLibrary,
} from "@/tests/helpers/storage-library";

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

/**
 * P2.10+: a web library document's images travel with its Download. The
 * `.tinydoc` carries them as `TINYDOC2` assets (the desktop import stores
 * the same bytes); the `.md` carries each as a data URL. A ref the store
 * lacks is counted missing and kept.
 */
describe("Download with images (P2.10+)", () => {
  async function libraryEditor() {
    const store = new MemoryBlobStore();
    const png = buildPng([pngChunk("tEXt", ascii("k\0web"))]);
    const { hex } = await store.put("lib-doc", png, "image/png");
    ydoc = new Y.Doc();
    editor = new Editor({
      element: document.createElement("div"),
      extensions: buildDocumentEditorExtensions({
        documentId: "lib-doc",
        ydoc,
        awareness: {} as Awareness,
        getProvider: () => null,
        canWrite: () => true,
        onFoldChange() {},
        onFilterChange() {},
        onTocUpdate() {},
        images: createStoreImages(store),
      }).filter((extension) => extension.name !== "collaborationCaret"),
    });
    const gone = "e".repeat(64);
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Trip" }],
        },
        { type: "image", attrs: { src: `asset:sha256-${hex}`, alt: "map" } },
        { type: "image", attrs: { src: `asset:sha256-${gone}`, alt: "" } },
      ],
    });
    return { editor, store, png, hex, gone };
  }

  it("finds the store through the media kit and reads each image once", async () => {
    const { editor: target, png, hex, gone, store } = await libraryEditor();
    expect(imageRefs(target)).toEqual([hex, gone]);
    const images = await downloadImages(imageRefs(target), {
      store,
      docId: "lib-doc",
    });
    expect(images.missing).toBe(1);
    expect(images.found.map((image) => image.hex)).toEqual([hex]);
    expect(images.found[0].bytes).toEqual(png);
  });

  it("the .tinydoc carries the bytes, and the desktop import stores them unchanged", async () => {
    const { editor: target, png, hex, store } = await libraryEditor();
    const { found } = await downloadImages(imageRefs(target), {
      store,
      docId: "lib-doc",
    });
    const file = documentFile(target, "tinydoc", found);
    if (!file) throw new Error("no file");
    const decoded = decodeTinydoc(await bytesOf(file.blob));
    if (!decoded.ok) throw new Error(decoded.error);
    const read = await readTinydocAssets(decoded.file);
    expect(read.dropped).toBe(0);
    expect(read.assets.map((asset) => asset.hex)).toEqual([hex]);

    // The import (P2.8b + P2.8+): the ref survives, the worker stores the bytes.
    const converted = convertImportFile(file.name, await bytesOf(file.blob));
    if (!converted.ok) throw new Error(converted.failure);
    const back = new Y.Doc();
    Y.applyUpdate(back, converted.file.state);
    expect(JSON.stringify(yDocToJSON(back))).toContain(`asset:sha256-${hex}`);
    back.destroy();
    const temp = createTempDir();
    const library = openTestLibrary(temp.dir, createTestHost(createClock()));
    try {
      library.importDoc(
        {
          title: converted.file.title,
          folderId: null,
          schema: converted.file.schema,
          lineage: converted.file.lineage,
          tags: [],
          createdAt: null,
          modifiedAt: null,
          sourceName: file.name,
        },
        converted.file.state,
        read.assets,
      );
      expect(library.readAsset(hex)?.bytes).toEqual(png);
    } finally {
      library.shutdown();
      temp.cleanUp();
    }
  });

  it("the .md inlines each image as a data URL and keeps a missing ref", async () => {
    const { editor: target, png, hex, gone, store } = await libraryEditor();
    const { found } = await downloadImages(imageRefs(target), {
      store,
      docId: "lib-doc",
    });
    const file = documentFile(target, "md", found);
    if (!file) throw new Error("no file");
    const markdown = await file.blob.text();
    expect(markdown).toContain(`![map](${imageDataUrl(png, "image/png")})`);
    expect(markdown).not.toContain(`asset:sha256-${hex}`);
    expect(markdown).toContain(`asset:sha256-${gone}`);
  });

  it("the sandbox (no store) downloads at once, with no assets", async () => {
    const target = openEditor();
    expect(imageRefs(target)).toEqual([]);
    const file = documentFile(target, "tinydoc");
    if (!file) throw new Error("no file");
    const decoded = decodeTinydoc(await bytesOf(file.blob));
    expect(decoded.ok && decoded.file.header.assets).toEqual([]);
  });
});
