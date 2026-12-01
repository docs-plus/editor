/**
 * Single-file import (P2.8b; onboarding design §4.1, §4.7): one Markdown,
 * plain-text or `.tinydoc` file becomes a document state the library can
 * store. Pure: no editor, no DOM writes and no platform code, so the
 * desktop renderer runs it now and IM1's import worker and the web
 * library (IM4) reuse it. Folders, zips and the report sheet are IM1/IM2.
 *
 * Every path ends the same way: ProseMirror JSON checked against the
 * schema, links and media addresses filtered, then a **fresh** Y.Doc
 * encoded. Nothing of a `.tinydoc`'s own Yjs history (deleted text, client
 * ids, other roots) reaches the library (offline revision SEC-001, SEC-004).
 *
 * Main re-checks the state with the import guard before it is written.
 */
import type { JSONContent } from "@tiptap/core";
import * as Y from "yjs";

import { parseAssetRef } from "@/lib/assets/asset-ref";
import { cleanText } from "@/lib/clean-text";
import {
  DOC_MIGRATIONS,
  DOC_SCHEMA,
  type DocMigration,
  planDocMigrations,
  runDocMigrations,
} from "@/lib/doc-migrations";
import { checkImport } from "@/lib/doc-migrations/import-guard";
import {
  jsonToYDoc,
  SchemaMismatchError,
  yDocToJSON,
} from "@/lib/headless/headless-schema";
import { importMarkdown } from "@/lib/headless/markdown-import";
import { decodeTinydoc } from "@/lib/tinydoc/format";
import { isWebLink } from "@/lib/web-link";

/** Plain-text files over this are refused (onboarding §4.5: 5 MiB per text file). */
export const MAX_TEXT_FILE_BYTES = 5 * 1024 * 1024;
/**
 * Markdown over this is refused. Tiptap's Markdown tokenizers are
 * quadratic on some inputs (`"*a "` repeated: 30 KB takes seconds), so the
 * parse runs in the killable import worker; this cap keeps ordinary prose
 * well under its timeout (about 1 s per 128 KiB in the packaged app).
 */
export const MAX_MARKDOWN_FILE_BYTES = 1024 * 1024;
/** A `.tinydoc` over this is refused (the import guard's cap). */
export const MAX_TINYDOC_FILE_BYTES = 64 * 1024 * 1024;

export type ImportKind = "markdown" | "text" | "tinydoc";

const KINDS: Record<string, ImportKind> = {
  md: "markdown",
  markdown: "markdown",
  txt: "text",
  tinydoc: "tinydoc",
};

/** The extensions single-file import accepts, for the file dialog. */
export const IMPORT_EXTENSIONS = Object.keys(KINDS);

/** The kind a file name's extension says, or null for anything else. */
export function importKindOf(name: string): ImportKind | null {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return null;
  return KINDS[name.slice(dot + 1).toLowerCase()] ?? null;
}

export function maxBytesFor(kind: ImportKind): number {
  if (kind === "tinydoc") return MAX_TINYDOC_FILE_BYTES;
  return kind === "markdown" ? MAX_MARKDOWN_FILE_BYTES : MAX_TEXT_FILE_BYTES;
}

export type ImportFailure =
  /** Not `.md`, `.markdown`, `.txt` or `.tinydoc`. */
  | "unsupported"
  | "too_large"
  /** Damaged, not text, or not a TinyDocy document. */
  | "corrupt"
  /** Made with a newer TinyDocy (format, encryption or document schema). */
  | "too_new";

export type ConvertedFile = {
  title: string;
  tags: string[];
  /** Epoch milliseconds from Markdown front matter, else null. */
  createdAt: number | null;
  modifiedAt: number | null;
  /** One Yjs update of a fresh document: the editor fragment only. */
  state: Uint8Array;
  /** `DOC_SCHEMA`: imports are migrated before they are stored. */
  schema: number;
  /** A `.tinydoc`'s lineage (same-document check), else null. */
  lineage: string | null;
  /** A `.tinydoc` header's save time, else null. */
  savedAt: number | null;
  /** Links whose address isn't `http`, `https` or `mailto`, kept as text. */
  removedLinks: number;
  /** Images and embeds with an address that isn't allowed, left out. */
  removedMedia: number;
};

export type ConvertResult =
  | { ok: true; file: ConvertedFile }
  | { ok: false; failure: ImportFailure };

const fail = (failure: ImportFailure): ConvertResult => ({
  ok: false,
  failure,
});

/** Images may be https or an inline raster data URL; never SVG. */
const ALLOWED_IMAGE_DATA = /^data:image\/(png|jpeg|gif|webp);base64,/i;
/**
 * Images may also be an image store ref (`asset:sha256-<hex>`): a backup's
 * `.tinydoc` names its images that way, and a self-contained `.tinydoc`
 * brings their bytes (P2.8+: main stores the verified ones). The ref
 * resolves only to bytes stored in this library (or shows as missing),
 * never to the network.
 */
function allowedMediaSrc(src: string, type: string): boolean {
  if (/^\s*https:/i.test(src)) return true;
  if (type !== "image") return false;
  return ALLOWED_IMAGE_DATA.test(src) || parseAssetRef(src)?.alg === "sha256";
}

/**
 * Filters addresses in place of what the editor would refuse to create:
 * a link mark with a non-web `href` loses the mark (its text stays); a
 * node with a `src` that isn't https (or a raster data URL for an image)
 * is dropped. Returns the counts for the result.
 */
export function filterAddresses(doc: JSONContent): {
  doc: JSONContent;
  removedLinks: number;
  removedMedia: number;
} {
  let removedLinks = 0;
  let removedMedia = 0;
  const visit = (node: JSONContent): JSONContent | null => {
    const src = node.attrs?.src;
    if (
      typeof src === "string" &&
      src !== "" &&
      !allowedMediaSrc(src, node.type ?? "")
    ) {
      removedMedia += 1;
      return null;
    }
    if (node.type === "image" && (typeof src !== "string" || src === "")) {
      // `javascript:` and `data:` sources come back emptied by the parser.
      removedMedia += 1;
      return null;
    }
    let next: JSONContent = node;
    if (node.marks) {
      const marks = node.marks.filter((mark) => {
        const href = mark.attrs?.href;
        if (mark.type !== "hyperlink" && href === undefined) return true;
        const keep = typeof href === "string" && isWebLink(href);
        if (!keep) removedLinks += 1;
        return keep;
      });
      next = { ...next, marks };
      if (marks.length === 0) delete next.marks;
    }
    if (node.content) {
      next = {
        ...next,
        content: node.content
          .map(visit)
          .filter((child): child is JSONContent => child !== null),
      };
    }
    return next;
  };
  const filtered = visit(doc) ?? { type: "doc", content: [] };
  return { doc: filtered, removedLinks, removedMedia };
}

function fileStem(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  return cleanText(base.replace(/\.[^.]+$/, ""));
}

function decodeText(bytes: Uint8Array): string | null {
  try {
    // `ignoreBOM: false` drops a leading byte-order mark.
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return null;
  }
}

/** Plain text: the file name is the title; blank lines separate paragraphs. */
export function textToJSON(text: string, name: string): JSONContent {
  const title = fileStem(name);
  const heading: JSONContent = { type: "heading", attrs: { level: 1 } };
  if (title) heading.content = [{ type: "text", text: title }];
  const paragraphs = text
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .filter((block) => block.trim() !== "")
    .map((block): JSONContent => {
      const content: JSONContent[] = [];
      block.split("\n").forEach((line, i) => {
        if (i > 0) content.push({ type: "hardBreak" });
        // The schema refuses empty text nodes and C0 controls are noise.
        // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
        const clean = line.replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, "");
        if (clean) content.push({ type: "text", text: clean });
      });
      return content.length
        ? { type: "paragraph", content }
        : {
            type: "paragraph",
          };
    });
  return { type: "doc", content: [heading, ...paragraphs] };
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

/**
 * Gives every non-empty heading a unique `data-toc-id` (mirrored to `id`),
 * as the editor's outline plugin does for headings typed in it. Markdown
 * has no syntax for them, and the outline needs them the moment the
 * document opens.
 */
export function assignHeadingIds(doc: JSONContent): JSONContent {
  const seen = new Set<string>();
  const visit = (node: JSONContent): JSONContent => {
    if (node.type === "heading") {
      const text = (node.content ?? []).some((child) => child.text);
      const existing = node.attrs?.["data-toc-id"];
      if (!text) return node;
      if (typeof existing === "string" && existing && !seen.has(existing)) {
        seen.add(existing);
        return node;
      }
      const id = crypto.randomUUID();
      seen.add(id);
      return { ...node, attrs: { ...node.attrs, "data-toc-id": id, id } };
    }
    return node.content ? { ...node, content: node.content.map(visit) } : node;
  };
  return visit(doc);
}

/** JSON → filtered → heading ids → fresh Y.Doc → one update. */
function finish(
  json: JSONContent,
  meta: Pick<ConvertedFile, "tags" | "createdAt" | "modifiedAt" | "lineage"> & {
    title?: string;
    savedAt?: number | null;
  },
): ConvertResult {
  const filtered = filterAddresses(json);
  const { removedLinks, removedMedia } = filtered;
  const doc = assignHeadingIds(filtered.doc);
  let ydoc: Y.Doc;
  try {
    ydoc = jsonToYDoc(doc);
  } catch {
    return fail("corrupt");
  }
  try {
    return {
      ok: true,
      file: {
        title: meta.title ?? titleOf(doc),
        tags: meta.tags,
        createdAt: meta.createdAt,
        modifiedAt: meta.modifiedAt,
        state: Y.encodeStateAsUpdate(ydoc),
        schema: DOC_SCHEMA,
        lineage: meta.lineage,
        savedAt: meta.savedAt ?? null,
        removedLinks,
        removedMedia,
      },
    };
  } finally {
    ydoc.destroy();
  }
}

export type TinydocReading =
  | {
      ok: true;
      json: JSONContent;
      lineage: string | null;
      savedAt: number | null;
    }
  | { ok: false; failure: ImportFailure };

/**
 * A `.tinydoc`'s content as ProseMirror JSON: decoded, checked by the
 * import guard, migrated in a throwaway document. Only the JSON leaves.
 */
export function readTinydoc(
  bytes: Uint8Array,
  migrations: readonly DocMigration[] = DOC_MIGRATIONS,
): TinydocReading {
  const failed = (failure: ImportFailure) => ({ ok: false, failure }) as const;
  const decoded = decodeTinydoc(bytes);
  if (!decoded.ok)
    return failed(decoded.error === "too_large" ? "too_large" : decoded.error);
  const { header, state } = decoded.file;
  const verdict = checkImport(state);
  if (!verdict.ok) {
    if (verdict.code === "import_too_large") return failed("too_large");
    // Names this build doesn't know: written by a newer TinyDocy.
    return failed(verdict.code === "unknown_schema" ? "too_new" : "corrupt");
  }
  let plan: ReturnType<typeof planDocMigrations>;
  try {
    plan = planDocMigrations(header.schema, migrations);
  } catch {
    return failed("corrupt");
  }
  if (plan.kind === "too_new") return failed("too_new");
  // A throwaway document: only its ProseMirror reading leaves this scope.
  const scratch = new Y.Doc();
  try {
    Y.applyUpdate(scratch, state);
    runDocMigrations(scratch, plan, "import");
    return {
      ok: true,
      json: yDocToJSON(scratch),
      lineage: header.lineage,
      savedAt: header.savedAt,
    };
  } catch (error) {
    return failed(error instanceof SchemaMismatchError ? "too_new" : "corrupt");
  } finally {
    scratch.destroy();
  }
}

function convertTinydoc(
  bytes: Uint8Array,
  migrations: readonly DocMigration[],
): ConvertResult {
  const read = readTinydoc(bytes, migrations);
  if (!read.ok) return fail(read.failure);
  return finish(read.json, {
    tags: [],
    createdAt: null,
    modifiedAt: null,
    lineage: read.lineage,
    savedAt: read.savedAt,
  });
}

/**
 * Converts one file. `name` is the file's base name: the title of last
 * resort and the kind's source. Never throws for file content.
 */
export function convertImportFile(
  name: string,
  bytes: Uint8Array,
  migrations: readonly DocMigration[] = DOC_MIGRATIONS,
): ConvertResult {
  const kind = importKindOf(name);
  if (!kind) return fail("unsupported");
  if (bytes.byteLength > maxBytesFor(kind)) return fail("too_large");
  if (kind === "tinydoc") return convertTinydoc(bytes, migrations);

  const text = decodeText(bytes);
  if (text === null || text.includes("\u0000")) return fail("corrupt");
  if (kind === "text") {
    const json = textToJSON(text, name);
    return finish(json, {
      tags: [],
      createdAt: null,
      modifiedAt: null,
      lineage: null,
    });
  }
  try {
    const parsed = importMarkdown(text, { fileName: name });
    return finish(parsed.doc, {
      title: parsed.title,
      tags: parsed.tags,
      createdAt: parsed.createdAt,
      modifiedAt: parsed.modifiedAt,
      lineage: null,
    });
  } catch {
    return fail("corrupt");
  }
}
