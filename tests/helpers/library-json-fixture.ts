/**
 * `library.json` (LJ1) test fixtures: a library that uses every carried
 * column (nested and trashed folders, pins, templates, Trash, tags with
 * colours and non-Latin names, views, import sources, images), and raw
 * writers that put platform rows into a real desktop library (`bun:sqlite`)
 * and a real web library (`fake-indexeddb`) without going through either
 * engine, so the identity tests compare the format, not the engines.
 */
import type { SqliteDriver } from "@/desktop/storage/engine/driver";
import type { DesktopLibraryTables } from "@/desktop/storage/engine/library-json";
import type { LibraryJson } from "@/lib/library-format/schema";
import type { LibraryDb } from "@/lib/platform/web/library/library-db";
import type { WebLibraryStores } from "@/lib/platform/web/library/library-json";
import { META_KEYS, STORES } from "@/lib/platform/web/library/library-schema";

const T0 = Date.UTC(2026, 10, 1, 9, 0, 0);
const at = (minutes: number) => T0 + minutes * 60_000;

/** A deterministic 32-hex `link_key` / 64-hex hash from a small number. */
export const hex = (n: number, length: 32 | 64 = 32) =>
  n.toString(16).padStart(length, "0");
const uuid = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

/** A valid `library.json` that sets every carried field at least once. */
export function richLibraryJson(): LibraryJson {
  const folder = (
    id: string,
    parent: string | null,
    name: string,
    extra: Partial<LibraryJson["folders"][number]> = {},
  ): LibraryJson["folders"][number] => ({
    id,
    parent_id: parent,
    name,
    sort_key: `a${id}`,
    created_at: at(1),
    modified_at: at(2),
    trashed_at: null,
    trash_group: null,
    trashed_from: null,
    sort: null,
    view: null,
    group: null,
    ...extra,
  });
  const doc = (
    n: number,
    extra: Partial<LibraryJson["docs"][number]> = {},
  ): LibraryJson["docs"][number] => ({
    id: `doc-${n}`,
    title: `Document ${n}`,
    folder_id: null,
    sort_key: `k${n}`,
    pin_key: null,
    pinned: false,
    created_at: at(10 + n),
    modified_at: at(20 + n),
    opened_at: at(30 + n),
    trashed_at: null,
    trash_group: null,
    trashed_from: null,
    schema: 3,
    lineage: uuid(n),
    link_key: hex(n),
    kind: "doc",
    tags: [],
    view: null,
    import_source: null,
    file: `Documents/doc-${n}.tinydoc`,
    ...extra,
  });
  return {
    format: 1,
    library_id: "3f0c3a52-6f0e-4a59-9a39-6a3a7b0d2b11",
    exported_at: at(100),
    folders: [
      folder("f1", null, "Work", {
        sort: "title asc",
        view: "preview",
        group: "date",
      }),
      folder("f2", "f1", "Projects"),
      folder("f3", "f2", "پروژه‌ها"),
      folder("f4", "f3", "Deepest"),
      folder("f5", null, "Old", {
        trashed_at: at(50),
        trash_group: "g1",
      }),
      folder("f6", "f5", "Old child", {
        trashed_at: at(50),
        trash_group: "g1",
        trashed_from: "f5",
      }),
    ],
    tags: [
      { name: "Café", color: "#ff8800", created_at: at(3) },
      { name: "urgent", color: "red", created_at: at(4) },
      { name: "کتاب", color: null, created_at: at(5) },
    ],
    docs: [
      doc(1, {
        folder_id: "f1",
        pinned: true,
        pin_key: "p1",
        tags: ["urgent", "Café"],
        view: { width: "wide", place: "toc-abc", remote_images: true },
      }),
      doc(2, {
        folder_id: "f4",
        title: "عنوان",
        tags: ["کتاب"],
        import_source: {
          relative_path: "Notes/a.md",
          source_app: "obsidian",
          source_hash: "abc123",
          imported_at: at(6),
          root_id: "root-1",
        },
        file: "Documents/Work/Projects/عنوان-doc2.tinydoc",
      }),
      doc(3, { kind: "template", opened_at: null }),
      doc(4, {
        folder_id: "f6",
        trashed_at: at(50),
        trash_group: "g1",
        trashed_from: "f6",
      }),
      doc(5, { trashed_at: at(60), trash_group: "g2", trashed_from: "f2" }),
      doc(6, {
        view: { width: null, place: null, remote_images: false },
        import_source: {
          relative_path: null,
          source_app: "file",
          source_hash: null,
          imported_at: null,
          root_id: null,
        },
      }),
    ],
    blobs: [
      {
        hash: hex(1, 64),
        mime: "image/png",
        size: 1234,
        width: 10,
        height: 20,
        created_at: at(7),
        origin: "insert",
      },
      {
        hash: hex(2, 64),
        mime: "image/jpeg",
        size: 99,
        width: null,
        height: null,
        created_at: at(8),
        origin: "migration",
      },
    ],
    doc_blobs: [
      { doc_id: "doc-1", hash: hex(1, 64), kind: "current", dropped_at: null },
      { doc_id: "doc-1", hash: hex(2, 64), kind: "version", dropped_at: null },
      {
        doc_id: "doc-4",
        hash: hex(2, 64),
        kind: "provisional",
        dropped_at: at(9),
      },
    ],
  };
}

function insertRows(
  db: SqliteDriver,
  table: string,
  rows: readonly object[],
): void {
  for (const row of rows) {
    const keys = Object.keys(row);
    db.prepare(
      `INSERT INTO ${table} (${keys.map((k) => `"${k}"`).join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
    ).run(...(Object.values(row) as never[]));
  }
}

/**
 * Puts `tables` into an empty format 2 library, as raw rows, in one
 * transaction with deferred FK checks (a folder's `trashed_from` may come
 * later in the list). The library's own `library_id` is replaced.
 */
export function insertDesktopTables(
  db: SqliteDriver,
  tables: DesktopLibraryTables,
): void {
  db.exec("BEGIN IMMEDIATE; PRAGMA defer_foreign_keys = ON");
  try {
    db.prepare("UPDATE meta SET value = ? WHERE key = 'library_id'").run(
      tables.libraryId,
    );
    insertRows(db, "folders", tables.folders);
    insertRows(db, "docs", tables.docs);
    insertRows(db, "tags", tables.tags);
    insertRows(db, "doc_tags", tables.docTags);
    insertRows(db, "doc_view", tables.docViews);
    insertRows(db, "import_sources", tables.importSources);
    insertRows(db, "blobs", tables.blobs);
    insertRows(db, "doc_blobs", tables.docBlobs);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

/** Puts `stores` into an empty web library, as raw records, in one transaction. */
export function putWebStores(
  library: LibraryDb,
  stores: WebLibraryStores,
): Promise<void> {
  const writes: [string, readonly object[]][] = [
    [STORES.folders, stores.folders],
    [STORES.docs, stores.docs],
    [STORES.tags, stores.tags],
    [STORES.docTags, stores.docTags],
    [STORES.docView, stores.docViews],
    [STORES.importSources, stores.importSources],
    [STORES.blobs, stores.blobs],
    [STORES.docBlobs, stores.docBlobs],
  ];
  return library.run<void>(
    [STORES.meta, ...writes.map(([name]) => name)] as never,
    "readwrite",
    "strict",
    (tx, { done }) => {
      tx.objectStore(STORES.meta).put({
        key: META_KEYS.libraryId,
        value: stores.libraryId,
      });
      for (const [name, rows] of writes)
        for (const row of rows) tx.objectStore(name).add(row);
      done(undefined);
    },
  );
}
