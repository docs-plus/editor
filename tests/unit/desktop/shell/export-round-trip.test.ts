/**
 * P2.8+ round trips (image store spec §8 "Export round trip"): a library
 * document with stored images is exported through main's `dialog.export`
 * (the renderer's `exportRequest`, a real storage library), then imported
 * through the import code (`convertImportFile`, main's `import.commit`)
 * into the same library as a new document: the same images, byte for byte.
 * A damaged asset is dropped, and only that image shows as missing. The
 * Markdown export's folder holds files that hash-match and links that
 * resolve.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import * as Y from "yjs";

import { exportRequest } from "@/components/desktop/file-actions";
import type { StorageCall } from "@/desktop/main/doc-handlers";
import { createFileOps, type FileOpsDeps } from "@/desktop/main/file-ops";
import type { Library } from "@/desktop/storage/engine/library";
import { dispatch, type StorageRequest } from "@/desktop/storage/protocol";
import { formatAssetRef } from "@/lib/assets/asset-ref";
import { collectAssetRefs } from "@/lib/assets/doc-asset-refs";
import { sha256Hex } from "@/lib/assets/hash";
import { jsonToYDoc } from "@/lib/headless/headless-schema";
import { convertImportFile } from "@/lib/import/single-file";
import { decodeTinydoc } from "@/lib/tinydoc/format";
import { connOf } from "@/tests/helpers/engine-blob-store";
import { ascii, buildPng, pngChunk } from "@/tests/helpers/image-bytes";
import {
  createClock,
  createTempDir,
  createTestHost,
  openTestLibrary,
} from "@/tests/helpers/storage-library";

const WINDOW = 1;

let temp: ReturnType<typeof createTempDir>;
let library: Library;

beforeEach(() => {
  temp = createTempDir();
  library = openTestLibrary(temp.dir, createTestHost(createClock()));
  target = library;
});

afterEach(() => {
  library.shutdown();
  temp.cleanUp();
});

/** The library main's calls reach (an import may go to another one). */
let target: Library;

/** Main's storage calls, straight into the test library. */
const call = (async (op: string, args: unknown) => {
  const result = dispatch(target, { id: 1, op, args } as StorageRequest);
  if (!result.ok)
    throw Object.assign(new Error(result.error.code), {
      code: result.error.code,
    });
  return result.value;
}) as StorageCall;

/** An in-memory disk for main's dialogs and writes. */
function fileOps() {
  const disk = new Map<string, Uint8Array>();
  const deps: FileOpsDeps = {
    call,
    fs: {
      readdir: async () => [],
      lstat: async (path) => {
        const bytes = disk.get(path);
        if (!bytes)
          throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
        return {
          isFile: true,
          isSymbolicLink: false,
          size: bytes.byteLength,
          mtimeMs: 0,
          dev: 1,
          ino: 1,
        };
      },
      open: async (path) => {
        const bytes = disk.get(path) ?? new Uint8Array();
        return {
          stat: {
            isFile: true,
            isSymbolicLink: false,
            size: bytes.byteLength,
            mtimeMs: 0,
            dev: 1,
            ino: 1,
          },
          read: async (max) => bytes.subarray(0, max),
          close: async () => undefined,
        };
      },
      writeFileAtomic: async (path, data) => {
        disk.set(path, data.slice());
      },
      makeDir: async () => true,
      removeDir: async () => undefined,
    },
    pickImportFiles: async () =>
      [...disk.keys()].filter((p) => p.endsWith(".tinydoc")),
    pickExportPath: async (_w, name) => `/out/${name}`,
    askAboutBackup: async () => "copy",
    reveal: () => undefined,
    libraryDir: "/library",
    shareTempPath: async (name) => `/tmp/share/${name}`,
    showShareMenu: async () => true,
    baseName: (path) => path.slice(path.lastIndexOf("/") + 1),
    dirName: (path) => path.slice(0, path.lastIndexOf("/")),
    joinPath: (dir, name) => `${dir}/${name}`,
    now: () => 1_000,
    log: () => undefined,
  };
  return { ops: createFileOps(deps), disk };
}

async function pngs(count: number) {
  const bytes = Array.from({ length: count }, (_, i) =>
    buildPng([pngChunk("tEXt", ascii(`k\0image ${i}`))]),
  );
  const hexes = await Promise.all(bytes.map((b) => sha256Hex(b)));
  return { bytes, hexes };
}

/** A library document with a heading and these images, stored. */
async function documentWithImages(count: number) {
  const { bytes, hexes } = await pngs(count);
  const ydoc = jsonToYDoc({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: "Trip" }],
      },
      ...hexes.map((hex, i) => ({
        type: "image",
        attrs: { src: formatAssetRef(hex), alt: `photo ${i}` },
      })),
    ],
  });
  const created = library.importDoc(
    {
      title: "Trip",
      folderId: null,
      schema: 0,
      lineage: null,
      tags: [],
      createdAt: null,
      modifiedAt: null,
      sourceName: null,
    },
    Y.encodeStateAsUpdate(ydoc),
    hexes.map((hex, i) => ({ hex, mime: "image/png", bytes: bytes[i] })),
  );
  return { ydoc, id: created.id, bytes, hexes };
}

/** The images a document's `doc_blobs` rows name, sorted. */
const hashesOf = (docId: string, from: Library = library) =>
  connOf(from)
    .prepare("SELECT hash FROM doc_blobs WHERE doc_id = ? ORDER BY hash")
    .all(docId)
    .map((row) => String(row.hash));

const meta = { title: "Trip", tags: [], createdAt: null, modifiedAt: null };

/** Imports `/out/Trip.tinydoc` through the import code; the new document's state. */
async function importBack(
  ops: ReturnType<typeof createFileOps>,
  disk: Map<string, Uint8Array>,
) {
  const job = await ops.pick(WINDOW);
  if (!job.ok || !job.value) throw new Error("no job");
  const read = await ops.read(WINDOW, { jobId: job.value.jobId, index: 0 });
  if (!read.ok) throw new Error("unread");
  expect(read.value).toEqual(disk.get("/out/Trip.tinydoc") as Uint8Array);
  const converted = convertImportFile("Trip.tinydoc", read.value);
  if (!converted.ok) throw new Error(converted.failure);
  const committed = await ops.commit(WINDOW, {
    jobId: job.value.jobId,
    index: 0,
    title: converted.file.title,
    state: converted.file.state,
    schema: converted.file.schema,
    lineage: converted.file.lineage,
    tags: [],
    createdAt: null,
    modifiedAt: null,
    savedAt: converted.file.savedAt,
    folderId: null,
    sourcePath: null,
    sourceHash: null,
    sourceApp: null,
  });
  if (!committed.ok || !committed.value.id) throw new Error("not imported");
  const doc = new Y.Doc();
  Y.applyUpdate(doc, converted.file.state);
  return { id: committed.value.id, doc };
}

describe("export → import round trip (P2.8+)", () => {
  test("a .tinydoc brings back the same images, byte for byte", async () => {
    const source = await documentWithImages(3);
    const { ops, disk } = fileOps();
    const request = await exportRequest(
      source.id,
      source.ydoc,
      "tinydoc",
      meta,
    );
    const saved = await ops.exportFile(WINDOW, request);
    expect(saved).toMatchObject({ ok: true, value: { missingImages: 0 } });
    // Into an empty library: every byte must come from the file.
    const other = createTempDir();
    const empty = openTestLibrary(other.dir, createTestHost(createClock()));
    target = empty;
    try {
      const back = await importBack(ops, disk);
      expect(collectAssetRefs(back.doc)).toEqual(source.hexes);
      for (const [i, hex] of source.hexes.entries())
        expect(empty.readAsset(hex)?.bytes).toEqual(source.bytes[i]);
      expect(hashesOf(back.id, empty)).toEqual([...source.hexes].sort());
    } finally {
      target = library;
      empty.shutdown();
      other.cleanUp();
    }
  });

  test("one damaged asset is dropped; only that image is missing", async () => {
    const source = await documentWithImages(2);
    const { ops, disk } = fileOps();
    await ops.exportFile(
      WINDOW,
      await exportRequest(source.id, source.ydoc, "tinydoc", meta),
    );
    const file = disk.get("/out/Trip.tinydoc") as Uint8Array;
    const decoded = decodeTinydoc(file);
    if (!decoded.ok) throw new Error("bad file");
    // Flip a byte inside the first image.
    const damaged = file.slice();
    damaged[file.length - decoded.file.assetBytes.length + 30] ^= 0xff;
    disk.set("/out/Trip.tinydoc", damaged);
    const back = await importBack(ops, disk);
    expect(collectAssetRefs(back.doc)).toEqual(source.hexes);
    const rows = hashesOf(back.id);
    expect(rows).toEqual([source.hexes[1]]);
  });

  test("Markdown's image folder hash-matches and its links resolve", async () => {
    const source = await documentWithImages(2);
    const { ops, disk } = fileOps();
    await ops.exportFile(
      WINDOW,
      await exportRequest(source.id, source.ydoc, "md", meta),
    );
    const md = new TextDecoder().decode(disk.get("/out/Trip.md"));
    const links = [...md.matchAll(/!\[[^\]]*\]\(([^)]+)\)/g)].map((m) => m[1]);
    expect(links).toEqual([
      `Trip-images/1-${source.hexes[0].slice(0, 8)}.png`,
      `Trip-images/2-${source.hexes[1].slice(0, 8)}.png`,
    ]);
    for (const [i, link] of links.entries()) {
      const bytes = disk.get(`/out/${decodeURIComponent(link)}`);
      expect(bytes).toBeDefined();
      expect(await sha256Hex(bytes as Uint8Array)).toBe(source.hexes[i]);
    }
    expect(md).not.toContain("asset:");
  });

  test("HTML is one file with every image inline", async () => {
    const source = await documentWithImages(2);
    const { ops, disk } = fileOps();
    await ops.exportFile(
      WINDOW,
      await exportRequest(source.id, source.ydoc, "html", meta),
    );
    expect([...disk.keys()]).toEqual(["/out/Trip.html"]);
    const html = new TextDecoder().decode(disk.get("/out/Trip.html"));
    expect(html).not.toContain("asset:");
    // Each data URL decodes to the stored bytes, in document order.
    const inline = [
      ...html.matchAll(/src="data:image\/png;base64,([A-Za-z0-9+/=]+)"/g),
    ].map((match) => Uint8Array.from(Buffer.from(match[1], "base64")));
    expect(inline).toEqual(source.bytes);
  });
});
