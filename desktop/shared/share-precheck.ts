/**
 * The share pre-check's one rule (P4.4d; image store spec §5.1, §7):
 * whether the images a document references stop it from going live. Main
 * enforces it on Share; the consent sheet shows the same answer first.
 *
 * Images missing on this computer never stop a share (it goes without
 * them, "Share anyway"); every other limit is the server's, from
 * `/api/info`, so a refusal mid-upload never publishes half a document.
 */
import type { ConsentImages } from "./ipc-contract";

export type PrecheckRefusal =
  /** The server isn't taking images (`HOCUS_ASSETS` not `on`). */
  | "assets_off"
  /** An image over the server's one-image cap. */
  | "over_image"
  /** More images than a live document may hold. */
  | "over_count"
  /** More image bytes than a live document may hold. */
  | "over_bytes";

export function precheckRefusal(images: ConsentImages): PrecheckRefusal | null {
  const shared = images.count - images.missing;
  if (shared === 0) return null;
  if (images.mode !== "on") return "assets_off";
  if (images.overLimit > 0) return "over_image";
  if (shared > images.maxShareAssets) return "over_count";
  if (images.bytes > images.maxShareAssetBytes) return "over_bytes";
  return null;
}
