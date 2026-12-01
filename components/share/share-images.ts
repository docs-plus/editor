/**
 * The `/s/` view's image host (image store P4.3+): `asset:` images drawn by
 * `AssetHyperMultimediaKit` from the share's verified, cached
 * `ShareBlobStore`. The view reads only: picking, dropping or pasting an
 * image says why it wasn't added (uploads need the server's asset store,
 * S-A1, and the share flow, P4.4+).
 */
import type { ImageStoreHost } from "@/components/document-editor/image-store-host";
import { loadAssetImages } from "@/extensions/hyper-multimedia/asset-image";
import { AssetHyperMultimediaKit } from "@/extensions/hyper-multimedia/asset-kit";
import { announce } from "@/lib/announce";
import { ASSET_UPLOAD_LIMIT, MAX_ASSET_INPUT_BYTES } from "@/lib/assets/limits";
import type { BlobStore } from "@/lib/platform/blob-store";

export const SHARE_UPLOAD_REFUSED =
  "Images can't be added to a shared document in the browser yet.";

export function createShareImages(store: BlobStore): ImageStoreHost {
  void loadAssetImages();
  return {
    mediaKit(docId) {
      const scope = { store, docId };
      return AssetHyperMultimediaKit.configure({ assets: () => scope });
    },
    upload: async () => {
      throw new Error(SHARE_UPLOAD_REFUSED);
    },
    // Nothing to migrate: the view never writes images.
    watch: () => () => {},
    maxFileBytes: MAX_ASSET_INPUT_BYTES,
    limit: ASSET_UPLOAD_LIMIT,
    onError: (error) =>
      announce(error instanceof Error ? error.message : SHARE_UPLOAD_REFUSED),
  };
}
