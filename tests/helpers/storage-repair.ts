/**
 * Test helpers for repair and rebuild (offline revision §4.5, P2.6f): raw
 * access to a `Library`'s connection, a seeded PRNG, random edits of real
 * editor content with LK4a's headless deriver, and an independent checker
 * for invariants I1–I9 (§4.1) that doesn't share code with `repair.ts`.
 */
import * as Y from "yjs";

import type { DerivedRows } from "@/desktop/storage/engine/derive";
import type { SqliteDriver } from "@/desktop/storage/engine/driver";
import { MAX_FOLDER_DEPTH } from "@/desktop/storage/engine/format-2";
import type { Library } from "@/desktop/storage/engine/library";
import { deriveContent } from "@/lib/headless/derive";
import { DOCUMENT_FRAGMENT } from "@/lib/headless/headless-schema";

/** The library's own connection (the same one its operations use). */
export function rawDb(library: Library): SqliteDriver {
  const db = (library as unknown as { db: SqliteDriver | null }).db;
  if (!db) throw new Error("library is closed");
  return db;
}

/** mulberry32: a small seeded PRNG, so a failing seed replays exactly. */
export function createRng(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    int: (max: number) => Math.floor(next() * max),
    pick<T>(items: readonly T[]): T | undefined {
      return items.length === 0
        ? undefined
        : items[Math.floor(next() * items.length)];
    },
    hex32() {
      let out = "";
      for (let i = 0; i < 32; i += 1)
        out += Math.floor(next() * 16).toString(16);
      return out;
    },
  };
}
export type Rng = ReturnType<typeof createRng>;

// ── The document model and the deriver ──────────────────────────────────
//
// Documents are real editor content in the editor's fragment: a title
// heading, then headings and paragraphs that hold document links. LK4a's
// headless deriver turns the stored state into rows, so the derived rows
// are a pure function of the stored state.

function docFromState(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc;
}

/** LK4a's deriver on one document's whole state. */
export function deriveRows(state: Uint8Array): DerivedRows {
  return deriveContent({ snapshot: state, updates: [] });
}

/** A `data-toc-id` as the editor writes one (a v4-shaped UUID). */
export function tocIdOf(rng: Rng): string {
  const hex = (n: number) =>
    Array.from({ length: n }, () => rng.int(16).toString(16)).join("");
  return `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`;
}

function headingElement(
  level: number,
  tocId: string,
  text: string,
): Y.XmlElement {
  const heading = new Y.XmlElement("heading");
  heading.setAttribute("level", level as unknown as string);
  heading.setAttribute("data-toc-id", tocId);
  heading.insert(0, [new Y.XmlText(text)]);
  return heading;
}

/** A paragraph "See <label>." whose label links to `href`. */
function insertLinkParagraph(
  fragment: Y.XmlFragment,
  index: number,
  href: string,
  label: string,
) {
  const paragraph = new Y.XmlElement("paragraph");
  fragment.insert(index, [paragraph]);
  const text = new Y.XmlText();
  paragraph.insert(0, [text]);
  text.insert(0, "See ");
  text.insert(4, label, { hyperlink: { href } });
  text.insert(4 + label.length, ".");
}

/**
 * A whole document as one update: a title, then one paragraph per link,
 * each linking to `targetKey` with `text` as its label.
 */
export function linkedDocumentUpdate(
  title: string,
  links: readonly { targetKey: string; text: string }[],
): Uint8Array {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment(DOCUMENT_FRAGMENT);
  doc.transact(() => {
    fragment.insert(0, [
      headingElement(1, "00000000-0000-4000-8000-000000000000", title),
    ]);
    for (const link of links)
      insertLinkParagraph(
        fragment,
        fragment.length,
        `tinydocy:doc/${link.targetKey}`,
        link.text,
      );
  });
  return Y.encodeStateAsUpdate(doc);
}

/**
 * One random edit on top of `state`, as an update: gives an empty document
 * its title, then adds or removes a heading or a linked paragraph, or
 * retitles it. Never empty.
 */
export function randomEdit(
  state: Uint8Array,
  rng: Rng,
  linkKeys: readonly string[],
): Uint8Array {
  const doc = docFromState(state);
  const before = Y.encodeStateVector(doc);
  const fragment = doc.getXmlFragment(DOCUMENT_FRAGMENT);
  doc.transact(() => {
    if (fragment.length === 0)
      fragment.insert(0, [
        headingElement(1, tocIdOf(rng), `Title ${rng.int(1000)}`),
      ]);
    const roll = rng.int(5);
    const after = 1 + rng.int(fragment.length);
    if (roll === 0 && fragment.length > 1)
      fragment.delete(1 + rng.int(fragment.length - 1), 1);
    else if (roll === 1) {
      const title = (fragment.get(0) as Y.XmlElement).get(0) as Y.XmlText;
      title.delete(0, title.length);
      title.insert(0, `Title ${rng.int(1000)}`);
    } else if (roll === 2)
      fragment.insert(after, [
        headingElement(
          2 + rng.int(5),
          tocIdOf(rng),
          `Heading ${rng.int(1000)}`,
        ),
      ]);
    else {
      const key = rng.pick(linkKeys) ?? rng.hex32();
      const href =
        rng.next() < 0.3
          ? `tinydocy:doc/${key}#${tocIdOf(rng)}`
          : `tinydocy:doc/${key}`;
      insertLinkParagraph(fragment, after, href, `to ${rng.int(1000)}`);
    }
  });
  return Y.encodeStateAsUpdate(doc, before);
}

/** Derives every stale document with LK4a's deriver until none is left. */
export function drainDerive(library: Library): number {
  let derived = 0;
  for (;;) {
    const job = library.nextDerive();
    if (job === null) return derived;
    const result = library.putDerived(job.docId, job.atSeq, deriveContent(job));
    if (result !== "ok")
      throw new Error(`derive of ${job.docId} was ${result}`);
    derived += 1;
  }
}

/** Every derived row and staleness column, in a stable order. */
export function derivedSnapshot(db: SqliteDriver) {
  return {
    links: db.prepare("SELECT * FROM links ORDER BY src_doc_id, ord").all(),
    headings: db
      .prepare("SELECT * FROM doc_headings ORDER BY doc_id, ord")
      .all(),
    docs: db
      .prepare(
        `SELECT id, title, title_key, snippet, head_seq, derived_seq,
           links_hash, headings_hash FROM docs ORDER BY id`,
      )
      .all(),
  };
}

// ── The independent invariant checker (I1–I9) ───────────────────────────

export type Identity = { linkKey: string; lineage: string };

type FolderRow = {
  id: string;
  parent: string | null;
  trashed: boolean;
};

/**
 * One line per broken invariant. `identities` holds every document's
 * identity as first seen (I5); `stateOf` reads a document's whole state
 * without claiming it (I7).
 */
export function invariantViolations(
  db: SqliteDriver,
  identities: ReadonlyMap<string, Identity>,
  stateOf: (docId: string) => Uint8Array,
): string[] {
  const out: string[] = [];
  // I1
  for (const row of db.prepare("PRAGMA foreign_key_check").all())
    out.push(`I1 ${JSON.stringify(row)}`);
  // I2, I4
  const folders = new Map<string, FolderRow>();
  for (const row of db
    .prepare("SELECT id, parent_id, trashed_at FROM folders")
    .all())
    folders.set(String(row.id), {
      id: String(row.id),
      parent: typeof row.parent_id === "string" ? row.parent_id : null,
      trashed: row.trashed_at !== null,
    });
  const chain = (start: string | null): string[] | null => {
    const seen: string[] = [];
    for (let at = start; at !== null; at = folders.get(at)?.parent ?? null) {
      if (seen.includes(at)) return null;
      seen.push(at);
    }
    return seen;
  };
  for (const folder of folders.values()) {
    const up = chain(folder.id);
    if (up === null) out.push(`I2 folder ${folder.id} is in a cycle`);
    else if (up.length > MAX_FOLDER_DEPTH)
      out.push(`I2 folder ${folder.id} is at depth ${up.length}`);
    if (
      !folder.trashed &&
      (up ?? []).some((id) => folders.get(id)?.trashed === true)
    )
      out.push(`I4 live folder ${folder.id} has a trashed ancestor`);
  }
  for (const row of db
    .prepare("SELECT id, folder_id FROM docs WHERE trashed_at IS NULL")
    .all()) {
    const up =
      chain(typeof row.folder_id === "string" ? row.folder_id : null) ?? [];
    if (up.some((id) => folders.get(id)?.trashed === true))
      out.push(`I4 live doc ${row.id} has a trashed ancestor`);
  }
  // I3
  for (const table of ["docs", "folders"])
    for (const row of db
      .prepare(
        `SELECT id FROM ${table} WHERE trashed_at IS NULL
           AND (trash_group IS NOT NULL OR trashed_from IS NOT NULL)`,
      )
      .all())
      out.push(`I3 ${table} ${row.id}`);
  // I5–I9, per document
  for (const doc of db
    .prepare(
      `SELECT d.id, d.link_key, d.lineage, d.head_seq, d.derived_seq, d.size_bytes,
         (SELECT MAX(seq) FROM updates u WHERE u.doc_id = d.id) AS max_seq,
         (SELECT upto_seq FROM snapshots s WHERE s.doc_id = d.id) AS upto,
         COALESCE((SELECT LENGTH(data) FROM snapshots s WHERE s.doc_id = d.id), 0)
           + COALESCE((SELECT SUM(LENGTH(data)) FROM updates u WHERE u.doc_id = d.id), 0)
           AS stored
       FROM docs d ORDER BY d.id`,
    )
    .all()) {
    const id = String(doc.id);
    const identity = identities.get(id);
    if (
      identity &&
      (identity.linkKey !== doc.link_key || identity.lineage !== doc.lineage)
    )
      out.push(`I5 doc ${id} changed identity`);
    const head = Number(doc.head_seq);
    if (head < Number(doc.max_seq ?? 0) || head < Number(doc.upto ?? 0))
      out.push(`I6 doc ${id} head_seq ${head} is behind its rows`);
    if (doc.derived_seq !== null) {
      const derivedSeq = Number(doc.derived_seq);
      if (derivedSeq > head)
        out.push(`I7 doc ${id} derived_seq ${derivedSeq} > head_seq ${head}`);
      if (derivedSeq === head) {
        const fresh = deriveRows(stateOf(id));
        const links = db
          .prepare(
            `SELECT ord, src_toc_id, target_key, target_toc_id, text, context
             FROM links WHERE src_doc_id = ? ORDER BY ord`,
          )
          .all(id);
        const headings = db
          .prepare(
            "SELECT ord, toc_id, level, text FROM doc_headings WHERE doc_id = ? ORDER BY ord",
          )
          .all(id);
        if (
          JSON.stringify(links) !== JSON.stringify(fresh.links) ||
          JSON.stringify(headings) !== JSON.stringify(fresh.headings)
        )
          out.push(`I7 doc ${id} derived rows differ from a fresh derive`);
      }
    }
    if (Number(doc.size_bytes) !== Number(doc.stored))
      out.push(
        `I9 doc ${id} size_bytes ${doc.size_bytes} is not ${doc.stored}`,
      );
  }
  return out;
}
