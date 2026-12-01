/**
 * Images in a single-document export (image store spec §5.4, P2.8+). Pure
 * and dependency-free, so desktop main and the unit tests share it.
 *
 * - **Markdown:** `<name>.md` plus `<name>-images/<n>-<hex8>.<ext>`, with
 *   relative links. `n` counts images in document order from 1, `hex8` is
 *   the digest's first eight characters, and the extension follows the
 *   sniffed type, so the same document always writes the same names.
 * - **HTML:** one self-contained file; each image is a data URL.
 *
 * `rewriteAssetRefs` (`lib/assets/asset-ref.ts`) swaps the refs: the match
 * is safe because a digest has a fixed length.
 */
import type { AssetMime } from "@/lib/assets/limits";

const EXTENSIONS: Record<AssetMime, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

/** Room left in a 255-byte name for `-images` (and a little margin). */
const MAX_FOLDER_STEM = 240;

/** `3-1a2b3c4d.png`: the image's place in the document, digest and type. */
export function exportImageFileName(
  n: number,
  hex: string,
  mime: AssetMime,
): string {
  return `${n}-${hex.slice(0, 8)}.${EXTENSIONS[mime]}`;
}

/**
 * The image folder beside an exported Markdown file: `Q4 plan.md` →
 * `Q4 plan-images`. Built from the name the person saved under (already a
 * legal file name there), minus its extension.
 */
export function imageFolderName(markdownFileName: string): string {
  const dot = markdownFileName.lastIndexOf(".");
  const stem = (dot > 0 ? markdownFileName.slice(0, dot) : markdownFileName)
    .slice(0, MAX_FOLDER_STEM)
    .trim();
  return `${stem || "Untitled"}-images`;
}

/**
 * A relative link to `folder/file` for a Markdown destination: percent-
 * encoded, parentheses included, so a name like `Plan (v2)` can't end the
 * `](…)` early and spaces don't need angle brackets.
 */
export function relativeImageLink(folder: string, file: string): string {
  const encode = (part: string) =>
    encodeURIComponent(part).replace(
      /[()'!*]/g,
      (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
    );
  return `${encode(folder)}/${encode(file)}`;
}

/** `data:<mime>;base64,…` for an HTML export's image. */
export function imageDataUrl(bytes: Uint8Array, mime: AssetMime): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return `data:${mime};base64,${btoa(binary)}`;
}
