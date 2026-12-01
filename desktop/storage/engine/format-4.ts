/**
 * Format 4 (P4.4d; image store spec §3.2 "Live adds", §5.2): `share_blobs`,
 * one plain step after format 3 (no rebuild, so no existing row is
 * touched).
 *
 * A row means "the server has this image for this share": the uploader
 * wrote it after a PUT answered 201 or 200, or after `missing` left the
 * hash out, and a joiner after a verified GET. Reconciliation
 * (`share-assets.ts` in main) asks the server only about the document's
 * referenced hashes that have no row, so no upload queue is ever stored:
 * the state comes from the document plus this table, and can't drift.
 *
 * - Keyed by `share_id` (a UUID), not by document: a reset link mints a
 *   new id, and the old id's rows stop counting with it.
 * - Rows go with their share: a trigger deletes them when the share's
 *   `remotes` row goes (Stop sharing, Keep as Local, a purge's cascade),
 *   and `putRemote` drops the rows of a share id it replaced (a reset).
 *   Nothing references `blobs`: the server's copy is a fact about the
 *   server, and GC never reads this table.
 *
 * A fresh library runs this step too, so a fresh file and a migrated one
 * have the same `sqlite_master` text.
 */

import { TABLES_V3 } from "./format-3";
import type { FormatStep } from "./migrations";

const CREATE_V4 = `
CREATE TABLE share_blobs (
  share_id TEXT NOT NULL
    CHECK (length(share_id) = 36 AND share_id NOT GLOB '*[^0-9a-f-]*'),
  hash TEXT NOT NULL
    CHECK (length(hash) = 64 AND hash NOT GLOB '*[^0-9a-f]*'),
  confirmed_at INTEGER NOT NULL,
  PRIMARY KEY (share_id, hash)
) STRICT, WITHOUT ROWID;

CREATE TRIGGER share_blobs_follow_remotes AFTER DELETE ON remotes
WHEN NOT EXISTS (SELECT 1 FROM remotes WHERE share_id = OLD.share_id)
BEGIN
  DELETE FROM share_blobs WHERE share_id = OLD.share_id;
END;
`;

export const FORMAT_4_STEP: FormatStep = {
  to: 4,
  up(db) {
    db.exec(CREATE_V4);
  },
};

/** Every table of format 4, in the rebuild copy's order (§3.4). */
export const TABLES_V4 = [...TABLES_V3, "share_blobs"] as const;
