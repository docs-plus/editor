/**
 * The mapping between `library.json` and library rows, once for both
 * platforms. A platform's rows reach it through a thin adapter that lives
 * with the platform (`desktop/storage/engine/library-json.ts`,
 * `lib/platform/web/library/library-json.ts`) and only converts the two typed
 * columns (`pinned`, `remote_images`) and adds or drops the
 * platform's own columns. Every carried value is picked by
 * `CARRIED_FIELDS`, so a column that isn't listed there can't leak into
 * the file.
 */
import { CARRIED_FIELDS } from "./fields";
import {
  LIBRARY_JSON_FORMAT,
  type LibraryJson,
  type LibraryJsonBlob,
  type LibraryJsonDoc,
  type LibraryJsonDocBlob,
  type LibraryJsonDocView,
  type LibraryJsonFolder,
  type LibraryJsonImportSource,
  type LibraryJsonTag,
} from "./schema";

type DocColumns = Omit<
  LibraryJsonDoc,
  "tags" | "view" | "import_source" | "file"
>;

/** A library's user-intent rows, in the platform-neutral types. */
export type LibraryRows = {
  libraryId: string;
  folders: readonly LibraryJsonFolder[];
  docs: readonly DocColumns[];
  tags: readonly (LibraryJsonTag & { id: string })[];
  docTags: readonly { doc_id: string; tag_id: string }[];
  docViews: readonly (LibraryJsonDocView & { doc_id: string })[];
  importSources: readonly (LibraryJsonImportSource & { doc_id: string })[];
  blobs: readonly LibraryJsonBlob[];
  docBlobs: readonly LibraryJsonDocBlob[];
};

export type ToLibraryJsonOptions = {
  exportedAt: number;
  /**
   * The archive path of a document's `.tinydoc` (Export all names it with
   * the file-name rules). Defaults to {@link defaultDocFile}.
   */
  fileOf?: (doc: DocColumns) => string;
};

export type FromLibraryJsonOptions = {
  /** Tag ids are per library (S8b); a restore mints new ones. */
  mintTagId?: () => string;
  /**
   * The restoring library's own `library_id`. A file from another library
   * (shared with you, or found on a disk) comes in with every document's
   * remote images off: loading them reveals your IP address to their
   * hosts, so only you may switch them back on (OF2). A restore of your own
   * backup keeps the choices. Omitted: the file is trusted as your own.
   */
  localLibraryId?: string;
};

/** `Documents/<id>.tinydoc`, for callers that don't lay out folders. */
export function defaultDocFile(doc: { id: string }): string {
  return `Documents/${doc.id}.tinydoc`;
}

/** The listed keys of `row`, in that order, and nothing else. */
export function pick<T extends object, K extends keyof T & string>(
  row: T,
  keys: readonly K[],
): Pick<T, K> {
  const out = {} as Pick<T, K>;
  for (const key of keys) out[key] = row[key];
  return out;
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string) {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = map.get(k);
    if (list) list.push(row);
    else map.set(k, [row]);
  }
  return map;
}

/**
 * `library.json` from a library's rows: every document (Trash and
 * templates included), its tag names, view and import source, and the
 * image rows of the documents in the file. Not yet canonical or
 * validated; `writeLibraryJson` does both.
 */
export function libraryJsonFromRows(
  rows: LibraryRows,
  { exportedAt, fileOf = defaultDocFile }: ToLibraryJsonOptions,
): LibraryJson {
  const tagName = new Map(rows.tags.map((tag) => [tag.id, tag.name]));
  const tagsOf = groupBy(rows.docTags, (row) => row.doc_id);
  const viewOf = new Map(rows.docViews.map((row) => [row.doc_id, row]));
  const sourceOf = new Map(rows.importSources.map((row) => [row.doc_id, row]));
  const docIds = new Set(rows.docs.map((doc) => doc.id));
  return {
    format: LIBRARY_JSON_FORMAT,
    library_id: rows.libraryId,
    exported_at: exportedAt,
    folders: rows.folders.map((row) => pick(row, CARRIED_FIELDS.folders)),
    tags: rows.tags.map((row) => pick(row, CARRIED_FIELDS.tags)),
    docs: rows.docs.map((row) => {
      const view = viewOf.get(row.id);
      const source = sourceOf.get(row.id);
      return {
        ...pick(row, CARRIED_FIELDS.docs),
        tags: (tagsOf.get(row.id) ?? []).flatMap(
          (link) => tagName.get(link.tag_id) ?? [],
        ),
        view: view ? pick(view, CARRIED_FIELDS.doc_view) : null,
        import_source: source
          ? pick(source, CARRIED_FIELDS.import_sources)
          : null,
        file: fileOf(row),
      };
    }),
    blobs: rows.blobs.map((row) => pick(row, CARRIED_FIELDS.blobs)),
    // Image rows of documents not in the file (a purge's GC grace) stay behind.
    doc_blobs: rows.docBlobs
      .filter((row) => docIds.has(row.doc_id))
      .map((row) => pick(row, CARRIED_FIELDS.doc_blobs)),
  };
}

/**
 * The rows a restore inserts for a read `library.json`, in the neutral
 * types. Ids, `link_key` and `lineage` are the file's (a restore into an
 * empty library keeps them, S8c); tags get new ids. Collisions with an
 * existing library are the restore's to resolve.
 *
 * For callers that write these rows into a library:
 * - Write each document's content through the engine's append path (one
 *   `restore` update), never as raw rows: it sets `size_bytes` and
 *   `head_seq`, which the rows leave at 0, and enforces the size cap.
 * - Merge tags with the library's own by `name_key` (`tagNameKey`): a tag
 *   the library already has keeps its id, and the documents point at it.
 */
export function rowsFromLibraryJson(
  library: LibraryJson,
  {
    mintTagId = () => crypto.randomUUID(),
    localLibraryId,
  }: FromLibraryJsonOptions = {},
): LibraryRows {
  const foreign =
    localLibraryId !== undefined && localLibraryId !== library.library_id;
  const tags = library.tags.map((tag) => ({ id: mintTagId(), ...tag }));
  const tagId = new Map(tags.map((tag) => [tag.name, tag.id]));
  return {
    libraryId: library.library_id,
    folders: library.folders.map((row) => pick(row, CARRIED_FIELDS.folders)),
    docs: library.docs.map((row) => pick(row, CARRIED_FIELDS.docs)),
    tags,
    docTags: library.docs.flatMap((doc) =>
      doc.tags.flatMap((name) => {
        const id = tagId.get(name);
        return id ? [{ doc_id: doc.id, tag_id: id }] : [];
      }),
    ),
    docViews: library.docs.flatMap((doc) =>
      doc.view
        ? [
            {
              doc_id: doc.id,
              ...doc.view,
              remote_images: foreign ? false : doc.view.remote_images,
            },
          ]
        : [],
    ),
    importSources: library.docs.flatMap((doc) =>
      doc.import_source ? [{ doc_id: doc.id, ...doc.import_source }] : [],
    ),
    blobs: library.blobs.map((row) => pick(row, CARRIED_FIELDS.blobs)),
    docBlobs: library.doc_blobs.map((row) =>
      pick(row, CARRIED_FIELDS.doc_blobs),
    ),
  };
}
