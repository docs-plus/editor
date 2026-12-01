/**
 * Finishes an import draft on the renderer thread (IM1; onboarding design
 * §4.6): the part of conversion that needs a DOM or the import set.
 *
 * 1. HTML placeholders become sanitised schema blocks (`htmlToBlocks`).
 * 2. Images: `https` and raster `data:` sources stay; a relative path or
 *    an `![[embed]]` is resolved inside the import set (`resolveImage`),
 *    run through the image pipeline and stored inline as a raster data
 *    URL (the library moves it to the image store when the document is
 *    first opened, `inline-image-migration.ts`). One that isn't in the set
 *    becomes the line *Image not found: x.png*.
 * 3. Pre-pass sentinels become highlight and superscript marks.
 * 4. Addresses filtered, heading ids given, then a fresh Y.Doc encoded:
 *    the same end as single-file import (`single-file.ts`).
 */
import type { JSONContent } from "@tiptap/core";
import * as Y from "yjs";

import { cleanText } from "@/lib/clean-text";
import { DOC_SCHEMA } from "@/lib/doc-migrations";
import { jsonToYDoc } from "@/lib/headless/headless-schema";

import type { DocumentDraft } from "./convert-document";
import { placeholderIndex } from "./html-handoff";
import { applyImportMarks, EMBED_SCHEME } from "./markdown-prepass";
import { assignHeadingIds, filterAddresses } from "./single-file";

export type ImageResolution =
  | { ok: true; src: string }
  /** Not in the import set. */
  | { ok: false; reason: "missing" | "failed" };

export type FinishDeps = {
  /** Sanitised blocks for an HTML fragment (renderer: `htmlToBlocks`). */
  htmlToBlocks?: (html: string) => JSONContent[];
  /** A stored source for an image reference, relative to the note. */
  resolveImage?: (src: string) => Promise<ImageResolution>;
};

export type FinishedDocument = {
  title: string;
  state: Uint8Array;
  schema: number;
  removedLinks: number;
  removedMedia: number;
  imagesMissing: number;
  imagesFailed: number;
};

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const KEPT_IMAGE = /^(https:|data:image\/(png|jpeg|gif|webp);base64,)/i;

/** An image source the engine resolves inside the import set. */
export function isLocalImageSource(src: string): boolean {
  if (src.startsWith(EMBED_SCHEME)) return true;
  return src !== "" && !SCHEME.test(src) && !src.startsWith("//");
}

/** The name shown for a missing image: its last path segment. */
export function imageLabel(src: string): string {
  const raw = src.startsWith(EMBED_SCHEME)
    ? src.slice(EMBED_SCHEME.length)
    : src;
  let decoded = raw;
  try {
    decoded = decodeURIComponent(raw);
  } catch {
    // Keep it as written.
  }
  return cleanText(decoded.split(/[\\/]/).pop() ?? "") || "image";
}

function spliceHtml(
  doc: JSONContent,
  html: readonly string[],
  toBlocks: FinishDeps["htmlToBlocks"],
): JSONContent {
  if (html.length === 0) return doc;
  const content: JSONContent[] = [];
  for (const block of doc.content ?? []) {
    const only = block.type === "paragraph" ? block.content : undefined;
    const index =
      only?.length === 1 && only[0].type === "text"
        ? placeholderIndex(only[0].text ?? "")
        : null;
    if (index === null || index >= html.length) {
      content.push(block);
      continue;
    }
    // Without a sanitiser (never in the app), the fragment is dropped.
    if (toBlocks) content.push(...toBlocks(html[index]));
  }
  return { ...doc, content };
}

function missingLine(label: string): JSONContent {
  return {
    type: "paragraph",
    content: [
      {
        type: "text",
        text: `Image not found: ${label}`,
        marks: [{ type: "italic" }],
      },
    ],
  };
}

async function resolveImages(
  node: JSONContent,
  resolve: FinishDeps["resolveImage"],
  counts: { missing: number; failed: number },
): Promise<JSONContent> {
  if (node.type === "image") {
    const src =
      typeof node.attrs?.src === "string" ? node.attrs.src.trim() : "";
    if (KEPT_IMAGE.test(src) || !isLocalImageSource(src)) return node;
    const resolved = resolve
      ? await resolve(src)
      : ({ ok: false, reason: "missing" } as const);
    if (resolved.ok)
      return { ...node, attrs: { ...node.attrs, src: resolved.src } };
    if (resolved.reason === "failed") counts.failed += 1;
    else counts.missing += 1;
    return missingLine(imageLabel(src));
  }
  if (!node.content) return node;
  const content: JSONContent[] = [];
  for (const child of node.content)
    content.push(await resolveImages(child, resolve, counts));
  return { ...node, content };
}

function titleOf(doc: JSONContent): string {
  const first = doc.content?.[0];
  if (first?.type !== "heading") return "";
  return cleanText(
    (first.content ?? [])
      .map((child) => (child.type === "hardBreak" ? " " : (child.text ?? "")))
      .join(""),
  );
}

/** The draft as a stored document. Throws when it doesn't fit the schema. */
export async function finishDraft(
  draft: DocumentDraft,
  deps: FinishDeps = {},
): Promise<FinishedDocument> {
  const counts = { missing: 0, failed: 0 };
  let json = spliceHtml(draft.json, draft.html, deps.htmlToBlocks);
  json = await resolveImages(json, deps.resolveImage, counts);
  json = applyImportMarks(json);
  const filtered = filterAddresses(json);
  const doc = assignHeadingIds(filtered.doc);
  const ydoc = jsonToYDoc(doc);
  try {
    return {
      title: draft.title || titleOf(doc),
      state: Y.encodeStateAsUpdate(ydoc),
      schema: DOC_SCHEMA,
      removedLinks: filtered.removedLinks,
      removedMedia: filtered.removedMedia,
      imagesMissing: counts.missing,
      imagesFailed: counts.failed,
    };
  } finally {
    ydoc.destroy();
  }
}
