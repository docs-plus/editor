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

import { cleanText } from "@/lib/clean-text";
import {
  importMarkdown,
  TAG_MAX_LENGTH,
  TAGS_PER_DOCUMENT,
} from "@/lib/headless/markdown-import";

import { DraftTooLargeError, handOffHtml } from "./html-handoff";
import { MAX_DRAFT_JSON_CHARS } from "./manifest";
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
};

export type DocumentDraft = {
  kind: ImportKind;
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

/** A link reference definition line: `[label]: destination "title"`. */
const DEFINITION = /^ {0,3}\[[^\]\n]{1,999}\]:[ \t]*(\S.*)$/;

/**
 * An upper bound on what reference links can add when expanded: every use
 * needs a `]`, and none adds more than the longest definition. One long
 * definition used 150,000 times rendered 155 MB (review of #359); this
 * refuses such a file before anything is parsed or rendered.
 */
export function referenceExpansionBound(text: string): number {
  let longest = 0;
  let closes = 0;
  let lineStart = 0;
  for (let i = 0; i <= text.length; i += 1) {
    const code = i < text.length ? text.charCodeAt(i) : 10;
    if (code === 93) closes += 1; // ]
    if (code !== 10) continue;
    const line = text.slice(lineStart, i);
    if (line.trimStart().startsWith("[")) {
      const definition = DEFINITION.exec(line);
      if (definition) longest = Math.max(longest, definition[1].length);
    }
    lineStart = i + 1;
  }
  return closes * longest;
}

function markdownDraft(text: string, name: string): DraftResult {
  if (referenceExpansionBound(text) > MAX_DRAFT_JSON_CHARS)
    throw new DraftTooLargeError();
  let pre: ReturnType<typeof prepassMarkdown> | null = null;
  let html: string[] = [];
  const parsed = importMarkdown(text, {
    fileName: name,
    transformBody: (body) => {
      pre = prepassMarkdown(body);
      const handed = handOffHtml(pre.text);
      html = handed.html;
      return handed.text;
    },
  });
  // Markdown can expand far past its source (reference links); the JSON
  // crosses to the window's thread, so it is capped too (review of #359).
  if (JSON.stringify(parsed.doc).length > MAX_DRAFT_JSON_CHARS)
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
