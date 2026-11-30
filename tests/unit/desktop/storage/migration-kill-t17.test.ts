/**
 * Soak T17 (plan §9; image store spec §5.5, P2.6c): SIGKILL during the
 * inline-image migration, after each durable put, after the edit and after
 * its append. Reopened on `bun:sqlite`, the document must hold every image,
 * each either its original data URL or fully converted (an `asset:` ref
 * whose bytes are stored and equal the stripped data URL), all from one
 * transaction (all or none); then a resumed run converts the rest, and a
 * third run changes nothing.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import path from "node:path";

import * as Y from "yjs";

import { stateOf } from "@/desktop/storage/engine/content";
import type { Library } from "@/desktop/storage/engine/library";
import { createNodeHost } from "@/desktop/storage/node-host";
import { parseAssetRef } from "@/lib/assets/asset-ref";
import { migrateInlineImages } from "@/lib/assets/inline-image-migration";
import { stripImageMetadata } from "@/lib/assets/strip-metadata";
import {
  connOf,
  engineBlobStore,
  holdDoc,
  TEST_OWNER,
} from "@/tests/helpers/engine-blob-store";
import {
  bigPng,
  dataUrlOf,
  docWithImages,
  imageSrcs,
} from "@/tests/helpers/inline-images";
import {
  createTempDir,
  openTestLibrary,
} from "@/tests/helpers/storage-library";

const CHILD = path.join(import.meta.dir, "fixtures/migration-kill-child.ts");
const ROOT = path.resolve(import.meta.dir, "../../../..");
const DOC = "doc-t17";
const PNGS = [1, 2, 3].map((n) => bigPng(n, 4_000));
const URLS = PNGS.map(dataUrlOf);
const STEPS = [
  "PUT 1",
  "PUT 2",
  "PUT 3",
  "TRANSACTED",
  "APPENDED",
  "RECOUNTED",
];
const DONE = new Set(["APPENDED", "RECOUNTED"]);

async function runUntil(dir: string, stop: string): Promise<void> {
  const child = Bun.spawn({
    cmd: [process.execPath, CHILD, dir, DOC, stop],
    cwd: ROOT,
    stdout: "pipe",
    stderr: "pipe",
  });
  const decoder = new TextDecoder();
  let seen = "";
  for await (const chunk of child.stdout) {
    seen += decoder.decode(chunk, { stream: true });
    if (seen.split("\n").includes(stop)) break;
  }
  child.kill("SIGKILL");
  await child.exited;
  if (!seen.split("\n").includes(stop))
    throw new Error(
      `child never reached ${stop}: ${seen} ${await new Response(child.stderr).text()}`,
    );
}

function storedDoc(library: Library): Y.Doc {
  const doc = new Y.Doc();
  holdDoc(library, DOC);
  Y.applyUpdate(doc, stateOf(library.load(DOC, TEST_OWNER)));
  return doc;
}

describe("T17: SIGKILL during the inline-image migration", () => {
  let temp: ReturnType<typeof createTempDir>;

  beforeEach(() => {
    temp = createTempDir("tinydocy-t17-");
    const library = openTestLibrary(temp.dir, createNodeHost());
    library.createDoc({ id: DOC });
    library.load(DOC, TEST_OWNER);
    library.append(DOC, TEST_OWNER, {
      origin: "local",
      update: Y.encodeStateAsUpdate(docWithImages(URLS)),
    });
    library.shutdown();
  });
  afterEach(() => temp.cleanUp());

  for (const stop of STEPS) {
    it(`killed at ${stop}: every image unchanged or fully converted, then resumed`, async () => {
      await runUntil(temp.dir, stop);
      const library = openTestLibrary(temp.dir, createNodeHost());
      try {
        const doc = storedDoc(library);
        const srcs = imageSrcs(doc);
        // No image lost, none half-written.
        expect(srcs).toHaveLength(3);
        const converted = srcs.map((src) => parseAssetRef(src) !== null);
        expect(converted).toEqual(Array(3).fill(DONE.has(stop)));
        for (const [i, src] of srcs.entries()) {
          if (!converted[i]) {
            expect(src).toBe(URLS[i]);
            continue;
          }
          const ref = parseAssetRef(src);
          if (ref?.alg !== "sha256") throw new Error("not a sha256 ref");
          expect(library.readAsset(ref.hex)?.bytes).toEqual(
            stripImageMetadata(PNGS[i], "image/png") ?? PNGS[i],
          );
        }

        // Every ref the stored document holds has a row GC respects.
        for (const src of srcs) {
          const ref = parseAssetRef(src);
          if (ref?.alg !== "sha256") continue;
          const live = connOf(library)
            .prepare(
              "SELECT kind FROM doc_blobs WHERE doc_id = ? AND hash = ? AND dropped_at IS NULL",
            )
            .all(DOC, ref.hex)
            .map((row) => row.kind);
          expect(live).toEqual([
            stop === "RECOUNTED" ? "current" : "provisional",
          ]);
        }

        // Resumed: whatever is still inline converts; puts dedupe.
        const updates: Uint8Array[] = [];
        doc.on("update", (update: Uint8Array) => updates.push(update));
        const store = engineBlobStore(library);
        const deps = { docId: DOC, store, canWrite: () => true };
        const resumed = await migrateInlineImages(doc, deps);
        expect(resumed.converted).toBe(DONE.has(stop) ? 0 : 3);
        expect(updates).toHaveLength(DONE.has(stop) ? 0 : 1);
        expect(imageSrcs(doc).every((src) => parseAssetRef(src) !== null)).toBe(
          true,
        );
        // Idempotent: a third run writes nothing.
        expect(await migrateInlineImages(doc, deps)).toEqual({
          converted: 0,
          failed: 0,
        });
        expect(updates).toHaveLength(DONE.has(stop) ? 0 : 1);
        expect(library.assetTotals().count).toBe(3);
      } finally {
        library.shutdown();
      }
    });
  }
});
