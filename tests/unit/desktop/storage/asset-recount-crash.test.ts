/**
 * A referenced image is never collected after a crash (image store spec
 * §3.4, I10; review of P2.6b). The window stores an image, a compaction
 * recounts before the node is inserted, the node's insert is appended, and
 * the app is killed before any later compaction:
 *
 *   put → recount → insert → crash → reopen → GC (60 days later)
 *
 * Without the pending set the recount drops the only row, and with no
 * recount at open the file goes 30 days later while the stored document
 * still references it. Through the real session and engine, on bun:sqlite.
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import * as Y from "yjs";

import type { Library } from "@/desktop/storage/engine/library";
import {
  recountStoredStates,
  withPendingRefs,
} from "@/lib/assets/asset-recount";
import { formatAssetRef } from "@/lib/assets/asset-ref";
import { ASSET_GC_GRACE_MS } from "@/lib/platform/blob-store";
import type { DocHandle, DocSession } from "@/lib/platform/doc-session";
import { createLocalSession } from "@/lib/platform/local-session";
import { contractImage } from "@/tests/helpers/blob-store-contract";
import {
  connOf,
  engineBlobStore,
  TEST_OWNER,
} from "@/tests/helpers/engine-blob-store";
import { createEngineDocStore } from "@/tests/helpers/engine-doc-store";
import {
  crash,
  createClock,
  createTempDir,
  createTestHost,
  openTestLibrary,
  type TestClock,
} from "@/tests/helpers/storage-library";

const DOC = "doc-recount";

function imageElement(src: string): Y.XmlElement {
  const element = new Y.XmlElement("image");
  element.setAttribute("src", src);
  return element;
}
const DAY = 24 * 60 * 60 * 1000;

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

async function ready(handle: DocHandle): Promise<void> {
  for (let i = 0; i < 200 && !handle.getState().ready; i++) await settle();
  expect(handle.getState().ready).toBe(true);
}

describe("a crash between a recount and the next compaction", () => {
  let temp: ReturnType<typeof createTempDir>;
  let clock: TestClock;

  beforeEach(() => {
    temp = createTempDir("tinydocy-recount-");
    clock = createClock();
    const library = openTestLibrary(temp.dir, createTestHost(clock));
    library.createDoc({ id: DOC });
    library.shutdown();
  });
  afterEach(() => temp.cleanUp());

  function openWindow(library: Library) {
    const blobs = withPendingRefs(engineBlobStore(library));
    const session: DocSession = createLocalSession({
      store: createEngineDocStore(library, TEST_OWNER),
      scheduleIdle: () => {},
      onStoredState: recountStoredStates(blobs),
    });
    return { blobs, session };
  }

  it("keeps the image: put → recount → insert → crash → reopen → GC", async () => {
    let library = openTestLibrary(temp.dir, createTestHost(clock));
    const first = openWindow(library);
    const handle = first.session.open(DOC);
    await ready(handle);

    const { hex } = await first.blobs.put(DOC, contractImage(1), "image/png");
    // A compaction lands before the node: its stored state has no image.
    await recountStoredStates(first.blobs)(DOC, handle.doc)();
    // The node goes in and its append is stored, then the app dies.
    handle.doc
      .getXmlFragment("default")
      .insert(0, [imageElement(formatAssetRef(hex))]);
    await handle.flush();
    crash(library);

    library = openTestLibrary(temp.dir, createTestHost(clock));
    const second = openWindow(library);
    const reopened = second.session.open(DOC);
    await ready(reopened);
    await settle(); // the open's recount
    expect(
      connOf(library)
        .prepare("SELECT kind, dropped_at FROM doc_blobs WHERE hash = ?")
        .all(hex),
    ).toContainEqual({ kind: "current", dropped_at: null });

    clock.advance(2 * ASSET_GC_GRACE_MS + DAY);
    library.gcAssets(clock.now);
    expect(library.hasAssets([hex])).toEqual([hex]);
    reopened.release();
    library.shutdown();
  });

  it("drops an image the window stored but never inserted, after the grace", async () => {
    let library = openTestLibrary(temp.dir, createTestHost(clock));
    const first = openWindow(library);
    const handle = first.session.open(DOC);
    await ready(handle);
    const { hex } = await first.blobs.put(DOC, contractImage(2), "image/png");
    // Pending this session: a recount keeps it.
    await recountStoredStates(first.blobs)(DOC, handle.doc)();
    expect(first.blobs.pending(DOC)).toEqual(new Set([hex]));
    crash(library);

    // The next session's recount at open drops it; GC takes it later.
    library = openTestLibrary(temp.dir, createTestHost(clock));
    const second = openWindow(library);
    const reopened = second.session.open(DOC);
    await ready(reopened);
    await settle();
    clock.advance(ASSET_GC_GRACE_MS + DAY);
    library.gcAssets(clock.now);
    expect(library.hasAssets([hex])).toEqual([]);
    reopened.release();
    library.shutdown();
  });

  it("a recount from a stored state names the image: it stops being pending", async () => {
    const library = openTestLibrary(temp.dir, createTestHost(clock));
    const { blobs } = openWindow(library);
    const doc = new Y.Doc();
    const { hex } = await blobs.put(DOC, contractImage(3), "image/png");
    doc
      .getXmlFragment("default")
      .insert(0, [imageElement(formatAssetRef(hex))]);
    await recountStoredStates(blobs)(DOC, doc)();
    expect(blobs.pending(DOC).size).toBe(0);
    library.shutdown();
  });
});
