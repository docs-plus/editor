/**
 * The image refs a document's current state holds (image store spec §3.4):
 * the renderer is the only reader of the Y.Doc (architecture §5.1), so it
 * walks the editor fragment for `image` elements and hands the full set to
 * `BlobStore.recount` at every compaction and close.
 *
 * Pure Yjs: no editor, so it runs on a session's document before it binds,
 * after it closes, or headless.
 */
import type * as Y from "yjs";

import { type AssetHex, parseAssetRef } from "@/lib/assets/asset-ref";
import { EDITOR_FRAGMENT_NAME } from "@/lib/yjs-mark-migration";

/** Every `image` element's `src`, in document order. */
export function imageElements(
  doc: Y.Doc,
): Array<{ element: Y.XmlElement; src: unknown }> {
  const found: Array<{ element: Y.XmlElement; src: unknown }> = [];
  const walker = doc
    .getXmlFragment(EDITOR_FRAGMENT_NAME)
    .createTreeWalker((node) => (node as Y.XmlElement).nodeName === "image");
  for (const node of walker) {
    const element = node as Y.XmlElement;
    found.push({ element, src: element.getAttribute("src") });
  }
  return found;
}

/** Each sha256 digest an image references, once, in document order. */
export function collectAssetRefs(doc: Y.Doc): AssetHex[] {
  const seen = new Set<AssetHex>();
  for (const { src } of imageElements(doc)) {
    const ref = parseAssetRef(src);
    if (ref?.alg === "sha256") seen.add(ref.hex);
  }
  return [...seen];
}
