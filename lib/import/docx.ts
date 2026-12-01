/**
 * Word `.docx` import (IM3; onboarding design §4.4), in the import worker.
 *
 * 1. **The archive is checked first** by the hostile zip reader
 *    (`lib/archive/zip.ts`) with Word limits: entries, declared and actual
 *    sizes, the inflate ratio, overlapping entries, CRCs. mammoth unzips
 *    with JSZip, which has no such limits, so it only ever sees an archive
 *    that already inflated within them.
 * 2. **mammoth** (1.13, loaded on first use: its own chunk, never in the
 *    editor or main bundle) maps Word's semantic styles to HTML.
 *    `externalFileAccess` stays off (its default; a test pins it), so a
 *    linked image or file is never read.
 * 3. Its HTML is **never parsed here**: it goes to the renderer as one
 *    fragment, through the sanitiser and the schema parse like any HTML.
 *    Footnotes and endnotes become a superscript number and a **Notes**
 *    section; the first heading is the title.
 * 4. Comments are never imported (mammoth's default); when the file has
 *    `word/comments.xml` the report counts them.
 *
 * The worker that runs this is killed after 20 s, so a file crafted to be
 * slow is reported as "took too long to convert".
 */
import type { JSONContent } from "@tiptap/core";

import { readZipEntries, ZipError, type ZipLimits } from "@/lib/archive/zip";
import { cleanText } from "@/lib/clean-text";

import type { DraftResult } from "./convert-document";
import { htmlPlaceholder } from "./html-handoff";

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

/** Word's own style names for the title (Title) and headings. */
const STYLE_MAP = [
  "p[style-name='Title'] => h1:fresh",
  "p[style-name='Subtitle'] => p:fresh",
];

type Mammoth = {
  convertToHtml(
    input: { arrayBuffer: ArrayBuffer; buffer?: Uint8Array },
    options: { styleMap: string[]; externalFileAccess?: boolean },
  ): Promise<{ value: string }>;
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
 * Converts a `.docx` to a draft whose body is one HTML fragment for the
 * renderer. `name` is the file's base name, the title of last resort.
 */
export async function docxDraft(
  name: string,
  bytes: Uint8Array,
): Promise<DraftResult> {
  let comments = 0;
  let hasDocument = false;
  try {
    for await (const entry of readZipEntries(bytes, DOCX_ZIP_LIMITS)) {
      if (entry.path === "word/document.xml") hasDocument = true;
      if (entry.path === "word/comments.xml")
        comments = countComments(entry.data);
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
  try {
    const converter = await loadMammoth();
    const buffer = bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength,
    ) as ArrayBuffer;
    const result = await converter.convertToHtml(
      // `arrayBuffer` for the browser build, `buffer` for Node's (tests).
      { arrayBuffer: buffer, buffer: new Uint8Array(buffer) },
      { styleMap: STYLE_MAP, externalFileAccess: false },
    );
    html = result.value;
  } catch {
    return { ok: false, failure: "corrupt" };
  }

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

  const content: JSONContent[] = [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: title }],
    },
  ];
  if (html.trim())
    content.push({
      type: "paragraph",
      content: [{ type: "text", text: htmlPlaceholder(0) }],
    });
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
      html: html.trim() ? [html] : [],
      notes: {
        noteLinks: 0,
        noteLinkExample: null,
        footnotes: (html.match(/<li id="(?:footnote|endnote)-/g) ?? []).length,
        callouts: 0,
        droppedProperties: 0,
        droppedTags: 0,
        wordComments: comments,
      },
    },
  };
}
