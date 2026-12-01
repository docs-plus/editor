/**
 * Browser entry for `image-store-idb.spec.ts` (W11): the web library's
 * `IdbBlobStore` on the browser's real IndexedDB, with the app's asset
 * resolver and object-URL cache, bundled by the spec with `Bun.build` and
 * served from a route, so it runs in a real engine without the app (the
 * library route is W4's).
 */

import { assetResolver } from "@/lib/assets/asset-resolver";
import { IdbBlobStore } from "@/lib/platform/web/library/idb-blob-store";
import { openLibraryDb } from "@/lib/platform/web/library/library-db";
import { webSaveFailedMessage } from "@/lib/platform/web/library/web-library-images";

type PutResult = { ok: true; hex: string } | { ok: false; message: string };

declare global {
  interface Window {
    __blobs: {
      /** Makes a `side`×`side` PNG of noise in the page and stores it. */
      put(side: number): Promise<PutResult>;
      has(hexes: string[]): Promise<string[]>;
      totals(): Promise<{ count: number; bytes: number }>;
      /** The `doc_blobs` rows of the harness's document. */
      rows(): Promise<unknown[]>;
      /** Draws `hex` through the resolver; resolves with the natural width. */
      render(hex: string): Promise<number>;
      /** Removes every rendered image and destroys the "editor". */
      teardown(): void;
      urls(): { created: number; revoked: number };
    };
  }
}

const libraryPromise = openLibraryDb();
const store = new IdbBlobStore({ library: libraryPromise });

let created = 0;
let revoked = 0;
const createUrl = URL.createObjectURL.bind(URL);
const revokeUrl = URL.revokeObjectURL.bind(URL);
URL.createObjectURL = (blob) => {
  created += 1;
  return createUrl(blob as Blob);
};
URL.revokeObjectURL = (url) => {
  revoked += 1;
  revokeUrl(url);
};

const destroyListeners: (() => void)[] = [];
assetResolver.track({
  on: (_event, listener) => destroyListeners.push(listener),
});
const views: AbortController[] = [];

async function noisePng(side: number): Promise<Uint8Array> {
  const canvas = document.createElement("canvas");
  canvas.width = side;
  canvas.height = side;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2d context");
  const image = context.createImageData(side, side);
  // Random noise, so the PNG barely compresses (about 4 B a pixel).
  for (let i = 0; i < image.data.length; i += 65_536) {
    crypto.getRandomValues(image.data.subarray(i, i + 65_536));
  }
  for (let i = 3; i < image.data.length; i += 4) image.data[i] = 255;
  context.putImageData(image, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/png"),
  );
  if (!blob) throw new Error("no PNG");
  return new Uint8Array(await blob.arrayBuffer());
}

window.__blobs = {
  async put(side) {
    try {
      const { hex } = await store.put("doc", await noisePng(side), "image/png");
      return { ok: true, hex };
    } catch (error) {
      return { ok: false, message: webSaveFailedMessage(error) };
    }
  },
  has: (hexes) => store.has(hexes),
  totals: () => store.totals(),
  rows: () => store.rows("doc"),
  async render(hex) {
    const controller = new AbortController();
    views.push(controller);
    const url = await assetResolver.load(
      { store, docId: "doc" },
      hex,
      controller.signal,
    );
    if (!url) return -1;
    const img = document.createElement("img");
    img.src = url;
    document.body.append(img);
    await img.decode();
    return img.naturalWidth;
  },
  teardown() {
    for (const view of views.splice(0)) view.abort();
    for (const img of document.querySelectorAll("img")) img.remove();
    for (const listener of destroyListeners) listener();
  },
  urls: () => ({ created, revoked }),
};
