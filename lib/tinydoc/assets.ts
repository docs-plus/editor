/**
 * The images a `.tinydoc` carries (image store spec §5.4, P2.8+): the
 * reader's half of `encodeTinydoc`'s `assets`. Every header entry is
 * checked against the bytes that follow the state: the lengths must add up
 * exactly, and each asset must be a SHA-256 the build knows, the right
 * size, a stored image type (magic bytes, the same check `BlobStore.put`
 * makes) and hash to its digest. One that fails is **dropped**, never
 * guessed at: its `asset:` image then shows as missing. A file whose
 * lengths don't add up keeps none of its images.
 *
 * Pure apart from Web Crypto, so the desktop main process, the storage
 * worker's tests and the web library share it.
 */
import { isAssetHex } from "@/lib/assets/asset-ref";
import { sha256Hex } from "@/lib/assets/hash";
import { MAX_ASSET_BYTES } from "@/lib/assets/limits";
import { checkImageBytes } from "@/lib/assets/sniff";

import type { TinydocAssetInput, TinydocFile } from "./format";

export type TinydocAssets = {
  /** Verified images, in header order, each digest once. */
  assets: TinydocAssetInput[];
  /** Header entries left out: a mismatch, an unknown algorithm, a bad type. */
  dropped: number;
};

const SHA256_HASH = /^sha256-([0-9a-f]{64})$/;

/**
 * The verified images of a decoded `.tinydoc`. A backup's `"external"`
 * assets live in a sibling folder, so this returns none for it.
 */
export async function readTinydocAssets(
  file: TinydocFile,
): Promise<TinydocAssets> {
  const { assets: listed } = file.header;
  if (listed === "external" || listed.length === 0)
    return { assets: [], dropped: 0 };
  let total = 0;
  for (const entry of listed) total += entry.size;
  if (total !== file.assetBytes.byteLength)
    return { assets: [], dropped: listed.length };
  const assets: TinydocAssetInput[] = [];
  const seen = new Set<string>();
  let dropped = 0;
  let at = 0;
  for (const entry of listed) {
    const bytes = file.assetBytes.subarray(at, at + entry.size);
    at += entry.size;
    const hex = SHA256_HASH.exec(entry.hash)?.[1];
    if (
      !hex ||
      !isAssetHex(hex) ||
      seen.has(hex) ||
      bytes.byteLength === 0 ||
      bytes.byteLength > MAX_ASSET_BYTES
    ) {
      dropped += 1;
      continue;
    }
    const check = checkImageBytes(bytes, entry.mime);
    if (!check.ok || (await sha256Hex(bytes)) !== hex) {
      dropped += 1;
      continue;
    }
    seen.add(hex);
    assets.push({ hex, mime: check.mime, bytes: bytes.slice() });
  }
  return { assets, dropped };
}
