/**
 * P2.8b: the engine's single-file import. The import guard runs before
 * anything is written; a new document gets its own id and `link_key`,
 * keeps a file's lineage only when nothing here has it, and carries its
 * tags and an `import_sources` row.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import * as Y from "yjs";

import type { ImportDocInput } from "@/desktop/storage/engine/docs-copy";
import type { Library } from "@/desktop/storage/engine/library";
import { dispatch } from "@/desktop/storage/protocol";
import { sha256Hex } from "@/lib/assets/hash";
import { jsonToYDoc } from "@/lib/headless/headless-schema";
import { connOf } from "@/tests/helpers/engine-blob-store";
import { ascii, buildPng, pngChunk } from "@/tests/helpers/image-bytes";
import {
  createClock,
  createTempDir,
  createTestHost,
  openTestLibrary,
} from "@/tests/helpers/storage-library";

const LINEAGE = "0f8fad5b-d9cb-469f-a165-70867728950e";

function state(title: string): Uint8Array {
  const doc = jsonToYDoc({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: title }],
      },
    ],
  });
  try {
    return Y.encodeStateAsUpdate(doc);
  } finally {
    doc.destroy();
  }
}

const input = (over: Partial<ImportDocInput> = {}): ImportDocInput => ({
  title: "Notes",
  folderId: null,
  schema: 0,
  lineage: null,
  tags: [],
  createdAt: null,
  modifiedAt: null,
  sourceName: "notes.md",
  ...over,
});

let temp: ReturnType<typeof createTempDir>;
let library: Library;

beforeEach(() => {
  temp = createTempDir();
  library = openTestLibrary(temp.dir, createTestHost(createClock()));
});

afterEach(() => {
  library.shutdown();
  temp.cleanUp();
});

describe("importDoc", () => {
  test("creates a document with the content, tags and source row", () => {
    const folder = library.createFolder({ name: "Trips" });
    const created = library.importDoc(
      input({
        folderId: folder?.id ?? null,
        tags: ["travel", "Travel", "  "],
        createdAt: Date.parse("2026-01-02"),
      }),
      state("Notes"),
    );
    // Not opened by importing it: Recent lists only what was opened.
    expect(
      library.sidebar().docs.find((item) => item.id === created.id)?.openedAt,
    ).toBeNull();
    const loaded = library.load(created.id, "w1");
    const doc = new Y.Doc();
    for (const update of [loaded.snapshot, ...loaded.updates])
      if (update) Y.applyUpdate(doc, update);
    expect(doc.getXmlFragment("default").toString()).toContain("Notes");
    library.close(created.id, "w1");

    const sidebar = library.sidebar();
    const row = sidebar.docs.find((item) => item.id === created.id);
    expect(row?.folderId).toBe(folder?.id ?? null);
    expect(row?.tagIds?.length).toBe(1);
    expect(sidebar.tags.map((tag) => tag.name)).toEqual(["travel"]);
    expect(row?.createdAt).toBe(Date.parse("2026-01-02"));
  });

  test("keeps a file's lineage once, then mints a new one", () => {
    const first = library.importDoc(input({ lineage: LINEAGE }), state("A"));
    expect(first.lineage).toBe(LINEAGE);
    expect(library.findLineage(LINEAGE)).toEqual({
      id: first.id,
      title: "Notes",
    });
    const second = library.importDoc(input({ lineage: LINEAGE }), state("A"));
    expect(second.lineage).not.toBe(LINEAGE);
    expect(second.id).not.toBe(first.id);
    expect(second.linkKey).not.toBe(first.linkKey);
  });

  test("docIdentity gives the stored lineage and schema", () => {
    const created = library.importDoc(input({ lineage: LINEAGE }), state("A"));
    expect(library.docIdentity(created.id)).toEqual({
      lineage: LINEAGE,
      schema: 0,
    });
    expect(() => library.docIdentity("missing")).toThrow();
  });

  test("a document in the Trash doesn't count as the same document", () => {
    const first = library.importDoc(input({ lineage: LINEAGE }), state("A"));
    library.trashDoc(first.id);
    expect(library.findLineage(LINEAGE)).toBeNull();
  });

  test("an unknown folder goes to the root", () => {
    const created = library.importDoc(
      input({ folderId: "no-such-folder" }),
      state("A"),
    );
    const row = library.sidebar().docs.find((item) => item.id === created.id);
    expect(row?.folderId ?? null).toBeNull();
  });

  test("the import guard (in dispatch) refuses before anything is written", () => {
    const before = library.sidebar().docs.length;
    const bad = new Y.Doc();
    bad.getXmlFragment("default").insert(0, [new Y.XmlElement("evilNode")]);
    const unknown = Y.encodeStateAsUpdate(bad);
    bad.destroy();
    expect(
      dispatch(library, {
        id: 1,
        op: "importDoc",
        args: { input: input(), state: unknown },
      }),
    ).toMatchObject({ ok: false, error: { code: "unknown_schema" } });
    expect(
      dispatch(library, {
        id: 2,
        op: "importDoc",
        args: { input: input(), state: new Uint8Array([255, 255, 1]) },
      }),
    ).toMatchObject({ ok: false, error: { code: "corrupt" } });
    expect(library.sidebar().docs.length).toBe(before);
  });
});

describe("importDoc with a .tinydoc's images (P2.8+)", () => {
  test("stores each verified image with an import row, and skips a bad one", async () => {
    const good = buildPng([pngChunk("tEXt", ascii("k\0good"))]);
    const other = buildPng([pngChunk("tEXt", ascii("k\0other"))]);
    const hex = await sha256Hex(good);
    const wrong = await sha256Hex(other);
    const created = library.importDoc(input(), state("A"), [
      { hex, mime: "image/png", bytes: good },
      // Bytes that don't hash to the digest: left out, the import goes on.
      { hex: wrong, mime: "image/png", bytes: good },
    ]);
    expect(library.readAsset(hex)?.bytes).toEqual(good);
    expect(library.readAsset(wrong)).toBeNull();
    const db = connOf(library);
    expect(db.prepare("SELECT hash, origin FROM blobs").all()).toEqual([
      { hash: hex, origin: "import" },
    ]);
    expect(
      db.prepare("SELECT doc_id, hash, kind FROM doc_blobs").all(),
    ).toEqual([{ doc_id: created.id, hash: hex, kind: "provisional" }]);
  });

  test("through dispatch, the images arrive with the state", async () => {
    const good = buildPng([]);
    const hex = await sha256Hex(good);
    dispatch(library, {
      id: 1,
      op: "importDoc",
      args: {
        input: input(),
        state: state("B"),
        images: [{ hex, mime: "image/png", bytes: good }],
      },
    });
    expect(library.hasAssets([hex])).toEqual([hex]);
  });
});

describe("assetSizes (P2.8+ export cap)", () => {
  test("gives each stored image's size from its row, without reading it", async () => {
    const png = buildPng([pngChunk("tEXt", ascii("k\0sized"))]);
    const hex = await sha256Hex(png);
    library.importDoc(input(), state("C"), [
      { hex, mime: "image/png", bytes: png },
    ]);
    expect(library.assetSizes([hex, "0".repeat(64), "not-hex"])).toEqual([
      { hex, size: png.byteLength },
    ]);
  });
});

describe("import sources (IM1 duplicate skip)", () => {
  const HASH = "ab".repeat(32);

  test("an import records its path, app and hash; findImportSources finds the live one", () => {
    const first = library.importDoc(
      input({
        sourcePath: "Vault/Notes/a.md",
        sourceHash: HASH,
        sourceApp: "obsidian",
      }),
      state("A"),
    );
    expect(
      library.findImportSources([HASH, "cd".repeat(32), "nothex"]),
    ).toEqual([
      {
        hash: HASH,
        docId: first.id,
        title: "Notes",
        importedAt: expect.any(Number),
      },
    ]);
    const row = (
      library as unknown as {
        conn: { prepare(sql: string): { get(...a: unknown[]): unknown } };
      }
    ).conn
      .prepare(
        "SELECT relative_path, source_app, source_hash FROM import_sources WHERE doc_id = ?",
      )
      .get(first.id);
    expect(row).toEqual({
      relative_path: "Vault/Notes/a.md",
      source_app: "obsidian",
      source_hash: HASH,
    });
  });

  test("a trashed document is not a duplicate; a bad hash is stored as none", () => {
    const doc = library.importDoc(input({ sourceHash: HASH }), state("A"));
    library.trashDoc(doc.id);
    expect(library.findImportSources([HASH])).toEqual([]);
    const other = library.importDoc(input({ sourceHash: "x" }), state("B"));
    expect(other.id).toBeTruthy();
    expect(library.findImportSources(["x"])).toEqual([]);
  });

  test("the protocol answers findImportSources", () => {
    library.importDoc(input({ sourceHash: HASH }), state("A"));
    expect(
      dispatch(library, {
        id: 3,
        op: "findImportSources",
        args: { hashes: [HASH] },
      }),
    ).toMatchObject({ ok: true, value: [{ hash: HASH, title: "Notes" }] });
  });
});
