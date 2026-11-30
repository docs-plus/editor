/**
 * Format 3 (plan P4.0, D-A5; architecture §5.3 "Live release adds"): the
 * two Live tables, added in one plain transaction (no rebuild, so no
 * existing row is touched).
 *
 * - **`remotes`**: one row per document that is live, view-only, ended or
 *   removed (`lib/sync/doc-sync-state.ts` `persistedRemote`), or `pending`:
 *   a share the server minted but hasn't committed, written before any
 *   upload so a crash can never lose its owner secret (main stops and
 *   deletes it at the next start). Local documents have none. Secrets are
 *   stored **sealed by main** (`SecretStore`, `safeStorage`): the worker
 *   only ever sees opaque bytes. `(server, share_id)` is unique, so joining
 *   a document you already have finds it.
 * - **`versions`**: whole-document states, `INTEGER PRIMARY KEY` (plan
 *   Appendix A, P4.0). `auto` and `pre_wipe` share the automatic budget
 *   (14 per document), `labelled` has its own (20), and bytes are capped
 *   too; see `versions.ts`. `assets` lists each state's image hashes, so
 *   pruning and GC never parse a state again.
 * - **`docs.remote_changed_at`**: when a `remote` update was last appended,
 *   for P4.8's Updated marker (#274 stamps it).
 *
 * Both cascade from `docs`: purging a document deletes its secrets and
 * versions with it (SEC-005's WAL truncate covers the pages).
 *
 * A fresh library runs this step too, so a fresh file and a migrated one
 * have the same `sqlite_master` text.
 */

import { TABLES_V2 } from "./format-2";
import type { FormatStep } from "./migrations";

const CREATE_V3 = `
CREATE TABLE remotes (
  doc_id TEXT PRIMARY KEY REFERENCES docs(id) ON DELETE CASCADE,
  server TEXT NOT NULL CHECK (length(server) BETWEEN 6 AND 255),
  share_id TEXT NOT NULL
    CHECK (length(share_id) = 36 AND share_id NOT GLOB '*[^0-9a-f-]*'),
  role TEXT NOT NULL CHECK (role IN ('edit', 'view')),
  status TEXT NOT NULL
    CHECK (status IN ('pending', 'live', 'paused', 'view_only', 'ended', 'removed')),
  status_reason TEXT,
  edit_secret BLOB,
  view_secret BLOB,
  owner_secret BLOB,
  created_at INTEGER NOT NULL,
  modified_at INTEGER NOT NULL,
  CHECK (role = 'edit' OR (edit_secret IS NULL AND owner_secret IS NULL)),
  CHECK ((status IN ('paused', 'ended')) = (status_reason IS NOT NULL)),
  UNIQUE (server, share_id)
) STRICT;

CREATE TABLE versions (
  id INTEGER PRIMARY KEY,
  doc_id TEXT NOT NULL REFERENCES docs(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('auto', 'pre_wipe', 'labelled')),
  label TEXT CHECK (label IS NULL OR length(label) BETWEEN 1 AND 100),
  created_at INTEGER NOT NULL,
  upto_seq INTEGER NOT NULL CHECK (upto_seq >= 0),
  size_bytes INTEGER NOT NULL CHECK (size_bytes >= 0),
  data BLOB NOT NULL,
  assets TEXT NOT NULL DEFAULT '',
  CHECK ((kind = 'labelled') = (label IS NOT NULL))
) STRICT;

CREATE INDEX versions_doc ON versions(doc_id, id);

ALTER TABLE docs ADD COLUMN remote_changed_at INTEGER;
`;

export const FORMAT_3_STEP: FormatStep = {
  to: 3,
  up(db) {
    db.exec(CREATE_V3);
  },
};

/** Every table of format 3, in the rebuild copy's order (§3.4). */
export const TABLES_V3 = [...TABLES_V2, "remotes", "versions"] as const;
