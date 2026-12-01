/**
 * The `md` cache (web library §6.1): each document's Markdown **body and
 * title**, written by the tab that edits it (on idle and on release), so
 * Export all doesn't serialize every document. A row records the
 * `modified_at` it reflects; a row older than the document's is stale,
 * and export serializes that document headless instead.
 *
 * The front matter (tags, created and modified dates) is never cached: it
 * comes from the library, and a tag can change without an edit, so export
 * adds it from the document's row and tags at export time
 * (`withFrontMatter`).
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
  /** The document's title as its first heading gives it. */
  title: string;
  /** The Markdown body, without front matter. */
  body: string;
  /** The document's `modified_at` this Markdown reflects. */
  modified_at: number;
};

/** A document's title and body, as the cache and the headless render give them. */
export type MarkdownBody = Pick<MdRow, "title" | "body">;

/** The cached body when it reflects `doc` as it is now, else null. */
export function freshBody(
  row: MdRow | undefined,
  doc: Pick<DocRow, "modified_at">,
): MarkdownBody | null {
  return row &&
    typeof row.body === "string" &&
    row.modified_at >= doc.modified_at
    ? { title: row.title, body: row.body }
    : null;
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
 * Stores a document's body and title and sets its `md_at`, in one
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

/** The document in `ydoc`: its title and Markdown body, headless. */
export async function renderBody(ydoc: Y.Doc): Promise<MarkdownBody> {
  const { exportMarkdownBody } = await import("@/lib/headless/markdown-export");
  return exportMarkdownBody(ydoc);
}

/** A stored state's title and body, headless (export's fallback for a stale cache). */
export async function renderStoredBody(
  state: Uint8Array,
): Promise<MarkdownBody> {
  const Y = await import("yjs");
  const ydoc = new Y.Doc();
  try {
    Y.applyUpdate(ydoc, state);
    return await renderBody(ydoc);
  } finally {
    ydoc.destroy();
  }
}

/** The whole `.md` file: front matter from the library, then the body. */
export async function markdownFile(
  body: MarkdownBody,
  meta: MarkdownExportMeta,
): Promise<string> {
  const { withFrontMatter } = await import("@/lib/headless/markdown-export");
  return withFrontMatter(body.title, meta, body.body);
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
  modifiedAt: number,
): Promise<void> {
  const body = await renderBody(ydoc);
  await writeMdCache(library, {
    doc_id: docId,
    ...body,
    modified_at: modifiedAt,
  });
}
