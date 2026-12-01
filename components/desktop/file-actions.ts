/**
 * The desktop window's file operations (P2.8b), as plain async functions
 * over the `DesktopFiles` port. A lazy chunk: the shell `import()`s it on
 * the first Import, Export or Daily Snapshots, so the Markdown parser and
 * the headless schema never load with the window.
 *
 * - **Import** reads each file of a job from main, converts it here
 *   (`lib/import`, the renderer-thread fallback of onboarding §4.6 with
 *   the 5 MiB text cap; IM1 moves Markdown into its killable worker), and
 *   commits the fresh state. Main and the storage worker re-check it.
 * - **Export** encodes from the open document through ProseMirror JSON
 *   into a fresh Y.Doc (SEC-001: never `stateOf`, so deleted text and
 *   other roots stay behind); main adds the `.tinydoc` header. Images
 *   (P2.8+) keep their `asset:` refs: main reads the bytes from the
 *   library and writes them into the file, beside a Markdown file or as
 *   data URLs in HTML. Only inline `data:` images travel from here.
 * - **Daily snapshots** read one document from each day's copy, read-only.
 */
import type { JSONContent } from "@tiptap/core";
import { DOMSerializer } from "@tiptap/pm/model";
import * as Y from "yjs";

import { formatAssetRef } from "@/lib/assets/asset-ref";
import { sha256Hex } from "@/lib/assets/hash";
import {
  decodeDataUrl,
  isInlineRasterImage,
} from "@/lib/assets/inline-image-migration";
import { MAX_ASSET_BYTES } from "@/lib/assets/limits";
import { checkImageBytes } from "@/lib/assets/sniff";
import { documentToHtml } from "@/lib/export/html-export";
import {
  getHeadlessSchema,
  jsonToYDoc,
  yDocToJSON,
} from "@/lib/headless/headless-schema";
import {
  exportMarkdown,
  exportMarkdownBody,
} from "@/lib/headless/markdown-export";
import { t } from "@/lib/i18n/t-core";
import type { Converter, ConvertFailure } from "@/lib/import/convert-client";
import { importKindOf, maxBytesFor } from "@/lib/import/single-file";
import type {
  DesktopFiles,
  ExportRequest,
  ImportJob,
  ImportJobFile,
} from "@/lib/platform/desktop-files";

export { dayLabel, revealLabel } from "./file-words";

export type ImportReason = ConvertFailure;

export type ImportProblem = { name: string; message: string };

export type ImportOutcome = {
  /** New documents, in file order. */
  imported: { id: string; name: string }[];
  /** "Open Current" on a backup of a document you have. */
  existing: string[];
  problems: ImportProblem[];
};

function megabytes(bytes: number): string {
  return `${Math.max(1, Math.round(bytes / (1024 * 1024)))} MB`;
}

/** UX §5.4's per-file reasons. */
export function problemMessage(
  file: Pick<ImportJobFile, "name" | "size">,
  reason: ImportReason,
): string {
  switch (reason) {
    case "unsupported":
      return "This file type isn't supported. Use .md, .txt or .tinydoc.";
    case "too_large": {
      const kind = importKindOf(file.name);
      const limit = kind ? megabytes(maxBytesFor(kind)) : "";
      return `Too large to import (${megabytes(file.size)}; the limit is ${limit}).`;
    }
    case "too_slow":
      return "This file took too long to convert.";
    case "too_new":
      return "Made with a newer TinyDocy. Update to import it.";
    case "corrupt":
      return importKindOf(file.name) === "tinydoc"
        ? "This file is damaged or isn't a TinyDocy document."
        : "This file couldn't be read as text.";
    default:
      return "This file couldn't be read.";
  }
}

function reasonOfCode(code: unknown): ImportReason {
  switch (code) {
    case "import_too_large":
    case "document_too_large":
      return "too_large";
    case "unknown_schema":
      return "too_new";
    case "corrupt":
      return "corrupt";
    default:
      return "unreadable";
  }
}

/**
 * Imports every file of `job` into `folderId` (null: the Library root),
 * one at a time. Each file converts in the import worker (`converter`),
 * which is killed after 20 s, never on this thread. Never throws for one
 * file: each problem is collected.
 */
export async function runImportJob(
  files: DesktopFiles,
  job: ImportJob,
  folderId: string | null,
  converter: Converter,
): Promise<ImportOutcome> {
  const outcome: ImportOutcome = { imported: [], existing: [], problems: [] };
  for (const file of job.files) {
    if (file.refused) {
      outcome.problems.push({
        name: file.name,
        message: problemMessage(file, file.refused),
      });
      continue;
    }
    try {
      const bytes = await files.read(job.jobId, file.index);
      // The bytes move to the import worker; keep only their size.
      const size = bytes.byteLength;
      const converted = await converter.convert(file.name, bytes);
      if (!converted.ok) {
        outcome.problems.push({
          name: file.name,
          message: problemMessage({ name: file.name, size }, converted.failure),
        });
        continue;
      }
      const doc = converted.file;
      const result = await files.commit(job.jobId, file.index, {
        title: doc.title.slice(0, 200),
        state: doc.state,
        schema: doc.schema,
        lineage: doc.lineage,
        tags: doc.tags,
        createdAt: doc.createdAt,
        modifiedAt: doc.modifiedAt,
        savedAt: doc.savedAt,
        folderId,
      });
      if (result.outcome === "imported" && result.id)
        outcome.imported.push({ id: result.id, name: file.name });
      else if (result.outcome === "existing" && result.id)
        outcome.existing.push(result.id);
    } catch (error) {
      outcome.problems.push({
        name: file.name,
        message: problemMessage(
          file,
          reasonOfCode((error as { code?: unknown } | null)?.code),
        ),
      });
    }
  }
  return outcome;
}

/** The pill after an import with no problems (UX §5.4). */
export function importedMessage(outcome: ImportOutcome): string | null {
  const count = outcome.imported.length;
  if (count === 0) return null;
  if (count === 1)
    return `Imported “${outcome.imported[0].name}”. The original file isn't changed.`;
  return `Imported ${count} documents. The original files aren't changed.`;
}

/**
 * A document's content as a fresh state: its ProseMirror reading only, so
 * no `comments` root and none of their text (comments §6.4).
 */
export function freshState(doc: Y.Doc): Uint8Array {
  const fresh = jsonToYDoc(yDocToJSON(doc));
  try {
    return Y.encodeStateAsUpdate(fresh);
  } finally {
    fresh.destroy();
  }
}

/** Threads the export asks about (Send a copy, comments §6.4). */
export { countThreads } from "@/lib/comments/copies";

export type ExportMeta = {
  title: string;
  tags: readonly string[];
  createdAt: number | null;
  modifiedAt: number | null;
};

export type ExportFormat = ExportRequest["format"];

/** Inline images a Markdown export sends (`MAX_EXPORT_IMAGES`). */
const MAX_INLINE_IMAGES = 500;

/**
 * A Markdown export's inline (`data:`) images (image store §5.4: "written
 * out as files too"): each stored type under the asset cap becomes its
 * `asset:` ref, and its bytes go along for main to write beside the file.
 * Anything else stays inline.
 */
async function liftInlineImages(json: JSONContent) {
  const images = new Map<string, Uint8Array>();
  const byUrl = new Map<string, string | null>();
  const lift = async (src: string): Promise<string | null> => {
    if (images.size >= MAX_INLINE_IMAGES) return null;
    const blob = decodeDataUrl(src);
    if (!blob || blob.size > MAX_ASSET_BYTES) return null;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (!checkImageBytes(bytes).ok) return null;
    const hex = await sha256Hex(bytes);
    images.set(hex, bytes);
    return formatAssetRef(hex);
  };
  const visit = async (node: JSONContent): Promise<JSONContent> => {
    let next = node;
    const src = node.attrs?.src;
    if (node.type === "image" && isInlineRasterImage(src)) {
      if (!byUrl.has(src)) byUrl.set(src, await lift(src));
      const ref = byUrl.get(src);
      if (ref) next = { ...node, attrs: { ...node.attrs, src: ref } };
    }
    if (next.content)
      next = { ...next, content: await Promise.all(next.content.map(visit)) };
    return next;
  };
  const lifted = await visit(json);
  return {
    json: lifted,
    images: [...images].map(([hex, bytes]) => ({ hex, bytes })),
  };
}

/** The bytes and name `dialog.export` takes for a document. */
export async function exportRequest(
  docId: string,
  doc: Y.Doc,
  format: ExportFormat,
  meta: ExportMeta,
  /**
   * Send a copy › TinyDocy document: the whole state with its comments
   * when ticked, else the content alone (comments §6.4). Markdown and web
   * pages never have them.
   */
  { includeComments = false }: { includeComments?: boolean } = {},
): Promise<ExportRequest> {
  if (format === "tinydoc") {
    const data = includeComments ? Y.encodeStateAsUpdate(doc) : freshState(doc);
    return { name: meta.title, format, data, docId };
  }
  const json = yDocToJSON(doc);
  if (format === "html") {
    return {
      name: meta.title,
      format,
      data: new TextEncoder().encode(documentToHtml(json, meta.title)),
    };
  }
  const lifted = await liftInlineImages(json);
  const fresh = jsonToYDoc(lifted.json);
  try {
    const markdown = exportMarkdown(fresh, {
      tags: meta.tags,
      createdAt: meta.createdAt,
      modifiedAt: meta.modifiedAt,
    });
    return {
      name: meta.title,
      format,
      data: new TextEncoder().encode(markdown),
      ...(lifted.images.length > 0 ? { images: lifted.images } : {}),
    };
  } finally {
    fresh.destroy();
  }
}

/** Copy as Markdown (details spec E7): the body, `asset:` refs kept. */
export async function copyMarkdown(doc: Y.Doc): Promise<void> {
  const { body } = exportMarkdownBody(doc);
  await navigator.clipboard.writeText(body ? `${body}\n` : "");
}

/** The sentence a copy adds for images the library no longer has. */
function missingNote(missingImages: number): string {
  if (missingImages === 0) return "";
  return missingImages === 1
    ? t(
        "menus.export.missingOne",
        "One image couldn't be found and isn't in the copy.",
      )
    : t(
        "menus.export.missingMany",
        "{count} images couldn't be found and aren't in the copy.",
        { count: missingImages },
      );
}

/** The pill after an export; it names images the library no longer has. */
export function exportedMessage(name: string, missingImages: number): string {
  const done = t("menus.export.done", "Exported “{name}”.", { name });
  const note = missingNote(missingImages);
  return note ? `${done} ${note}` : done;
}

/** The pill after Share… opened, when images were left out; else null. */
export function sharedMessage(missingImages: number): string | null {
  return missingNote(missingImages) || null;
}

/** The pill after Copy as Markdown. */
export const copiedMessage = () =>
  t("menus.export.copied", "Copied as Markdown.");

/** The pill when Share… couldn't open. */
export const shareFailedMessage = (title: string) =>
  t("menus.export.shareFailed", "Couldn't share “{title}”.", { title });

/** "82.4 MB": megabytes with one decimal, as the pill shows sizes. */
function megabytesOf(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
}

/**
 * The pill when a `.tinydoc`, web page or Share… would be over the import
 * cap with its images: how large, how much over, and what still works.
 */
export function tooLargeMessage(
  title: string,
  { bytes, limit }: { bytes: number; limit: number },
): string {
  return t(
    "menus.export.tooLarge",
    "“{title}” is too large to copy with its images: {size}, {over} over the {limit} limit. Export it as Markdown, or remove some images.",
    {
      title,
      size: megabytesOf(bytes),
      over: megabytesOf(bytes - limit),
      limit: megabytesOf(limit),
    },
  );
}

export type SnapshotDay = {
  date: string;
  /** Null: the document didn't exist yet that day. */
  json: JSONContent | null;
  /** The same content as the next newer day. */
  unchanged: boolean;
};

/**
 * One document in each daily copy, newest first. A day whose copy can't
 * be read for this document (`not_found`) predates it.
 */
export async function loadSnapshotDays(
  files: DesktopFiles,
  docId: string,
): Promise<SnapshotDay[]> {
  const days = await files.listDays();
  const out: SnapshotDay[] = [];
  let newer: string | null = null;
  for (const date of days) {
    let json: JSONContent | null = null;
    try {
      const state = await files.readDay(date, docId);
      const doc = new Y.Doc();
      try {
        Y.applyUpdate(doc, state);
        json = yDocToJSON(doc);
      } finally {
        doc.destroy();
      }
    } catch {
      json = null;
    }
    const key = json ? JSON.stringify(json) : null;
    out.push({ date, json, unchanged: key !== null && key === newer });
    newer = key;
  }
  return out;
}

/** Media a read-only preview never loads (no request leaves the app). */
const REMOTE = "img, iframe, video, audio, embed, object, source";

/**
 * Renders `json` into `container` as static, inert HTML through the
 * schema's own `toDOM` (no `innerHTML`). Links lose their `href`, and
 * images, embeds and frames become a text placeholder.
 */
export function renderPreview(json: JSONContent, container: HTMLElement) {
  const schema = getHeadlessSchema();
  const node = schema.nodeFromJSON(json);
  const fragment = DOMSerializer.fromSchema(schema).serializeFragment(
    node.content,
    { document: container.ownerDocument },
  );
  for (const element of fragment.querySelectorAll(REMOTE)) {
    const placeholder = container.ownerDocument.createElement("span");
    placeholder.className = "dk-snap-media";
    const alt = element.getAttribute("alt");
    placeholder.textContent =
      element.tagName === "IMG"
        ? alt
          ? `[Image: ${alt}]`
          : "[Image]"
        : "[Embedded media]";
    element.replaceWith(placeholder);
  }
  for (const element of fragment.querySelectorAll("[href], [src], [srcset]")) {
    element.removeAttribute("href");
    element.removeAttribute("src");
    element.removeAttribute("srcset");
  }
  for (const element of fragment.querySelectorAll("[contenteditable]"))
    element.removeAttribute("contenteditable");
  container.replaceChildren(fragment);
}
