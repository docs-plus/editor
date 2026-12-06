/**
 * An `ImageStoreHost` over any `BlobStore` (image store spec §3, §6; P2.6b,
 * W11): `asset:` images drawn by `AssetHyperMultimediaKit` from `store`, and
 * picked, dropped or pasted files prepared (stripped, capped, hashed) and
 * stored durably before their node is inserted. Desktop wraps it around
 * its `IpcBlobStore` (`components/desktop/desktop-images.ts`), with remote
 * images behind each document's consent, the web library around
 * `IdbBlobStore` (`lib/platform/web/library/web-library-images.ts`).
 *
 * Host chunks only: the public sandbox never imports it (I7), so its
 * editor chunk carries none of the image store.
 */

import type {
  ImageStoreHost,
  RemoteImagesHost,
} from "@/components/document-editor/image-store-host";
import { loadAssetImages } from "@/extensions/hyper-multimedia/asset-image";
import { AssetHyperMultimediaKit } from "@/extensions/hyper-multimedia/asset-kit";
import type { RemoteImageAccess } from "@/extensions/hyper-multimedia/remote-media-gate";
import { withXLinkCard } from "@/extensions/hyper-multimedia/x-link-card";
import { announce } from "@/lib/announce";
import { ASSET_UPLOAD_LIMIT, MAX_ASSET_INPUT_BYTES } from "@/lib/assets/limits";
import { type BlobStore, BlobStoreError } from "@/lib/platform/blob-store";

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

/** Remote images and each document's gate (desktop, OF2 follow-up). */
export interface GatedRemoteImages extends RemoteImagesHost {
  /** The gate's access for `docId` (one object per document). */
  access(docId: string): RemoteImageAccess;
}

/**
 * `store` should be the window's `withPendingRefs` store, so images stored
 * here (uploads and the migration) stay counted until a stored state
 * includes them. `failedMessage` turns a refused `put` into the toast.
 * Without `remoteImages`, remote images stay behind their placeholder.
 */
export function createStoreImages(
  store: BlobStore,
  failedMessage: (error: unknown) => string = saveFailedMessage,
  remoteImages?: GatedRemoteImages,
): ImageStoreHost {
  // The view's chunk loads now, so the first image never shows its cold box.
  void loadAssetImages();
  return {
    mediaKit(docId) {
      const scope = { store, docId };
      const access = remoteImages?.access(docId) ?? null;
      return AssetHyperMultimediaKit.configure({
        assets: () => scope,
        // Library documents never load X's script: desktop runs none, and
        // My documents' CSP blocks it (web library §5.5). Imported here, a
        // library host, so only library and desktop builds carry the card.
        drawX: withXLinkCard,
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
        throw new Error(failedMessage(error));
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
      announce(error instanceof Error ? error.message : failedMessage(error)),
  };
}
