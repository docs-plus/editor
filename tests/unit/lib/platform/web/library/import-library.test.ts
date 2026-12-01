import { afterEach, describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import { strToU8, Zip, ZipPassThrough, zipSync } from "fflate";
import * as Y from "yjs";

import { formatAssetRef } from "@/lib/assets/asset-ref";
import { DOC_SCHEMA } from "@/lib/doc-migrations";
import { jsonToYDoc, yDocToJSON } from "@/lib/headless/headless-schema";
import type { Converter } from "@/lib/import/convert-client";
import { convertDocumentAsync } from "@/lib/import/convert-document";
import { encodeDraftJson } from "@/lib/import/encode-draft";
import { convertImportFile } from "@/lib/import/single-file";
import { exportAll } from "@/lib/platform/web/library/export-all";
import { IdbBlobStore } from "@/lib/platform/web/library/idb-blob-store";
import { IdbDocStore } from "@/lib/platform/web/library/idb-doc-store";
import {
  type ImportFile,
  importIntoLibrary,
  importSummaryText,
  keepAsSeparateCopy,
  lineageDialogText,
} from "@/lib/platform/web/library/import-library";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import {
  readWebLibraryStores,
  webStoresFromLibraryJson,
} from "@/lib/platform/web/library/library-json";
import { META_KEYS, STORES } from "@/lib/platform/web/library/library-schema";
import { encodeTinydoc } from "@/lib/tinydoc/format";
import { contractImage } from "@/tests/helpers/blob-store-contract";
import { createFakeBrowser } from "@/tests/helpers/fake-idb";
import {
  putWebStores,
  richLibraryJson,
} from "@/tests/helpers/library-json-fixture";

const NOW = Date.UTC(2026, 10, 30, 12);

/** The rich fixture at this build's document schema (its own is made up). */
function currentSchema() {
  const json = richLibraryJson();
  for (const doc of json.docs) doc.schema = DOC_SCHEMA;
  return json;
}
const libraries: LibraryDb[] = [];
afterEach(() => {
  for (const library of libraries.splice(0)) library.close();
});

const converter: Pick<
  Converter,
  "convert" | "convertDocument" | "encodeDocument"
> = {
  convert: async (name, bytes) => convertImportFile(name, bytes),
  // Loose files go through the import engine (IM4).
  convertDocument: async (name, bytes) => convertDocumentAsync(name, bytes),
  encodeDocument: async (json: JSONContent, title: string) =>
    encodeDraftJson(json, title),
};

/**
 * What the app passes besides the converter. The sanitiser stands in as
 * "drop the HTML": DOMPurify can't run under happy-dom, and its corpus
 * runs in Chromium (`import-sanitizer.spec.ts`).
 */
const engineDeps = {
  converter,
  htmlToBlocks: () => [],
  prepareImage: async () => "data:image/png;base64,iVBORw0KGgo=",
};

function textState(title: string, body: string, src?: string): Uint8Array {
  const content: object[] = [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: title }],
    },
    { type: "paragraph", content: [{ type: "text", text: body }] },
  ];
  if (src) content.push({ type: "image", attrs: { src } });
  return Y.encodeStateAsUpdate(jsonToYDoc({ type: "doc", content } as never));
}

async function library(browser = createFakeBrowser()) {
  const db = await browser.open();
  libraries.push(db);
  const blobs = new IdbBlobStore({ library: db, keyRange: browser.keyRange });
  return { browser, db, blobs };
}

/** A backup zip of the LJ1 rich fixture plus content and an image. */
async function backupZip(): Promise<{ zip: Blob; hex: string }> {
  const { db, blobs } = await library();
  await putWebStores(db, webStoresFromLibraryJson(currentSchema()));
  const { hex } = await blobs.put("doc-1", contractImage(1), "image/png");
  const docs = new IdbDocStore({ library: db });
  await docs.load("doc-1");
  await docs.append("doc-1", {
    origin: "local",
    update: textState("Q4 plan", "Ship it.", formatAssetRef(hex)),
  });
  const chunks: Uint8Array[] = [];
  await exportAll({
    library: db,
    sink: { write: (c) => void chunks.push(c), close() {} },
    now: () => NOW,
  });
  return { zip: new Blob(chunks as Uint8Array<ArrayBuffer>[]), hex };
}

async function contentOf(db: LibraryDb, docId: string): Promise<string> {
  const loaded = await new IdbDocStore({ library: db }).load(docId);
  const ydoc = new Y.Doc();
  if (loaded.snapshot) Y.applyUpdate(ydoc, loaded.snapshot);
  for (const update of loaded.updates) Y.applyUpdate(ydoc, update);
  return JSON.stringify(yDocToJSON(ydoc));
}

const file = (path: string, data: Uint8Array | string): ImportFile => ({
  path,
  blob: new Blob([
    (typeof data === "string"
      ? strToU8(data)
      : data) as Uint8Array<ArrayBuffer>,
  ]),
});

describe("import a backup zip (library.json)", () => {
  it("restores into an empty library with every id, folder, tag, pin and image", async () => {
    const { zip, hex } = await backupZip();
    const source = currentSchema();
    const { db, blobs } = await library();
    const report = await importIntoLibrary({
      library: db,
      blobs,
      files: [{ path: "TinyDocy backup 2026-11-30.zip", blob: zip }],
      ...engineDeps,
      now: () => NOW,
    });
    expect(report.failed).toEqual([]);
    expect(report.restored).toBe(1);
    expect(report.imported).toBe(source.docs.length);
    expect(report.images).toBe(1);

    const stores = await readWebLibraryStores(db);
    expect(stores.docs.map((d) => d.id).sort()).toEqual(
      source.docs.map((d) => d.id).sort(),
    );
    expect(stores.folders.map((f) => f.id).sort()).toEqual(
      source.folders.map((f) => f.id).sort(),
    );
    expect(stores.tags.map((t) => t.name).sort()).toEqual(
      source.tags.map((t) => t.name).sort(),
    );
    const doc1 = stores.docs.find((d) => d.id === "doc-1");
    const original = source.docs.find((d) => d.id === "doc-1");
    expect(doc1).toMatchObject({
      lineage: original?.lineage,
      link_key: original?.link_key,
      folder_id: original?.folder_id,
      pinned: true,
    });
    expect(stores.docTags.filter((t) => t.doc_id === "doc-1")).toHaveLength(2);
    expect(await contentOf(db, "doc-1")).toContain("Ship it.");
    expect(await blobs.has([hex])).toEqual([hex]);
    expect(await blobs.rows("doc-1")).toEqual([
      { doc_id: "doc-1", hash: hex, kind: "provisional", dropped_at: null },
    ]);
  });

  it("restores into a non-empty library: new ids only on collision, folders renamed, tags merged", async () => {
    const { zip } = await backupZip();
    const source = currentSchema();
    const { db, blobs } = await library();
    // The same library already here: every id, folder name and tag taken.
    await putWebStores(db, webStoresFromLibraryJson(source));
    const before = await readWebLibraryStores(db);
    const report = await importIntoLibrary({
      library: db,
      blobs,
      files: [{ path: "backup.zip", blob: zip }],
      ...engineDeps,
      now: () => NOW,
    });
    expect(report.failed).toEqual([]);
    const after = await readWebLibraryStores(db);
    expect(after.docs).toHaveLength(before.docs.length * 2);
    const copies = after.docs.filter((d) => report.docIds.includes(d.id));
    for (const copy of copies) {
      expect(before.docs.some((d) => d.id === copy.id)).toBe(false);
      expect(before.docs.some((d) => d.link_key === copy.link_key)).toBe(false);
    }
    // Lineage is kept: the same document, a second copy.
    expect(new Set(copies.map((d) => d.lineage))).toEqual(
      new Set(before.docs.map((d) => d.lineage)),
    );
    // Tags merged by name: none added.
    expect(after.tags).toHaveLength(before.tags.length);
    // A top-level folder whose name was taken gets " (2)".
    const topNames = after.folders
      .filter((f) => f.parent_id === null)
      .map((f) => f.name);
    expect(topNames.some((name) => name.endsWith(" (2)"))).toBe(true);
    expect(new Set(after.folders.map((f) => f.id)).size).toBe(
      after.folders.length,
    );
  });

  it("restores a picked backup folder (one shared top folder)", async () => {
    const { zip } = await backupZip();
    const files: ImportFile[] = [];
    const { readZipEntries } = await import("@/lib/archive/zip");
    for await (const entry of readZipEntries(zip))
      files.push(file(`TinyDocy backup/${entry.path}`, entry.data));
    const { db, blobs } = await library();
    const report = await importIntoLibrary({
      library: db,
      blobs,
      files,
      ...engineDeps,
    });
    expect(report.restored).toBe(1);
    expect(report.failed).toEqual([]);
    expect(report.images).toBe(1);
  });

  it("a look-alike that differs only in case never replaces the exact file", async () => {
    const { zip } = await backupZip();
    const { readZipEntries } = await import("@/lib/archive/zip");
    const entries = new Map<string, Uint8Array>();
    for await (const entry of readZipEntries(zip))
      entries.set(entry.path, entry.data);
    const json = JSON.parse(
      new TextDecoder().decode(entries.get("library.json")),
    ) as { docs: { id: string; file: string }[] };
    // doc-1 holds "Q4 plan"; doc-3 is empty. The source also holds a
    // stale look-alike of doc-1's file (doc-3's bytes, a name that differs
    // only in case), as a case-sensitive folder can.
    const files: ImportFile[] = [];
    let doc3: Uint8Array | undefined;
    for (const doc of json.docs) {
      const bytes = entries.get(doc.file) as Uint8Array;
      entries.delete(doc.file);
      if (doc.id === "doc-3") doc3 = bytes;
      if (doc.id === "doc-1") doc.file = "Documents/Notes.tinydoc";
      files.push(file(`Backup/${doc.file}`, bytes));
    }
    files.push(file("Backup/Documents/notes.tinydoc", doc3 as Uint8Array));
    for (const [path, data] of entries)
      if (path !== "library.json" && !path.endsWith(".md"))
        files.push(file(`Backup/${path}`, data));
    files.push(file("Backup/library.json", JSON.stringify(json)));

    const { db, blobs } = await library();
    const report = await importIntoLibrary({
      library: db,
      blobs,
      files,
      ...engineDeps,
    });
    expect(report.failed).toEqual([]);
    expect(await contentOf(db, "doc-1")).toContain("Q4 plan");
  });

  it("refuses a library.json listing two files that differ only in case (LJ1)", async () => {
    const { zip } = await backupZip();
    const { readZipEntries } = await import("@/lib/archive/zip");
    const entries = new Map<string, Uint8Array>();
    for await (const entry of readZipEntries(zip))
      entries.set(entry.path, entry.data);
    const json = JSON.parse(
      new TextDecoder().decode(entries.get("library.json")),
    ) as { docs: { id: string; file: string }[] };
    // On macOS and Windows these are one file: the format refuses them.
    const renamed: Record<string, string> = {
      "doc-1": "Documents/Notes.tinydoc",
      "doc-3": "Documents/notes.tinydoc",
    };
    const files: ImportFile[] = [];
    for (const doc of json.docs) {
      const bytes = entries.get(doc.file) as Uint8Array;
      entries.delete(doc.file);
      doc.file = renamed[doc.id] ?? doc.file;
      files.push(file(`Backup/${doc.file}`, bytes));
    }
    files.push(file("Backup/library.json", JSON.stringify(json)));

    const { db, blobs } = await library();
    const report = await importIntoLibrary({
      library: db,
      blobs,
      files,
      ...engineDeps,
    });
    expect(report.failed).toEqual([
      { path: "library.json", reason: "corrupt" },
    ]);
    expect(report.restored).toBe(0);
  });

  it("reports a damaged library.json and imports nothing from it", async () => {
    const zip = zipSync({ "library.json": strToU8("{not json") });
    const { db, blobs } = await library();
    const report = await importIntoLibrary({
      library: db,
      blobs,
      files: [file("b.zip", zip)],
      ...engineDeps,
    });
    expect(report.imported).toBe(0);
    expect(report.failed).toEqual([
      { path: "library.json", reason: "corrupt" },
    ]);
  });
});

describe("import refuses hostile input", () => {
  it("reports a zip with a traversal entry and imports nothing", async () => {
    const chunks: Uint8Array[] = [];
    const zip = new Zip((_e, chunk) => chunks.push(chunk));
    const evil = new ZipPassThrough("../../evil.md");
    zip.add(evil);
    evil.push(strToU8("# Evil\n"), true);
    zip.end();
    const { db, blobs } = await library();
    const report = await importIntoLibrary({
      library: db,
      blobs,
      files: [file("x.zip", new Uint8Array(Buffer.concat(chunks)))],
      ...engineDeps,
    });
    expect(report.imported).toBe(0);
    expect(report.failed).toEqual([{ path: "x.zip", reason: "unsafe_path" }]);
  });

  it("reports a zip bomb as too large", async () => {
    const bomb = zipSync({ "a.tinydoc": new Uint8Array(64 * 1024 * 1024) });
    const { db, blobs } = await library();
    const report = await importIntoLibrary({
      library: db,
      blobs,
      files: [file("bomb.zip", bomb)],
      ...engineDeps,
    });
    expect(report.failed).toEqual([{ path: "bomb.zip", reason: "too_large" }]);
  });

  it("refuses unsafe folder paths and unsupported files, and imports the rest", async () => {
    const { db, blobs } = await library();
    const report = await importIntoLibrary({
      library: db,
      blobs,
      files: [
        file("../escape.md", "# Escape\n"),
        file("notes.pdf", "%PDF"),
        file("good.md", "# Good\n\nBody"),
      ],
      ...engineDeps,
    });
    expect(report.imported).toBe(1);
    expect(report.failed).toEqual([
      { path: "../escape.md", reason: "unsafe_path" },
      { path: "notes.pdf", reason: "unsupported" },
    ]);
  });

  it("a cancel stops between documents and keeps what was imported whole", async () => {
    const { db, blobs } = await library();
    const controller = new AbortController();
    const error = await importIntoLibrary({
      library: db,
      blobs,
      files: [
        file("a.md", "# A\n"),
        file("b.md", "# B\n"),
        file("c.md", "# C\n"),
      ],
      ...engineDeps,
      signal: controller.signal,
      onProgress: (done) => {
        if (done === 1) controller.abort();
      },
    }).catch((e: unknown) => e);
    expect((error as DOMException).name).toBe("AbortError");
    const stores = await readWebLibraryStores(db);
    expect(stores.docs).toHaveLength(1);
    expect(await contentOf(db, stores.docs[0].id)).toContain('"A"');
  });
});

describe("import loose files", () => {
  it("imports Markdown, text and .tinydoc, skips an export's .md twin, and creates tags", async () => {
    const tinydoc = encodeTinydoc({
      state: textState("From desktop", "Hello"),
      lineage: crypto.randomUUID(),
      schema: 0,
    });
    const { db, blobs } = await library();
    const report = await importIntoLibrary({
      library: db,
      blobs,
      files: [
        file(
          "Notes/plan.md",
          "---\ntitle: Plan\ntags:\n  - work\n---\n\n# Plan\n\nText",
        ),
        file("Notes/todo.txt", "buy milk"),
        file("Notes/desk-1.tinydoc", tinydoc),
        file("Notes/desk-1.md", "# From desktop\n\nHello"),
      ],
      ...engineDeps,
      now: () => NOW,
    });
    expect(report.failed).toEqual([]);
    expect(report.imported).toBe(3);
    const stores = await readWebLibraryStores(db);
    expect(stores.docs.map((d) => d.title).sort()).toEqual([
      "From desktop",
      "Plan",
      "todo",
    ]);
    expect(stores.tags.map((t) => t.name)).toEqual(["work"]);
    expect(importSummaryText(report)).toBe("Imported 3 documents.");
  });

  it("offers the lineage dialog for a backup of a document already here", async () => {
    const { db, blobs } = await library();
    const lineage = crypto.randomUUID();
    const first = await importIntoLibrary({
      library: db,
      blobs,
      files: [
        file(
          "q4.tinydoc",
          encodeTinydoc({
            state: textState("Q4 plan", "v1"),
            lineage,
            schema: 0,
          }),
        ),
      ],
      ...engineDeps,
    });
    expect(first.imported).toBe(1);
    const savedAt = Date.UTC(2026, 10, 12, 12);
    const second = await importIntoLibrary({
      library: db,
      blobs,
      files: [
        file(
          "q4-old.tinydoc",
          encodeTinydoc({
            state: textState("Q4 plan", "v0"),
            lineage,
            schema: 0,
            savedAt,
          }),
        ),
      ],
      ...engineDeps,
    });
    expect(second.imported).toBe(0);
    expect(second.matches).toHaveLength(1);
    const [match] = second.matches;
    expect(match.existing).toMatchObject({
      id: first.docIds[0],
      title: "Q4 plan",
    });
    expect(lineageDialogText(match, "en-GB")).toBe(
      'This is a backup of "Q4 plan" from 12 Nov.',
    );
    const copyId = await keepAsSeparateCopy(db, match, NOW);
    const stores = await readWebLibraryStores(db);
    const copy = stores.docs.find((d) => d.id === copyId);
    expect(copy?.lineage).not.toBe(lineage);
    expect(await contentOf(db, copyId)).toContain("v0");
  });

  it("stores a loose .tinydoc's images from the assets folder beside it, and drops a swapped one", async () => {
    const good = contractImage(1);
    const swapped = contractImage(2);
    const goodHex = await sha256(good);
    const swappedHex = await sha256(contractImage(3));
    const { db, blobs } = await library();
    const report = await importIntoLibrary({
      library: db,
      blobs,
      files: [
        file(
          "Backups/a.tinydoc",
          encodeTinydoc({
            state: textState("A", "pic", formatAssetRef(goodHex)),
            lineage: null,
            schema: 0,
            assets: "external",
          }),
        ),
        file(
          "Backups/b.tinydoc",
          encodeTinydoc({
            state: textState("B", "pic", formatAssetRef(swappedHex)),
            lineage: null,
            schema: 0,
            assets: "external",
          }),
        ),
        file(`Backups/assets/${goodHex}.png`, good),
        // Named for one image, holding another: never stored under the name.
        file(`Backups/assets/${swappedHex}.png`, swapped),
      ],
      ...engineDeps,
    });
    expect(report.imported).toBe(2);
    expect(report.images).toBe(1);
    expect(await blobs.has([goodHex, swappedHex])).toEqual([goodHex]);
  });
});

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    bytes as Uint8Array<ArrayBuffer>,
  );
  return Buffer.from(digest).toString("hex");
}

describe("import review round 1", () => {
  /** The zip with one byte of its last entry's data flipped (a CRC mismatch). */
  function damageLastEntry(zip: Uint8Array): Uint8Array {
    const out = zip.slice();
    const end = new DataView(out.buffer, out.length - 22);
    const dirOffset = end.getUint32(16, true);
    // Before the 16-byte data descriptor fflate writes after each entry.
    out[dirOffset - 24] ^= 0xff;
    return out;
  }

  it("a damaged entry anywhere refuses the zip before anything is written", async () => {
    const { zip } = await backupZip();
    const bytes = new Uint8Array(await zip.arrayBuffer());
    const { db, blobs } = await library();
    const report = await importIntoLibrary({
      library: db,
      blobs,
      files: [file("backup.zip", damageLastEntry(bytes))],
      ...engineDeps,
    });
    expect(report.imported).toBe(0);
    expect(report.failed).toEqual([{ path: "backup.zip", reason: "corrupt" }]);
    const stores = await readWebLibraryStores(db);
    expect([
      stores.docs.length,
      stores.folders.length,
      stores.tags.length,
    ]).toEqual([0, 0, 0]);
  });

  it("a cancel mid-restore keeps each restored document whole, with its view and images", async () => {
    const { zip, hex } = await backupZip();
    const { db, blobs } = await library();
    const controller = new AbortController();
    const error = await importIntoLibrary({
      library: db,
      blobs,
      files: [{ path: "backup.zip", blob: zip }],
      ...engineDeps,
      signal: controller.signal,
      onProgress: (done) => {
        if (done === 1) controller.abort();
      },
    }).catch((e: unknown) => e);
    expect((error as DOMException).name).toBe("AbortError");
    const stores = await readWebLibraryStores(db);
    expect(stores.docs).toHaveLength(1);
    const [doc] = stores.docs;
    expect(doc.id).toBe("doc-1");
    // Its view came with it, and its image was stored after the cancel.
    expect(stores.docViews.map((view) => view.doc_id)).toEqual(["doc-1"]);
    expect(await blobs.has([hex])).toEqual([hex]);
  });

  it("a backup from another library never turns remote images on here", async () => {
    const { zip } = await backupZip();
    const { db, blobs } = await library();
    await importIntoLibrary({
      library: db,
      blobs,
      files: [{ path: "b.zip", blob: zip }],
      ...engineDeps,
    });
    const views = (await readWebLibraryStores(db)).docViews;
    expect(views.find((view) => view.doc_id === "doc-1")?.remote_images).toBe(
      false,
    );

    // Restoring this library's own backup keeps the choice.
    const own = await library();
    await own.db.run([STORES.meta], "readwrite", null, (tx, { done }) => {
      tx.objectStore(STORES.meta).put({
        key: META_KEYS.libraryId,
        value: currentSchema().library_id,
      });
      done(undefined);
    });
    await importIntoLibrary({
      library: own.db,
      blobs: own.blobs,
      files: [{ path: "b.zip", blob: zip }],
      ...engineDeps,
    });
    const ownViews = (await readWebLibraryStores(own.db)).docViews;
    expect(
      ownViews.find((view) => view.doc_id === "doc-1")?.remote_images,
    ).toBe(true);
  });

  it("a backup from a newer TinyDocy is reported as such and skipped", async () => {
    const newer = zipSync({
      "library.json": strToU8(JSON.stringify({ format: 99 })),
      "Documents/a.md": strToU8("# A\n"),
    });
    const { db, blobs } = await library();
    const report = await importIntoLibrary({
      library: db,
      blobs,
      files: [file("new.zip", newer)],
      ...engineDeps,
    });
    expect(report.imported).toBe(0);
    expect(report.failed).toEqual([
      { path: "library.json", reason: "too_new" },
    ]);
  });

  it("a backup of a document already here keeps its images for the dialog", async () => {
    const image = contractImage(4);
    const hex = await sha256(image);
    const lineage = crypto.randomUUID();
    const tinydoc = (body: string) =>
      encodeTinydoc({
        state: textState("Pic", body, formatAssetRef(hex)),
        lineage,
        schema: 0,
        assets: "external",
      });
    const { db, blobs } = await library();
    const first = await importIntoLibrary({
      library: db,
      blobs,
      files: [file("a.tinydoc", tinydoc("v1"))],
      ...engineDeps,
    });
    const second = await importIntoLibrary({
      library: db,
      blobs,
      files: [
        file("b/a.tinydoc", tinydoc("v0")),
        file(`b/assets/${hex}.png`, image),
      ],
      ...engineDeps,
    });
    expect(second.matches).toHaveLength(1);
    expect(await blobs.has([hex])).toEqual([hex]);
    expect(
      (await blobs.rows(first.docIds[0])).map((row) => row.hash),
    ).toContain(hex);
  });
});
