/**
 * Per-document versions (plan P4.0, D-A5; details spec §7; format 3).
 *
 * - **Automatic** versions (`auto`, and `pre_wipe` before a large batch of
 *   someone else's changes) keep the newest {@link MAX_AUTO_VERSIONS} per
 *   document; **labelled** ones keep the newest {@link MAX_LABELLED_VERSIONS}.
 *   Every save prunes in the same transaction, so a document never holds
 *   more (soak T8).
 * - A version is a whole state, merged from the stored snapshot and update
 *   rows without building a Y.Doc (as `stateOf`).
 * - **Pre-wipe** (T14): built from the rows that came *before* the remote
 *   batch, `seq < beforeSeq`. If a compaction already folded those rows
 *   into a snapshot that covers the batch, that state is gone and the save
 *   is refused (`not_found`) rather than storing the wiped text as a
 *   restore point.
 * - **Images** (image store §3.4): saving a version adds `kind='version'`
 *   `doc_blobs` rows for its refs; pruning drops the rows no remaining
 *   version of the document names. GC also keeps any hash a stored version
 *   names (`assets.ts` `storedRefs`).
 */
import * as Y from "yjs";

import { cleanText } from "@/lib/clean-text";

import { refsIn } from "./assets";
import type { SqliteDriver } from "./driver";
import { StorageError } from "./errors";
import { transaction } from "./sql";

export const MAX_AUTO_VERSIONS = 14;
export const MAX_LABELLED_VERSIONS = 20;
/** A version's label, in UTF-16 code units (the table's CHECK). */
export const MAX_VERSION_LABEL = 100;

export type VersionKind = "auto" | "pre_wipe" | "labelled";

export type VersionInfo = {
  id: number;
  docId: string;
  kind: VersionKind;
  label: string | null;
  createdAt: number;
  /** The highest update `seq` the state covers. */
  uptoSeq: number;
  sizeBytes: number;
};

function cleanLabel(label: string): string {
  // Controls and bidi overrides never reach a list row (`cleanText`).
  const cleaned = cleanText(label);
  if (cleaned.length === 0 || cleaned.length > MAX_VERSION_LABEL)
    throw new StorageError("invalid_argument", "bad version label");
  return cleaned;
}

/** The document's state from rows `seq < beforeSeq` (all rows when null). */
function stateBefore(
  db: SqliteDriver,
  docId: string,
  beforeSeq: number | null,
): { state: Uint8Array; uptoSeq: number } {
  const doc = db.prepare("SELECT 1 AS found FROM docs WHERE id = ?").get(docId);
  if (!doc) throw new StorageError("not_found", "no such document");
  const snap = db
    .prepare("SELECT data, upto_seq FROM snapshots WHERE doc_id = ?")
    .get(docId);
  const snapUpto = typeof snap?.upto_seq === "number" ? snap.upto_seq : 0;
  if (beforeSeq !== null && snap && snapUpto >= beforeSeq)
    throw new StorageError(
      "not_found",
      "the rows before that seq were already compacted",
    );
  const rows = db
    .prepare(
      `SELECT seq, data FROM updates
       WHERE doc_id = ? AND seq > ? AND seq < ? ORDER BY seq`,
    )
    .all(docId, snapUpto, beforeSeq ?? Number.MAX_SAFE_INTEGER);
  const parts: Uint8Array[] = [];
  if (snap) parts.push(snap.data as Uint8Array);
  for (const row of rows) parts.push(row.data as Uint8Array);
  const last = rows.at(-1)?.seq;
  return {
    state:
      parts.length === 0
        ? Y.encodeStateAsUpdate(new Y.Doc())
        : parts.length === 1
          ? (parts[0] as Uint8Array)
          : Y.mergeUpdates(parts),
    uptoSeq: typeof last === "number" ? last : snapUpto,
  };
}

const toInfo = (row: Record<string, unknown>): VersionInfo => ({
  id: Number(row.id),
  docId: String(row.doc_id),
  kind: row.kind as VersionKind,
  label: row.label === null ? null : String(row.label),
  createdAt: Number(row.created_at),
  uptoSeq: Number(row.upto_seq),
  sizeBytes: Number(row.size_bytes),
});

const INFO_COLUMNS =
  "id, doc_id, kind, label, created_at, upto_seq, size_bytes";

export type SaveVersionInput =
  | { kind: "auto" }
  | { kind: "labelled"; label: string }
  /** Before a remote batch whose first stored row is `beforeSeq`. */
  | { kind: "pre_wipe"; beforeSeq: number };

/** Saves a version of `docId` and prunes the document's versions. */
export function saveVersion(
  db: SqliteDriver,
  docId: string,
  input: SaveVersionInput,
  now: number,
): VersionInfo {
  const label = input.kind === "labelled" ? cleanLabel(input.label) : null;
  if (
    input.kind === "pre_wipe" &&
    (!Number.isSafeInteger(input.beforeSeq) || input.beforeSeq < 1)
  )
    throw new StorageError("invalid_argument", "bad beforeSeq");
  return transaction(db, () => {
    const { state, uptoSeq } = stateBefore(
      db,
      docId,
      input.kind === "pre_wipe" ? input.beforeSeq : null,
    );
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO versions (doc_id, kind, label, created_at, upto_seq, size_bytes, data)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(docId, input.kind, label, now, uptoSeq, state.byteLength, state);
    pinRefs(db, docId, state);
    pruneVersions(db, docId, now);
    const row = db
      .prepare(`SELECT ${INFO_COLUMNS} FROM versions WHERE id = ?`)
      .get(lastInsertRowid);
    if (!row) throw new StorageError("io_error", "version not stored");
    return toInfo(row);
  });
}

/** The document's versions, newest first, without their bytes. */
export function listVersions(db: SqliteDriver, docId: string): VersionInfo[] {
  return db
    .prepare(
      `SELECT ${INFO_COLUMNS} FROM versions WHERE doc_id = ?
       ORDER BY created_at DESC, id DESC`,
    )
    .all(docId)
    .map(toInfo);
}

/** One version's state, for preview and restore (P4.8). */
export function readVersion(
  db: SqliteDriver,
  docId: string,
  id: number,
): Uint8Array {
  const row = db
    .prepare("SELECT data FROM versions WHERE id = ? AND doc_id = ?")
    .get(id, docId);
  if (!row) throw new StorageError("not_found", "no such version");
  return row.data as Uint8Array;
}

/** Adds `version` rows for the refs in `state` that have bytes stored. */
function pinRefs(db: SqliteDriver, docId: string, state: Uint8Array) {
  const refs = new Set<string>();
  refsIn(state, refs);
  const upsert = db.prepare(
    `INSERT INTO doc_blobs (doc_id, hash, kind, dropped_at)
     SELECT ?, hash, 'version', NULL FROM blobs WHERE hash = ?
     ON CONFLICT (doc_id, hash, kind) DO UPDATE SET dropped_at = NULL`,
  );
  for (const hex of refs) upsert.run(docId, hex);
}

/**
 * Keeps the newest {@link MAX_AUTO_VERSIONS} automatic and
 * {@link MAX_LABELLED_VERSIONS} labelled versions of `docId`. A pruned
 * version's images keep their `version` row only while a remaining version
 * names them. Returns how many versions were deleted.
 */
export function pruneVersions(
  db: SqliteDriver,
  docId: string,
  now: number,
): number {
  const doomed = (labelled: boolean, keep: number) =>
    db
      .prepare(
        `SELECT id FROM versions
         WHERE doc_id = ? AND (kind = 'labelled') = ?
         ORDER BY created_at DESC, id DESC LIMIT -1 OFFSET ?`,
      )
      .all(docId, labelled ? 1 : 0, keep)
      .map((row) => Number(row.id));
  const ids = [
    ...doomed(false, MAX_AUTO_VERSIONS),
    ...doomed(true, MAX_LABELLED_VERSIONS),
  ];
  if (ids.length === 0) return 0;
  const remove = db.prepare("DELETE FROM versions WHERE id = ?");
  for (const id of ids) remove.run(id);
  const kept = new Set<string>();
  const data = db.prepare("SELECT data FROM versions WHERE id = ?");
  for (const row of db
    .prepare("SELECT id FROM versions WHERE doc_id = ?")
    .all(docId)) {
    const bytes = data.get(Number(row.id))?.data;
    if (bytes instanceof Uint8Array) refsIn(bytes, kept);
  }
  const drop = db.prepare(
    `UPDATE doc_blobs SET dropped_at = ?
     WHERE doc_id = ? AND hash = ? AND kind = 'version' AND dropped_at IS NULL`,
  );
  for (const row of db
    .prepare(
      "SELECT hash FROM doc_blobs WHERE doc_id = ? AND kind = 'version' AND dropped_at IS NULL",
    )
    .all(docId)) {
    const hash = String(row.hash);
    if (!kept.has(hash)) drop.run(now, docId, hash);
  }
  return ids.length;
}
