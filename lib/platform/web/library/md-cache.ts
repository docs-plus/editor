/**
 * The `md` cache (web library §6.1): each document's Markdown, written by
 * the tab that edits it (on idle and on release), so Export all doesn't
 * serialize every document. A row records the `modified_at` it reflects;
 * a row older than the document's is stale, and export serializes that
 * document headless instead (`renderStoredMarkdown`).
 *
 * The Markdown comes from the shared headless serializer
 * (`lib/headless/markdown-export.ts`), imported lazily: it carries the
 * whole editor schema, which no first-load chunk may pull in.
 */
import type * as Y from "yjs";

import type { MarkdownExportMeta } from "@/lib/headless/markdown-export";

import type { LibraryDb } from "./library-db";
import { type DocRow, STORES } from "./library-schema";

/** An `md` row. */
export type MdRow = {
  doc_id: string;
  markdown: string;
  /** The document's `modified_at` this Markdown reflects. */
  modified_at: number;
};

/** The cached Markdown when it reflects `doc` as it is now, else null. */
export function freshMarkdown(
  row: MdRow | undefined,
  doc: Pick<DocRow, "modified_at">,
): string | null {
  return row && row.modified_at >= doc.modified_at ? row.markdown : null;
}

export function readMdRow(
  library: LibraryDb,
  docId: string,
): Promise<MdRow | undefined> {
  return library.run<MdRow | undefined>(
    [STORES.md],
    "readonly",
    null,
    (tx, { done, guard }) => {
      const request = tx.objectStore(STORES.md).get(docId);
      request.onsuccess = guard(() =>
        done(request.result as MdRow | undefined),
      );
    },
  );
}

/**
 * Stores `markdown` for `docId` and sets the document's `md_at`, in one
 * `relaxed` transaction (a cache: losing it costs a re-render, never
 * content). Skipped when the document is gone.
 */
export async function writeMdCache(
  library: LibraryDb,
  row: MdRow,
): Promise<void> {
  library.assertWritable();
  await library.run(
    [STORES.md, STORES.docs],
    "readwrite",
    "relaxed",
    (tx, { done, guard }) => {
      done(undefined);
      const docs = tx.objectStore(STORES.docs);
      const doc = docs.get(row.doc_id);
      doc.onsuccess = guard(() => {
        const current = doc.result as DocRow | undefined;
        if (!current) return;
        tx.objectStore(STORES.md).put(row);
        docs.put({ ...current, md_at: row.modified_at });
      });
    },
  );
}

/** The document in `ydoc` as Markdown with front matter, headless. */
export async function renderMarkdown(
  ydoc: Y.Doc,
  meta: MarkdownExportMeta,
): Promise<string> {
  const { exportMarkdown } = await import("@/lib/headless/markdown-export");
  return exportMarkdown(ydoc, meta);
}

/** A stored state as Markdown, headless (export's fallback for a stale cache). */
export async function renderStoredMarkdown(
  state: Uint8Array,
  meta: MarkdownExportMeta,
): Promise<string> {
  const Y = await import("yjs");
  const ydoc = new Y.Doc();
  try {
    Y.applyUpdate(ydoc, state);
    return await renderMarkdown(ydoc, meta);
  } finally {
    ydoc.destroy();
  }
}

/**
 * The writer tab's cache step: serializes the open document and stores it
 * for the `modified_at` it was saved at. The session calls it on idle and
 * when it releases the document.
 */
export async function cacheMarkdown(
  library: LibraryDb,
  docId: string,
  ydoc: Y.Doc,
  meta: MarkdownExportMeta & { modifiedAt: number },
): Promise<void> {
  const markdown = await renderMarkdown(ydoc, meta);
  await writeMdCache(library, {
    doc_id: docId,
    markdown,
    modified_at: meta.modifiedAt,
  });
}
