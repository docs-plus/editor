/**
 * The inline-image migration never recounts from the live document (review
 * of P2.6c). Through the desktop host's real wiring (`createDesktopImages`),
 * the session and the engine: a document holds an image stored in an
 * earlier session (a current row, nothing pending) and a data-URL image.
 * The migration converts the second and its edit is saved; while that
 * save settles, the writer deletes the first. Storage still references
 * it, so its row must stay live: a recount from the live document (which
 * no longer has it) would drop the row of an image the stored state uses.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import * as Y from "yjs";

import { createDesktopImages } from "@/components/desktop/desktop-images";
import { stateOf } from "@/desktop/storage/engine/content";
import type { Library } from "@/desktop/storage/engine/library";
import {
  recountStoredStates,
  withPendingRefs,
} from "@/lib/assets/asset-recount";
import { formatAssetRef, parseAssetRef } from "@/lib/assets/asset-ref";
import { ASSET_MIGRATION_ORIGIN } from "@/lib/platform/doc-session";
import { createLocalSession } from "@/lib/platform/local-session";
import {
  connOf,
  engineBlobStore,
  TEST_OWNER,
} from "@/tests/helpers/engine-blob-store";
import { createEngineDocStore } from "@/tests/helpers/engine-doc-store";
import {
  bigPng,
  dataUrlOf,
  docWithImages,
  imageSrcs,
} from "@/tests/helpers/inline-images";
import {
  createClock,
  createTempDir,
  createTestHost,
  openTestLibrary,
} from "@/tests/helpers/storage-library";

const DOC = "doc-race";
const settle = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

describe("migration and a delete during its save", () => {
  let temp: ReturnType<typeof createTempDir>;
  let library: Library;

  let older: string;

  beforeEach(async () => {
    temp = createTempDir("tinydocy-race-");
    library = openTestLibrary(temp.dir, createTestHost(createClock()));
    library.createDoc({ id: DOC });
    library.load(DOC, TEST_OWNER);
    // An image from an earlier session: stored, current, not pending.
    const png = bigPng(2, 2_000);
    older = (await engineBlobStore(library).put(DOC, png, "image/png")).hex;
    library.append(DOC, TEST_OWNER, {
      origin: "local",
      update: Y.encodeStateAsUpdate(
        docWithImages([formatAssetRef(older), dataUrlOf(bigPng(1, 2_000))]),
      ),
    });
    library.recountAssets(DOC, TEST_OWNER, [older]);
    library.close(DOC, TEST_OWNER);
  });
  afterEach(() => {
    library.shutdown();
    temp.cleanUp();
  });

  it("keeps a live row for every image the stored state references", async () => {
    const blobs = withPendingRefs(engineBlobStore(library));
    const session = createLocalSession({
      store: createEngineDocStore(library, TEST_OWNER),
      scheduleIdle: () => {},
      onStoredState: recountStoredStates(blobs),
    });
    const handle = session.open(DOC);
    for (let i = 0; i < 200 && !handle.getState().ready; i++) await settle();

    // The writer deletes the older image just after the migration's edit
    // is saved (on the old wiring, between the host's save and its
    // live-document recount, which dropped the older image's row).
    let deleted = false;
    const deleteImage = () => {
      if (deleted) return;
      // The older image (after the title heading).
      handle.doc.getXmlFragment("default").delete(1, 1);
      deleted = true;
    };
    handle.doc.on("update", (_update: Uint8Array, origin: unknown) => {
      if (origin !== ASSET_MIGRATION_ORIGIN) return;
      void handle.flush().then(() => setTimeout(deleteImage, 50));
    });
    const images = createDesktopImages(blobs);
    const stop = images.watch(DOC, handle.doc, () => true);
    for (let i = 0; i < 300 && !deleted; i++) await settle();
    expect(deleted).toBe(true);
    await settle(100); // anything the host runs after the migration

    // What storage holds: the older image (its delete isn't saved) and
    // the converted one. Each keeps a live row.
    const stored = new Y.Doc();
    Y.applyUpdate(stored, stateOf(library.load(DOC, TEST_OWNER)));
    const hexes = imageSrcs(stored).map((src) => {
      const ref = parseAssetRef(src);
      if (ref?.alg !== "sha256") throw new Error(`not converted: ${src}`);
      return ref.hex;
    });
    expect(hexes).toHaveLength(2);
    expect(hexes[0]).toBe(older);
    for (const hex of hexes) {
      const live = connOf(library)
        .prepare(
          "SELECT kind FROM doc_blobs WHERE doc_id = ? AND hash = ? AND dropped_at IS NULL",
        )
        .all(DOC, hex);
      expect(live.length).toBeGreaterThan(0);
    }
    stop();
  });
});
