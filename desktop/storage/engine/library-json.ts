/**
 * The desktop side of `library.json` (LJ1): the format 2 rows it carries,
 * read in one transaction so the file is one consistent moment of the
 * library (the storage worker runs one operation at a time, so the write
 * lock costs nothing), and mapped to and from the file. Export all and the
 * backup mirror call {@link readLibraryTables}, then
 * {@link libraryJsonFromDesktop} and `writeLibraryJson`; a restore reads
 * the file with `readLibraryJson` and takes {@link desktopTablesFromLibraryJson}.
 * Nothing here decides file names or resolves collisions.
 */
import { tagNameKey } from "@/lib/library/tag-rules";
import {
  type FromLibraryJsonOptions,
  type LibraryRows,
  libraryJsonFromRows,
  rowsFromLibraryJson,
  type ToLibraryJsonOptions,
} from "@/lib/library-format/rows";
import type {
  LibraryJson,
  LibraryJsonBlob,
  LibraryJsonDocBlob,
  LibraryJsonFolder,
  LibraryJsonImportSource,
} from "@/lib/library-format/schema";

import type { SqliteDriver } from "./driver";
import { StorageError } from "./errors";
import { titleKey } from "./format-2";
import { readMeta, transaction } from "./sql";

type Neutral<K extends keyof LibraryRows> = LibraryRows[K][number];

export type DesktopDocRow = Omit<Neutral<"docs">, "pinned"> & {
  pinned: number;
  title_key: string;
  snippet: string;
  size_bytes: number;
  mirrored_at: number | null;
  head_seq: number;
  derived_seq: number | null;
  links_hash: string | null;
  headings_hash: string | null;
};
export type DesktopTagRow = Neutral<"tags"> & { name_key: string };
export type DesktopDocViewRow = Omit<Neutral<"docViews">, "remote_images"> & {
  remote_images: number;
};

/** The format 2 tables `library.json` carries, row by row. */
export type DesktopLibraryTables = Omit<
  LibraryRows,
  "docs" | "tags" | "docViews"
> & {
  docs: readonly DesktopDocRow[];
  tags: readonly DesktopTagRow[];
  docViews: readonly DesktopDocViewRow[];
};

export function libraryJsonFromDesktop(
  tables: DesktopLibraryTables,
  options: ToLibraryJsonOptions,
): LibraryJson {
  return libraryJsonFromRows(
    {
      ...tables,
      docs: tables.docs.map((row) => ({ ...row, pinned: row.pinned === 1 })),
      docViews: tables.docViews.map((row) => ({
        ...row,
        remote_images: row.remote_images === 1,
      })),
    },
    options,
  );
}

/**
 * The format 2 rows for a read `library.json`, derived columns at their
 * "nothing derived yet" values: `title_key` and `name_key` from the
 * normalizer, `head_seq` 0 and `derived_seq` null (stale until the derive
 * queue runs), size 0 until the content is written, `mirrored_at` null.
 */
export function desktopTablesFromLibraryJson(
  library: LibraryJson,
  options?: FromLibraryJsonOptions,
): DesktopLibraryTables {
  const rows = rowsFromLibraryJson(library, options);
  return {
    ...rows,
    docs: rows.docs.map((row) => ({
      ...row,
      pinned: row.pinned ? 1 : 0,
      title_key: titleKey(row.title),
      snippet: "",
      size_bytes: 0,
      mirrored_at: null,
      head_seq: 0,
      derived_seq: null,
      links_hash: null,
      headings_hash: null,
    })),
    tags: rows.tags.map((row) => ({ ...row, name_key: tagNameKey(row.name) })),
    docViews: rows.docViews.map((row) => ({
      ...row,
      remote_images: row.remote_images ? 1 : 0,
    })),
  };
}

function all<T>(db: SqliteDriver, sql: string): T[] {
  return db.prepare(sql).all() as unknown as T[];
}

/** Every carried table, in one read transaction. */
export function readLibraryTables(db: SqliteDriver): DesktopLibraryTables {
  return transaction(db, () => {
    const libraryId = readMeta(db, "library_id");
    if (!libraryId) throw new StorageError("corrupt", "no library_id");
    return {
      libraryId,
      folders: all<LibraryJsonFolder>(db, "SELECT * FROM folders"),
      docs: all<DesktopDocRow>(db, "SELECT * FROM docs"),
      tags: all<DesktopTagRow>(db, "SELECT * FROM tags"),
      docTags: all<{ doc_id: string; tag_id: string }>(
        db,
        "SELECT doc_id, tag_id FROM doc_tags",
      ),
      docViews: all<DesktopDocViewRow>(db, "SELECT * FROM doc_view"),
      importSources: all<LibraryJsonImportSource & { doc_id: string }>(
        db,
        "SELECT * FROM import_sources",
      ),
      blobs: all<LibraryJsonBlob>(db, "SELECT * FROM blobs"),
      docBlobs: all<LibraryJsonDocBlob>(db, "SELECT * FROM doc_blobs"),
    };
  });
}
