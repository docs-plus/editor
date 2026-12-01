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

/** A `doc_view` row whose fields are all at their defaults says nothing. */
const AT_DEFAULTS = "width IS NULL AND place IS NULL AND remote_images = 0";

/**
 * Deletes the document's `doc_view` row once every field is back at its
 * default (§5.8 "Never written by default"). Every writer that clears a
 * field calls it inside its own transaction.
 */
export function pruneDocView(db: SqliteDriver, docId: string): void {
  db.prepare(`DELETE FROM doc_view WHERE doc_id = ? AND ${AT_DEFAULTS}`).run(
    docId,
  );
}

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
      pruneDocView(db, docId);
      return;
    }
    db.prepare(
      `INSERT INTO doc_view (doc_id, width) VALUES (?, ?)
         ON CONFLICT (doc_id) DO UPDATE SET width = excluded.width`,
    ).run(docId, width);
  });
}

/** A document's own width, as "Reset them" took it (for Undo). */
export type DocWidthRow = { docId: string; width: DocViewWidth };

/** How many documents have a width of their own (Settings › Page). */
export function countDocWidths(db: SqliteDriver): number {
  const row = db
    .prepare("SELECT count(*) AS n FROM doc_view WHERE width IS NOT NULL")
    .get();
  return Number(row?.n ?? 0);
}

/**
 * "Reset them" (§5.8): every document follows the default again, in one
 * transaction. Returns the widths it removed, which Undo puts back.
 */
export function clearDocWidths(db: SqliteDriver): DocWidthRow[] {
  return transaction(db, () => {
    const rows = db
      .prepare(
        "SELECT doc_id, width FROM doc_view WHERE width IS NOT NULL ORDER BY doc_id",
      )
      .all()
      .flatMap((row) =>
        isWidth(row.width)
          ? [{ docId: String(row.doc_id), width: row.width }]
          : [],
      );
    db.prepare(
      "UPDATE doc_view SET width = NULL WHERE width IS NOT NULL",
    ).run();
    db.prepare(`DELETE FROM doc_view WHERE ${AT_DEFAULTS}`).run();
    return rows;
  });
}

/**
 * Undo of "Reset them": puts the widths back on the documents that still
 * exist (one purged meanwhile is skipped) and have no width of their own
 * again (one set since the reset keeps it). Returns how many it restored.
 */
export function restoreDocWidths(
  db: SqliteDriver,
  rows: readonly DocWidthRow[],
): number {
  return transaction(db, () => {
    const exists = db.prepare("SELECT 1 FROM docs WHERE id = ?");
    // A width set after the reset (its document chose one meanwhile) wins
    // over the one Undo would put back.
    const put = db.prepare(
      `INSERT INTO doc_view (doc_id, width) VALUES (?, ?)
         ON CONFLICT (doc_id) DO UPDATE SET width = excluded.width
         WHERE doc_view.width IS NULL`,
    );
    let restored = 0;
    for (const { docId, width } of rows) {
      if (!isWidth(width) || !exists.get(docId)) continue;
      restored += put.run(docId, width).changes;
    }
    return restored;
  });
}
