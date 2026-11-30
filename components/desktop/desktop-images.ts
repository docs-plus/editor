/**
 * The desktop editor's image store (image store spec §3.2, §6.2; P2.6b):
 * the shared store host (`store-images.ts`) over the window's
 * `IpcBlobStore`. Remote images wait for the user's consent
 * (`desktop-remote-images.ts`).
 *
 * Desktop chunk only: the public sandbox never imports it (I7).
 */

import type { ImageStoreHost } from "@/components/document-editor/image-store-host";
import {
  createStoreImages,
  saveFailedMessage,
} from "@/components/document-editor/store-images";
import type { BlobStore } from "@/lib/platform/blob-store";

import type { DesktopRemoteImages } from "./desktop-remote-images";

export { saveFailedMessage } from "@/components/document-editor/store-images";

export { createDesktopRemoteImages } from "./desktop-remote-images";

/**
 * `store` should be the window's `withPendingRefs` store, so images stored
 * here (uploads and the migration) stay counted until a stored state
 * includes them.
 */
export function createDesktopImages(
  store: BlobStore,
  remoteImages?: DesktopRemoteImages,
): ImageStoreHost {
  return createStoreImages(store, saveFailedMessage, remoteImages);
}
