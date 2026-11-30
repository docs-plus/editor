import { describe, expect, it } from "bun:test";

import * as Y from "yjs";

import { collectAssetRefs, imageElements } from "@/lib/assets/doc-asset-refs";

const A = "a".repeat(64);
const B = "b".repeat(64);

function image(src: string): Y.XmlElement {
  const element = new Y.XmlElement("image");
  element.setAttribute("src", src);
  return element;
}

describe("collectAssetRefs", () => {
  it("finds each sha256 image ref once, nested or not, in document order", () => {
    const doc = new Y.Doc();
    const fragment = doc.getXmlFragment("default");
    const quote = new Y.XmlElement("blockquote");
    quote.insert(0, [image(`asset:sha256-${B}`)]);
    fragment.insert(0, [
      image(`asset:sha256-${A}`),
      image("data:image/png;base64,AAAA"),
      quote,
      image(`asset:sha256-${A}`),
      image("asset:blake3-zzz"),
    ]);
    expect(collectAssetRefs(doc)).toEqual([A, B]);
    expect(imageElements(doc)).toHaveLength(5);
  });

  it("ignores other nodes and other fragments", () => {
    const doc = new Y.Doc();
    const para = new Y.XmlElement("paragraph");
    para.setAttribute("src", `asset:sha256-${A}`);
    doc.getXmlFragment("default").insert(0, [para]);
    doc.getXmlFragment("other").insert(0, [image(`asset:sha256-${B}`)]);
    expect(collectAssetRefs(doc)).toEqual([]);
  });
});
