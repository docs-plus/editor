/**
 * `derive.put` (offline revision §4.3, P2.6d's engine half; LK4a builds the
 * renderer queue and the IPC): writes one document's derived rows, its
 * `links` and `doc_headings`, with its title and snippet, in one
 * transaction.
 *
 * - **Shape:** `target_key` is 32 hex characters, `level` 1–6, `text` at
 *   most 160 characters and `context` at most 240; at most 5,000 link rows
 *   and 5,000 heading rows. C0, C1 and bidi controls are stripped from
 *   every text. A violation is refused (`invalid_argument`).
 * - **Freshness:** inside the transaction, `atSeq` must equal `head_seq`.
 *   Lower answers `stale` and writes nothing; higher is invalid.
 * - **Hashes:** the worker hashes the canonical rows; a renderer hash is
 *   never trusted. Only a side whose hash changed is rewritten.
 * - **Always advance:** `derived_seq = atSeq` even when nothing changed, or
 *   an unchanged document would loop in the queue forever.
 * - **Purged:** a no-op, answering `gone`.
 *
 * Authorisation (SEC-003) is main's: it forwards a call only for a document
 * it gave that renderer to derive, or one that renderer holds.
 */
import { load } from "./content";
import type { SqliteDriver } from "./driver";
import { StorageError } from "./errors";
import { titleKey } from "./format-2";
import type { Hasher } from "./host";
import { isLinkKey, MAX_NAME_LENGTH } from "./library-index";
import { resetDerivedChunk } from "./repair";
import { bumpRev, readMeta, scalar, transaction, writeMeta } from "./sql";

/** One `links` row, less `src_doc_id` (LK1's `toLinkRows`). */
export type DerivedLink = {
  ord: number;
  src_toc_id: string;
  target_key: string;
  target_toc_id: string;
  text: string;
  context: string;
};

/** One `doc_headings` row, less `doc_id` and `text_key` (the worker's). */
export type DerivedHeading = {
  ord: number;
  toc_id: string;
  level: number;
  text: string;
};

export type DerivedRows = {
  links: readonly DerivedLink[];
  headings: readonly DerivedHeading[];
  title: string;
  snippet: string;
};

export type DeriveResult = "ok" | "stale" | "gone";

export const MAX_DERIVED_ROWS = 5000;
export const MAX_DERIVED_TEXT = 160;
export const MAX_DERIVED_CONTEXT = 240;
const MAX_SNIPPET = 300;

// C0 and C1 controls, and the bidi embeddings, overrides and isolates.
// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
const CONTROLS = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g;

export function stripControls(text: string): string {
  return text.replace(CONTROLS, "");
}

function invalid(message: string): never {
  throw new StorageError("invalid_argument", message);
}

function checkText(value: unknown, max: number, what: string): string {
  if (typeof value !== "string") invalid(`${what} is not text`);
  const clean = stripControls(value);
  if (clean.length > max) invalid(`${what} is longer than ${max}`);
  return clean;
}

function checkOrd(value: unknown, index: number, what: string) {
  if (value !== index) invalid(`${what} ord ${String(value)} is not ${index}`);
}

/** Validates and cleans the rows; throws `invalid_argument`. */
export function checkDerivedRows(rows: DerivedRows): DerivedRows {
  if (rows.links.length > MAX_DERIVED_ROWS) invalid("too many links");
  if (rows.headings.length > MAX_DERIVED_ROWS) invalid("too many headings");
  const links = rows.links.map((link, index) => {
    checkOrd(link.ord, index, "link");
    if (!isLinkKey(link.target_key)) invalid("bad target_key");
    return {
      ord: index,
      src_toc_id: checkText(link.src_toc_id, MAX_DERIVED_TEXT, "src_toc_id"),
      target_key: link.target_key,
      target_toc_id: checkText(
        link.target_toc_id,
        MAX_DERIVED_TEXT,
        "target_toc_id",
      ),
      text: checkText(link.text, MAX_DERIVED_TEXT, "link text"),
      context: checkText(link.context, MAX_DERIVED_CONTEXT, "context"),
    };
  });
  const headings = rows.headings.map((heading, index) => {
    checkOrd(heading.ord, index, "heading");
    if (
      !Number.isInteger(heading.level) ||
      heading.level < 1 ||
      heading.level > 6
    )
      invalid("bad heading level");
    const tocId = checkText(heading.toc_id, MAX_DERIVED_TEXT, "toc_id");
    if (!tocId) invalid("empty toc_id");
    return {
      ord: index,
      toc_id: tocId,
      level: heading.level,
      text: checkText(heading.text, MAX_DERIVED_TEXT, "heading text"),
    };
  });
  return {
    links,
    headings,
    title: stripControls(String(rows.title)).slice(0, MAX_NAME_LENGTH),
    snippet: stripControls(String(rows.snippet)).slice(0, MAX_SNIPPET),
  };
}

/** A canonical hash of rows: field order fixed, values length-prefixed. */
export function hashRows(
  hasher: Hasher,
  rows: readonly Record<string, string | number>[],
): string {
  for (const row of rows)
    for (const value of Object.values(row)) {
      const text = String(value);
      hasher.update(`${text.length}:${text}|`);
    }
  return hasher.digest();
}

export function putDerived(
  db: SqliteDriver,
  sha256: () => Hasher,
  docId: string,
  atSeq: number,
  input: DerivedRows,
): DeriveResult {
  if (!Number.isInteger(atSeq) || atSeq < 0) invalid("bad atSeq");
  const rows = checkDerivedRows(input);
  const linksHash = hashRows(sha256(), rows.links);
  const headingsHash = hashRows(sha256(), rows.headings);
  return transaction(db, () => {
    const doc = db
      .prepare(
        "SELECT head_seq, links_hash, headings_hash FROM docs WHERE id = ?",
      )
      .get(docId);
    if (!doc) return "gone";
    const head = Number(doc.head_seq);
    if (atSeq < head) return "stale";
    if (atSeq > head) invalid("atSeq is ahead of head_seq");
    if (doc.links_hash !== linksHash) {
      db.prepare("DELETE FROM links WHERE src_doc_id = ?").run(docId);
      const insert = db.prepare(
        `INSERT INTO links (src_doc_id, ord, src_toc_id, target_key, target_toc_id, text, context)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      );
      for (const link of rows.links)
        insert.run(
          docId,
          link.ord,
          link.src_toc_id,
          link.target_key,
          link.target_toc_id,
          link.text,
          link.context,
        );
    }
    if (doc.headings_hash !== headingsHash) {
      db.prepare("DELETE FROM doc_headings WHERE doc_id = ?").run(docId);
      const insert = db.prepare(
        `INSERT INTO doc_headings (doc_id, ord, toc_id, level, text, text_key)
         VALUES (?, ?, ?, ?, ?, ?)`,
      );
      for (const heading of rows.headings)
        insert.run(
          docId,
          heading.ord,
          heading.toc_id,
          heading.level,
          heading.text,
          titleKey(heading.text),
        );
    }
    db.prepare(
      `UPDATE docs SET derived_seq = ?, links_hash = ?, headings_hash = ?,
         title = ?, title_key = ?, snippet = ? WHERE id = ?`,
    ).run(
      atSeq,
      linksHash,
      headingsHash,
      rows.title,
      titleKey(rows.title),
      rows.snippet,
      docId,
    );
    bumpRev(db);
    return "ok";
  });
}

const STALE_PAGE = 64;

/**
 * The next stale document for the derive queue (`docs_stale`, in id
 * order), or null. It pages past skipped ids, so any number of open or
 * failed documents can't hide the rest of the queue.
 */
export function nextStale(
  db: SqliteDriver,
  skip: (docId: string) => boolean = () => false,
): string | null {
  const page = db.prepare(
    `SELECT id FROM docs WHERE derived_seq IS NOT head_seq AND id > ?
     ORDER BY id LIMIT ${STALE_PAGE}`,
  );
  for (let after = ""; ; ) {
    const rows = page.all(after);
    for (const row of rows) {
      const id = String(row.id);
      if (!skip(id)) return id;
      after = id;
    }
    if (rows.length < STALE_PAGE) return null;
  }
}

/**
 * One document for the derive queue (offline revision §4.3): its id, its
 * `head_seq` and its stored content. Nothing is claimed: the queue only
 * reads.
 */
export type DeriveJob = {
  docId: string;
  atSeq: number;
  snapshot: Uint8Array | null;
  updates: Uint8Array[];
};

/**
 * The next job, or null. `head_seq` and the content are one consistent
 * read: the storage worker runs one request at a time, synchronously, on
 * its one connection, so no append can land between the two reads, and
 * rows derived from that content may claim `atSeq`.
 */
export function nextDeriveJob(
  db: SqliteDriver,
  skip: (docId: string) => boolean,
): DeriveJob | null {
  const docId = nextStale(db, skip);
  if (docId === null) return null;
  const atSeq = Number(
    scalar(db, "SELECT head_seq FROM docs WHERE id = ?", docId),
  );
  const { snapshot, updates } = load(db, docId);
  return { docId, atSeq, snapshot, updates };
}

/**
 * Compares `meta.derive_version` with this build's `DERIVE_VERSION` at
 * open (§3.2, §4.5): a mismatch resets derivation through Rebuild index's
 * chunks, then records the version, so a crash part way resets again.
 * Returns how many documents it reset.
 */
export function syncDeriveVersion(db: SqliteDriver, version: number): number {
  if (readMeta(db, "derive_version") === String(version)) return 0;
  let reset = 0;
  for (let chunk = resetDerivedChunk(db); chunk > 0; ) {
    reset += chunk;
    chunk = resetDerivedChunk(db);
  }
  writeMeta(db, "derive_version", String(version));
  return reset;
}

/** At most this many rows answer one `backlinks` read (the Linked from list). */
export const MAX_BACKLINK_ROWS = 2_000;

/**
 * The sources a Linked from read counts and lists: live, non-template
 * documents (§4.4), never the target itself (a link from a document to
 * itself is not a backlink). `?` 1 and 2 are both the target's link key.
 */
const LIVE_SOURCES = `l.target_key = ? AND d.trashed_at IS NULL AND d.kind = 'doc'
  AND d.link_key <> ?`;

/**
 * Links to `linkKey`, most recently opened source first (never-opened
 * sources last), then by source and link order (search-linking §5), at
 * most `limit`. Each row carries its source's current title and the
 * heading of the section the link sits in (`doc_headings`).
 *
 * Cost is bounded by `limit`, not by how many links there are: the rows
 * are picked in `links_target` order, so the `LIMIT` stops the index walk
 * early, and only the rows kept get their wide columns, heading lookup and
 * recency sort. Past the cap, the rows shown are therefore the first by
 * source id, not the most recent (Linked from says it shows a part). At
 * 10,000 sources with 30 headings each this read takes about 5–6 ms
 * whether each links here once or twenty times.
 */
export function backlinks(
  db: SqliteDriver,
  linkKey: string,
  limit = MAX_BACKLINK_ROWS,
) {
  return db
    .prepare(
      `WITH picked AS (
         SELECT l.src_doc_id AS src, l.ord AS ord
         FROM links l JOIN docs d ON d.id = l.src_doc_id
         WHERE ${LIVE_SOURCES}
         ORDER BY l.src_doc_id, l.ord
         LIMIT ?
       )
       SELECT p.src AS src_doc_id, p.ord AS ord, l.src_toc_id, l.target_toc_id,
         l.text, l.context, d.title AS src_title,
         (SELECT h.text FROM doc_headings h
           WHERE h.doc_id = p.src AND h.toc_id = l.src_toc_id
           ORDER BY h.ord LIMIT 1) AS src_heading
       FROM picked p
       JOIN links l ON l.src_doc_id = p.src AND l.ord = p.ord
       JOIN docs d ON d.id = p.src
       ORDER BY d.opened_at IS NULL, d.opened_at DESC, p.src, p.ord`,
    )
    .all(linkKey, linkKey, Math.max(0, Math.floor(limit)));
}

/**
 * How many documents link to `linkKey` (the same sources, uncapped). It
 * walks every matching `links_target` entry (about 9 ms at 50,000 links,
 * 28 ms at 200,000), so Linked from asks only when the rows were capped.
 */
export function backlinkCount(db: SqliteDriver, linkKey: string): number {
  return Number(
    scalar(
      db,
      `SELECT COUNT(*) FROM (
         SELECT DISTINCT src_doc_id AS src FROM links WHERE target_key = ?
       ) s JOIN docs d ON d.id = s.src
       WHERE d.trashed_at IS NULL AND d.kind = 'doc' AND d.link_key <> ?`,
      linkKey,
      linkKey,
    ) ?? 0,
  );
}

/**
 * What the link card shows for a closed document (search-linking §4.5,
 * Q10 as decided: headings come from the derived `doc_headings`, with no
 * document load): its snippet, and the text of heading `tocId` when the
 * link points at one. Null fields when the document or heading is gone;
 * a trashed document still answers (the card says "In Trash").
 */
export function linkPeek(
  db: SqliteDriver,
  docId: string,
  tocId: string | null,
): { snippet: string | null; heading: string | null } {
  const snippet = scalar(db, "SELECT snippet FROM docs WHERE id = ?", docId);
  const heading = tocId
    ? scalar(
        db,
        `SELECT text FROM doc_headings WHERE doc_id = ? AND toc_id = ?
         ORDER BY ord LIMIT 1`,
        docId,
        tocId,
      )
    : undefined;
  return {
    snippet: typeof snippet === "string" ? snippet : null,
    heading: typeof heading === "string" ? heading : null,
  };
}

/** How many documents still need deriving (diagnostics, T22). */
export function staleCount(db: SqliteDriver): number {
  return Number(
    scalar(db, "SELECT COUNT(*) FROM docs WHERE derived_seq IS NOT head_seq"),
  );
}
