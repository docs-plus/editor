/**
 * The desktop image store on the engine (P2.6b; image store spec §3.2,
 * §3.4): the shared `BlobStore` contract (with the GC property test) on
 * SQLite through the renderer's RPC store, then what only the engine does:
 * the file layout, the write order's checks, the open's `tmp/` sweep, the
 * orphan sweep, the asset sample after an unclean exit and the daily idle
 * GC.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import * as Y from "yjs";

import {
  ASSET_GRACE_MS,
  ASSETS_DIR,
  assetFile,
  GC_BATCH,
  MAX_ASSET_FILE_BYTES,
  ORPHAN_FILE_MS,
} from "@/desktop/storage/engine/assets";
import { IDLE_MS, type Library } from "@/desktop/storage/engine/library";
import { createNodeHost } from "@/desktop/storage/node-host";
import { formatAssetRef } from "@/lib/assets/asset-ref";
import { sha256Hex } from "@/lib/assets/hash";
import { MAX_ASSET_BYTES } from "@/lib/assets/limits";
import { ASSET_GC_GRACE_MS } from "@/lib/platform/blob-store";
import {
  contractImage,
  defineBlobStoreContract,
} from "@/tests/helpers/blob-store-contract";
import {
  addVersionRow,
  connOf,
  engineBlobStore,
  holdDoc,
  TEST_OWNER,
} from "@/tests/helpers/engine-blob-store";
import {
  crash,
  createClock,
  createTempDir,
  createTestHost,
  openTestLibrary,
  type TestClock,
} from "@/tests/helpers/storage-library";

const DAY = 24 * 60 * 60 * 1000;

defineBlobStoreContract(
  { describe, it },
  "BlobStore contract: the desktop engine (bun:sqlite, files)",
  {
    versions: true,
    async createStore(now) {
      const temp = createTempDir("tinydocy-assets-");
      const library = openTestLibrary(temp.dir, createNodeHost({ now }));
      return {
        store: engineBlobStore(library),
        addVersionRef: (docId, hex) => {
          holdDoc(library, docId);
          addVersionRow(library, docId, hex);
        },
        dispose: async () => {
          library.shutdown();
          temp.cleanUp();
        },
      };
    },
  },
);

describe("the desktop asset engine", () => {
  let temp: ReturnType<typeof createTempDir>;
  let clock: TestClock;
  let library: Library;

  const root = () => join(temp.dir, ASSETS_DIR);
  const open = () =>
    openTestLibrary(temp.dir, createTestHost(clock), { idleMs: 0 });

  async function put(docId: string, n: number) {
    holdDoc(library, docId);
    const bytes = contractImage(n);
    return library.putAsset(TEST_OWNER, {
      docId,
      bytes,
      mime: "image/png",
      hex: await sha256Hex(bytes),
      origin: "insert",
    });
  }

  beforeEach(() => {
    temp = createTempDir("tinydocy-assets-");
    clock = createClock();
    library = open();
  });
  afterEach(() => {
    try {
      library.shutdown();
    } catch {
      // A test crashed it on purpose.
    }
    temp.cleanUp();
  });

  it("keeps the mirrored limits equal to lib/", () => {
    expect(MAX_ASSET_FILE_BYTES).toBe(MAX_ASSET_BYTES);
    expect(ASSET_GRACE_MS).toBe(ASSET_GC_GRACE_MS);
  });

  it("writes an immutable 0600 file at assets/<ab>/<hex> and its rows", async () => {
    const { hex } = await put("doc-a", 1);
    const path = join(root(), hex.slice(0, 2), hex);
    expect(existsSync(path)).toBe(true);
    if (process.platform !== "win32")
      expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readdirSync(join(root(), "tmp"))).toEqual([]);
    const db = connOf(library);
    expect(db.prepare("SELECT origin, mime FROM blobs").all()).toEqual([
      { origin: "insert", mime: "image/png" },
    ]);
    expect(
      db.prepare("SELECT doc_id, kind, dropped_at FROM doc_blobs").all(),
    ).toEqual([{ doc_id: "doc-a", kind: "provisional", dropped_at: null }]);
  });

  it("refuses a renderer hash that isn't the bytes' own", async () => {
    holdDoc(library, "doc-a");
    expect(() =>
      library.putAsset(TEST_OWNER, {
        docId: "doc-a",
        bytes: contractImage(1),
        mime: "image/png",
        hex: "a".repeat(64),
        origin: "insert",
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_image" }));
    expect(existsSync(join(root(), "aa"))).toBe(false);
  });

  it("refuses a window that doesn't hold the document", async () => {
    library.createDoc({ id: "doc-a" });
    const bytes = contractImage(1);
    expect(() =>
      library.putAsset(TEST_OWNER, {
        docId: "doc-a",
        bytes,
        mime: "image/png",
        hex: "0".repeat(64),
        origin: "insert",
      }),
    ).toThrow(expect.objectContaining({ code: "forbidden" }));
    expect(() => library.recountAssets("doc-a", TEST_OWNER, [])).toThrow(
      expect.objectContaining({ code: "forbidden" }),
    );
  });

  it("refuses an origin a renderer can't claim", async () => {
    holdDoc(library, "doc-a");
    const bytes = contractImage(1);
    const hex = await sha256Hex(bytes);
    expect(() =>
      library.putAsset(TEST_OWNER, {
        docId: "doc-a",
        bytes,
        mime: "image/png",
        hex,
        origin: "elsewhere" as never,
      }),
    ).toThrow(expect.objectContaining({ code: "invalid_argument" }));
  });

  it("puts back the file of a row whose bytes were lost", async () => {
    const { hex } = await put("doc-a", 1);
    const path = join(root(), hex.slice(0, 2), hex);
    writeFileSync(path, "damaged");
    expect(library.hasAssets([hex])).toEqual([]);
    await put("doc-b", 1);
    expect(library.hasAssets([hex])).toEqual([hex]);
    expect(library.readAsset(hex)?.bytes).toEqual(contractImage(1));
  });

  it("rewrites a damaged copy of the right size instead of deduping onto it", async () => {
    const { hex } = await put("doc-a", 1);
    const path = join(root(), hex.slice(0, 2), hex);
    const damaged = contractImage(1);
    damaged[damaged.length - 5] ^= 0xff;
    writeFileSync(path, damaged);
    await put("doc-b", 1);
    expect(library.readAsset(hex)?.bytes).toEqual(contractImage(1));
  });

  it("sweeps tmp/ when the library opens", async () => {
    await put("doc-a", 1);
    writeFileSync(join(root(), "tmp", "interrupted"), "partial");
    library.shutdown();
    library = open();
    expect(readdirSync(join(root(), "tmp"))).toEqual([]);
  });

  it("removes orphan files after a day, and only orphans", async () => {
    const { hex } = await put("doc-a", 1);
    const orphan = "b".repeat(64);
    mkdirSync(join(root(), "bb"), { recursive: true });
    const orphanPath = join(root(), "bb", orphan);
    writeFileSync(orphanPath, contractImage(2));
    // Fresh orphans are a put in flight: kept.
    clock.now = Date.now();
    expect(library.gcAssets(clock.now).orphans).toBe(0);
    expect(existsSync(orphanPath)).toBe(true);
    const old = (Date.now() - ORPHAN_FILE_MS - 60_000) / 1000;
    utimesSync(orphanPath, old, old);
    utimesSync(join(root(), hex.slice(0, 2), hex), old, old);
    expect(library.gcAssets(clock.now).orphans).toBe(1);
    expect(existsSync(orphanPath)).toBe(false);
    expect(library.hasAssets([hex])).toEqual([hex]);
  });

  it("collects in batches, rows before files", async () => {
    const hexes: string[] = [];
    for (let n = 0; n < GC_BATCH + 5; n++)
      hexes.push((await put("doc-a", n)).hex);
    library.recountAssets("doc-a", TEST_OWNER, []);
    clock.advance(ASSET_GRACE_MS);
    const result = library.gcAssets(clock.now);
    expect(result.deleted).toBe(GC_BATCH + 5);
    expect(library.hasAssets(hexes)).toEqual([]);
    expect(library.assetTotals()).toEqual({ count: 0, bytes: 0 });
    for (const hex of hexes)
      expect(existsSync(assetFile(createNodeHost(), root(), hex))).toBe(false);
  });

  it("runs the idle GC at most once a day", async () => {
    const { hex } = await put("doc-a", 1);
    library.recountAssets("doc-a", TEST_OWNER, []);
    clock.advance(IDLE_MS + 1);
    // Runs (nothing is old enough yet), then not again the same day.
    expect(library.collectAssetsWhenIdle()?.deleted).toBe(0);
    clock.advance(ASSET_GRACE_MS);
    clock.advance(-DAY + 1);
    expect(library.hasAssets([hex])).toEqual([hex]);
    clock.advance(DAY - 1);
    expect(library.collectAssetsWhenIdle()?.deleted).toBe(1);
    expect(library.collectAssetsWhenIdle()).toBeNull();
  });

  it("samples asset rows after an unclean exit", async () => {
    const a = await put("doc-a", 1);
    await put("doc-a", 2);
    const hostPath = join(root(), a.hex.slice(0, 2), a.hex);
    crash(library);
    writeFileSync(hostPath, "gone");
    library = open();
    expect(library.status.uncleanExit).toBe(true);
    expect(library.status.assetSample).toEqual({ checked: 2, missing: 1 });
  });

  it("never collects an image stored content still references (undo after a recount)", async () => {
    const { hex } = await put("doc-a", 1);
    // The node is stored (an update row), then deleted: the recount drops
    // the row. Undo brings the node back, and the app dies before the
    // next recount; the stored content references the image again.
    const doc = new Y.Doc();
    const image = new Y.XmlElement("image");
    image.setAttribute("src", formatAssetRef(hex));
    doc.getXmlFragment("default").insert(0, [image]);
    library.append("doc-a", TEST_OWNER, {
      origin: "local",
      update: Y.encodeStateAsUpdate(doc),
    });
    library.recountAssets("doc-a", TEST_OWNER, []);
    clock.advance(2 * ASSET_GRACE_MS);
    expect(library.gcAssets(clock.now).deleted).toBe(0);
    expect(library.hasAssets([hex])).toEqual([hex]);
  });

  it("finds refs in compacted snapshots too, and collects the rest", async () => {
    const kept = (await put("doc-a", 1)).hex;
    const gone = (await put("doc-a", 2)).hex;
    const doc = new Y.Doc();
    const image = new Y.XmlElement("image");
    image.setAttribute("src", formatAssetRef(kept));
    doc.getXmlFragment("default").insert(0, [image]);
    library.append("doc-a", TEST_OWNER, {
      origin: "local",
      update: Y.encodeStateAsUpdate(doc),
    });
    library.compact(
      "doc-a",
      TEST_OWNER,
      Y.encodeStateAsUpdate(doc),
      Number(
        connOf(library)
          .prepare("SELECT MAX(seq) AS seq FROM updates WHERE doc_id = ?")
          .get("doc-a")?.seq,
      ),
    );
    library.recountAssets("doc-a", TEST_OWNER, []);
    clock.advance(2 * ASSET_GRACE_MS);
    expect(library.gcAssets(clock.now).deleted).toBe(1);
    expect(library.hasAssets([kept, gone])).toEqual([kept]);
  });

  it("a duplicate keeps a fresh (provisional) image of its source alive", async () => {
    // Inserted a moment ago: its row is still provisional, no recount yet.
    const { hex } = await put("doc-a", 1);
    const copy = library.duplicateDoc("doc-a");
    expect(
      connOf(library)
        .prepare("SELECT kind FROM doc_blobs WHERE doc_id = ? AND hash = ?")
        .all(copy.id, hex)
        .map((row) => row.kind),
    ).toEqual(["current"]);
    // Deleted in the original, which then closes: only the copy holds it.
    library.recountAssets("doc-a", TEST_OWNER, []);
    clock.advance(2 * ASSET_GRACE_MS);
    library.gcAssets(clock.now);
    expect(library.hasAssets([hex])).toEqual([hex]);
  });

  it("recount keeps version rows and skips hashes it has no bytes for", async () => {
    const { hex } = await put("doc-a", 1);
    addVersionRow(library, "doc-a", hex);
    library.recountAssets("doc-a", TEST_OWNER, ["c".repeat(64)]);
    expect(
      connOf(library)
        .prepare(
          "SELECT kind, dropped_at IS NULL AS live FROM doc_blobs ORDER BY kind",
        )
        .all(),
    ).toEqual([
      { kind: "provisional", live: 0 },
      { kind: "version", live: 1 },
    ]);
  });
});
