/**
 * Per-document versions (plan P4.0, D-A5; details spec §7; format 3). The
 * one versions store: P4.8's history UI (#274) saves, lists and reads
 * through it.
 *
 * - **Counts:** automatic versions (`auto`, and `pre_wipe` before a large
 *   batch of someone else's changes) keep the newest
 *   {@link MAX_AUTO_VERSIONS} per document; labelled ones the newest
 *   {@link MAX_LABELLED_VERSIONS}. Newest means highest `id`.
 * - **Bytes:** one version may be at most {@link MAX_VERSION_BYTES}
 *   (`too_large`), and a document's versions at most
 *   {@link VERSION_BUDGET_BYTES} together. Past the budget the oldest
 *   automatic versions go first, then the oldest labelled ones; the new
 *   version always stays (it is under the budget alone). So a document's
 *   history is bounded by bytes as well as counts (soak T8).
 * - Pruning runs in the save's own transaction, and reads each version's
 *   image hashes from its `assets` column, never its bytes.
 * - **State:** the document's stored snapshot and update rows, applied to
 *   a Y.Doc with garbage collection and encoded again, so a version keeps
 *   no deleted content. A caller may pass the `state` itself (P4.8's
 *   restore keeps the state it replaces).
 * - **Identical automatic saves are skipped:** an `auto` or `pre_wipe`
 *   state equal to the newest version's returns that version unsaved.
 * - **Pre-wipe** (T14): built from the rows before the remote batch,
 *   `seq < beforeSeq`. If a compaction already folded those rows into a
 *   snapshot that covers the batch, the state is gone, and the save is
 *   refused (`not_found`) rather than keeping the wiped text as a restore
 *   point.
 * - **Images** (image store §3.4): a save adds `kind='version'` `doc_blobs`
 *   rows for its hashes; pruning drops the rows no remaining version names.
 *   GC also keeps any hash in a stored version's `assets`.
 */
import * as Y from "yjs";

import { collectAssetRefsInBytes } from "@/lib/assets/asset-ref";
import { cleanText } from "@/lib/clean-text";

import type { SqliteDriver } from "./driver";
import { StorageError } from "./errors";
import { transaction } from "./sql";

export const MAX_AUTO_VERSIONS = 14;
export const MAX_LABELLED_VERSIONS = 20;
/** A version's label, in UTF-16 code units (the table's CHECK). */
export const MAX_VERSION_LABEL = 100;
/** One version (half the 32 MiB document cap). */
export const MAX_VERSION_BYTES = 16 * 1024 * 1024;
/** All of one document's versions together. */
export const VERSION_BUDGET_BYTES = 64 * 1024 * 1024;

export type VersionKind = "auto" | "pre_wipe" | "labelled";

export type VersionInfo = {
  id: number;
  docId: string;
  kind: VersionKind;
  label: string | null;
  createdAt: number;
  /** The highest update `seq` the state covers (0 for a caller's state). */
  uptoSeq: number;
  sizeBytes: number;
};

export type SaveVersionInput = (
  | { kind: "auto" }
  | { kind: "labelled"; label: string }
  /** Before a remote batch whose first stored row is `beforeSeq`. */
  | { kind: "pre_wipe"; beforeSeq: number }
) & {
  /** The state to keep, instead of the stored rows (a Yjs update). */
  state?: Uint8Array;
};

function cleanLabel(label: string): string {
  // Controls and bidi overrides never reach a list row (`cleanText`).
  const cleaned = cleanText(label);
  if (cleaned.length === 0 || cleaned.length > MAX_VERSION_LABEL)
    throw new StorageError("invalid_argument", "bad version label");
  return cleaned;
}

/** The merged rows `seq < beforeSeq` (all rows when null), with their last seq. */
function storedParts(
  db: SqliteDriver,
  docId: string,
  beforeSeq: number | null,
): { parts: Uint8Array[]; uptoSeq: number } {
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
  return { parts, uptoSeq: typeof last === "number" ? last : snapUpto };
}

/** One state with deleted content collected (a Y.Doc with `gc`). */
function collected(parts: readonly Uint8Array[]): Uint8Array {
  const doc = new Y.Doc({ gc: true });
  try {
    for (const part of parts) Y.applyUpdate(doc, part);
    return Y.encodeStateAsUpdate(doc);
  } catch {
    throw new StorageError("invalid_argument", "not a Yjs state");
  } finally {
    doc.destroy();
  }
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

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.byteLength === b.byteLength && a.every((byte, i) => byte === b[i]);

/**
 * Saves a version of `docId` and prunes the document's versions. An
 * automatic version equal to the newest is not saved again: the newest is
 * returned instead.
 */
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
  if (input.state !== undefined && !(input.state instanceof Uint8Array))
    throw new StorageError("invalid_argument", "bad state");
  return transaction(db, () => {
    if (!db.prepare("SELECT 1 AS found FROM docs WHERE id = ?").get(docId))
      throw new StorageError("not_found", "no such document");
    const stored =
      input.state === undefined
        ? storedParts(
            db,
            docId,
            input.kind === "pre_wipe" ? input.beforeSeq : null,
          )
        : { parts: [input.state], uptoSeq: 0 };
    const state = collected(stored.parts);
    if (state.byteLength > MAX_VERSION_BYTES)
      throw new StorageError("too_large", "version over its size cap");
    if (input.kind !== "labelled") {
      const newest = db
        .prepare(
          `SELECT ${INFO_COLUMNS}, data FROM versions
           WHERE doc_id = ? ORDER BY id DESC LIMIT 1`,
        )
        .get(docId);
      if (newest && sameBytes(newest.data as Uint8Array, state))
        return toInfo(newest);
    }
    const hashes = new Set<string>();
    collectAssetRefsInBytes(state, hashes);
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO versions (doc_id, kind, label, created_at, upto_seq,
           size_bytes, data, assets)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        docId,
        input.kind,
        label,
        now,
        stored.uptoSeq,
        state.byteLength,
        state,
        [...hashes].join(","),
      );
    pruneVersions(db, docId, now);
    const row = db
      .prepare(`SELECT ${INFO_COLUMNS} FROM versions WHERE id = ?`)
      .get(lastInsertRowid);
    if (!row) throw new StorageError("io_error", "version not stored");
    pinRefs(db, docId, hashes);
    return toInfo(row);
  });
}

/** The document's versions, newest first, without their bytes. */
export function listVersions(db: SqliteDriver, docId: string): VersionInfo[] {
  return db
    .prepare(
      `SELECT ${INFO_COLUMNS} FROM versions WHERE doc_id = ? ORDER BY id DESC`,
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

/** Adds `version` rows for the hashes that have bytes stored. */
function pinRefs(db: SqliteDriver, docId: string, hashes: Set<string>) {
  const upsert = db.prepare(
    `INSERT INTO doc_blobs (doc_id, hash, kind, dropped_at)
     SELECT ?, hash, 'version', NULL FROM blobs WHERE hash = ?
     ON CONFLICT (doc_id, hash, kind) DO UPDATE SET dropped_at = NULL`,
  );
  for (const hex of hashes) upsert.run(docId, hex);
}

/**
 * Keeps the newest {@link MAX_AUTO_VERSIONS} automatic and
 * {@link MAX_LABELLED_VERSIONS} labelled versions of `docId`, then drops
 * the oldest past {@link VERSION_BUDGET_BYTES}: automatic first, then
 * labelled. A pruned version's images keep their `version` row only while
 * a remaining version names them. Returns how many versions were deleted.
 */
export function pruneVersions(
  db: SqliteDriver,
  docId: string,
  now: number,
): number {
  const rows = db
    .prepare(
      "SELECT id, kind, size_bytes FROM versions WHERE doc_id = ? ORDER BY id DESC",
    )
    .all(docId)
    .map((row) => ({
      id: Number(row.id),
      labelled: row.kind === "labelled",
      bytes: Number(row.size_bytes),
    }));
  const doomed = new Set<number>();
  let automatic = 0;
  let labelled = 0;
  for (const row of rows) {
    const count = row.labelled ? ++labelled : ++automatic;
    if (count > (row.labelled ? MAX_LABELLED_VERSIONS : MAX_AUTO_VERSIONS))
      doomed.add(row.id);
  }
  let total = rows
    .filter((row) => !doomed.has(row.id))
    .reduce((sum, row) => sum + row.bytes, 0);
  for (const pass of [false, true])
    for (const row of [...rows].reverse()) {
      if (total <= VERSION_BUDGET_BYTES) break;
      if (row.labelled !== pass || doomed.has(row.id)) continue;
      doomed.add(row.id);
      total -= row.bytes;
    }
  if (doomed.size === 0) return 0;
  const remove = db.prepare("DELETE FROM versions WHERE id = ?");
  for (const id of doomed) remove.run(id);
  const kept = new Set<string>();
  for (const row of db
    .prepare("SELECT assets FROM versions WHERE doc_id = ?")
    .all(docId))
    for (const hex of String(row.assets).split(",")) if (hex) kept.add(hex);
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
  return doomed.size;
}
