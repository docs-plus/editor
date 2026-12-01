import { afterEach, describe, expect, it } from "bun:test";

import { parseAssetRef } from "@/lib/assets/asset-ref";
import { BlobStoreError } from "@/lib/platform/blob-store";
import {
  IdbBlobStore,
  QUOTA_EXCEEDED_MESSAGE,
} from "@/lib/platform/web/library/idb-blob-store";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import {
  createWebLibraryImages,
  webSaveFailedMessage,
} from "@/lib/platform/web/library/web-library-images";
import { contractImage } from "@/tests/helpers/blob-store-contract";
import { createFakeBrowser, injectQuotaFault } from "@/tests/helpers/fake-idb";

let disarm: (() => void) | null = null;
let library: LibraryDb | null = null;
afterEach(() => {
  disarm?.();
  disarm = null;
  library?.close();
  library = null;
});

async function setup() {
  const browser = createFakeBrowser();
  library = await browser.open();
  const store = new IdbBlobStore({ library, keyRange: browser.keyRange });
  return { store, images: createWebLibraryImages(store) };
}

const png = () =>
  new File([contractImage(7) as Uint8Array<ArrayBuffer>], "shot.png", {
    type: "image/png",
  });

describe("web library images (W11)", () => {
  it("a full browser gets the web copy; other refusals keep the shared copy", () => {
    expect(webSaveFailedMessage(new BlobStoreError("quota_exceeded"))).toBe(
      QUOTA_EXCEEDED_MESSAGE,
    );
    expect(webSaveFailedMessage(new BlobStoreError("invalid_image"))).toBe(
      "Couldn't save this image (the file isn't a readable image). It wasn't added.",
    );
    expect(webSaveFailedMessage(new Error("boom"))).toContain(
      "the library couldn't write it",
    );
  });

  it("stores an upload durably and returns its asset ref", async () => {
    const { store, images } = await setup();
    const src = await images.upload("doc", png());
    const ref = parseAssetRef(src);
    expect(ref?.alg).toBe("sha256");
    const hex = (ref as { hex: string }).hex;
    expect(await store.has([hex])).toEqual([hex]);
    expect((await store.rows("doc"))[0]).toMatchObject({
      kind: "provisional",
      dropped_at: null,
    });
  });

  it("an upload into a full browser rejects with the quota copy and inserts nothing", async () => {
    const { store, images } = await setup();
    disarm = injectQuotaFault(1, "put");
    await expect(images.upload("doc", png())).rejects.toThrow(
      QUOTA_EXCEEDED_MESSAGE,
    );
    expect(await store.totals()).toEqual({ count: 0, bytes: 0 });
  });
});
