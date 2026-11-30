/**
 * Inline (data-URL) image documents for the P2.6c migration tests: PNGs of
 * a chosen size, distinct per seed, with a text chunk the store strips.
 */
import * as Y from "yjs";

import { ascii, buildPng, pngChunk } from "@/tests/helpers/image-bytes";

/** A PNG of about `size` bytes, distinct per `n`, with a text chunk to strip. */
export function bigPng(n: number, size: number): Uint8Array<ArrayBuffer> {
  const filler = new Uint8Array(size);
  let x = n * 2654435761 + 1;
  for (let i = 0; i < size; i++) {
    x = (x * 1103515245 + 12345) >>> 0;
    filler[i] = x >>> 24;
  }
  return buildPng([
    pngChunk("tEXt", ascii(`Author\0n${n}`)),
    pngChunk("IDAT", filler),
  ]);
}

export function dataUrlOf(bytes: Uint8Array): string {
  return `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`;
}

export function imageElement(src: string): Y.XmlElement {
  const element = new Y.XmlElement("image");
  element.setAttribute("src", src);
  element.setAttribute("alt", "");
  return element;
}

/** A title heading, then one image per src, in the editor fragment. */
export function docWithImages(srcs: string[]): Y.Doc {
  const doc = new Y.Doc();
  const heading = new Y.XmlElement("heading");
  heading.insert(0, [new Y.XmlText("Pictures")]);
  doc.getXmlFragment("default").insert(0, [heading, ...srcs.map(imageElement)]);
  return doc;
}

/** Every image's src, in document order. */
export function imageSrcs(doc: Y.Doc): unknown[] {
  return doc
    .getXmlFragment("default")
    .toArray()
    .filter((node) => (node as Y.XmlElement).nodeName === "image")
    .map((node) => (node as Y.XmlElement).getAttribute("src"));
}
