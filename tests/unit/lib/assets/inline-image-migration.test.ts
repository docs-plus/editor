/**
 * Inline-image migration (image store spec §5.5, §8 "Migration"; P2.6c),
 * with the real `prepareImageAsset` on PNGs (the strip path, no encoder)
 * and `MemoryBlobStore`:
 * - a document with 10 data-URL images converts in one forward edit, one
 *   Yjs update with the migration origin, outside undo;
 * - each asset's bytes are the decoded data URL after stripping;
 * - a src changed meanwhile is left alone;
 * - `encodeStateAsUpdate` drops from about 2.6 MB to under 10 KB;
 * - a second run changes nothing (idempotent); WriteGate off writes
 *   nothing; SVG and broken data URLs stay inline;
 * - the watcher runs on idle and after an update that adds one.
 */
import { describe, expect, it } from "bun:test";

import * as Y from "yjs";

import { formatAssetRef } from "@/lib/assets/asset-ref";
import { collectAssetRefs } from "@/lib/assets/doc-asset-refs";
import { sha256Hex } from "@/lib/assets/hash";
import {
  decodeDataUrl,
  mayCarryInlineImage,
  migrateInlineImages,
  watchInlineImages,
} from "@/lib/assets/inline-image-migration";
import { stripImageMetadata } from "@/lib/assets/strip-metadata";
import { ASSET_MIGRATION_ORIGIN } from "@/lib/platform/doc-session";
import { MemoryBlobStore } from "@/lib/platform/memory-blob-store";
import {
  bigPng,
  dataUrlOf,
  docWithImages,
  imageElement,
  imageSrcs,
} from "@/tests/helpers/inline-images";

const image = imageElement;
const docWith = docWithImages;
const srcsOf = imageSrcs;

describe("migrateInlineImages", () => {
  it("converts 10 data-URL images in one forward edit outside undo", async () => {
    const pngs = Array.from({ length: 10 }, (_, n) => bigPng(n, 190_000));
    const doc = docWith(pngs.map(dataUrlOf));
    const fragment = doc.getXmlFragment("default");
    const undo = new Y.UndoManager(fragment);
    const before = Y.encodeStateAsUpdate(doc).byteLength;
    expect(before).toBeGreaterThan(2_500_000);

    const updates: unknown[] = [];
    doc.on("update", (_update: Uint8Array, origin: unknown) =>
      updates.push(origin),
    );
    const store = new MemoryBlobStore();
    const result = await migrateInlineImages(doc, {
      docId: "d",
      store,
      canWrite: () => true,
    });

    expect(result).toEqual({ converted: 10, failed: 0 });
    expect(updates).toEqual([ASSET_MIGRATION_ORIGIN]);
    expect(undo.undoStack).toHaveLength(0);
    // Each ref's bytes are the data URL's, stripped, and hash to the ref.
    const refs = collectAssetRefs(doc);
    expect(refs).toHaveLength(10);
    for (const [n, hex] of refs.entries()) {
      const stored = new Uint8Array(
        await ((await store.get(hex)) as Blob).arrayBuffer(),
      );
      const expected = stripImageMetadata(pngs[n], "image/png") ?? pngs[n];
      expect(stored).toEqual(expected);
      expect(await sha256Hex(stored)).toBe(hex);
      expect(store.rows("d")).toContainEqual(
        expect.objectContaining({ hash: hex, kind: "provisional" }),
      );
    }
    // A gc'd document (as Hocus and compaction encode it) shrinks.
    const fresh = new Y.Doc();
    Y.applyUpdate(fresh, Y.encodeStateAsUpdate(doc));
    expect(Y.encodeStateAsUpdate(fresh).byteLength).toBeLessThan(10_000);
  });

  it("is idempotent: a second run finds nothing and writes nothing", async () => {
    const doc = docWith([dataUrlOf(bigPng(1, 500))]);
    const store = new MemoryBlobStore();
    const deps = { docId: "d", store, canWrite: () => true };
    await migrateInlineImages(doc, deps);
    const updates: Uint8Array[] = [];
    doc.on("update", (update: Uint8Array) => updates.push(update));
    expect(await migrateInlineImages(doc, deps)).toEqual({
      converted: 0,
      failed: 0,
    });
    expect(updates).toEqual([]);
  });

  it("dedupes one data URL used twice into one blob and both nodes", async () => {
    const url = dataUrlOf(bigPng(2, 500));
    const doc = docWith([url, url]);
    const store = new MemoryBlobStore();
    const result = await migrateInlineImages(doc, {
      docId: "d",
      store,
      canWrite: () => true,
    });
    expect(result.converted).toBe(2);
    expect(new Set(srcsOf(doc)).size).toBe(1);
  });

  it("leaves a src that changed while the bytes were stored", async () => {
    const a = dataUrlOf(bigPng(3, 500));
    const b = dataUrlOf(bigPng(4, 500));
    const doc = docWith([a, b]);
    const first = doc.getXmlFragment("default").get(1) as Y.XmlElement;
    const store = new MemoryBlobStore();
    const result = await migrateInlineImages(doc, {
      docId: "d",
      store,
      canWrite: () => true,
      prepare: async (file) => {
        // A collaborator (or the writer) changes the first image meanwhile.
        first.setAttribute("src", "https://example.com/new.png");
        const { prepareImageAsset } = await import(
          "@/lib/assets/prepare-image-asset"
        );
        return prepareImageAsset(file);
      },
    });
    expect(result.converted).toBe(1);
    const srcs = srcsOf(doc);
    expect(srcs[0]).toBe("https://example.com/new.png");
    expect(String(srcs[1])).toMatch(/^asset:sha256-/);
  });

  it("writes nothing while WriteGate is closed", async () => {
    const url = dataUrlOf(bigPng(5, 500));
    const doc = docWith([url]);
    let writable = true;
    const store = new MemoryBlobStore();
    const result = await migrateInlineImages(doc, {
      docId: "d",
      store,
      canWrite: () => writable,
      prepare: async (file) => {
        writable = false; // reading mode switched on meanwhile
        const { prepareImageAsset } = await import(
          "@/lib/assets/prepare-image-asset"
        );
        return prepareImageAsset(file);
      },
    });
    expect(result.converted).toBe(0);
    expect(srcsOf(doc)).toEqual([url]);
  });

  it("leaves SVG, broken and unstorable data URLs inline, skipped for the session", async () => {
    const svg = `data:image/svg+xml;base64,${btoa("<svg/>")}`;
    const broken = "data:image/png;base64,!!!";
    const html = `data:image/png;base64,${btoa("<html>")}`;
    const good = dataUrlOf(bigPng(6, 500));
    const doc = docWith([svg, broken, html, good]);
    const store = new MemoryBlobStore();
    const skip = new Set<string>();
    const result = await migrateInlineImages(doc, {
      docId: "d",
      store,
      canWrite: () => true,
      skip,
    });
    expect(result).toEqual({ converted: 1, failed: 2 });
    expect(srcsOf(doc).slice(0, 3)).toEqual([svg, broken, html]);
    expect(skip).toEqual(new Set([broken, html]));
  });

  it("keeps the inline image when the store refuses (disk full)", async () => {
    const url = dataUrlOf(bigPng(7, 500));
    const doc = docWith([url]);
    const store = new MemoryBlobStore();
    store.failNext();
    const result = await migrateInlineImages(doc, {
      docId: "d",
      store,
      canWrite: () => true,
    });
    expect(result).toEqual({ converted: 0, failed: 1 });
    expect(srcsOf(doc)).toEqual([url]);
  });
});

describe("decodeDataUrl and mayCarryInlineImage", () => {
  it("decodes base64 and percent-encoded raster data URLs", async () => {
    const png = bigPng(8, 10);
    const blob = decodeDataUrl(dataUrlOf(png));
    expect(blob?.type).toBe("image/png");
    expect(new Uint8Array(await (blob as Blob).arrayBuffer())).toEqual(png);
    expect(decodeDataUrl("data:image/jpg;base64,AAAA")?.type).toBe(
      "image/jpeg",
    );
    expect(decodeDataUrl("data:image/gif,GIF89a")?.size).toBe(6);
    expect(decodeDataUrl("data:image/svg+xml,<svg/>")).toBeNull();
    expect(decodeDataUrl(formatAssetRef("a".repeat(64)))).toBeNull();
  });

  it("spots an update that may carry an inline image", () => {
    const doc = docWith([]);
    let last: Uint8Array = new Uint8Array();
    doc.on("update", (update: Uint8Array) => {
      last = update;
    });
    doc
      .getXmlFragment("default")
      .insert(1, [image("data:image/png;base64,AAAA")]);
    expect(mayCarryInlineImage(last)).toBe(true);
    doc.getXmlFragment("default").insert(1, [image("https://x.test/a.png")]);
    expect(mayCarryInlineImage(last)).toBe(false);
  });
});

describe("watchInlineImages", () => {
  it("runs on idle, then after an update that adds an inline image", async () => {
    const doc = docWith([dataUrlOf(bigPng(9, 500))]);
    const store = new MemoryBlobStore();
    const results: number[] = [];
    let idle: Array<() => void> = [];
    const stop = watchInlineImages(doc, {
      docId: "d",
      store,
      canWrite: () => true,
      debounceMs: 5,
      scheduleIdle: (fn) => idle.push(fn),
      onResult: (result) => results.push(result.converted),
    });
    const drain = async () => {
      const run = idle;
      idle = [];
      for (const fn of run) fn();
      await Bun.sleep(20);
    };
    await drain();
    expect(results).toEqual([1]);

    // Typing never schedules a run; a pasted data-URL image does.
    doc.getXmlFragment("default").insert(1, [new Y.XmlElement("paragraph")]);
    await Bun.sleep(20);
    expect(idle).toHaveLength(0);
    doc
      .getXmlFragment("default")
      .insert(1, [image(dataUrlOf(bigPng(10, 500)))]);
    await Bun.sleep(20);
    await drain();
    expect(results).toEqual([1, 1]);

    expect(srcsOf(doc).every((src) => String(src).startsWith("asset:"))).toBe(
      true,
    );

    stop();
    doc
      .getXmlFragment("default")
      .insert(1, [image(dataUrlOf(bigPng(11, 500)))]);
    await Bun.sleep(20);
    expect(idle).toHaveLength(0);
  });
});
