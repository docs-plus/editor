/**
 * The headless derive (offline data-model revision §4.3, LK4a): one
 * document's derived rows from its stored content, for a document no
 * editor has open. The derive queue (`lib/links/derive-queue.ts`) runs it
 * in a Web Worker and hands the rows to `derive.put`.
 *
 * - **Links and headings** come from LK1's walk (`deriveDocument`), in the
 *   `links` and `doc_headings` columns.
 * - **Title and snippet** come from the ProseMirror node of P2.8a's
 *   headless schema (`document-text.ts`, shared with Markdown export).
 *   Building the node also checks the document against the schema: a
 *   document from a newer build, or one that doesn't fit, throws
 *   `SchemaMismatchError` and derives nothing, rather than storing rows
 *   from content this build can't read.
 *
 * Pure: no DOM, no storage, no editor or React code. A change to any of
 * its output for the same content bumps `DERIVE_VERSION`.
 */
import * as Y from "yjs";

import {
  deriveDocument,
  type HeadingTableRow,
  type LinkTableRow,
  toHeadingRows,
  toLinkRows,
} from "@/lib/links/extract-links";

import {
  cutText,
  documentSnippet,
  documentTitle,
  TITLE_MAX,
} from "./document-text";
import { DOCUMENT_FRAGMENT, yDocToProseMirror } from "./headless-schema";

export { DERIVE_VERSION } from "@/lib/links/derive-version";

export { SchemaMismatchError } from "./headless-schema";

/** `derive.put`'s rows (desktop `engine/derive.ts` `DerivedRows`). */
export interface DerivedRows {
  readonly links: LinkTableRow[];
  readonly headings: HeadingTableRow[];
  readonly title: string;
  readonly snippet: string;
}

/** A document as storage keeps it: the snapshot, then the newer rows. */
export interface StoredContent {
  readonly snapshot: Uint8Array | null;
  readonly updates: readonly Uint8Array[];
}

/** Every derived row of `ydoc`. Read-only: `ydoc` is never written. */
export function deriveYDoc(ydoc: Y.Doc): DerivedRows {
  const node = yDocToProseMirror(ydoc);
  const { links, headings } = deriveDocument(
    ydoc.getXmlFragment(DOCUMENT_FRAGMENT),
  );
  return {
    links: toLinkRows(links),
    headings: toHeadingRows(headings),
    title: cutText(documentTitle(node), TITLE_MAX),
    snippet: documentSnippet(node),
  };
}

/** A new Y.Doc holding `content`, applied in one transaction. */
export function docFromContent(content: StoredContent): Y.Doc {
  const ydoc = new Y.Doc();
  ydoc.transact(() => {
    if (content.snapshot) Y.applyUpdate(ydoc, content.snapshot);
    for (const update of content.updates) Y.applyUpdate(ydoc, update);
  });
  return ydoc;
}

/** Every derived row of a stored document (the queue's path). */
export function deriveContent(content: StoredContent): DerivedRows {
  const ydoc = docFromContent(content);
  try {
    return deriveYDoc(ydoc);
  } finally {
    ydoc.destroy();
  }
}
