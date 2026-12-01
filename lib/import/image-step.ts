/**
 * The import engine's image step (onboarding design §4.7 "Huge or hostile
 * images"): an image file from the import set, through the image-store
 * pipeline (`prepareImageAsset`: magic-byte type check, no SVG, ≤ 20 MiB
 * in, ≤ 40 MP decoded, ≤ 2 MiB / 2560 px out, metadata stripped), as a
 * raster data URL for the document's image node.
 *
 * The data URL is the document's own copy until the library moves it to
 * the image store (desktop: when the document first opens,
 * `inline-image-migration.ts`), because an image can only be stored for a
 * document that exists. Renderer only (the encoder needs a canvas).
 */
import { prepareImageAsset } from "@/lib/assets/prepare-image-asset";
import { sniffImageType } from "@/lib/assets/sniff";

function toBase64(bytes: Uint8Array): string {
  let binary = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK)
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  return btoa(binary);
}

/** Throws (with a message safe to show) when the bytes aren't a usable image. */
export async function prepareImportImage(bytes: Uint8Array): Promise<string> {
  const mime = sniffImageType(bytes);
  if (!mime) throw new Error("not an image");
  const prepared = await prepareImageAsset(
    new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }),
  );
  return `data:${prepared.mime};base64,${toBase64(prepared.bytes)}`;
}
