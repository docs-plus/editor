/**
 * A document's "Load images" consent (OF2 follow-up; UX §5.3 "Remote images
 * blocked"; preferences design §5.7 `doc_view.remote_images`): remote
 * images in that document load without a click. Per document only, never
 * a setting (UX §7). Not index metadata, so no library rev moves.
 *
 * A `doc_view` row exists only while a document differs from the defaults
 * (preferences design §5.8): turning the consent off deletes a row that no
 * longer holds anything else.
 */
import type { SqliteDriver } from "./driver";
import { requireChanged } from "./library-index";
import { scalar, transaction } from "./sql";

export function remoteImages(db: SqliteDriver, docId: string): boolean {
  return (
    Number(
      scalar(db, "SELECT remote_images FROM doc_view WHERE doc_id = ?", docId),
    ) === 1
  );
}

/** Throws `not_found` for a document that doesn't exist. */
export function setRemoteImages(
  db: SqliteDriver,
  docId: string,
  on: boolean,
): void {
  transaction(db, () => {
    requireChanged(
      db.prepare("SELECT 1 FROM docs WHERE id = ?").all(docId).length,
      "document",
    );
    if (on) {
      db.prepare(
        `INSERT INTO doc_view (doc_id, remote_images) VALUES (?, 1)
         ON CONFLICT (doc_id) DO UPDATE SET remote_images = 1`,
      ).run(docId);
      return;
    }
    db.prepare("UPDATE doc_view SET remote_images = 0 WHERE doc_id = ?").run(
      docId,
    );
    db.prepare(
      `DELETE FROM doc_view WHERE doc_id = ? AND width IS NULL
         AND place IS NULL AND remote_images = 0`,
    ).run(docId);
  });
}
