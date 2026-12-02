/**
 * The import engine's per-file conversion (IM1; onboarding design §4.2,
 * §4.6), run in the import worker: bytes become a **draft**, ProseMirror
 * JSON plus metadata, that the renderer finishes (`finish.ts`): it splices
 * in sanitised HTML, resolves images inside the import set, and encodes a
 * fresh Y.Doc. Nothing here needs a DOM.
 *
 * - Markdown: front matter, then the pre-pass (footnotes, highlights,
 *   callouts, links between notes, inline tags), then raw HTML handed
 *   over as placeholders, then `@tiptap/markdown`.
 * - `.txt`: one paragraph per block of lines, the file name as title.
 * - `.tinydoc`: decoded, guarded and migrated (`readTinydoc`).
 *
 * Caps are the single-file import's (`maxBytesFor`); the worker that runs
 * this is killed after 20 s (`convert-client.ts`).
 */
import type { JSONContent } from "@tiptap/core";

import { createLinearMarked } from "@/extensions/markdown-linear";
import { cleanText } from "@/lib/clean-text";
import {
  importMarkdown,
  TAG_MAX_LENGTH,
  TAGS_PER_DOCUMENT,
} from "@/lib/headless/markdown-import";

import { DraftTooLargeError, handOffHtml } from "./html-handoff";
import {
  entryKindOf,
  MAX_BYTES_BY_KIND,
  MAX_DRAFT_JSON_CHARS,
} from "./manifest";
import { prepassMarkdown } from "./markdown-prepass";
import {
  type ImportFailure,
  type ImportKind,
  importKindOf,
  maxBytesFor,
  readTinydoc,
  textToJSON,
} from "./single-file";

/** What changed on the way in, counted for the report (§5.2). */
export type DraftNotes = {
  noteLinks: number;
  noteLinkExample: string | null;
  footnotes: number;
  callouts: number;
  /** Front matter properties other than title, tags and dates. */
  droppedProperties: number;
  /** Tags over the length or count limit. */
  droppedTags: number;
  /** Comments in a Word file, never imported (§4.4). */
  wordComments: number;
  /** Tables too long for one task, sliced by rows into several. */
  splitTables: number;
};

export type DocumentDraft = {
  kind: ImportKind | "docx";
  /** Title-first JSON; may hold pre-pass sentinels and HTML placeholders. */
  json: JSONContent;
  title: string;
  tags: string[];
  createdAt: number | null;
  modifiedAt: number | null;
  lineage: string | null;
  savedAt: number | null;
  /** HTML fragments for the placeholders, in order (renderer sanitises). */
  html: string[];
  /**
   * Images that travel beside the HTML as bytes (a Word file's), named in
   * it as `imagePrefix` + index; the renderer runs them through the image
   * pipeline.
   */
  images?: Uint8Array[];
  imagePrefix?: string;
  notes: DraftNotes;
};

export type DraftResult =
  | { ok: true; draft: DocumentDraft }
  | { ok: false; failure: ImportFailure };

const NO_NOTES: DraftNotes = {
  noteLinks: 0,
  noteLinkExample: null,
  footnotes: 0,
  callouts: 0,
  droppedProperties: 0,
  droppedTags: 0,
  wordComments: 0,
  splitTables: 0,
};

const SENTINEL_CHARS = /[\uE000-\uE005]/g;

function decodeText(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Front matter tags first, then inline tags, within the library limits. */
function mergeTags(
  front: readonly string[],
  inline: readonly string[],
): { tags: string[]; dropped: number } {
  const tags = [...front];
  const keys = new Set(tags.map((tag) => tag.toLocaleLowerCase()));
  let dropped = 0;
  for (const raw of inline) {
    const tag = cleanText(raw);
    const key = tag.toLocaleLowerCase();
    if (!tag || keys.has(key)) continue;
    if (tag.length > TAG_MAX_LENGTH || tags.length >= TAGS_PER_DOCUMENT) {
      dropped += 1;
      continue;
    }
    keys.add(key);
    tags.push(tag);
  }
  return { tags, dropped };
}

let definitions: ReturnType<typeof createLinearMarked> | null = null;

/**
 * An upper bound on what reference links can add when expanded: every use
 * needs a `]`, and none adds more than the longest definition (its
 * destination plus title). One long definition used 150,000 times
 * rendered 155 MB (review of #359). The definitions come from the block
 * lexer, which knows every form (destination on the next line, inside a
 * quote or list, an escaped `]` in the label); its inline pass, which
 * would resolve the uses, never runs. Text without `]:` has none.
 */
export function referenceExpansionBound(text: string): number {
  if (!text.includes("]:")) return 0;
  let closes = 0;
  for (let i = 0; i < text.length; i += 1)
    if (text.charCodeAt(i) === 93) closes += 1; // ]
  definitions ??= createLinearMarked();
  const lexer = new definitions.Lexer(definitions.defaults);
  lexer.blockTokens(text, []);
  let longest = 0;
  for (const link of Object.values(lexer.tokens.links))
    longest = Math.max(
      longest,
      (link.href?.length ?? 0) + (link.title?.length ?? 0),
    );
  return closes * longest;
}

/**
 * Whether `json` would serialise past `cap` characters, counting every
 * string where it occurs (a shared string is copied once per use when the
 * draft crosses threads). Stops as soon as it passes, so a draft that
 * would take gigabytes costs a few steps, not a `JSON.stringify` that
 * runs out of memory.
 */
export function jsonExceeds(json: unknown, cap: number): boolean {
  let size = 0;
  const stack: unknown[] = [json];
  while (stack.length > 0) {
    const value = stack.pop();
    if (typeof value === "string") size += value.length + 2;
    else if (Array.isArray(value)) {
      size += value.length + 2;
      for (const item of value) stack.push(item);
    } else if (value !== null && typeof value === "object") {
      for (const [key, item] of Object.entries(value)) {
        size += key.length + 4;
        stack.push(item);
      }
    } else size += 5;
    if (size > cap) return true;
  }
  return false;
}

function markdownDraft(text: string, name: string): DraftResult {
  if (referenceExpansionBound(text) > MAX_DRAFT_JSON_CHARS)
    throw new DraftTooLargeError();
  let pre: ReturnType<typeof prepassMarkdown> | null = null;
  let html: string[] = [];
  let splitTables = 0;
  const parsed = importMarkdown(text, {
    fileName: name,
    transformBody: (body) => {
      pre = prepassMarkdown(body);
      const handed = handOffHtml(pre.text);
      html = handed.html;
      splitTables = handed.splitTables;
      return handed.text;
    },
  });
  // Markdown can expand far past its source (reference links); the JSON
  // crosses to the window's thread, so it is capped too (review of #359).
  if (jsonExceeds(parsed.doc, MAX_DRAFT_JSON_CHARS))
    throw new DraftTooLargeError();
  const prepass = pre as ReturnType<typeof prepassMarkdown> | null;
  const { tags, dropped } = mergeTags(parsed.tags, prepass?.tags ?? []);
  return {
    ok: true,
    draft: {
      kind: "markdown",
      json: parsed.doc,
      title: parsed.title.replace(SENTINEL_CHARS, ""),
      tags,
      createdAt: parsed.createdAt,
      modifiedAt: parsed.modifiedAt,
      lineage: null,
      savedAt: null,
      html,
      notes: {
        noteLinks: prepass?.noteLinks ?? 0,
        noteLinkExample: prepass?.noteLinkExample ?? null,
        footnotes: prepass?.footnotes ?? 0,
        callouts: prepass?.callouts ?? 0,
        droppedProperties: parsed.droppedProperties.length,
        droppedTags: parsed.droppedTags + dropped,
        wordComments: 0,
        splitTables,
      },
    },
  };
}

/**
 * Converts one file to a draft. `name` is the file's base name: the
 * title of last resort and the kind's source. Never throws for content.
 */
export function convertDocument(name: string, bytes: Uint8Array): DraftResult {
  const kind = importKindOf(name);
  if (!kind) return { ok: false, failure: "unsupported" };
  if (bytes.byteLength > maxBytesFor(kind))
    return { ok: false, failure: "too_large" };
  if (kind === "tinydoc") {
    const read = readTinydoc(bytes);
    if (!read.ok) return read;
    return {
      ok: true,
      draft: {
        kind,
        json: read.json,
        title: "",
        tags: [],
        createdAt: null,
        modifiedAt: null,
        lineage: read.lineage,
        savedAt: read.savedAt,
        html: [],
        notes: NO_NOTES,
      },
    };
  }
  const text = decodeText(bytes);
  if (text === null || text.includes("\u0000"))
    return { ok: false, failure: "corrupt" };
  if (kind === "text") {
    return {
      ok: true,
      draft: {
        kind,
        json: textToJSON(text.replace(SENTINEL_CHARS, ""), name),
        title: "",
        tags: [],
        createdAt: null,
        modifiedAt: null,
        lineage: null,
        savedAt: null,
        html: [],
        notes: NO_NOTES,
      },
    };
  }
  try {
    return markdownDraft(text, name);
  } catch (error) {
    return {
      ok: false,
      failure: error instanceof DraftTooLargeError ? "too_large" : "corrupt",
    };
  }
}

/**
 * {@link convertDocument}, plus Word `.docx` (IM3), which reads its zip
 * and loads mammoth asynchronously. What the import worker runs.
 */
export async function convertDocumentAsync(
  name: string,
  bytes: Uint8Array,
): Promise<DraftResult> {
  if (entryKindOf(name) !== "docx") return convertDocument(name, bytes);
  if (bytes.byteLength > MAX_BYTES_BY_KIND.docx)
    return { ok: false, failure: "too_large" };
  const { docxDraft } = await import("./docx");
  return docxDraft(name, bytes);
}
