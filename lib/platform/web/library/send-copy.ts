/**
 * Send a copy from the web library (phones and tablets §3.5, PT-D7, PR
 * M24): one document as HTML, Markdown or a TinyDocy document, made
 * headless from what is stored (web library §6.1), so it never depends on
 * an open editor. A lazy chunk: the sheet imports it when it opens.
 *
 * - **HTML:** the schema's own DOM serialisation, sanitised (DOMPurify),
 *   in a small standalone page.
 * - **Markdown:** the export's file, front matter included.
 * - **TinyDocy document:** a copy, like Duplicate: the document's content
 *   only (no comments, no history) under a new lineage (comments C7).
 */
import { DOMSerializer } from "@tiptap/pm/model";
import DOMPurify from "dompurify";
import * as Y from "yjs";

import { newLineage } from "@/lib/document-download";
import { fileName } from "@/lib/filenames";
import { documentTitle } from "@/lib/headless/document-text";
import {
  getHeadlessSchema,
  jsonToYDoc,
  yDocToJSON,
  yDocToProseMirror,
} from "@/lib/headless/headless-schema";
import { documentToMarkdown } from "@/lib/headless/markdown-export";
import { encodeTinydoc } from "@/lib/tinydoc/format";

import type { LibraryDb } from "./library-db";
import { type DocRow, STORES } from "./library-schema";
import { readStoredState } from "./stored-state";

export type CopyKind = "html" | "md" | "tinydoc";

export type PreparedCopy = {
  kind: CopyKind;
  title: string;
  file: File;
  /** Markdown's text, for Share as text and Copy as Markdown. */
  text?: string;
};

const MIME: Record<CopyKind, string> = {
  html: "text/html",
  md: "text/markdown",
  tinydoc: "application/octet-stream",
};

function readDocRow(library: LibraryDb, docId: string): Promise<DocRow | null> {
  return library.run<DocRow | null>(
    [STORES.docs],
    "readonly",
    null,
    (tx, { done, guard }) => {
      const request = tx.objectStore(STORES.docs).get(docId);
      request.onsuccess = guard(() =>
        done((request.result as DocRow | undefined) ?? null),
      );
    },
  );
}

const escapeText = (text: string) =>
  text.replace(
    /[&<>"]/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[char] ?? char,
  );

/** A standalone page: the title, readable widths, nothing that runs. */
export function htmlPage(title: string, body: string): string {
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeText(title)}</title>
<style>
body{max-width:40em;margin:2em auto;padding:0 1em;font:16px/1.6 system-ui,sans-serif;color:#1a1a1a}
img{max-width:100%;height:auto}
pre{overflow-x:auto;padding:1em;background:#f5f5f5}
table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:.25em .5em}
</style>
</head>
<body dir="auto">
${body}
</body>
</html>
`;
}

/** The document's body as sanitised HTML (no scripts, handlers or frames). */
export function documentHtml(ydoc: Y.Doc): string {
  const doc = yDocToProseMirror(ydoc);
  const fragment = DOMSerializer.fromSchema(
    getHeadlessSchema(),
  ).serializeFragment(doc.content, { document });
  const holder = document.createElement("div");
  holder.append(fragment);
  return DOMPurify.sanitize(holder.innerHTML, {
    FORBID_TAGS: ["style", "form", "input", "button", "iframe"],
  });
}

/**
 * The copy of `docId` as `kind`, or null when nothing is stored for it.
 * Throws when the content can't be read (the sheet says so).
 */
export async function prepareCopy(
  library: LibraryDb,
  docId: string,
  kind: CopyKind,
  tags: readonly string[],
): Promise<PreparedCopy | null> {
  const [state, row] = await Promise.all([
    readStoredState(library, docId),
    readDocRow(library, docId),
  ]);
  if (!state || !row) return null;
  const ydoc = new Y.Doc();
  try {
    Y.applyUpdate(ydoc, state);
    const title = documentTitle(yDocToProseMirror(ydoc));
    const name = fileName(title, { extension: kind });
    if (kind === "md") {
      const text = documentToMarkdown(yDocToProseMirror(ydoc), {
        tags,
        createdAt: row.created_at,
        modifiedAt: row.modified_at,
      });
      return {
        kind,
        title,
        text,
        file: new File([text], name, { type: MIME.md }),
      };
    }
    if (kind === "html") {
      const page = htmlPage(title, documentHtml(ydoc));
      return {
        kind,
        title,
        file: new File([page], name, { type: MIME.html }),
      };
    }
    // Content only, under a new lineage: a copy, never the original.
    const clean = jsonToYDoc(yDocToJSON(ydoc));
    try {
      const bytes = encodeTinydoc({
        state: Y.encodeStateAsUpdate(clean),
        lineage: newLineage(),
        schema: row.schema,
        savedAt: row.modified_at,
      });
      return {
        kind,
        title,
        file: new File([bytes as Uint8Array<ArrayBuffer>], name, {
          type: MIME.tinydoc,
        }),
      };
    } finally {
      clean.destroy();
    }
  } finally {
    ydoc.destroy();
  }
}

/** Saves `file` through the browser's own download. */
export function downloadFile(file: File): void {
  const url = URL.createObjectURL(file);
  const link = document.createElement("a");
  link.href = url;
  link.download = file.name;
  link.rel = "noopener";
  link.style.display = "none";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
