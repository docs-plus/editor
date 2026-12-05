/**
 * `remotes` (plan P4.0, D-A5; format 3): which share a document syncs
 * with, its role, and the sync state that survives a restart
 * (`lib/sync/doc-sync-state.ts` `persistedRemote`).
 *
 * - **Secrets are sealed by main** (`SecretStore` over `safeStorage`)
 *   before they reach the worker. The worker stores them as opaque bytes
 *   and hands them back only through {@link remoteSecrets}, which main
 *   alone calls; {@link getRemote} never returns them.
 * - Every field is checked here too: the table's CHECKs are the last line,
 *   not the only one.
 * - A Local document has no row. Stop sharing and Keep as Local delete it,
 *   with its secrets.
 */
import type { SqliteDriver } from "./driver";
import { StorageError } from "./errors";
import { dropShareBlobs } from "./share-blobs";
import { transaction } from "./sql";

export type RemoteRole = "edit" | "view";
export type RemoteStatus =
  | "pending"
  | "live"
  | "paused"
  | "view_only"
  | "ended"
  | "removed";

/** The reasons `paused` and `ended` rows carry (busy is never stored). */
const REASONS: Readonly<Record<RemoteStatus, readonly string[] | null>> = {
  pending: null,
  live: null,
  view_only: null,
  removed: null,
  paused: ["too_large", "update_needed", "refused", "comments_full"],
  ended: ["stopped", "link_reset", "expired", "not_found"],
};

/** A sealed secret: `safeStorage` output is far below this. */
export const MAX_SEALED_SECRET_BYTES = 1024;

const SHARE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** An origin only: scheme, host and an optional port (no path, query or credentials). */
const SERVER =
  /^wss?:\/\/(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?)(:\d{1,5})?$/i;

export type RemoteRow = {
  docId: string;
  server: string;
  shareId: string;
  role: RemoteRole;
  /** This device holds the owner secret (it shared the document). */
  owner: boolean;
  status: RemoteStatus;
  statusReason: string | null;
  createdAt: number;
  modifiedAt: number;
  /**
   * The document has stored an update from the server
   * (`docs.remote_changed_at`, set by the first `remote` append). A join
   * without one never synced: it must sync before it may be seeded or
   * renamed (P4.5).
   */
  received: boolean;
};

export type SealedSecrets = {
  edit: Uint8Array | null;
  view: Uint8Array | null;
  owner: Uint8Array | null;
};

export type PutRemoteInput = {
  docId: string;
  server: string;
  shareId: string;
  role: RemoteRole;
  status: RemoteStatus;
  statusReason: string | null;
  secrets: SealedSecrets;
};

function checkStatus(status: unknown, reason: unknown): void {
  if (typeof status !== "string" || !Object.hasOwn(REASONS, status))
    throw new StorageError("invalid_argument", "bad remote status");
  const allowed = REASONS[status as RemoteStatus];
  if (allowed === null ? reason !== null : !allowed.includes(String(reason)))
    throw new StorageError("invalid_argument", "bad remote status reason");
}

function checkSecret(secret: unknown): void {
  if (secret === null) return;
  if (
    !(secret instanceof Uint8Array) ||
    secret.byteLength === 0 ||
    secret.byteLength > MAX_SEALED_SECRET_BYTES
  )
    throw new StorageError("invalid_argument", "bad sealed secret");
}

function checkInput(input: PutRemoteInput): void {
  if (typeof input.server !== "string" || !SERVER.test(input.server))
    throw new StorageError("invalid_argument", "bad server");
  if (typeof input.shareId !== "string" || !SHARE_ID.test(input.shareId))
    throw new StorageError("invalid_argument", "bad share id");
  if (input.role !== "edit" && input.role !== "view")
    throw new StorageError("invalid_argument", "bad role");
  checkStatus(input.status, input.statusReason);
  const { edit, view, owner } = input.secrets;
  for (const secret of [edit, view, owner]) checkSecret(secret);
  if (input.role === "view" && (edit !== null || owner !== null))
    throw new StorageError(
      "invalid_argument",
      "a view role holds no edit or owner secret",
    );
  if (input.role === "edit" && edit === null)
    throw new StorageError("invalid_argument", "an edit role needs its secret");
  if (input.role === "view" && view === null)
    throw new StorageError("invalid_argument", "a view role needs its secret");
}

const toRow = (row: Record<string, unknown>): RemoteRow => ({
  docId: String(row.doc_id),
  server: String(row.server),
  shareId: String(row.share_id),
  role: row.role as RemoteRole,
  owner: row.has_owner === 1,
  status: row.status as RemoteStatus,
  statusReason: row.status_reason === null ? null : String(row.status_reason),
  createdAt: Number(row.created_at),
  modifiedAt: Number(row.modified_at),
  received: row.received === 1,
});

const COLUMNS = `doc_id, server, share_id, role, status, status_reason,
  created_at, modified_at, owner_secret IS NOT NULL AS has_owner,
  (SELECT remote_changed_at IS NOT NULL FROM docs WHERE docs.id = remotes.doc_id)
    AS received`;

/**
 * Records a committed share or a join (replacing an earlier row of the
 * document: Reset link mints a new share id). A share id another document
 * already uses is `invalid_argument`: one share, one document.
 */
export function putRemote(
  db: SqliteDriver,
  input: PutRemoteInput,
  now: number,
): RemoteRow {
  checkInput(input);
  return transaction(db, () => {
    const doc = db
      .prepare("SELECT kind FROM docs WHERE id = ? AND trashed_at IS NULL")
      .get(input.docId);
    if (!doc) throw new StorageError("not_found", "no such document");
    if (doc.kind !== "doc")
      throw new StorageError("invalid_argument", "a template is never shared");
    const other = db
      .prepare(
        "SELECT doc_id FROM remotes WHERE server = ? AND share_id = ? AND doc_id <> ?",
      )
      .get(input.server, input.shareId, input.docId);
    if (other)
      throw new StorageError(
        "invalid_argument",
        "share already belongs to a document",
      );
    const created = db
      .prepare("SELECT created_at, share_id FROM remotes WHERE doc_id = ?")
      .get(input.docId);
    db.prepare(
      `INSERT OR REPLACE INTO remotes (doc_id, server, share_id, role, status,
         status_reason, edit_secret, view_secret, owner_secret, created_at, modified_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      input.docId,
      input.server,
      input.shareId,
      input.role,
      input.status,
      input.statusReason,
      input.secrets.edit,
      input.secrets.view,
      input.secrets.owner,
      created ? Number(created.created_at) : now,
      now,
    );
    // A reset replaced the share id: the old share's images (format 4) go.
    if (created && created.share_id !== input.shareId)
      dropShareBlobs(db, String(created.share_id));
    return getRemote(db, input.docId) as RemoteRow;
  });
}

/** The document's remote, without its secrets, or null (a Local document). */
export function getRemote(db: SqliteDriver, docId: string): RemoteRow | null {
  const row = db
    .prepare(`SELECT ${COLUMNS} FROM remotes WHERE doc_id = ?`)
    .get(docId);
  return row ? toRow(row) : null;
}

/**
 * The document holding a share, for "joining a document you already have",
 * and whether it is in Trash (a join puts it back, #333 review).
 */
export function findRemote(
  db: SqliteDriver,
  server: string,
  shareId: string,
): { docId: string; trashed: boolean } | null {
  const row = db
    .prepare(
      `SELECT r.doc_id AS doc_id, d.trashed_at AS trashed_at
         FROM remotes r JOIN docs d ON d.id = r.doc_id
        WHERE r.server = ? AND r.share_id = ?`,
    )
    .get(server, shareId);
  return row
    ? { docId: String(row.doc_id), trashed: row.trashed_at !== null }
    : null;
}

/** Every remote, without secrets (the sidebar's Live marker, `is:live`). */
export function listRemotes(db: SqliteDriver): RemoteRow[] {
  return db
    .prepare(`SELECT ${COLUMNS} FROM remotes ORDER BY doc_id`)
    .all()
    .map(toRow);
}

/** Stores a new persisted sync state; `not_found` when the document has no remote. */
export function setRemoteStatus(
  db: SqliteDriver,
  docId: string,
  status: RemoteStatus,
  statusReason: string | null,
  now: number,
  /** Only this share's row: a late call for an earlier share changes nothing. */
  shareId?: string,
): RemoteRow {
  checkStatus(status, statusReason);
  const { changes } =
    shareId === undefined
      ? db
          .prepare(
            "UPDATE remotes SET status = ?, status_reason = ?, modified_at = ? WHERE doc_id = ?",
          )
          .run(status, statusReason, now, docId)
      : db
          .prepare(
            "UPDATE remotes SET status = ?, status_reason = ?, modified_at = ? WHERE doc_id = ? AND share_id = ?",
          )
          .run(status, statusReason, now, docId, shareId);
  if (changes === 0) throw new StorageError("not_found", "no such remote");
  return getRemote(db, docId) as RemoteRow;
}

/** The sealed secrets, for main's `SecretStore` only. */
export function remoteSecrets(
  db: SqliteDriver,
  docId: string,
): SealedSecrets | null {
  const row = db
    .prepare(
      "SELECT edit_secret, view_secret, owner_secret FROM remotes WHERE doc_id = ?",
    )
    .get(docId);
  if (!row) return null;
  const blob = (value: unknown) => (value instanceof Uint8Array ? value : null);
  return {
    edit: blob(row.edit_secret),
    view: blob(row.view_secret),
    owner: blob(row.owner_secret),
  };
}

export type SecretKind = "edit" | "view" | "owner";

const SECRET_COLUMNS: Readonly<Record<SecretKind, string>> = {
  edit: "edit_secret",
  view: "view_secret",
  owner: "owner_secret",
};

/**
 * Replaces one sealed secret of an existing remote (`SecretStore.put`), or
 * clears it with null. The row's CHECKs still hold: a view role can't gain
 * an edit or owner secret. `not_found` without a row.
 */
export function setRemoteSecret(
  db: SqliteDriver,
  docId: string,
  kind: SecretKind,
  sealed: Uint8Array | null,
  now: number,
): void {
  if (!Object.hasOwn(SECRET_COLUMNS, kind))
    throw new StorageError("invalid_argument", "bad secret kind");
  checkSecret(sealed);
  const row = getRemote(db, docId);
  if (!row) throw new StorageError("not_found", "no such remote");
  if (row.role === "view" && kind !== "view" && sealed !== null)
    throw new StorageError(
      "invalid_argument",
      "a view role holds no edit or owner secret",
    );
  if (sealed === null && kind === row.role)
    throw new StorageError("invalid_argument", "a role needs its own secret");
  db.prepare(
    `UPDATE remotes SET ${SECRET_COLUMNS[kind]} = ?, modified_at = ? WHERE doc_id = ?`,
  ).run(sealed, now, docId);
}

/** The document is Local again (Stop sharing, Keep as Local): its secrets go too. */
export function deleteRemote(
  db: SqliteDriver,
  docId: string,
  /** Only this share's row: a late call for an earlier share deletes nothing. */
  shareId?: string,
): boolean {
  const run =
    shareId === undefined
      ? db.prepare("DELETE FROM remotes WHERE doc_id = ?").run(docId)
      : db
          .prepare("DELETE FROM remotes WHERE doc_id = ? AND share_id = ?")
          .run(docId, shareId);
  return run.changes > 0;
}

/**
 * What the consent window shows before a share (details spec §8.2): the
 * document's stored size and its current images' bytes. The server's caps
 * are the real check.
 */
export function shareSize(
  db: SqliteDriver,
  docId: string,
): { title: string; docBytes: number; imageBytes: number } {
  const doc = db
    .prepare("SELECT title, size_bytes FROM docs WHERE id = ?")
    .get(docId);
  if (!doc) throw new StorageError("not_found", "no such document");
  const images = db
    .prepare(
      `SELECT COALESCE(SUM(b.size), 0) AS bytes FROM blobs b
       WHERE b.hash IN (SELECT hash FROM doc_blobs
         WHERE doc_id = ? AND kind = 'current' AND dropped_at IS NULL)`,
    )
    .get(docId);
  return {
    title: String(doc.title),
    docBytes: Number(doc.size_bytes),
    imageBytes: Number(images?.bytes ?? 0),
  };
}

/** A share this device can still stop: it holds the owner secret and the share runs. */
const RUNNING = "('pending', 'live', 'paused', 'view_only')";

/**
 * Documents with a share only this device can stop (P4.4c, #323 review):
 * the automatic Trash purge keeps them, because deleting the row would
 * delete the owner secret and leave the link running unstoppably.
 */
export function stoppableShares(db: SqliteDriver): Set<string> {
  return new Set(
    db
      .prepare(
        `SELECT doc_id FROM remotes
         WHERE owner_secret IS NOT NULL AND status IN ${RUNNING}`,
      )
      .all()
      .map((row) => String(row.doc_id)),
  );
}

/**
 * The shared documents inside a folder and its subfolders (in it or
 * trashed from it), for the folder Trash prompt and the purge guard.
 */
export function sharesInFolder(
  db: SqliteDriver,
  folderId: string,
): { docId: string; owner: boolean; title: string }[] {
  return db
    .prepare(
      `WITH RECURSIVE tree(id) AS (
         SELECT ?
         UNION SELECT f.id FROM folders f JOIN tree ON f.parent_id = tree.id)
       SELECT r.doc_id, r.owner_secret IS NOT NULL AS owner, d.title
       FROM remotes r JOIN docs d ON d.id = r.doc_id
       WHERE r.status IN ${RUNNING}
         AND (d.folder_id IN (SELECT id FROM tree)
           OR d.trashed_from IN (SELECT id FROM tree))`,
    )
    .all(folderId)
    .map((row) => ({
      docId: String(row.doc_id),
      owner: row.owner === 1,
      title: String(row.title),
    }));
}
