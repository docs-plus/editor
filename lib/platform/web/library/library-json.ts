/**
 * The web side of `library.json` (LJ1): the library records it carries,
 * read in one `readonly` transaction so the file is one consistent moment
 * of the library, and mapped to and from the file. The web Export all
 * calls {@link readWebLibraryStores}, then {@link libraryJsonFromWeb} and
 * `writeLibraryJson`; an import reads the file with `readLibraryJson` and
 * takes {@link webStoresFromLibraryJson}.
 */
import { tagNameKey } from "@/lib/library/tag-rules";
import {
  type FromLibraryJsonOptions,
  libraryJsonFromRows,
  rowsFromLibraryJson,
  type ToLibraryJsonOptions,
} from "@/lib/library-format/rows";
import type { LibraryJson } from "@/lib/library-format/schema";
import { normalizeSearchText } from "@/lib/search/normalize";

import type { LibraryDb } from "./library-db";
import {
  type BlobRow,
  type DocBlobRow,
  type DocRow,
  type DocTagRow,
  type DocViewRow,
  type FolderRow,
  type ImportSourceRow,
  listKey,
  META_KEYS,
  type MetaRow,
  NO_KEY,
  STORES,
  type StoreName,
  staleFlag,
  type TagRow,
} from "./library-schema";

/** The web library stores `library.json` carries, record by record. */
export type WebLibraryStores = {
  libraryId: string;
  folders: readonly FolderRow[];
  docs: readonly DocRow[];
  tags: readonly TagRow[];
  docTags: readonly DocTagRow[];
  docViews: readonly DocViewRow[];
  importSources: readonly ImportSourceRow[];
  blobs: readonly BlobRow[];
  docBlobs: readonly DocBlobRow[];
};

export function libraryJsonFromWeb(
  stores: WebLibraryStores,
  options: ToLibraryJsonOptions,
): LibraryJson {
  return libraryJsonFromRows(stores, options);
}

/**
 * The records for a read `library.json`, with the index sentinels
 * (`list_key`, `stale`, `parent_key`) and the derived columns at their
 * "nothing derived yet" values, and the web-only columns (`exported_at`,
 * `md_at`) null.
 */
export function webStoresFromLibraryJson(
  library: LibraryJson,
  options?: FromLibraryJsonOptions,
): WebLibraryStores {
  const rows = rowsFromLibraryJson(library, options);
  return {
    ...rows,
    folders: rows.folders.map((row) => ({
      ...row,
      parent_key: row.parent_id ?? NO_KEY,
    })),
    docs: rows.docs.map((row) => ({
      ...row,
      title_key: normalizeSearchText(row.title),
      snippet: "",
      size_bytes: 0,
      exported_at: null,
      md_at: null,
      head_seq: 0,
      derived_seq: null,
      links_hash: null,
      headings_hash: null,
      stale: staleFlag(0, null),
      list_key: listKey(row.folder_id, row.trashed_at),
    })),
    tags: rows.tags.map((row) => ({ ...row, name_key: tagNameKey(row.name) })),
  };
}

const CARRIED_STORES = [
  STORES.meta,
  STORES.folders,
  STORES.docs,
  STORES.tags,
  STORES.docTags,
  STORES.docView,
  STORES.importSources,
  STORES.blobs,
  STORES.docBlobs,
] as const satisfies readonly StoreName[];

export function readWebLibraryStores(
  library: LibraryDb,
): Promise<WebLibraryStores> {
  return library.run<WebLibraryStores>(
    CARRIED_STORES,
    "readonly",
    null,
    (tx, { done, fail }) => {
      const out: Partial<Record<StoreName, unknown[]>> = {};
      const finish = () => {
        if (Object.keys(out).length < CARRIED_STORES.length) return;
        const libraryId = (out.meta as MetaRow[]).find(
          (row) => row.key === META_KEYS.libraryId,
        )?.value;
        if (typeof libraryId !== "string") {
          fail(new Error("no library_id"));
          return;
        }
        done({
          libraryId,
          folders: out.folders,
          docs: out.docs,
          tags: out.tags,
          docTags: out.doc_tags,
          docViews: out.doc_view,
          importSources: out.import_sources,
          blobs: out.blobs,
          docBlobs: out.doc_blobs,
        } as WebLibraryStores);
      };
      for (const name of CARRIED_STORES) {
        if (name === STORES.blobs) continue;
        tx.objectStore(name).getAll().onsuccess = (event) => {
          out[name] = (event.target as IDBRequest<unknown[]>).result;
          finish();
        };
      }
      // A `blobs` row also holds the image's bytes (W11): read one row at a
      // time and keep only the metadata, so the library's images never sit
      // in memory together.
      const blobs: BlobRow[] = [];
      const cursor = tx.objectStore(STORES.blobs).openCursor();
      cursor.onsuccess = () => {
        const at = cursor.result;
        if (at) {
          const { data: _bytes, ...row } = at.value as BlobRow & {
            data?: unknown;
          };
          blobs.push(row);
          at.continue();
          return;
        }
        out[STORES.blobs] = blobs;
        finish();
      };
    },
  );
}
