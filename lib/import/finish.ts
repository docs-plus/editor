/**
 * Finishes an import draft on the renderer thread (IM1; onboarding design
 * §4.6): the part of conversion that needs a DOM or the import set.
 *
 * 1. HTML placeholders become sanitised schema blocks (`htmlToBlocks`).
 * 2. Images: `https` sources stay; a raster `data:` source (Word's
 *    images, or inline in Markdown) goes through the image pipeline; a relative path or
 *    an `![[embed]]` is resolved inside the import set (`resolveImage`),
 *    run through the image pipeline and stored inline as a raster data
 *    URL (the library moves it to the image store when the document is
 *    first opened, `inline-image-migration.ts`). One that isn't in the set
 *    becomes the line *Image not found: x.png*; one that can't be read,
 *    or that would take the document past its image budget, gets a line
 *    saying so.
 * 3. The rest runs in the import worker (`encode-draft.ts`): marks from
 *    the pre-pass sentinels, filtered addresses, heading ids and a fresh
 *    Y.Doc, as single-file import does.
 *
 * Both steps here are bounded: the worker caps the HTML and the draft
 * (`convert-document.ts`), and the engine caps each document's images.
 * The splice parses one fragment per task (each within the
 * `MAX_HTML_FRAGMENT_*` caps) and yields to the window between fragments
 * once 8 ms have passed, so the window keeps answering input.
 */
import type { JSONContent } from "@tiptap/core";

import { cleanText } from "@/lib/clean-text";

import type { DocumentDraft } from "./convert-document";
import {
  type EncodedDocument,
  type EncodeResult,
  encodeDraftJson,
} from "./encode-draft";
import { fragmentTooLarge, placeholderIndex } from "./html-handoff";
import { EMBED_SCHEME } from "./markdown-prepass";

export type ImageResolution =
  | { ok: true; src: string }
  /**
   * `missing`: not in the import set; `failed`: not a usable image;
   * `over_budget`: past the document's inline image budget.
   */
  | { ok: false; reason: "missing" | "failed" | "over_budget" };

export type FinishDeps = {
  /** Sanitised blocks for an HTML fragment (renderer: `htmlToBlocks`). */
  htmlToBlocks?: (html: string) => JSONContent[];
  /** A stored source for an image reference, relative to the note. */
  resolveImage?: (src: string) => Promise<ImageResolution>;
  /** An image that travelled as bytes (a Word file's), through the pipeline. */
  prepareImageBytes?: (bytes: Uint8Array) => Promise<ImageResolution>;
  /**
   * The last step, finished JSON to a state: the import worker's
   * `encodeDocument` in the app (never the window's thread); in-thread
   * when absent (tests).
   */
  encode?: (json: JSONContent, title: string) => Promise<EncodeResult>;
};

export type FinishedDocument = EncodedDocument & {
  imagesMissing: number;
  imagesFailed: number;
  imagesOverBudget: number;
};

/** An encode failure, as the engine reads errors (`code`). */
export class FinishError extends Error {
  constructor(readonly code: "corrupt" | "import_too_large") {
    super(code);
  }
}

const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp);base64,/i;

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

/** How long the splice may hold the window's thread before it yields. */
const SLICE_MS = 8;

/** The next task: `scheduler.yield()` where there is one, else a timer. */
function nextTask(): Promise<void> {
  const scheduler = (
    globalThis as { scheduler?: { yield?: () => Promise<void> } }
  ).scheduler;
  if (typeof scheduler?.yield === "function") return scheduler.yield();
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function spliceHtml(
  doc: JSONContent,
  html: readonly string[],
  toBlocks: FinishDeps["htmlToBlocks"],
): Promise<JSONContent> {
  if (html.length === 0) return doc;
  const content: JSONContent[] = [];
  let sliceStart = performance.now();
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
    // The worker refuses these; a draft from elsewhere is checked too.
    if (fragmentTooLarge(html[index]))
      throw new FinishError("import_too_large");
    if (performance.now() - sliceStart > SLICE_MS) {
      await nextTask();
      sliceStart = performance.now();
    }
    // Without a sanitiser (never in the app), the fragment is dropped.
    if (toBlocks) content.push(...toBlocks(html[index]));
  }
  return { ...doc, content };
}

const MARKER: Record<"missing" | "failed" | "over_budget", string> = {
  missing: "Image not found",
  failed: "Image couldn't be read",
  over_budget: "Image left out (this document's images are over the limit)",
};

/** The italic line that marks where an image wasn't imported, and why. */
function markerLine(label: string, reason: keyof typeof MARKER): JSONContent {
  return {
    type: "paragraph",
    content: [
      {
        type: "text",
        text: `${MARKER[reason]}: ${label}`,
        marks: [{ type: "italic" }],
      },
    ],
  };
}

async function resolveImages(
  node: JSONContent,
  resolve: FinishDeps["resolveImage"],
  counts: { missing: number; failed: number; over_budget: number },
): Promise<JSONContent> {
  if (node.type === "image") {
    const src =
      typeof node.attrs?.src === "string" ? node.attrs.src.trim() : "";
    // Remote images stay as they are (never fetched); inline ones and
    // ones in the import set go through the image pipeline.
    if (!DATA_IMAGE.test(src) && !isLocalImageSource(src)) return node;
    if (DATA_IMAGE.test(src) && !resolve) return node;
    const resolved = resolve
      ? await resolve(src)
      : ({ ok: false, reason: "missing" } as const);
    if (resolved.ok)
      return { ...node, attrs: { ...node.attrs, src: resolved.src } };
    counts[resolved.reason] += 1;
    return markerLine(imageLabel(src), resolved.reason);
  }
  if (!node.content) return node;
  const content: JSONContent[] = [];
  for (const child of node.content)
    content.push(await resolveImages(child, resolve, counts));
  return { ...node, content };
}

/** A Word image reference past its document's read budget (`docx.ts`). */
export const OVER_BUDGET = "over-budget";

/**
 * How the draft's image sources resolve: its own images (bytes beside the
 * HTML, named by its random prefix) first, then the import set.
 */
function resolverFor(
  draft: DocumentDraft,
  deps: FinishDeps,
): FinishDeps["resolveImage"] {
  const { images, imagePrefix } = draft;
  if (!imagePrefix) return deps.resolveImage;
  return async (src) => {
    if (!src.startsWith(imagePrefix))
      return deps.resolveImage
        ? deps.resolveImage(src)
        : { ok: false, reason: "missing" };
    const word = src.slice(imagePrefix.length);
    if (word === OVER_BUDGET) return { ok: false, reason: "over_budget" };
    const bytes = images?.[Number(word)];
    if (!bytes) return { ok: false, reason: "missing" };
    return deps.prepareImageBytes
      ? deps.prepareImageBytes(bytes)
      : { ok: false, reason: "failed" };
  };
}

/** The draft as a stored document. Throws when it doesn't fit the schema. */
export async function finishDraft(
  draft: DocumentDraft,
  deps: FinishDeps = {},
): Promise<FinishedDocument> {
  const counts = { missing: 0, failed: 0, over_budget: 0 };
  let json = await spliceHtml(draft.json, draft.html, deps.htmlToBlocks);
  json = await resolveImages(json, resolverFor(draft, deps), counts);
  const encode =
    deps.encode ??
    (async (doc: JSONContent, title: string) => encodeDraftJson(doc, title));
  const encoded = await encode(json, draft.title);
  if (!encoded.ok)
    throw new FinishError(
      encoded.failure === "too_large" ? "import_too_large" : "corrupt",
    );
  return {
    ...encoded.doc,
    imagesMissing: counts.missing,
    imagesFailed: counts.failed,
    imagesOverBudget: counts.over_budget,
  };
}
