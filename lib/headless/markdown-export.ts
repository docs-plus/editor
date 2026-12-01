import type { JSONContent } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import type * as Y from "yjs";

import { yDocToProseMirror } from "./headless-schema";
import { serializeMarkdownBody } from "./markdown";
import {
  type MarkdownExportMeta,
  markdownFile,
  prepareForMarkdown,
} from "./markdown-render";

export type { MarkdownExportMeta } from "./markdown-render";

/**
 * A document as Markdown with front matter (title, tags, created and
 * modified dates), through the headless serializer. Web Download writes
 * the same file with the open editor's (`lib/download/live-markdown.ts`).
 */
export function documentToMarkdown(
  doc: PMNode,
  meta: MarkdownExportMeta,
): string {
  return markdownFile(doc, meta, serializeMarkdownBody);
}

/**
 * The document in `ydoc` as Markdown with front matter, without an editor.
 * Throws `SchemaMismatchError` for content the schema does not know.
 */
export function exportMarkdown(ydoc: Y.Doc, meta: MarkdownExportMeta): string {
  return documentToMarkdown(yDocToProseMirror(ydoc), meta);
}

/**
 * Copy as Markdown (details spec E7): the body only, no front matter.
 * `asset:` images keep their refs (image store §5.4): they paste back into
 * TinyDocy on the same device and show as missing elsewhere.
 */
export function exportMarkdownBody(ydoc: Y.Doc): string {
  const doc = yDocToProseMirror(ydoc);
  const body = serializeMarkdownBody(
    prepareForMarkdown(doc.toJSON() as JSONContent),
  ).replace(/\n+$/, "");
  return body ? `${body}\n` : "";
}
