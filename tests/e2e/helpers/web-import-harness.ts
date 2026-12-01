/**
 * Browser entry for `web-import-engine.spec.ts` (IM4): the web library's
 * Import on the import engine, on the browser's real IndexedDB, with the
 * real sanitiser and image pipeline. A `webkitdirectory` input feeds it,
 * as the library's Import… will. Conversion runs in-thread here (the
 * app's import worker is built by Next.js); the worker itself is covered
 * by the unit and Electron suites.
 */
import * as Y from "yjs";

import { yDocToJSON } from "@/lib/headless/headless-schema";
import { convertDocumentAsync } from "@/lib/import/convert-document";
import { encodeDraftJson } from "@/lib/import/encode-draft";
import { prepareImportImage } from "@/lib/import/image-step";
import { reportLines } from "@/lib/import/report";
import { htmlToBlocks } from "@/lib/import/sanitize-html";
import { convertImportFile } from "@/lib/import/single-file";
import { IdbBlobStore } from "@/lib/platform/web/library/idb-blob-store";
import { IdbDocStore } from "@/lib/platform/web/library/idb-doc-store";
import { importIntoLibrary } from "@/lib/platform/web/library/import-library";
import { openLibraryDb } from "@/lib/platform/web/library/library-db";
import { readWebLibraryStores } from "@/lib/platform/web/library/library-json";

declare global {
  interface Window {
    __import: {
      /** Imports what the folder input holds; the report's lines. */
      run(): Promise<{ imported: number; lines: unknown }>;
      /** Folders and documents in the library. */
      library(): Promise<{
        folders: { name: string; parent: string | null }[];
        docs: { title: string; folder: string | null; content: string }[];
      }>;
    };
  }
}

const input = document.createElement("input");
input.type = "file";
input.webkitdirectory = true;
input.multiple = true;
input.id = "folder";
document.body.append(input);

const libraryPromise = openLibraryDb();

window.__import = {
  async run() {
    const library = await libraryPromise;
    const blobs = new IdbBlobStore({ library });
    const files = [...(input.files ?? [])].map((file) => ({
      path: file.webkitRelativePath || file.name,
      blob: file,
    }));
    const report = await importIntoLibrary({
      library,
      blobs,
      files,
      converter: {
        convert: async (name, bytes) => convertImportFile(name, bytes),
        convertDocument: (name, bytes) => convertDocumentAsync(name, bytes),
        encodeDocument: async (json, title) => encodeDraftJson(json, title),
      },
      htmlToBlocks,
      prepareImage: (bytes) => prepareImportImage(bytes),
    });
    return {
      imported: report.imported,
      lines: report.engine ? reportLines(report.engine) : null,
    };
  },
  async library() {
    const stores = await readWebLibraryStores(await libraryPromise);
    const names = new Map(stores.folders.map((f) => [f.id, f.name]));
    const store = new IdbDocStore({ library: await libraryPromise });
    const docs = [];
    for (const doc of stores.docs) {
      const loaded = await store.load(doc.id);
      const ydoc = new Y.Doc();
      if (loaded.snapshot) Y.applyUpdate(ydoc, loaded.snapshot);
      for (const update of loaded.updates) Y.applyUpdate(ydoc, update);
      docs.push({
        title: doc.title,
        folder: doc.folder_id ? (names.get(doc.folder_id) ?? null) : null,
        content: JSON.stringify(yDocToJSON(ydoc)),
      });
      ydoc.destroy();
    }
    return {
      folders: stores.folders.map((f) => ({
        name: f.name,
        parent: f.parent_id ? (names.get(f.parent_id) ?? null) : null,
      })),
      docs,
    };
  },
};
