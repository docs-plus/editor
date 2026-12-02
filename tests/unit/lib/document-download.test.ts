import { afterEach, describe, expect, it } from "bun:test";

import { Editor } from "@tiptap/core";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { buildDocumentEditorExtensions } from "@/components/document-editor/document-editor-config";
import { createStoreImages } from "@/components/document-editor/store-images";
import { readZipEntries } from "@/lib/archive/zip";
import { sha256Hex } from "@/lib/assets/hash";
import { IMPORT_MAX_BYTES } from "@/lib/doc-migrations/import-guard";
import {
  documentCopy,
  documentFile,
  documentFileWithImages,
  downloadedMessage,
  imageRefs,
  MAX_DOWNLOAD_BYTES,
  newLineage,
  tooLargeMessage,
} from "@/lib/document-download";
import { yDocToJSON } from "@/lib/headless/headless-schema";
import {
  convertImportFile,
  MAX_TINYDOC_FILE_BYTES,
} from "@/lib/import/single-file";
import { MemoryBlobStore } from "@/lib/platform/memory-blob-store";
import { readTinydocAssets } from "@/lib/tinydoc/assets";
import { decodeTinydoc } from "@/lib/tinydoc/format";
import { ascii, buildPng, concat, pngChunk } from "@/tests/helpers/image-bytes";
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

/**
 * P2.10+: a web library document's images travel with its Download. The
 * `.tinydoc` carries them as `TINYDOC2` assets (the desktop import stores
 * the same bytes); Markdown becomes a `.zip` with `<name>.md` and
 * `<name>-images/`. A ref the store lacks is counted missing and kept; the
 * total is capped at 64 MiB, measured before anything is kept.
 */
describe("Download with images (P2.10+)", () => {
  async function libraryEditor(
    over: { codeRef?: boolean; store?: MemoryBlobStore } = {},
  ) {
    const store = over.store ?? new MemoryBlobStore();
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
        ...(over.codeRef
          ? [
              {
                type: "paragraph",
                content: [
                  {
                    type: "text",
                    text: `asset:sha256-${hex}`,
                    marks: [{ type: "inlineCode" }],
                  },
                ],
              },
            ]
          : []),
      ],
    });
    return { editor, store, png, hex, gone };
  }

  const scopeOf = (store: MemoryBlobStore) => ({ store, docId: "lib-doc" });

  async function unzip(blob: Blob) {
    const out = new Map<string, Uint8Array>();
    for await (const entry of readZipEntries(blob))
      out.set(entry.path, entry.data);
    return out;
  }

  it("finds the store through the media kit, and reads each image once", async () => {
    const { editor: target, hex, gone, store } = await libraryEditor();
    expect(imageRefs(target)).toEqual([hex, gone]);
    // Counted on the download's own store handle: the editor's image views
    // read the same store as they render, which a slow runner can overlap
    // with the download.
    const reads: string[] = [];
    const counting = Object.create(store) as MemoryBlobStore;
    counting.get = async (digest) => {
      reads.push(digest);
      return store.get(digest);
    };
    for (const kind of ["tinydoc", "md"] as const) {
      reads.length = 0;
      await documentFileWithImages(
        target,
        kind,
        imageRefs(target),
        scopeOf(counting),
      );
      expect(reads).toEqual([hex, gone]);
    }
  });

  it("the cap is the import's, the same constant everywhere", () => {
    expect(MAX_DOWNLOAD_BYTES).toBe(MAX_TINYDOC_FILE_BYTES);
    expect(MAX_DOWNLOAD_BYTES).toBe(IMPORT_MAX_BYTES);
  });

  it("the .tinydoc carries the bytes, and the desktop import stores them unchanged", async () => {
    const { editor: target, png, hex, store } = await libraryEditor();
    const made = await documentFileWithImages(
      target,
      "tinydoc",
      imageRefs(target),
      scopeOf(store),
    );
    if (!made || !("file" in made)) throw new Error("no file");
    expect(made.missing).toBe(1);
    const { file } = made;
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

  it("Markdown is a .zip with <name>.md and <name>-images/, as on desktop", async () => {
    const {
      editor: target,
      png,
      hex,
      gone,
      store,
    } = await libraryEditor({
      codeRef: true,
    });
    const made = await documentFileWithImages(
      target,
      "md",
      imageRefs(target),
      scopeOf(store),
    );
    if (!made || !("file" in made)) throw new Error("no file");
    expect(made.file.name).toBe("Trip.zip");
    expect(made.missing).toBe(1);
    const entries = await unzip(made.file.blob);
    const image = `Trip-images/1-${hex.slice(0, 8)}.png`;
    expect([...entries.keys()].sort()).toEqual([image, "Trip.md"]);
    expect(entries.get(image)).toEqual(png);
    const markdown = new TextDecoder().decode(entries.get("Trip.md"));
    expect(markdown).toContain(`![map](${image})`);
    expect(markdown).not.toContain("data:");
    // A missing image keeps its ref; a ref quoted in code is left as written.
    expect(markdown).toContain(`asset:sha256-${gone}`);
    expect(markdown).toContain(`\`asset:sha256-${hex}\``);
  });

  it("stops reading as soon as the total passes 64 MiB, and keeps nothing", async () => {
    const store = new MemoryBlobStore();
    const { editor: target } = await libraryEditor({ store });
    // Three real 35 MiB PNGs (a large text chunk), served by a stand-in
    // store: the second takes the total past the cap.
    const filler = new Uint8Array(35 * 1024 * 1024);
    const pngs = ["a", "b", "c"].map((tag) =>
      buildPng([pngChunk("tEXt", concat(ascii(`k\0${tag}`), filler))]),
    );
    const hexes = await Promise.all(pngs.map((png) => sha256Hex(png)));
    const reads: string[] = [];
    store.get = async (digest) => {
      reads.push(digest);
      const at = hexes.indexOf(digest);
      return at >= 0 ? new Blob([pngs[at]]) : null;
    };
    for (const kind of ["tinydoc", "md"] as const) {
      reads.length = 0;
      const made = await documentFileWithImages(
        target,
        kind,
        hexes,
        scopeOf(store),
      );
      if (!made || !("tooLarge" in made)) throw new Error("not refused");
      expect(made.tooLarge.limit).toBe(MAX_DOWNLOAD_BYTES);
      expect(made.tooLarge.bytes).toBeGreaterThan(MAX_DOWNLOAD_BYTES);
      // Stopped at the second image: the third was never read.
      expect(reads).toEqual(hexes.slice(0, 2));
    }
    expect(
      tooLargeMessage("Trip", { bytes: 86_402_253, limit: MAX_DOWNLOAD_BYTES }),
    ).toBe(
      "“Trip” is too large to download with its images: over the 64 MB limit. Remove some images and try again.",
    );
    // Three 35 MiB images built and hashed: well over bun's 5 s default on
    // a loaded CI runner. It checks what is read, not how fast.
  }, 60_000);

  it("with every image missing, Markdown stays a plain .md", async () => {
    const store = new MemoryBlobStore();
    const { editor: target, hex } = await libraryEditor({ store });
    store.get = async () => null;
    const made = await documentFileWithImages(
      target,
      "md",
      imageRefs(target),
      scopeOf(store),
    );
    if (!made || !("file" in made)) throw new Error("no file");
    expect(made.file.name).toBe("Trip.md");
    expect(made.missing).toBe(2);
    expect(await made.file.blob.text()).toContain(`asset:sha256-${hex}`);
    expect(downloadedMessage("Trip.md", 2)).toBe(
      "Downloaded “Trip.md”. 2 images couldn't be found and aren't in the copy.",
    );
  });

  it("Send a copy's HTML inlines each stored image; a missing one keeps its ref (M24)", async () => {
    const { editor: target, png, gone } = await libraryEditor();
    const made = await documentCopy(target, "html");
    if (!made || !("file" in made)) throw new Error("no file");
    expect(made.file.name).toBe("Trip.html");
    expect(made.missing).toBe(1);
    const page = await made.file.blob.text();
    const inlined = `data:image/png;base64,${Buffer.from(png).toString("base64")}`;
    expect(page).toContain(inlined);
    expect(page).toContain(`asset:sha256-${gone}`);
    expect(page).not.toContain("<script");
  });

  it("Send a copy's .tinydoc and Markdown are Download's own files (M24)", async () => {
    const { editor: target, png } = await libraryEditor();
    const tinydoc = await documentCopy(target, "tinydoc");
    if (!tinydoc || !("file" in tinydoc)) throw new Error("no file");
    const decoded = decodeTinydoc(await bytesOf(tinydoc.file.blob));
    expect(decoded.ok && decoded.file.header.assets.length).toBe(1);
    const md = await documentCopy(target, "md");
    if (!md || !("file" in md)) throw new Error("no file");
    expect(md.file.name).toBe("Trip.zip");
    expect(png.byteLength).toBeGreaterThan(0);
    // The sandbox, with no store: the plain files, at once.
    const plain = await documentCopy(openEditor(), "md");
    expect(plain && "file" in plain && plain.file.name).toBe("Title.md");
  });

  it("Send a copy's .tinydoc with images leaves comments out (comments §6.4)", async () => {
    const { editor: target, hex } = await libraryEditor();
    if (!ydoc) throw new Error("no doc");
    const note = "a private review note";
    ydoc.getMap("comments").set(`t:${"A".repeat(22)}`, { q: note });
    const made = await documentCopy(target, "tinydoc");
    if (!made || !("file" in made)) throw new Error("no file");
    const bytes = await bytesOf(made.file.blob);
    expect(new TextDecoder().decode(bytes)).not.toContain(note);
    const decoded = decodeTinydoc(bytes);
    if (!decoded.ok) throw new Error(decoded.error);
    // The image still goes along; only the comments stay behind.
    const assets = decoded.file.header.assets;
    expect(assets === "external" ? [] : assets.map((a) => a.hash)).toEqual([
      `sha256-${hex}`,
    ]);
    const copy = new Y.Doc();
    Y.applyUpdate(copy, decoded.file.state);
    expect(copy.share.has("comments")).toBe(false);
    expect(yDocToJSON(copy)).toEqual(yDocToJSON(ydoc));
    copy.destroy();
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
