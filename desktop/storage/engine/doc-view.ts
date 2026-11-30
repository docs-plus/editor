/**
 * Per-document view state (preferences design §5.2, §5.8): the `doc_view`
 * row. Only `width` is read and written here (P2.9c-2); `place` and
 * `remote_images` belong to later PRs and are kept as they are.
 *
 * A row exists only while it says something: setting the width back to
 * inherit (`null`) deletes a row whose other fields are at their defaults,
 * so "Never written by default" (§5.8) holds after a reset too. The row of
 * a purged document cascades away (`ON DELETE CASCADE`).
 */
import type { SqliteDriver } from "./driver";
import { StorageError } from "./errors";
import { transaction } from "./sql";

/** The widths `doc_view.width` may hold (the table's CHECK). */
export const DOC_VIEW_WIDTHS = ["narrow", "standard", "wide", "full"] as const;
export type DocViewWidth = (typeof DOC_VIEW_WIDTHS)[number];

const isWidth = (value: unknown): value is DocViewWidth =>
  DOC_VIEW_WIDTHS.includes(value as DocViewWidth);

/** This document's own width, or null (inherit the app default). */
export function readDocWidth(
  db: SqliteDriver,
  docId: string,
): DocViewWidth | null {
  const row = db
    .prepare("SELECT width FROM doc_view WHERE doc_id = ?")
    .get(docId);
  return isWidth(row?.width) ? row.width : null;
}

/**
 * Sets (or, with `null`, clears) the document's own width. Throws
 * `not_found` for a document that doesn't exist (a trashed one may still
 * be shown, so it is allowed).
 */
export function writeDocWidth(
  db: SqliteDriver,
  docId: string,
  width: DocViewWidth | null,
): void {
  if (width !== null && !isWidth(width))
    throw new StorageError("invalid_argument", "unknown width");
  transaction(db, () => {
    const exists = db.prepare("SELECT 1 FROM docs WHERE id = ?").get(docId);
    if (!exists) throw new StorageError("not_found", "no such document");
    if (width === null) {
      db.prepare("UPDATE doc_view SET width = NULL WHERE doc_id = ?").run(
        docId,
      );
      db.prepare(
        `DELETE FROM doc_view WHERE doc_id = ? AND width IS NULL
           AND place IS NULL AND remote_images = 0`,
      ).run(docId);
      return;
    }
    db.prepare(
      `INSERT INTO doc_view (doc_id, width) VALUES (?, ?)
         ON CONFLICT (doc_id) DO UPDATE SET width = excluded.width`,
    ).run(docId, width);
  });
}
