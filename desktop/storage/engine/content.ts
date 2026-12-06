/**
 * Document content: `load`, `append`, `compact` and `stateOf` (architecture
 * §5.2, §5.4 `content.ts`). The renderer owns the Y.Doc and compacts it
 * (D-A3); this module only stores bytes. It never parses an update, except
 * in {@link stateOf}, which merges stored rows for export and restore.
 *
 * Rule one: a Yjs update is never dropped once acknowledged. `append`
 * resolves only after COMMIT, and `compact` refuses an `upToSeq` that could
 * cover a row the renderer has not seen.
 */
import * as Y from "yjs";

import type { SqliteDriver } from "./driver";
import { StorageError } from "./errors";
import { titleKey } from "./format-2";
import { bumpRev, scalar, transaction } from "./sql";

/** The stored `updates.origin` values: `UPDATE_ORIGINS` in `lib/platform/doc-store.ts`. */
export const STORED_ORIGINS = [
  "local",
  "migration",
  "remote",
  "restore",
] as const;
export type StoredOrigin = (typeof STORED_ORIGINS)[number];

export type LoadedContent = {
  snapshot: Uint8Array | null;
  updates: Uint8Array[];
  maxSeq: number;
  schema: number;
  /**
   * In the Trash (alone or in a trashed folder) when loaded, read from the
   * same row as `schema`: a window reopened at launch is read-only from its
   * first frame, before the library's lists load (#480).
   */
  trashed: boolean;
};

export type AppendInput = {
  origin: StoredOrigin;
  update: Uint8Array;
  title?: string;
  snippet?: string;
  schemaTo?: number;
};

/** Title and snippet caps (architecture §7 `str(200)`; details spec §6.3). */
export const MAX_TITLE_LENGTH = 200;
export const MAX_SNIPPET_LENGTH = 300;

function docExists(db: SqliteDriver, docId: string): boolean {
  return scalar(db, "SELECT 1 FROM docs WHERE id = ?", docId) !== undefined;
}

function snapshotUpto(db: SqliteDriver, docId: string): number {
  const value = scalar(
    db,
    "SELECT upto_seq FROM snapshots WHERE doc_id = ?",
    docId,
  );
  return typeof value === "number" ? value : 0;
}

/**
 * The highest seq this document has: of its rows, or of the rows its
 * snapshot replaced. A compaction can't claim to cover more than this.
 */
function lastDocSeq(db: SqliteDriver, docId: string): number {
  const value = scalar(
    db,
    "SELECT MAX(seq) FROM updates WHERE doc_id = ?",
    docId,
  );
  return Math.max(
    typeof value === "number" ? value : 0,
    snapshotUpto(db, docId),
  );
}

export function load(db: SqliteDriver, docId: string): LoadedContent {
  const doc = db
    .prepare("SELECT schema, trashed_at FROM docs WHERE id = ?")
    .get(docId);
  if (!doc) throw new StorageError("not_found", "no such document");
  const snap = db
    .prepare("SELECT data, upto_seq FROM snapshots WHERE doc_id = ?")
    .get(docId);
  const upto = typeof snap?.upto_seq === "number" ? snap.upto_seq : 0;
  const rows = db
    .prepare(
      "SELECT seq, data FROM updates WHERE doc_id = ? AND seq > ? ORDER BY seq",
    )
    .all(docId, upto);
  const last = rows.at(-1)?.seq;
  return {
    snapshot: snap ? (snap.data as Uint8Array) : null,
    updates: rows.map((row) => row.data as Uint8Array),
    maxSeq: typeof last === "number" ? last : upto,
    schema: doc.schema as number,
    trashed: doc.trashed_at !== null,
  };
}

function validateAppend(input: AppendInput) {
  if (!STORED_ORIGINS.includes(input.origin))
    throw new StorageError("invalid_argument", "unknown origin");
  if (!(input.update instanceof Uint8Array) || input.update.byteLength === 0)
    throw new StorageError("invalid_argument", "empty update");
  if (
    input.schemaTo !== undefined &&
    (!Number.isInteger(input.schemaTo) || input.schemaTo < 0)
  )
    throw new StorageError("invalid_argument", "bad schemaTo");
}

/**
 * The per-document hard cap on desktop (D-O3): 32 MiB, measured as
 * `size_bytes` (the snapshot plus the rows not yet compacted). The
 * renderer compacts at max(1 MiB, 25% of the snapshot), so history never
 * holds a document much above its content. At the cap, appends that add
 * content are refused (`document_too_large`, not retryable) and the editor
 * goes read-only; a delete-only update still passes, as on the server.
 */
export const DOC_CAP_BYTES = 32 * 1024 * 1024;

/**
 * True when an update only deletes: the clock range it adds is empty.
 * `parseUpdateMeta` reads the update's header (its from and to clocks);
 * no document structure is parsed (principle 5). Not
 * `encodeStateVectorFromUpdate`: that skips clients whose structs don't
 * start at clock 0, so every follow-up insert would look delete-only.
 */
export function isDeleteOnly(update: Uint8Array): boolean {
  return clockRange(update).size === 0;
}

/**
 * An update with no inserts and no deletes (`Y.encodeStateAsUpdate` of an
 * empty doc: two zero bytes), as a migration that only records its schema
 * appends.
 */
export function isEmptyUpdate(update: Uint8Array): boolean {
  return update.byteLength === 2 && update[0] === 0 && update[1] === 0;
}

/**
 * Each client's clock after this update (`parseUpdateMeta(...).to`), from
 * the update's header, whatever clock it starts at. A malformed update is
 * `invalid_argument`.
 */
export function clockRange(update: Uint8Array): Map<number, number> {
  try {
    return Y.parseUpdateMeta(update).to;
  } catch {
    throw new StorageError("invalid_argument", "malformed update");
  }
}

/**
 * How far a `migration` append may take a document past its cap. The
 * inline-image migration (P2.6c) swaps data URLs for 77-character refs, so
 * the document shrinks at its next compaction: refusing it at the cap
 * would halt the window's saves and keep the bloat. The headroom bounds
 * what a renderer can add this way (about 1,000 images' worth of refs).
 */
export const MIGRATION_CAP_HEADROOM_BYTES = 256 * 1024;

/**
 * One row, plus the document's list metadata, in one transaction. Returns
 * the row's seq once committed. `head_seq` rises to it in the same
 * transaction (staleness is structural: the derived rows are now behind).
 * `modified_at` changes here only (D-O5), and never for a `migration`
 * append: the open hook's and the inline-image migration's edits are the
 * app's, not the writer's, so the Modified date stays. The renderer's title is still
 * accepted for an open document; `title_key` follows it.
 */
export function append(
  db: SqliteDriver,
  docId: string,
  input: AppendInput,
  now: number,
): number {
  validateAppend(input);
  return transaction(db, () => {
    const current = db
      .prepare(
        "SELECT size_bytes, title, head_seq, derived_seq FROM docs WHERE id = ?",
      )
      .get(docId);
    const migration = input.origin === "migration";
    const cap = DOC_CAP_BYTES + (migration ? MIGRATION_CAP_HEADROOM_BYTES : 0);
    if (
      current &&
      Number(current.size_bytes) + input.update.byteLength > cap &&
      !isDeleteOnly(input.update)
    )
      throw new StorageError("document_too_large", "document is at its cap");
    const title =
      input.title === undefined
        ? undefined
        : input.title.slice(0, MAX_TITLE_LENGTH);
    // The normalizer runs only when the title changed.
    const key =
      title === undefined || title === current?.title ? null : titleKey(title);
    const updated = db
      .prepare(
        `UPDATE docs SET
           modified_at = CASE WHEN ? THEN modified_at ELSE ? END,
           size_bytes = size_bytes + ?,
           title = COALESCE(?, title),
           title_key = COALESCE(?, title_key),
           snippet = COALESCE(?, snippet),
           schema = COALESCE(?, schema),
           remote_changed_at = CASE WHEN ? THEN ? ELSE remote_changed_at END
         WHERE id = ?`,
      )
      .run(
        migration ? 1 : 0,
        now,
        input.update.byteLength,
        title ?? null,
        key,
        input.snippet === undefined
          ? null
          : input.snippet.slice(0, MAX_SNIPPET_LENGTH),
        input.schemaTo ?? null,
        // Someone else's change: the Updated marker (P4.8, format 3).
        input.origin === "remote" ? 1 : 0,
        now,
        docId,
      );
    if (updated.changes === 0)
      throw new StorageError("not_found", "no such document");
    // Title, snippet and modified time are on the sidebar (architecture §8.1).
    bumpRev(db);
    const seq = db
      .prepare(
        "INSERT INTO updates (doc_id, data, origin, created_at) VALUES (?, ?, ?, ?)",
      )
      .run(docId, input.update, input.origin, now).lastInsertRowid;
    // A migration that changed nothing (it only records `schemaTo`) leaves
    // derived rows that were current as they are: the content is the same, so
    // the derive queue has nothing to redo (C8's no-op schema step).
    const stillDerived =
      migration &&
      isEmptyUpdate(input.update) &&
      current?.derived_seq !== null &&
      current?.derived_seq !== undefined &&
      Number(current.derived_seq) === Number(current.head_seq);
    db.prepare(
      `UPDATE docs SET head_seq = ?1,
         derived_seq = CASE WHEN ?2 THEN ?1 ELSE derived_seq END
       WHERE id = ?3`,
    ).run(seq, stillDerived ? 1 : 0, docId);
    return seq;
  });
}

/**
 * Stores `state` as the snapshot and deletes rows `seq ≤ upToSeq`, in one
 * transaction (D-A3). A stale compaction (`upToSeq` below the stored
 * snapshot's) changes nothing. An `upToSeq` past the document's last row
 * is refused: it could claim rows the renderer has never seen.
 */
export function compact(
  db: SqliteDriver,
  docId: string,
  state: Uint8Array,
  upToSeq: number,
): void {
  if (!Number.isInteger(upToSeq) || upToSeq < 0)
    throw new StorageError("invalid_argument", "bad upToSeq");
  if (!(state instanceof Uint8Array) || state.byteLength === 0)
    throw new StorageError("invalid_argument", "empty state");
  transaction(db, () => {
    if (!docExists(db, docId))
      throw new StorageError("not_found", "no such document");
    if (upToSeq > lastDocSeq(db, docId))
      throw new StorageError(
        "invalid_argument",
        "upToSeq is past the document's rows",
      );
    if (upToSeq < snapshotUpto(db, docId)) return;
    requireDominates(db, docId, state, upToSeq);
    db.prepare(
      `INSERT INTO snapshots (doc_id, data, upto_seq) VALUES (?, ?, ?)
       ON CONFLICT (doc_id) DO UPDATE SET data = excluded.data, upto_seq = excluded.upto_seq`,
    ).run(docId, state, upToSeq);
    db.prepare("DELETE FROM updates WHERE doc_id = ? AND seq <= ?").run(
      docId,
      upToSeq,
    );
    db.prepare(
      `UPDATE docs SET size_bytes = ? + COALESCE(
         (SELECT SUM(LENGTH(data)) FROM updates WHERE doc_id = ?), 0)
       WHERE id = ?`,
    ).run(state.byteLength, docId, docId);
  });
}

/**
 * I10 (offline revision §4.1): the new snapshot's state vector must
 * dominate what it replaces, the old snapshot and every row `seq ≤
 * upToSeq`, or the compaction would lose an update. Merges and reads state
 * vectors only; no structure is parsed.
 */
function requireDominates(
  db: SqliteDriver,
  docId: string,
  state: Uint8Array,
  upToSeq: number,
) {
  const parts: Uint8Array[] = [];
  const snapshot = db
    .prepare("SELECT data FROM snapshots WHERE doc_id = ?")
    .get(docId);
  if (snapshot) parts.push(snapshot.data as Uint8Array);
  for (const row of db
    .prepare(
      "SELECT data FROM updates WHERE doc_id = ? AND seq <= ? ORDER BY seq",
    )
    .all(docId, upToSeq))
    parts.push(row.data as Uint8Array);
  if (parts.length === 0) return;
  // Clock ranges, not encodeStateVectorFromUpdate: that skips any client
  // whose structs don't start at clock 0.
  const replaced = clockRange(
    parts.length === 1 ? (parts[0] as Uint8Array) : Y.mergeUpdates(parts),
  );
  const next = clockRange(state);
  for (const [client, clock] of replaced)
    if ((next.get(client) ?? 0) < clock)
      throw new StorageError(
        "invalid_argument",
        "the snapshot would lose updates it replaces",
      );
}

/**
 * The document's whole state as one update (for `.tinydoc`, restore and
 * the daily-copy reader). Merges without building a Y.Doc.
 */
export function stateOf(content: LoadedContent): Uint8Array {
  const parts = content.snapshot
    ? [content.snapshot, ...content.updates]
    : content.updates;
  if (parts.length === 0) return Y.encodeStateAsUpdate(new Y.Doc());
  return Y.mergeUpdates(parts);
}

/** Rows waiting for compaction, for diagnostics and T8. */
export function pendingRows(db: SqliteDriver): number {
  return Number(scalar(db, "SELECT COUNT(*) FROM updates") ?? 0);
}
