import { afterEach, describe, expect, it, mock } from "bun:test";

import * as Y from "yjs";

import { readZipEntries } from "@/lib/archive/zip";
import { jsonToYDoc } from "@/lib/headless/headless-schema";
import { readLibraryJson } from "@/lib/library-format/read";
import { readReminderMeta } from "@/lib/platform/web/library/backup-reminders";
import {
  EXPORT_TOO_LARGE_TEXT,
  type ExportAllOptions,
  ExportTooLargeError,
  exportAll,
  exportDoneText,
  exportProgressText,
} from "@/lib/platform/web/library/export-all";
import {
  downloadSink,
  openExportSink,
  pickedFileSink,
} from "@/lib/platform/web/library/export-sink";
import { IdbBlobStore } from "@/lib/platform/web/library/idb-blob-store";
import { IdbDocStore } from "@/lib/platform/web/library/idb-doc-store";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import { webStoresFromLibraryJson } from "@/lib/platform/web/library/library-json";
import { type DocRow, STORES } from "@/lib/platform/web/library/library-schema";
import { writeMdCache } from "@/lib/platform/web/library/md-cache";
import { readStoredState } from "@/lib/platform/web/library/stored-state";
import { decodeTinydoc } from "@/lib/tinydoc/format";
import { contractImage } from "@/tests/helpers/blob-store-contract";
import { createFakeBrowser } from "@/tests/helpers/fake-idb";
import {
  putWebStores,
  richLibraryJson,
} from "@/tests/helpers/library-json-fixture";

const NOW = Date.UTC(2026, 10, 30, 12);
const libraries: LibraryDb[] = [];
afterEach(() => {
  for (const library of libraries.splice(0)) library.close();
});

function textDoc(title: string, body: string) {
  return jsonToYDoc({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: title }],
      },
      { type: "paragraph", content: [{ type: "text", text: body }] },
    ],
  });
}

async function setup() {
  const browser = createFakeBrowser();
  const library = await browser.open();
  libraries.push(library);
  const fixture = webStoresFromLibraryJson(richLibraryJson());
  await putWebStores(library, fixture);
  // Content for doc-1, appended the way an editing tab stores it.
  const docs = new IdbDocStore({ library });
  await docs.load("doc-1");
  await docs.append("doc-1", {
    origin: "local",
    update: Y.encodeStateAsUpdate(textDoc("Q4 plan", "Ship the library.")),
  });
  await docs.flush?.();
  const blobs = new IdbBlobStore({ library, keyRange: browser.keyRange });
  const { hex } = await blobs.put("doc-1", contractImage(1), "image/png");
  return { browser, library, fixture, hex };
}

type Sink = ExportAllOptions["sink"] & {
  chunks: Uint8Array[];
  aborted: boolean;
};

function sink(): Sink {
  const chunks: Uint8Array[] = [];
  const out: Sink = {
    chunks,
    aborted: false,
    write: (chunk) => {
      chunks.push(chunk);
    },
    close: () => {},
    abort: () => {
      out.aborted = true;
    },
  };
  return out;
}

async function unzip(chunks: Uint8Array[]) {
  const files = new Map<string, Uint8Array>();
  for await (const entry of readZipEntries(
    new Uint8Array(Buffer.concat(chunks)),
  ))
    files.set(entry.path, entry.data);
  return files;
}

async function docRow(library: LibraryDb, id: string) {
  return library.run<DocRow | undefined>(
    [STORES.docs],
    "readonly",
    null,
    (tx, { done, guard }) => {
      const request = tx.objectStore(STORES.docs).get(id);
      request.onsuccess = guard(() => done(request.result as DocRow));
    },
  );
}

describe("exportAll", () => {
  it("writes library.json first, every document as .tinydoc and .md, and each image once", async () => {
    const { library, fixture, hex } = await setup();
    const out = sink();
    const progress: number[] = [];
    const result = await exportAll({
      library,
      sink: out,
      now: () => NOW,
      onProgress: (p) => progress.push(p.done),
    });
    const files = await unzip(out.chunks);
    const paths = [...files.keys()];
    expect(paths[0]).toBe("library.json");

    const { library: json } = readLibraryJson(
      files.get("library.json") as Uint8Array,
    );
    expect(json.exported_at).toBe(NOW);
    expect(json.docs).toHaveLength(fixture.docs.length);
    for (const doc of json.docs) {
      expect(files.has(doc.file)).toBe(true);
      expect(files.has(doc.file.replace(/\.tinydoc$/, ".md"))).toBe(true);
    }
    expect(result).toEqual({
      exported: fixture.docs.length,
      markdownFailed: 0,
      purged: 0,
      images: 1,
      // The fixture's image rows carry metadata only.
      imagesMissing: fixture.blobs.length,
      fromLastSave: 0,
      recorded: true,
    });
    expect(progress.at(-1)).toBe(fixture.docs.length);

    // The document with content round-trips through its .tinydoc.
    const entry = json.docs.find((doc) => doc.id === "doc-1");
    expect(entry?.file).toMatch(/^Documents\/.+\/Document 1-doc1\.tinydoc$/);
    const decoded = decodeTinydoc(files.get(entry?.file ?? "") as Uint8Array);
    if (!decoded.ok) throw new Error(decoded.error);
    expect(decoded.file.header).toMatchObject({
      lineage: entry?.lineage,
      assets: "external",
    });
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, decoded.file.state);
    expect(ydoc.getXmlFragment("default").toString()).toContain("Q4 plan");

    // Its Markdown has the front matter and the body.
    const md = new TextDecoder().decode(
      files.get(entry?.file.replace(/\.tinydoc$/, ".md") ?? ""),
    );
    expect(md).toContain('title: "Q4 plan"');
    expect(md).toContain("urgent");
    expect(md).toContain("Ship the library.");

    // The real image, stored once with its exact bytes.
    expect(files.get(`assets/${hex}.png`)).toEqual(contractImage(1));
    // Trash is exported too, flat.
    expect(paths.some((path) => path.startsWith("Trash/"))).toBe(true);
  });

  it("records the export at its start: the reminder clock and each document's exported_at", async () => {
    const { library } = await setup();
    let clock = NOW;
    // Time moves on while the export runs; the record keeps the start.
    await exportAll({ library, sink: sink(), now: () => clock++ });
    expect((await readReminderMeta(library)).lastFullExportAt).toBe(NOW);
    expect((await docRow(library, "doc-1"))?.exported_at).toBe(NOW);
  });

  it("uses a fresh cached body, renders a stale one, and takes tags from the library at export time", async () => {
    const { library } = await setup();
    const doc1 = (await docRow(library, "doc-1")) as DocRow;
    const doc2 = (await docRow(library, "doc-2")) as DocRow;
    await writeMdCache(library, {
      doc_id: "doc-1",
      title: "Cached title",
      body: "cached one",
      modified_at: doc1.modified_at,
    });
    await writeMdCache(library, {
      doc_id: "doc-2",
      title: "Stale",
      body: "stale two",
      modified_at: doc2.modified_at - 1,
    });
    expect((await docRow(library, "doc-1"))?.md_at).toBe(doc1.modified_at);
    // A tag added after the cache was written (no edit, no new modified_at).
    await library.run(
      [STORES.tags, STORES.docTags],
      "readwrite",
      null,
      (tx, { done }) => {
        tx.objectStore(STORES.tags).put({
          id: "t-new",
          name: "added-later",
          name_key: "added-later",
          color: null,
          created_at: NOW,
        });
        tx.objectStore(STORES.docTags).put({
          doc_id: "doc-1",
          tag_id: "t-new",
        });
        done(undefined);
      },
    );
    const render = mock(async () => ({ title: "Rendered", body: "rendered" }));
    const out = sink();
    await exportAll({ library, sink: out, render });
    const files = await unzip(out.chunks);
    const { library: json } = readLibraryJson(
      files.get("library.json") as Uint8Array,
    );
    const mdOf = (id: string) => {
      const file = json.docs.find((doc) => doc.id === id)?.file ?? "";
      return new TextDecoder().decode(
        files.get(file.replace(/\.tinydoc$/, ".md")),
      );
    };
    expect(mdOf("doc-1")).toContain('title: "Cached title"');
    expect(mdOf("doc-1")).toContain("added-later");
    expect(mdOf("doc-1").endsWith("\ncached one\n")).toBe(true);
    expect(mdOf("doc-2")).toContain('title: "Rendered"');
    expect(mdOf("doc-2").endsWith("\nrendered\n")).toBe(true);
    expect(render).toHaveBeenCalledTimes(json.docs.length - 1);
  });

  it("keeps the .tinydoc when its Markdown can't be made", async () => {
    const { library, fixture } = await setup();
    const out = sink();
    const result = await exportAll({
      library,
      sink: out,
      render: async () => {
        throw new Error("schema");
      },
    });
    expect(result.markdownFailed).toBe(fixture.docs.length);
    const files = await unzip(out.chunks);
    expect(
      [...files.keys()].filter((p) => p.endsWith(".tinydoc")),
    ).toHaveLength(fixture.docs.length);
    expect([...files.keys()].some((p) => p.endsWith(".md"))).toBe(false);
  });

  it("a cancel aborts the sink and records nothing", async () => {
    const { library } = await setup();
    const controller = new AbortController();
    const out = sink();
    const error = await exportAll({
      library,
      sink: out,
      signal: controller.signal,
      onProgress: ({ done }) => {
        if (done === 2) controller.abort();
      },
    }).catch((e: unknown) => e);
    expect((error as DOMException).name).toBe("AbortError");
    expect(out.aborted).toBe(true);
    expect((await readReminderMeta(library)).lastFullExportAt).toBeNull();
    expect((await docRow(library, "doc-1"))?.exported_at).toBeNull();
  });

  it("asks open tabs to save first and reports the ones that didn't", async () => {
    const { library } = await setup();
    const result = await exportAll({
      library,
      sink: sink(),
      flushOthers: async () => 2,
    });
    expect(result.fromLastSave).toBe(2);
    expect(exportDoneText(result)).toBe(
      `Exported ${result.exported} documents. 2 documents open in other tabs were exported from their last save.`,
    );
  });

  it("a failing sink rejects and records nothing", async () => {
    const { library } = await setup();
    await expect(
      exportAll({
        library,
        sink: {
          write() {
            throw new DOMException("full", "QuotaExceededError");
          },
          close() {},
        },
      }),
    ).rejects.toThrow("full");
    expect((await readReminderMeta(library)).lastFullExportAt).toBeNull();
  });
});

describe("exportAll edge cases (review round 1)", () => {
  it("leaves out a document deleted for good while the export runs, and counts it", async () => {
    const { library } = await setup();
    const out = sink();
    const result = await exportAll({
      library,
      sink: out,
      onProgress: ({ done }) => {
        if (done !== 0) return;
        // Another tab purges doc-3 from Trash mid-export.
        void library.run(
          [STORES.docs],
          "readwrite",
          null,
          (tx, { done: end }) => {
            tx.objectStore(STORES.docs).delete("doc-3");
            end(undefined);
          },
        );
      },
    });
    expect(result.purged).toBe(1);
    const files = await unzip(out.chunks);
    expect([...files.keys()].some((path) => path.includes("doc3"))).toBe(false);
  });

  it("refuses up front a library too big for one archive", async () => {
    const { library } = await setup();
    await library.run(
      [STORES.docs],
      "readwrite",
      null,
      (tx, { done, guard }) => {
        const docs = tx.objectStore(STORES.docs);
        const row = docs.get("doc-1");
        row.onsuccess = guard(() => {
          docs.put({
            ...(row.result as DocRow),
            size_bytes: 2 * 1024 * 1024 * 1024,
          });
          done(undefined);
        });
      },
    );
    const out = sink();
    const error = await exportAll({ library, sink: out }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(ExportTooLargeError);
    expect(out.chunks).toHaveLength(0);
    expect(EXPORT_TOO_LARGE_TEXT).toContain("too large to export as one file");
  });
});

describe("a backup the library can't record", () => {
  it("keeps the saved zip and says so, never as a failed export", async () => {
    const { library } = await setup();
    const out = sink();
    // Storage fills up once the zip is out: the record transaction aborts.
    const run = library.run.bind(library);
    library.run = ((stores, mode, durability, body) =>
      mode === "readwrite" && stores.includes(STORES.meta)
        ? Promise.reject(new DOMException("full", "QuotaExceededError"))
        : run(stores, mode, durability, body)) as typeof library.run;
    const result = await exportAll({ library, sink: out });
    expect(result.recorded).toBe(false);
    expect(out.chunks.length).toBeGreaterThan(0);
    expect(exportDoneText(result)).toContain("couldn’t note the backup");
  });
});

describe("readStoredState", () => {
  it("merges the snapshot and updates, and is null for nothing stored", async () => {
    const { library } = await setup();
    const state = await readStoredState(library, "doc-1");
    const ydoc = new Y.Doc();
    Y.applyUpdate(ydoc, state as Uint8Array);
    expect(ydoc.getXmlFragment("default").toString()).toContain(
      "Ship the library.",
    );
    expect(await readStoredState(library, "doc-2")).toBeNull();
  });
});

describe("export copy", () => {
  it("counts progress from 1 and words the done message", () => {
    expect(exportProgressText({ done: 33, total: 120 })).toBe(
      "Exporting 34 of 120…",
    );
    expect(exportProgressText({ done: 120, total: 120 })).toBe(
      "Exporting 120 of 120…",
    );
    const base = {
      recorded: true,
      markdownFailed: 0,
      purged: 0,
      images: 0,
      imagesMissing: 0,
      fromLastSave: 0,
    };
    expect(exportDoneText({ ...base, exported: 120 })).toBe(
      "Exported 120 documents.",
    );
    expect(exportDoneText({ ...base, exported: 1, fromLastSave: 1 })).toBe(
      "Exported 1 document. 1 document open in another tab was exported from its last save.",
    );
  });
});

describe("export sinks", () => {
  function fakePage() {
    const clicks: { href: string; download: string }[] = [];
    const revoked: string[] = [];
    const timers: (() => void)[] = [];
    const host = {
      document: {
        body: { append() {} },
        createElement: () => {
          const link = {
            href: "",
            download: "",
            rel: "",
            click() {
              clicks.push({ href: link.href, download: link.download });
            },
            remove() {},
          };
          return link;
        },
      } as unknown as Document,
      url: {
        createObjectURL: () => "blob:zip",
        revokeObjectURL: (url: string) => {
          revoked.push(url);
        },
      } as unknown as typeof URL,
      setTimeout: (fn: () => void) => timers.push(fn),
    };
    return { host, clicks, revoked, timers };
  }

  it("downloads the collected zip, then frees its URL", async () => {
    const page = fakePage();
    const out = downloadSink("TinyDocy backup 2026-11-30.zip", page.host);
    await out.write(new Uint8Array([1, 2]));
    await out.close();
    expect(page.clicks).toEqual([
      { href: "blob:zip", download: "TinyDocy backup 2026-11-30.zip" },
    ]);
    expect(page.revoked).toEqual([]);
    for (const timer of page.timers) timer();
    expect(page.revoked).toEqual(["blob:zip"]);
  });

  it("streams to a picked file where the browser has a save picker", async () => {
    const writes: unknown[] = [];
    let closed = false;
    const host = {
      ...fakePage().host,
      showSaveFilePicker: async (options: { suggestedName: string }) => {
        expect(options.suggestedName).toBe("b.zip");
        return {
          createWritable: async () => ({
            write: async (chunk: unknown) => {
              writes.push(chunk);
            },
            close: async () => {
              closed = true;
            },
            abort: async () => {},
          }),
        } as unknown as FileSystemFileHandle;
      },
    };
    const out = await openExportSink("b.zip", host);
    await out.write(new Uint8Array([1]));
    await out.close();
    expect(writes).toHaveLength(1);
    expect(closed).toBe(true);
    expect(await pickedFileSink("b.zip", fakePage().host)).toBeNull();
  });
});
