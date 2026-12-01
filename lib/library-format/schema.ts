/**
 * `library.json` v1 (LJ1; offline data-model revision §7.1, web library
 * §6.1, post-v1 roadmap S8b): the one archive index that desktop
 * **Export all…**, **Restore from backup…** and the backup mirror, and the
 * web library's Export all and Import, all read and write. Pure: no
 * SQLite, no IndexedDB, no DOM.
 *
 * Shape (key order as `CARRIED_FIELDS` in `fields.ts` lists it):
 *
 * ```text
 * { format: 1, library_id, exported_at,
 *   folders[], tags[{ name, color, created_at }],
 *   docs[{ …docs columns, tags: [names], view, import_source, file }],
 *   blobs[], doc_blobs[] }
 * ```
 *
 * Rules:
 * - `format` is the major version. A reader refuses a higher one
 *   (`too_new`, "made with a newer TinyDocy") and ignores keys it doesn't
 *   know, so adding an optional field keeps `format: 1`.
 * - Tags are referenced by **name** (S8b): ids are per library.
 * - Never carried: derived columns, platform-only columns, index
 *   sentinels and the content stores (`fields.ts`), and never a
 *   `device_id`, identity or share secret (D5, S2).
 * - Every document is listed, Trash and templates included; its content is
 *   the `.tinydoc` at `file`, a relative path inside the archive.
 *
 * The file is untrusted input when it is imported: `read.ts` bounds its
 * size and counts and validates every value before anything uses it.
 */
/** The `format` this build writes and the highest one it reads. */
export const LIBRARY_JSON_FORMAT = 1;

/** The file name inside a backup zip or folder. */
export const LIBRARY_JSON_NAME = "library.json";

/**
 * Bounds on an untrusted file. The desktop library target is 10,000
 * documents (§5.1), each entry about 1 KB, so the byte cap leaves room
 * five times over while keeping `JSON.parse` well clear of memory trouble.
 */
export const LIBRARY_JSON_LIMITS = {
  maxBytes: 32 * 1024 * 1024,
  docs: 50_000,
  folders: 10_000,
  tags: 10_000,
  blobs: 200_000,
  docBlobs: 500_000,
  /** At most this many problems are reported; the rest are counted. */
  problems: 50,
} as const;

export type LibraryJsonDocView = {
  width: "narrow" | "standard" | "wide" | "full" | null;
  /** The continue position: a heading's `data-toc-id`. */
  place: string | null;
  remote_images: boolean;
};

export type LibraryJsonImportSource = {
  relative_path: string | null;
  source_app: string | null;
  source_hash: string | null;
  imported_at: number | null;
  root_id: string | null;
};

export type LibraryJsonFolder = {
  id: string;
  parent_id: string | null;
  name: string;
  sort_key: string;
  created_at: number;
  modified_at: number;
  trashed_at: number | null;
  trash_group: string | null;
  trashed_from: string | null;
  sort: string | null;
  view: string | null;
  group: string | null;
};

export type LibraryJsonTag = {
  name: string;
  color: string | null;
  created_at: number;
};

export type LibraryJsonDoc = {
  id: string;
  title: string;
  folder_id: string | null;
  sort_key: string;
  pin_key: string | null;
  pinned: boolean;
  created_at: number;
  modified_at: number;
  opened_at: number | null;
  trashed_at: number | null;
  trash_group: string | null;
  trashed_from: string | null;
  schema: number;
  lineage: string;
  link_key: string;
  kind: "doc" | "template";
  /** Tag names, each one listed in `tags`. */
  tags: string[];
  view: LibraryJsonDocView | null;
  import_source: LibraryJsonImportSource | null;
  /** The document's `.tinydoc`, relative to the archive root. */
  file: string;
};

export type LibraryJsonBlob = {
  hash: string;
  mime: string;
  size: number;
  width: number | null;
  height: number | null;
  created_at: number;
  origin: string;
};

export type LibraryJsonDocBlob = {
  doc_id: string;
  hash: string;
  kind: "provisional" | "current" | "version";
  dropped_at: number | null;
};

export type LibraryJson = {
  format: typeof LIBRARY_JSON_FORMAT;
  library_id: string;
  exported_at: number;
  folders: LibraryJsonFolder[];
  tags: LibraryJsonTag[];
  docs: LibraryJsonDoc[];
  blobs: LibraryJsonBlob[];
  doc_blobs: LibraryJsonDocBlob[];
};

export type LibraryJsonErrorCode =
  /** Larger than {@link LIBRARY_JSON_LIMITS}. */
  | "too_large"
  /** Not UTF-8 JSON. */
  | "not_json"
  /** A higher `format` than this build reads: "made with a newer TinyDocy". */
  | "too_new"
  /** A value, a reference or a count is wrong; `problems` says which. */
  | "invalid";

export class LibraryJsonError extends Error {
  constructor(
    readonly code: LibraryJsonErrorCode,
    message: string,
    readonly problems: readonly string[] = [],
  ) {
    super(message);
    this.name = "LibraryJsonError";
  }
}
