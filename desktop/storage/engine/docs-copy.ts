/**
 * Duplicating and restoring documents (offline revision §4.2, P2.6d). Both
 * create rows through `insertDoc` and write the content as one
 * `origin='restore'` update, so `head_seq` rises and the new document is
 * stale until the derive queue derives it. Derived rows (`links`,
 * `doc_headings`) are never copied.
 */
import * as Y from "yjs";

import { stateWithoutComments } from "@/lib/comments/copies";
import { cleanTagName, MAX_TAGS_PER_DOC } from "@/lib/library/tag-rules";

import { DOC_CAP_BYTES, load, stateOf } from "./content";
import type { SqliteDriver } from "./driver";
import { StorageError } from "./errors";
import {
  cleanName,
  type DocKind,
  indexWrite,
  insertDoc,
  isLinkKey,
  requireId,
  requireUuid,
} from "./library-index";
import { randomHex32, scalar } from "./sql";
import { ensureTag } from "./tags";

function writeState(
  db: SqliteDriver,
  docId: string,
  state: Uint8Array,
  now: number,
) {
  if (state.byteLength > DOC_CAP_BYTES)
    throw new StorageError("document_too_large", "over the 32 MiB cap");
  const seq = db
    .prepare(
      "INSERT INTO updates (doc_id, data, origin, created_at) VALUES (?, ?, 'restore', ?)",
    )
    .run(docId, state, now).lastInsertRowid;
  db.prepare("UPDATE docs SET head_seq = ?, size_bytes = ? WHERE id = ?").run(
    seq,
    state.byteLength,
    docId,
  );
}

/**
 * `duplicateDoc` (§4.2): a new document (new id, `link_key` and `lineage`)
 * in the same folder, with the merged state, the tags, the view row and
 * the `current` image rows. Duplicate leaves comments out (comments C7,
 * §6.4); `keepComments` keeps them for a view-only share's fork, so its
 * offline edits keep their discussion. The new lineage gives this device
 * a new author id there (SEC-002): its owner resolves or deletes any
 * thread, but can't edit messages written under the old id.
 */
export function duplicateDoc(
  db: SqliteDriver,
  sourceId: string,
  now: number,
  { keepComments = false }: { keepComments?: boolean } = {},
): { id: string; linkKey: string; rev: number } {
  const id = crypto.randomUUID();
  const linkKey = randomHex32();
  const rev = indexWrite(db, () => {
    const source = db
      .prepare(
        "SELECT title, folder_id, sort_key, kind, schema, trashed_at FROM docs WHERE id = ?",
      )
      .get(sourceId);
    if (!source) throw new StorageError("not_found", "no such document");
    if (source.trashed_at !== null)
      throw new StorageError("invalid_argument", "document is in the Trash");
    insertDoc(
      db,
      {
        id,
        title: String(source.title),
        folderId:
          typeof source.folder_id === "string" ? source.folder_id : null,
        sortKey: String(source.sort_key),
        kind: source.kind as DocKind,
        schema: Number(source.schema),
        lineage: crypto.randomUUID(),
        linkKey,
      },
      now,
    );
    const state = stateOf(load(db, sourceId));
    writeState(db, id, keepComments ? state : stateWithoutComments(state), now);
    db.prepare(
      "INSERT INTO doc_tags (doc_id, tag_id) SELECT ?, tag_id FROM doc_tags WHERE doc_id = ?",
    ).run(id, sourceId);
    db.prepare(
      `INSERT INTO doc_view (doc_id, width, place, remote_images)
       SELECT ?, width, place, remote_images FROM doc_view WHERE doc_id = ?`,
    ).run(id, sourceId);
    // Every live reference of the source, provisional ones included (an
    // image inserted since its last recount): the copy's state holds it,
    // so the copy must keep it alive even if the source then drops it.
    db.prepare(
      `INSERT INTO doc_blobs (doc_id, hash, kind, dropped_at)
       SELECT DISTINCT ?, hash, 'current', NULL FROM doc_blobs
       WHERE doc_id = ? AND kind <> 'version' AND dropped_at IS NULL`,
    ).run(id, sourceId);
  });
  return { id, linkKey, rev };
}

/** A document as a backup carries it (a backup zip or `library.json`). */
export type BackupDoc = {
  id: string;
  title: string;
  kind: DocKind;
  schema: number;
  lineage: string;
  linkKey: string;
  folderId: string | null;
};

/**
 * `restoreDoc(row, state)` of §4.2, for a backup restore (S8c): keeps
 * `link_key` and `lineage`. If the id, `link_key` or `lineage` collides
 * with a document already here, it inserts a **new** row with a new id and
 * a new `link_key` (keeping the lineage) and reports the duplicate. It
 * never updates identity (`docs_identity_frozen`, I5). The state is
 * written as one `restore` update; the document is stale until derived.
 */
export function restoreDocFromBackup(
  db: SqliteDriver,
  row: BackupDoc,
  state: Uint8Array,
  now: number,
): { id: string; linkKey: string; duplicateOf: string | null; rev: number } {
  requireId(row.id, "document id");
  requireUuid(row.lineage, "lineage");
  if (!isLinkKey(row.linkKey))
    throw new StorageError("invalid_argument", "bad link key");
  if (state.byteLength === 0)
    throw new StorageError("invalid_argument", "empty state");
  // A state that doesn't apply cleanly is refused before anything is written.
  try {
    const scratch = new Y.Doc();
    Y.applyUpdate(scratch, state);
    scratch.destroy();
  } catch {
    throw new StorageError(
      "invalid_argument",
      "the backup state doesn't apply",
    );
  }
  let id = row.id;
  let linkKey = row.linkKey;
  let duplicateOf: string | null = null;
  const rev = indexWrite(db, () => {
    const clash = db
      .prepare(
        "SELECT id FROM docs WHERE id = ? OR link_key = ? OR lineage = ? LIMIT 1",
      )
      .get(row.id, row.linkKey, row.lineage);
    if (clash) {
      duplicateOf = String(clash.id);
      id = crypto.randomUUID();
      linkKey = randomHex32();
    }
    const folderLive =
      row.folderId !== null &&
      scalar(
        db,
        "SELECT 1 FROM folders WHERE id = ? AND trashed_at IS NULL",
        row.folderId,
      ) !== undefined;
    insertDoc(
      db,
      {
        id,
        title: row.title,
        folderId: folderLive ? row.folderId : null,
        sortKey: "",
        kind: row.kind,
        schema: row.schema,
        lineage: row.lineage,
        linkKey,
      },
      now,
    );
    writeState(db, id, state, now);
    // A purged document with this id left image rows marked dropped; the
    // restored one references the same images, so the GC grace must not
    // run out on them (I11). The image recount settles them later.
    db.prepare(
      "UPDATE doc_blobs SET dropped_at = NULL WHERE doc_id = ? AND kind <> 'version'",
    ).run(id);
  });
  return { id, linkKey, duplicateOf, rev };
}

/** A single file's import (P2.8b), converted and migrated by the renderer. */
export type ImportDocInput = {
  title: string;
  /** A live folder, else the Library root. */
  folderId: string | null;
  schema: number;
  /**
   * A `.tinydoc`'s lineage. Kept when no document here has it, so opening
   * the same backup again is recognised; otherwise a new one is minted.
   */
  lineage: string | null;
  /** Tag names; created when the library has none with the same key. */
  tags: readonly string[];
  /** From Markdown front matter; `now` when absent. */
  createdAt: number | null;
  modifiedAt: number | null;
  /** The file's base name, for `import_sources.relative_path`. */
  sourceName: string | null;
  /**
   * The file's path inside the import (IM1: what LK5 resolves links
   * against); preferred to `sourceName` when given.
   */
  sourcePath?: string | null;
  /** SHA-256 of the file's bytes (64 hex), for duplicate skip (§4.3). */
  sourceHash?: string | null;
  /** Where it came from: `file`, or an app (`obsidian`). */
  sourceApp?: string | null;
};

const SOURCE_HASH = /^[0-9a-f]{64}$/;
const SOURCE_APP = /^[a-z]{1,16}$/;

/** Front-matter dates outside this range are ignored. */
const MAX_FUTURE_MS = 24 * 60 * 60 * 1000;

function saneDate(value: number | null, now: number): number | null {
  return value !== null &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= now + MAX_FUTURE_MS
    ? value
    : null;
}

/**
 * `importDoc` (P2.8b; onboarding §4.6 "Commit and the import guard"): a
 * new document (new id and `link_key`; the file never carries them) with
 * `state` as one `restore` update, its tags, and an `import_sources` row,
 * in one transaction. The caller has run the import guard
 * (`checkImport`, in `protocol.ts`: the engine imports no `lib/` module
 * but the key functions), so the state is Yjs of known names, under the
 * cap. `doc_view` gets no row: remote images stay off (`remote_images = 0`).
 */
export function importDoc(
  db: SqliteDriver,
  input: ImportDocInput,
  state: Uint8Array,
  now: number,
  /** Inside the transaction, once the row exists: the import's image rows. */
  withDoc?: (id: string) => void,
): { id: string; linkKey: string; lineage: string; rev: number } {
  if (state.byteLength === 0)
    throw new StorageError("invalid_argument", "empty state");
  if (!Number.isSafeInteger(input.schema) || input.schema < 0)
    throw new StorageError("invalid_argument", "bad schema");
  if (input.folderId !== null) requireId(input.folderId, "folder id");
  if (input.lineage !== null) requireUuid(input.lineage, "lineage");
  const id = crypto.randomUUID();
  const linkKey = randomHex32();
  let lineage = input.lineage ?? crypto.randomUUID();
  const rev = indexWrite(db, () => {
    if (
      input.lineage !== null &&
      scalar(db, "SELECT 1 FROM docs WHERE lineage = ?", input.lineage) !==
        undefined
    )
      lineage = crypto.randomUUID();
    const folderLive =
      input.folderId !== null &&
      scalar(
        db,
        "SELECT 1 FROM folders WHERE id = ? AND trashed_at IS NULL",
        input.folderId,
      ) !== undefined;
    insertDoc(
      db,
      {
        id,
        title: cleanName(input.title),
        folderId: folderLive ? input.folderId : null,
        sortKey: "",
        kind: "doc",
        schema: input.schema,
        lineage,
        linkKey,
        // Never opened yet: a large import doesn't flood Recent (review
        // of #359). Opening it stamps the time.
        openedAt: null,
      },
      now,
    );
    writeState(db, id, state, now);
    const created = saneDate(input.createdAt, now);
    const modified = saneDate(input.modifiedAt, now);
    if (created !== null || modified !== null)
      db.prepare(
        "UPDATE docs SET created_at = COALESCE(?, created_at), modified_at = COALESCE(?, modified_at) WHERE id = ?",
      ).run(created, modified ?? created, id);
    const tagIds = new Set<string>();
    for (const name of input.tags) {
      const clean = cleanTagName(name);
      if (!clean || tagIds.size >= MAX_TAGS_PER_DOC) continue;
      tagIds.add(ensureTag(db, clean, now).id);
    }
    const tag = db.prepare(
      "INSERT INTO doc_tags (doc_id, tag_id) VALUES (?, ?)",
    );
    for (const tagId of tagIds) tag.run(id, tagId);
    const hash = input.sourceHash ?? null;
    const app = input.sourceApp ?? "file";
    db.prepare(
      "INSERT INTO import_sources (doc_id, relative_path, source_app, source_hash, imported_at) VALUES (?, ?, ?, ?, ?)",
    ).run(
      id,
      (input.sourcePath ?? input.sourceName)?.slice(0, 1024) ?? null,
      SOURCE_APP.test(app) ? app : "file",
      hash !== null && SOURCE_HASH.test(hash) ? hash : null,
      now,
    );
    withDoc?.(id);
  });
  return { id, linkKey, lineage, rev };
}

/**
 * The document that has `lineage` and isn't in the Trash ("This is a
 * backup of …", plan §5.3), the most recently changed one if copies share
 * it, else null.
 */
export function findLineage(
  db: SqliteDriver,
  lineage: string,
): { id: string; title: string } | null {
  requireUuid(lineage, "lineage");
  const row = db
    .prepare(
      "SELECT id, title FROM docs WHERE lineage = ? AND trashed_at IS NULL ORDER BY modified_at DESC LIMIT 1",
    )
    .get(lineage);
  return row ? { id: String(row.id), title: String(row.title) } : null;
}

/**
 * Whether a document with `lineage` is here: `live`, only in the Trash
 * (`trashed`), or not at all. Restore from backup leaves both kinds as
 * they are, so restoring twice never adds a second copy of a document
 * waiting in the Trash.
 */
export function lineageStatus(
  db: SqliteDriver,
  lineage: string,
): "live" | "trashed" | null {
  requireUuid(lineage, "lineage");
  const row = db
    .prepare(
      "SELECT MIN(trashed_at IS NOT NULL) AS trashed FROM docs WHERE lineage = ?",
    )
    .get(lineage);
  if (!row || row.trashed === null) return null;
  return Number(row.trashed) === 0 ? "live" : "trashed";
}

/** Every document of a lineage, live or in the Trash. */
export function lineageIds(db: SqliteDriver, lineage: string): string[] {
  requireUuid(lineage, "lineage");
  return db
    .prepare("SELECT id FROM docs WHERE lineage = ?")
    .all(lineage)
    .map((row) => String(row.id));
}

/** Outline anchors an import gives headings that have none: not content. */
const ANCHOR_ATTRS = new Set(["id", "data-toc-id"]);

/** A node's content as text: names, attributes (sorted, no anchors), text and marks. */
function contentOf(node: Y.XmlElement | Y.XmlFragment | Y.XmlText): string {
  if (node instanceof Y.XmlText) return JSON.stringify(node.toDelta());
  const children = node
    .toArray()
    .map((child) =>
      child instanceof Y.XmlHook ? "" : contentOf(child as Y.XmlElement),
    )
    .join("");
  if (!(node instanceof Y.XmlElement)) return children;
  const attrs = Object.entries(node.getAttributes())
    .filter(([key]) => !ANCHOR_ATTRS.has(key))
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `<${node.nodeName}${JSON.stringify(attrs)}>${children}</>`;
}

/**
 * Whether two states have the same content. Not the same history: a
 * restore imports a file as a fresh document, so its copy never shares the
 * file's Yjs ids (nor, for a heading that had none, its outline anchor).
 * An unreadable state matches nothing.
 */
export function sameContent(a: Uint8Array, b: Uint8Array): boolean {
  const read = (state: Uint8Array) => {
    const doc = new Y.Doc();
    try {
      Y.applyUpdate(doc, state);
      return contentOf(doc.getXmlFragment("default"));
    } finally {
      doc.destroy();
    }
  };
  try {
    return read(a) === read(b);
  } catch {
    return false;
  }
}

/** At most this many hashes per `findImportSources` call. */
export const MAX_SOURCE_HASHES = 10_000;

export type ImportSourceMatch = {
  hash: string;
  docId: string;
  title: string;
  importedAt: number | null;
};

/**
 * Live (not trashed) documents imported from these file hashes (IM1
 * duplicate skip, onboarding §4.3): the newest import per hash. Hashes
 * that aren't 64 lower-case hex characters are ignored.
 */
export function findImportSources(
  db: SqliteDriver,
  hashes: readonly string[],
): ImportSourceMatch[] {
  if (hashes.length > MAX_SOURCE_HASHES)
    throw new StorageError("invalid_argument", "too many hashes");
  const query = db.prepare(
    `SELECT s.doc_id AS doc_id, d.title AS title, s.imported_at AS imported_at
       FROM import_sources s JOIN docs d ON d.id = s.doc_id
      WHERE s.source_hash = ? AND d.trashed_at IS NULL
      ORDER BY s.imported_at DESC LIMIT 1`,
  );
  const out: ImportSourceMatch[] = [];
  for (const hash of new Set(hashes)) {
    if (!SOURCE_HASH.test(hash)) continue;
    const row = query.get(hash);
    if (!row) continue;
    out.push({
      hash,
      docId: String(row.doc_id),
      title: String(row.title),
      importedAt: row.imported_at === null ? null : Number(row.imported_at),
    });
  }
  return out;
}

/** What a `.tinydoc` export's header carries for a document (S8). */
export function docIdentity(
  db: SqliteDriver,
  id: string,
): { lineage: string; schema: number } {
  const row = db
    .prepare("SELECT lineage, schema FROM docs WHERE id = ?")
    .get(id);
  if (!row) throw new StorageError("not_found", "no such document");
  return { lineage: String(row.lineage), schema: Number(row.schema) };
}
