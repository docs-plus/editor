/**
 * Word `.docx` import (IM3; onboarding design §4.4), in the import worker.
 *
 * 1. **The archive is read by the hostile zip reader** (`lib/archive/zip.ts`)
 *    with Word limits: entries, declared and actual sizes, the inflate
 *    ratio, overlapping entries, CRCs. mammoth (JSZip inside, no limits,
 *    looser parsing) then reads a stored zip **rebuilt from those checked
 *    entries**, never the file.
 * 2. **mammoth** (1.13, loaded on first use: its own chunk, never in the
 *    editor or main bundle) maps Word's semantic styles to HTML.
 *    `externalFileAccess` stays off (its default; a test pins it), so a
 *    linked image or file is never read.
 * 3. Its HTML is **never parsed here**: it goes to the renderer (at most
 *    {@link MAX_DOCX_HTML_CHARS} in all) as fragments split between its
 *    top-level elements, each within the one-task caps (`packFragments`;
 *    a table past them is sliced by rows, its header row repeated while
 *    small; the slices count toward the cap),
 *    through the sanitiser and the schema parse like any HTML. Images
 *    travel beside it as bytes, for the image pipeline.
 *    Footnotes and endnotes become a superscript number and a **Notes**
 *    section; the first heading is the title.
 * 4. Comments are never imported (mammoth's default); when the file has
 *    `word/comments.xml` the report counts them.
 *
 * The worker that runs this is killed after 20 s, so a file crafted to be
 * slow is reported as "took too long to convert".
 */
import type { JSONContent } from "@tiptap/core";
import { zipSync } from "fflate";

import { readZipEntries, ZipError, type ZipLimits } from "@/lib/archive/zip";
import { sha256Hex } from "@/lib/assets/hash";
import { cleanText } from "@/lib/clean-text";

import type { DraftResult } from "./convert-document";
import { OVER_BUDGET } from "./finish";
import {
  htmlPlaceholder,
  MAX_HTML_FRAGMENTS,
  packFragments,
} from "./html-handoff";
import {
  MAX_DRAFT_HTML_CHARS,
  MAX_INLINE_IMAGE_CHARS_PER_DOC,
} from "./manifest";
import { randomToken } from "./random-token";

/**
 * A `.docx` is a few dozen entries; its text is XML, its weight images.
 * An entry over 1 MiB that inflates more than 200× is refused (§4.7).
 */
export const DOCX_ZIP_LIMITS: ZipLimits = {
  maxEntries: 2000,
  maxEntryBytes: 64 * 1024 * 1024,
  maxTotalBytes: 256 * 1024 * 1024,
  maxRatio: 200,
  ratioFloorBytes: 1024 * 1024,
};

/**
 * The HTML mammoth may hand to the renderer, in UTF-16 code units: the
 * engine's cap on any draft's HTML (it crosses to the window's thread
 * for the sanitiser and the schema parse). Images never count: they
 * travel as bytes beside it.
 */
export const MAX_DOCX_HTML_CHARS = MAX_DRAFT_HTML_CHARS;

/**
 * Word images a document may read (reviews of #363). mammoth calls
 * `convertImage` once per reference, one at a time, and every `read()` is
 * a fresh copy, so one stored image referenced 400 times was 400 copies.
 * Each read is hashed and dropped unless its bytes are new: repeats of
 * known bytes always resolve to the one copy kept. Distinct images stop
 * at the document's inline image budget ({@link MAX_DOCX_IMAGE_BYTES}),
 * and reading stops once {@link MAX_DOCX_IMAGE_READ_BYTES} were read in
 * all (repeats included); past either a reference resolves as over the
 * budget. A logo of 64 KiB can be used about 2,000 times.
 */
export const MAX_DOCX_IMAGE_BYTES = MAX_INLINE_IMAGE_CHARS_PER_DOC;
export const MAX_DOCX_IMAGE_READ_BYTES = 4 * MAX_DOCX_IMAGE_BYTES;

/** The `src` words a Word image reference can be: an index, or over budget. */
function imageWords(prefix: string) {
  return {
    image: (index: number) => `${prefix}${index}`,
    overBudget: `${prefix}${OVER_BUDGET}`,
  };
}

type MammothImageData = ArrayBuffer | Uint8Array;

/**
 * mammoth's `convertImage` for one document: identical bytes share one
 * index (posted once), within the distinct and read byte budgets.
 */
function budgetedImages(
  words: ReturnType<typeof imageWords>,
  images: Uint8Array[],
) {
  let read = 0;
  let kept = 0;
  const byHash = new Map<string, number>();
  return async (image: { read(): Promise<MammothImageData> }) => {
    if (read >= MAX_DOCX_IMAGE_READ_BYTES) return { src: words.overBudget };
    const raw = await image.read();
    const data = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
    read += data.byteLength;
    const hash = await sha256Hex(data);
    const known = byHash.get(hash);
    if (known !== undefined) return { src: words.image(known) };
    if (kept + data.byteLength > MAX_DOCX_IMAGE_BYTES)
      return { src: words.overBudget };
    kept += data.byteLength;
    // Its own buffer, so it can be transferred to the window, not copied.
    images.push(
      data.byteOffset === 0 && data.byteLength === data.buffer.byteLength
        ? data
        : data.slice(),
    );
    byHash.set(hash, images.length - 1);
    return { src: words.image(images.length - 1) };
  };
}

/** The parts of a `.docx` mammoth reads; nothing else is rebuilt for it. */
const MAMMOTH_PARTS = /^(\[Content_Types\]\.xml|_rels\/[^/]+\.rels|word\/.+)$/;

/** Word's own style names for the title (Title) and headings. */
const STYLE_MAP = [
  "p[style-name='Title'] => h1:fresh",
  "p[style-name='Subtitle'] => p:fresh",
];

type MammothImage = { read(): Promise<ArrayBuffer | Uint8Array> };

type Mammoth = {
  convertToHtml(
    input: { arrayBuffer: ArrayBuffer; buffer?: Uint8Array },
    options: {
      styleMap: string[];
      externalFileAccess?: boolean;
      convertImage?: unknown;
    },
  ): Promise<{ value: string }>;
  images: {
    imgElement(
      convert: (image: MammothImage) => Promise<{ src: string }>,
    ): unknown;
  };
};

let mammoth: Promise<Mammoth> | null = null;

function loadMammoth(): Promise<Mammoth> {
  mammoth ??= import("mammoth").then(
    (module) =>
      ((module as { default?: Mammoth }).default ?? module) as Mammoth,
    (error: unknown) => {
      mammoth = null;
      throw error;
    },
  );
  return mammoth;
}

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
};

/** The text of an HTML fragment mammoth wrote (tags dropped, entities read). */
function textOf(html: string): string {
  return cleanText(
    html
      .replace(/<[^>]*>/g, "")
      .replace(/&(amp|lt|gt|quot|#39);/g, (_m, name: string) => ENTITIES[name]),
  );
}

/**
 * Footnotes and endnotes as the design writes them (§4.2): mammoth's
 * `<sup><a href="#footnote-1" …>[1]</a></sup>` becomes `<sup>1</sup>`, and
 * its closing list gets a "Notes" heading without the back links.
 */
export function rewriteNotes(html: string): string {
  let out = html.replace(
    /<sup><a href="#(?:footnote|endnote)-[\w-]+" id="(?:footnote|endnote)-ref-[\w-]+">\[(\d+)\]<\/a><\/sup>/g,
    "<sup>$1</sup>",
  );
  out = out.replace(/ ?<a href="#(?:footnote|endnote)-ref-[\w-]+">↑<\/a>/g, "");
  let headed = false;
  out = out.replace(/<ol><li id="(?:footnote|endnote)-/g, (match) => {
    if (headed) return match;
    headed = true;
    return `<h2>Notes</h2>${match}`;
  });
  return out;
}

/** Comments in `word/comments.xml`. */
function countComments(xml: Uint8Array): number {
  const text = new TextDecoder().decode(xml);
  return text.match(/<w:comment\b/g)?.length ?? 0;
}

function fileStem(name: string): string {
  return cleanText(name.replace(/\.[^.]+$/, "")) || "Untitled";
}

/**
 * Converts a `.docx` to a draft whose body is HTML fragments for the
 * renderer. `name` is the file's base name, the title of last resort.
 */
export async function docxDraft(
  name: string,
  bytes: Uint8Array,
): Promise<DraftResult> {
  let comments = 0;
  let hasDocument = false;
  // What the pre-check inflated and checked (sizes, CRCs, limits). mammoth
  // reads a stored zip rebuilt from these, never the file itself: JSZip
  // parses archives more loosely than our reader (the last end record
  // anywhere, a directory read while signatures match, no CRC checks), so
  // a crafted file could show it entries the pre-check never saw.
  const parts: Record<string, Uint8Array> = {};
  try {
    for await (const entry of readZipEntries(bytes, DOCX_ZIP_LIMITS)) {
      if (entry.path === "word/document.xml") hasDocument = true;
      if (entry.path === "word/comments.xml")
        comments = countComments(entry.data);
      if (MAMMOTH_PARTS.test(entry.path)) parts[entry.path] = entry.data;
    }
  } catch (error) {
    const code = error instanceof ZipError ? error.code : "corrupt";
    return {
      ok: false,
      failure:
        code === "too_large" || code === "entry_too_large" || code === "bomb"
          ? "too_large"
          : "corrupt",
    };
  }
  if (!hasDocument) return { ok: false, failure: "corrupt" };

  let html: string;
  // Images leave as bytes, never as data URLs in the HTML: each `<img>`
  // names its index under a prefix no source can guess.
  const images: Uint8Array[] = [];
  const imagePrefix = `tinydocy-word-image-${randomToken()}/`;
  const words = imageWords(imagePrefix);
  try {
    const converter = await loadMammoth();
    const rebuilt = zipSync(parts, { level: 0 });
    const buffer = rebuilt.buffer as ArrayBuffer;
    const result = await converter.convertToHtml(
      // `arrayBuffer` for the browser build, `buffer` for Node's (tests).
      { arrayBuffer: buffer, buffer: rebuilt },
      {
        styleMap: STYLE_MAP,
        externalFileAccess: false,
        convertImage: converter.images.imgElement(
          budgetedImages(words, images),
        ),
      },
    );
    html = result.value;
  } catch {
    return { ok: false, failure: "corrupt" };
  }
  if (html.length > MAX_DOCX_HTML_CHARS)
    return { ok: false, failure: "too_large" };

  // The first heading is the title, as for Markdown's leading H1.
  let title = fileStem(name);
  const first = /^\s*<h1>([\s\S]*?)<\/h1>/.exec(html);
  if (first) {
    const text = textOf(first[1]);
    if (text) {
      title = text;
      html = html.slice(first[0].length);
    }
  }
  html = rewriteNotes(html);
  // A table too large for one task is sliced by rows; any other element
  // that large, a row group that large, or fragments (slices included)
  // past the HTML cap or the fragment limit make the file too large.
  const packed = html.trim()
    ? packFragments(html, {
        chars: MAX_DOCX_HTML_CHARS,
        fragments: MAX_HTML_FRAGMENTS,
      })
    : { ok: true as const, fragments: [], splitTables: 0 };
  if (!packed.ok) return { ok: false, failure: "too_large" };
  const { fragments } = packed;

  const content: JSONContent[] = [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: title }],
    },
    ...fragments.map((_, i) => ({
      type: "paragraph",
      content: [{ type: "text", text: htmlPlaceholder(i) }],
    })),
  ];
  return {
    ok: true,
    draft: {
      kind: "docx",
      json: { type: "doc", content },
      title,
      tags: [],
      createdAt: null,
      modifiedAt: null,
      lineage: null,
      savedAt: null,
      html: fragments,
      images,
      imagePrefix,
      notes: {
        noteLinks: 0,
        noteLinkExample: null,
        footnotes: (html.match(/<li id="(?:footnote|endnote)-/g) ?? []).length,
        callouts: 0,
        droppedProperties: 0,
        droppedTags: 0,
        wordComments: comments,
        splitTables: packed.splitTables,
      },
    },
  };
}
