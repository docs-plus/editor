import type { JSONContent } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import type * as Y from "yjs";

import { documentTitle } from "./document-text";
import { yDocToProseMirror } from "./headless-schema";
import { serializeMarkdownBody } from "./markdown";
import {
  type MarkdownExportMeta,
  markdownBody,
  markdownFile,
} from "./markdown-render";

export type { MarkdownExportMeta } from "./markdown-render";
export { withFrontMatter } from "./markdown-render";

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
 * The document's title and Markdown body, without front matter: what the
 * web library's `md` cache keeps, since tags and dates live in the
 * library, not in the Y.Doc, and change without an edit.
 */
export function exportMarkdownBody(ydoc: Y.Doc): {
  title: string;
  body: string;
} {
  const doc = yDocToProseMirror(ydoc);
  return {
    title: documentTitle(doc),
    body: markdownBody(doc, serializeMarkdownBody),
  };
}
