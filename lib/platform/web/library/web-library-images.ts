/**
 * The web library editor's image store (image store spec §3.3; W11): the
 * shared store host (`store-images.ts`) over the tab's `IdbBlobStore`, with
 * the web's own copy for a full browser (spec §7: "Your browser is out of
 * space for TinyDocy…"). The library root (W4) builds it with
 * `withPendingRefs(new IdbBlobStore(…))`, and passes the same store's
 * `recountStoredStates` to the session (§3.4).
 *
 * Library chunk only, in the library folder that nothing in the web app
 * imports while the library is dark: the public sandbox keeps inline
 * images (D18, I7).
 */

import type { ImageStoreHost } from "@/components/document-editor/image-store-host";
import {
  createStoreImages,
  saveFailedMessage,
} from "@/components/document-editor/store-images";
import { type BlobStore, BlobStoreError } from "@/lib/platform/blob-store";

import { QUOTA_EXCEEDED_MESSAGE } from "./idb-blob-store";

/** The toast for a refused save in the web library. */
export function webSaveFailedMessage(error: unknown): string {
  return error instanceof BlobStoreError && error.code === "quota_exceeded"
    ? QUOTA_EXCEEDED_MESSAGE
    : saveFailedMessage(error);
}

export function createWebLibraryImages(store: BlobStore): ImageStoreHost {
  return createStoreImages(store, webSaveFailedMessage);
}
