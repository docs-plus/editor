/**
 * A library the derive queue has never seen (LK4a, offline revision §4.3),
 * for the `electron` specs: documents with content in `updates`, an empty
 * title and `derived_seq` NULL, which is what an import or a restore
 * leaves. Seeded headlessly with the storage engine on `bun:sqlite`,
 * before the app starts, at the folder the app opens (`<userData>/library`).
 */
import { join } from "node:path";

import type { JSONContent } from "@tiptap/core";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import type { Library } from "@/desktop/storage/engine/library";
import { getHeadlessSchema } from "@/lib/headless/headless-schema";

import {
  createClock,
  createTestHost,
  openTestLibrary,
} from "./storage-library";
import { createRng, type Rng, rawDb, tocIdOf } from "./storage-repair";

export const openUserLibrary = (userData: string): Library =>
  openTestLibrary(join(userData, "library"), createTestHost(createClock()));

export const text = (value: string, href?: string): JSONContent =>
  href
    ? {
        type: "text",
        text: value,
        marks: [{ type: "hyperlink", attrs: { href } }],
      }
    : { type: "text", text: value };

export const docLink = (key: string) => `tinydocy:doc/${key}`;

export function headingOf(rng: Rng, level: number, value: string): JSONContent {
  return {
    type: "heading",
    attrs: { level, "data-toc-id": tocIdOf(rng) },
    content: [text(value)],
  };
}

export type StaleDoc = { id: string; key: string; json: JSONContent };

/** Inserts `docs` as never-derived documents, one `restore` row each. */
export function seedStale(library: Library, docs: readonly StaleDoc[]): void {
  const db = rawDb(library);
  const schema = getHeadlessSchema();
  const now = Date.now();
  const insertDoc = db.prepare(
    `INSERT INTO docs (id, created_at, modified_at, lineage, link_key)
       VALUES (?, ?, ?, ?, ?)`,
  );
  const insertRow = db.prepare(
    "INSERT INTO updates (doc_id, data, origin, created_at) VALUES (?, ?, 'restore', ?)",
  );
  const setHead = db.prepare(
    "UPDATE docs SET head_seq = ?, size_bytes = ? WHERE id = ?",
  );
  db.exec("BEGIN");
  for (const { id, key, json } of docs) {
    insertDoc.run(id, now, now, crypto.randomUUID(), key);
    const update = Y.encodeStateAsUpdate(
      prosemirrorJSONToYDoc(schema, json, "default"),
    );
    const seq = insertRow.run(id, update, now).lastInsertRowid;
    setHead.run(seq, update.byteLength, id);
  }
  db.exec("COMMIT");
}

/**
 * `library-10k-linked`'s shape (T22): `count` documents, each a title,
 * `headings` sections and `links` links to other documents.
 */
export function linkedLibrary(
  count: number,
  headings = 10,
  links = 20,
): StaleDoc[] {
  const rng = createRng(22);
  const keys = Array.from({ length: count }, () => rng.hex32());
  return keys.map((key, i) => {
    const content: JSONContent[] = [headingOf(rng, 1, `Document ${i}`)];
    for (let section = 0; section < headings; section += 1) {
      content.push(headingOf(rng, 2 + (section % 3), `Section ${section}`));
      for (let n = section; n < links; n += headings)
        content.push({
          type: "paragraph",
          content: [
            text(`Point ${n} rests on `),
            text(
              `source ${n}`,
              docLink(keys[(i + 1 + n * 7) % count] as string),
            ),
            text(", which says more."),
          ],
        });
    }
    return { id: crypto.randomUUID(), key, json: { type: "doc", content } };
  });
}

export { createRng };
