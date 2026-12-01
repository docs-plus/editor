/**
 * Which columns `library.json` (LJ1) carries, and which it never does,
 * listed in one place (offline data-model revision §3.6). Every column of
 * every other desktop table and web store is in exactly one list, and the
 * content stores are left out whole; the coverage test
 * (`tests/unit/lib/library-format/library-json-fields.test.ts`) checks that
 * against a real format 2 library and a real web library.
 *
 * - **Carried:** user intent, one to one between the desktop tables and the
 *   web library's IndexedDB stores. The order here is the key order the
 *   writer emits.
 * - **Nested:** carried by the file's structure, not as a column: a
 *   document's `view` and `import_source` objects stand for its `doc_view`
 *   and `import_sources` rows, and its `tags` are tag **names**, never ids
 *   (post-v1 roadmap S8b).
 * - **Platform-only:** meaningful on one platform only.
 * - **Index sentinels (web):** copies of nullable columns that IndexedDB
 *   can index (`''` for null, `stale` as a number); rebuilt from the real
 *   columns on import.
 * - **Derived:** recomputed by the library itself (the derive queue,
 *   `normalizeSearchText`, the size on write); an import never takes them
 *   from the file. `title` is the one derived value the file does carry: a
 *   restored document shows it until the derive queue runs.
 * - **Content:** the document bytes travel as the document's `.tinydoc`
 *   file (`file`), never as rows; `meta` gives only `library_id`.
 *
 * Keys are table names as desktop spells them; the web `headings` store is
 * desktop's `doc_headings`.
 */
export const CARRIED_FIELDS = {
  folders: [
    "id",
    "parent_id",
    "name",
    "sort_key",
    "created_at",
    "modified_at",
    "trashed_at",
    "trash_group",
    "trashed_from",
    "sort",
    "view",
    "group",
  ],
  docs: [
    "id",
    "title",
    "folder_id",
    "sort_key",
    "pin_key",
    "pinned",
    "created_at",
    "modified_at",
    "opened_at",
    "trashed_at",
    "trash_group",
    "trashed_from",
    "schema",
    "lineage",
    "link_key",
    "kind",
  ],
  tags: ["name", "color", "created_at"],
  doc_view: ["width", "place", "remote_images"],
  import_sources: [
    "relative_path",
    "source_app",
    "source_hash",
    "imported_at",
    "root_id",
  ],
  blobs: ["hash", "mime", "size", "width", "height", "created_at", "origin"],
  doc_blobs: ["doc_id", "hash", "kind", "dropped_at"],
} as const;

export const NESTED_FIELDS = {
  tags: ["id"],
  doc_tags: "*",
  doc_view: ["doc_id"],
  import_sources: ["doc_id"],
} as const;

export const PLATFORM_ONLY_FIELDS = {
  web: {
    docs: ["exported_at", "md_at"],
    updates: ["writer"],
    snapshots: ["rev"],
  },
  desktop: {
    // `remote_changed_at`: the Updated marker's clock for live documents
    // (P4.8, format 3), local bookkeeping like `mirrored_at`.
    docs: ["mirrored_at", "remote_changed_at"],
  },
} as const;

export const WEB_INDEX_SENTINELS = {
  docs: ["list_key", "stale"],
  folders: ["parent_key"],
} as const;

export const DERIVED_FIELDS = {
  docs: [
    "title_key",
    "head_seq",
    "derived_seq",
    "links_hash",
    "headings_hash",
    "snippet",
    "size_bytes",
  ],
  tags: ["name_key"],
  links: "*",
  doc_headings: "*",
} as const;

/**
 * Stores whose rows never appear in `library.json` (web `md` and `remotes`
 * included, desktop's saved `versions`, P4.8: a document's history stays
 * with its library, and `share_blobs`, P4.4d: what a share's server holds,
 * bookkeeping like `remotes`).
 */
export const CONTENT_STORES = {
  meta: "*",
  updates: "*",
  snapshots: "*",
  md: "*",
  remotes: "*",
  versions: "*",
  share_blobs: "*",
} as const;
