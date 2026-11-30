"use client";

import { isSafeMediaSrc } from "@docs.plus/extension-hypermultimedia";
import type { Editor } from "@tiptap/react";
import { useEffect } from "react";

import {
  handleImageUpload,
  IMAGE_UPLOAD_LIMIT,
} from "@/components/tiptap-node/image-upload-node/upload-utils";

import type { ImageStoreHost } from "./image-store-host";

/** Event the media kit dispatches on `document` for pasted image files. */
const FILE_UPLOAD_EVENT = "editorFileUpload";

interface FileUploadDetail {
  files: File[];
  editor: Editor;
}

async function insertPastedImages(
  editor: Editor,
  files: File[],
  upload: (file: File) => Promise<string>,
  limit: number,
  onError: (error: unknown) => void,
) {
  const accepted = files
    .filter((file) => file.type.startsWith("image/"))
    .slice(0, limit);

  const results = await Promise.allSettled(
    accepted.map(async (file) => ({
      src: await upload(file),
      // The file name can leak a date or place (`IMG_2026…_home.jpg`).
      alt: "",
    })),
  );

  const images = results.flatMap((result) => {
    if (result.status === "rejected") {
      onError(result.reason);
      return [];
    }
    // Insert commands skip the kit's scheme gate (SVG and non-image data
    // URLs are rejected here), so run it before writing to the shared doc.
    // An `asset:` ref passes it: its bytes are already stored (P2.6b).
    return isSafeMediaSrc(result.value.src, { allowInlineImage: true })
      ? [{ type: "image", attrs: result.value }]
      : [];
  });

  if (images.length === 0 || editor.isDestroyed) return;
  editor.chain().focus().insertContent(images).run();
}

const logPasteError = (error: unknown) =>
  console.error("Image paste failed:", error);

/**
 * Routes image files pasted into the editor through the same upload
 * pipeline as the image upload node: the image store when the host has
 * one (`images`), else inline data URLs. Without a listener the media kit
 * drops pasted files silently.
 */
export function useMediaFileUpload(
  editor: Editor | null,
  documentId: string,
  images?: ImageStoreHost,
) {
  useEffect(() => {
    if (!editor) return;

    const upload = images
      ? (file: File) => images.upload(documentId, file)
      : handleImageUpload;
    const onError = images
      ? (error: unknown) => images.onError(error as Error)
      : logPasteError;

    const handleFileUpload = (event: Event) => {
      const { detail } = event as CustomEvent<FileUploadDetail>;
      if (detail?.editor !== editor) return;
      void insertPastedImages(
        editor,
        detail.files,
        upload,
        images?.limit ?? IMAGE_UPLOAD_LIMIT,
        onError,
      );
    };

    document.addEventListener(FILE_UPLOAD_EVENT, handleFileUpload);
    return () => {
      document.removeEventListener(FILE_UPLOAD_EVENT, handleFileUpload);
    };
  }, [editor, documentId, images]);
}
