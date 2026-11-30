/**
 * The desktop editor's image store (image store spec §3.2, §6.2; P2.6b):
 * `asset:` images drawn by `AssetHyperMultimediaKit` from the window's
 * `IpcBlobStore`, and picked, dropped or pasted files prepared (stripped,
 * capped, hashed) and stored durably before their node is inserted.
 * Remote images wait for the user's consent (`desktop-remote-images.ts`).
 *
 * Desktop chunk only: the public sandbox never imports it (I7).
 */

import type { ImageStoreHost } from "@/components/document-editor/image-store-host";
import { loadAssetImages } from "@/extensions/hyper-multimedia/asset-image";
import { AssetHyperMultimediaKit } from "@/extensions/hyper-multimedia/asset-kit";
import { announce } from "@/lib/announce";
import { ASSET_UPLOAD_LIMIT, MAX_ASSET_INPUT_BYTES } from "@/lib/assets/limits";
import { type BlobStore, BlobStoreError } from "@/lib/platform/blob-store";

import type { DesktopRemoteImages } from "./desktop-remote-images";

export { createDesktopRemoteImages } from "./desktop-remote-images";

/** Why a save failed, for "Couldn't save this image (…)" (spec §7). */
const SAVE_REASONS: Record<string, string> = {
  disk_full: "the disk is full",
  io_error: "the library couldn't write it",
  invalid_image: "the file isn't a readable image",
  too_large: "it is too large",
  quota_exceeded: "storage is full",
};

/** The spec §7 copy for a refused save. */
export function saveFailedMessage(error: unknown): string {
  const code = error instanceof BlobStoreError ? error.code : "io_error";
  return `Couldn't save this image (${SAVE_REASONS[code] ?? SAVE_REASONS.io_error}). It wasn't added.`;
}

/**
 * `store` should be the window's `withPendingRefs` store, so images stored
 * here (uploads and the migration) stay counted until a stored state
 * includes them.
 */
export function createDesktopImages(
  store: BlobStore,
  remoteImages?: DesktopRemoteImages,
): ImageStoreHost {
  // The view's chunk loads now, so the first image never shows its cold box.
  void loadAssetImages();
  return {
    mediaKit(docId) {
      const scope = { store, docId };
      const access = remoteImages?.access(docId) ?? null;
      return AssetHyperMultimediaKit.configure({
        assets: () => scope,
        remoteImages: () => access,
      });
    },
    remoteImages,
    async upload(docId, file, signal) {
      const { prepareImageAsset, putImageAsset } = await import(
        "@/lib/assets/prepare-image-asset"
      );
      // Its errors already carry the spec's copy (too large, SVG…).
      const prepared = await prepareImageAsset(file, { signal });
      try {
        return (await putImageAsset(store, docId, prepared)).src;
      } catch (error) {
        throw new Error(saveFailedMessage(error));
      }
    },
    watch(docId, doc, canWrite) {
      let stop: (() => void) | null = null;
      let stopped = false;
      // `store` keeps what the migration stores counted until a stored
      // state (the next compaction, or the next open) recounts it; the
      // live document is never recounted, since it may be ahead of storage.
      void import("@/lib/assets/inline-image-migration").then((migration) => {
        if (!stopped)
          stop = migration.watchInlineImages(doc, { docId, store, canWrite });
      });
      return () => {
        stopped = true;
        stop?.();
      };
    },
    maxFileBytes: MAX_ASSET_INPUT_BYTES,
    limit: ASSET_UPLOAD_LIMIT,
    onError: (error) =>
      announce(
        error instanceof Error ? error.message : saveFailedMessage(error),
      ),
  };
}
