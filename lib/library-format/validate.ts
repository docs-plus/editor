/**
 * The one validator of `library.json` v1, shared by the reader (untrusted
 * input) and the writer (which refuses to write a file the reader would
 * refuse). It builds a fresh object from the known keys only, so unknown
 * keys, derived columns and platform-only columns in the input are dropped,
 * and nothing from the input's prototype chain is ever read.
 *
 * Two kinds of bad value:
 * - **Problems** make the file invalid: identity (ids, `link_key`,
 *   `lineage`, hashes), references, the folder forest, counts, Trash
 *   consistency, paths and types.
 * - **Warnings** are cosmetic values that read their default instead, as
 *   preferences do (preferences design §5.2): a tag colour, a folder's
 *   list choices, a document's width or continue position. A newer
 *   TinyDocy may write values this one doesn't know.
 */
import { MAX_FOLDER_DEPTH } from "@/lib/library/folder-rules";
import {
  cleanTagName,
  MAX_TAGS_PER_DOC,
  tagNameKey,
} from "@/lib/library/tag-rules";

import {
  LIBRARY_JSON_FORMAT,
  LIBRARY_JSON_LIMITS,
  type LibraryJson,
  type LibraryJsonBlob,
  type LibraryJsonDoc,
  type LibraryJsonDocBlob,
  type LibraryJsonDocView,
  type LibraryJsonFolder,
  type LibraryJsonImportSource,
  type LibraryJsonTag,
} from "./schema";

/** The engine's `SAFE_ID` (`desktop/storage/engine/library-index.ts`); a test keeps them equal. */
export const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX32 = /^[0-9a-f]{32}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const MIME = /^[a-z0-9][a-z0-9.+-]{0,63}\/[a-z0-9][a-z0-9.+-]{0,63}$/i;
const ORIGIN = /^[a-z][a-z_]{0,31}$/;
const COLOR = /^(#[0-9a-f]{6}|[a-z][a-z0-9-]{0,31})$/i;
// biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it rejects.
const CONTROL = /[\u0000-\u001f\u007f]/;

/** `MAX_TITLE_LENGTH` and `MAX_NAME_LENGTH` on both platforms. */
export const MAX_TITLE_LENGTH = 200;
const MAX_KEY_LENGTH = 256;
const MAX_CHOICE_LENGTH = 64;
const MAX_PATH_LENGTH = 1024;
const MAX_SCHEMA = 1_000_000;
/** The largest time a `Date` holds (ms). */
const MAX_TIME = 8_640_000_000_000_000;
const MAX_BLOB_BYTES = 2 ** 31;
const MAX_PIXELS = 1 << 16;
const WIDTHS = ["narrow", "standard", "wide", "full"] as const;
const DOC_KINDS = ["doc", "template"] as const;
const BLOB_KINDS = ["provisional", "current", "version"] as const;

type Raw = Record<string, unknown>;

export type Validated = {
  library: LibraryJson | null;
  problems: string[];
  warnings: string[];
  /** Problems beyond `LIBRARY_JSON_LIMITS.problems` that were counted, not listed. */
  dropped: number;
};

class Checker {
  readonly problems: string[] = [];
  readonly warnings: string[] = [];
  dropped = 0;

  problem(path: string, what: string): void {
    if (this.problems.length < LIBRARY_JSON_LIMITS.problems)
      this.problems.push(`${path}: ${what}`);
    else this.dropped++;
  }

  warn(path: string, what: string): void {
    if (this.warnings.length < LIBRARY_JSON_LIMITS.problems)
      this.warnings.push(`${path}: ${what}`);
  }

  object(value: unknown, path: string): Raw | null {
    if (typeof value === "object" && value !== null && !Array.isArray(value))
      return value as Raw;
    this.problem(path, "not an object");
    return null;
  }

  array(value: unknown, path: string, max: number): unknown[] {
    if (!Array.isArray(value)) {
      this.problem(path, "not a list");
      return [];
    }
    if (value.length > max) {
      this.problem(path, `more than ${max} entries`);
      return [];
    }
    return value;
  }

  string(
    o: Raw,
    key: string,
    path: string,
    test: (value: string) => boolean,
  ): string {
    const value = own(o, key);
    if (typeof value === "string" && test(value)) return value;
    this.problem(`${path}.${key}`, showValue(value));
    return "";
  }

  nullableString(
    o: Raw,
    key: string,
    path: string,
    test: (value: string) => boolean,
  ): string | null {
    return own(o, key) === null ? null : this.string(o, key, path, test);
  }

  int(o: Raw, key: string, path: string, min: number, max: number): number {
    const value = own(o, key);
    if (Number.isSafeInteger(value)) {
      const n = value as number;
      if (n >= min && n <= max) return n;
    }
    this.problem(`${path}.${key}`, showValue(value));
    return 0;
  }

  nullableInt(
    o: Raw,
    key: string,
    path: string,
    min: number,
    max: number,
  ): number | null {
    return own(o, key) === null ? null : this.int(o, key, path, min, max);
  }

  time(o: Raw, key: string, path: string): number {
    return this.int(o, key, path, 0, MAX_TIME);
  }

  nullableTime(o: Raw, key: string, path: string): number | null {
    return this.nullableInt(o, key, path, 0, MAX_TIME);
  }

  boolean(o: Raw, key: string, path: string): boolean {
    const value = own(o, key);
    if (typeof value === "boolean") return value;
    this.problem(`${path}.${key}`, showValue(value));
    return false;
  }

  oneOf<T extends string>(
    o: Raw,
    key: string,
    path: string,
    values: readonly T[],
  ): T {
    const value = own(o, key);
    if ((values as readonly unknown[]).includes(value)) return value as T;
    this.problem(`${path}.${key}`, showValue(value));
    return values[0];
  }

  /** A cosmetic choice: a bad value reads null, with a warning. */
  choice(
    o: Raw,
    key: string,
    path: string,
    test: (value: string) => boolean,
  ): string | null {
    const value = own(o, key);
    if (value === null || value === undefined) return null;
    if (typeof value === "string" && test(value)) return value;
    this.warn(`${path}.${key}`, `${showValue(value)}, read as unset`);
    return null;
  }
}

function own(o: Raw, key: string): unknown {
  return Object.hasOwn(o, key) ? o[key] : undefined;
}

function showValue(value: unknown): string {
  if (value === undefined) return "missing";
  if (value === null) return "null is not allowed";
  if (typeof value === "string")
    return `bad value ${JSON.stringify(value.slice(0, 40))}`;
  if (typeof value === "number" || typeof value === "boolean")
    return `bad value ${String(value)}`;
  return `bad ${Array.isArray(value) ? "list" : typeof value}`;
}

const isSafeId = (v: string) => SAFE_ID.test(v);
const isUuid = (v: string) => UUID.test(v);
const isLinkKey = (v: string) => HEX32.test(v);
const isHash = (v: string) => HEX64.test(v);
/** No lone surrogates: they don't survive a UTF-8 round trip, so the bytes wouldn't either. */
const wellFormed = (v: string) => v.isWellFormed();
const isText = (max: number) => (v: string) =>
  v.length <= max && !CONTROL.test(v) && wellFormed(v);
const isAny = (max: number) => (v: string) => v.length <= max && wellFormed(v);
const isChoice = isText(MAX_CHOICE_LENGTH);

/**
 * A relative path inside the archive: `/`-separated, no empty, `.` or `..`
 * segment, no backslash, colon or control character, and a `.tinydoc` at
 * the end. A restore never resolves it outside the archive root.
 */
export function isArchivePath(path: string): boolean {
  if (path.length === 0 || path.length > MAX_PATH_LENGTH) return false;
  if (CONTROL.test(path) || /[\\:]/.test(path)) return false;
  if (!path.endsWith(".tinydoc")) return false;
  return path
    .split("/")
    .every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

function folderEntry(c: Checker, raw: unknown, path: string) {
  const o = c.object(raw, path);
  if (!o) return null;
  const folder: LibraryJsonFolder = {
    id: c.string(o, "id", path, isSafeId),
    parent_id: c.nullableString(o, "parent_id", path, isSafeId),
    name: c.string(o, "name", path, isText(MAX_TITLE_LENGTH)),
    sort_key: c.string(o, "sort_key", path, isAny(MAX_KEY_LENGTH)),
    created_at: c.time(o, "created_at", path),
    modified_at: c.time(o, "modified_at", path),
    trashed_at: c.nullableTime(o, "trashed_at", path),
    trash_group: c.nullableString(o, "trash_group", path, isSafeId),
    trashed_from: c.nullableString(o, "trashed_from", path, isSafeId),
    sort: c.choice(o, "sort", path, isChoice),
    view: c.choice(o, "view", path, isChoice),
    group: c.choice(o, "group", path, isChoice),
  };
  return folder;
}

function tagEntry(c: Checker, raw: unknown, path: string) {
  const o = c.object(raw, path);
  if (!o) return null;
  const tag: LibraryJsonTag = {
    name: c.string(
      o,
      "name",
      path,
      (v) => v.length > 0 && wellFormed(v) && cleanTagName(v) === v,
    ),
    color: c.choice(o, "color", path, (v) => COLOR.test(v)),
    created_at: c.time(o, "created_at", path),
  };
  return tag;
}

function viewEntry(
  c: Checker,
  raw: unknown,
  path: string,
): LibraryJsonDocView | null {
  if (raw === null) return null;
  const o = c.object(raw, path);
  if (!o) return null;
  return {
    width: c.choice(o, "width", path, (v) =>
      (WIDTHS as readonly string[]).includes(v),
    ) as LibraryJsonDocView["width"],
    place: c.choice(o, "place", path, isChoice),
    remote_images: c.boolean(o, "remote_images", path),
  };
}

function importSourceEntry(
  c: Checker,
  raw: unknown,
  path: string,
): LibraryJsonImportSource | null {
  if (raw === null) return null;
  const o = c.object(raw, path);
  if (!o) return null;
  return {
    relative_path: c.nullableString(
      o,
      "relative_path",
      path,
      isText(MAX_PATH_LENGTH),
    ),
    source_app: c.nullableString(o, "source_app", path, isChoice),
    source_hash: c.nullableString(o, "source_hash", path, isText(128)),
    imported_at: c.nullableTime(o, "imported_at", path),
    root_id: c.nullableString(o, "root_id", path, isSafeId),
  };
}

function docEntry(c: Checker, raw: unknown, path: string) {
  const o = c.object(raw, path);
  if (!o) return null;
  const tags = c
    .array(own(o, "tags"), `${path}.tags`, MAX_TAGS_PER_DOC)
    .flatMap((name, i) => {
      if (typeof name === "string") return [name];
      c.problem(`${path}.tags[${i}]`, showValue(name));
      return [];
    });
  const doc: LibraryJsonDoc = {
    id: c.string(o, "id", path, isSafeId),
    title: c.string(o, "title", path, isText(MAX_TITLE_LENGTH)),
    folder_id: c.nullableString(o, "folder_id", path, isSafeId),
    sort_key: c.string(o, "sort_key", path, isAny(MAX_KEY_LENGTH)),
    pin_key: c.nullableString(o, "pin_key", path, isAny(MAX_KEY_LENGTH)),
    pinned: c.boolean(o, "pinned", path),
    created_at: c.time(o, "created_at", path),
    modified_at: c.time(o, "modified_at", path),
    opened_at: c.nullableTime(o, "opened_at", path),
    trashed_at: c.nullableTime(o, "trashed_at", path),
    trash_group: c.nullableString(o, "trash_group", path, isSafeId),
    trashed_from: c.nullableString(o, "trashed_from", path, isSafeId),
    schema: c.int(o, "schema", path, 0, MAX_SCHEMA),
    lineage: c.string(o, "lineage", path, isUuid),
    link_key: c.string(o, "link_key", path, isLinkKey),
    kind: c.oneOf(o, "kind", path, DOC_KINDS),
    tags,
    view: viewEntry(c, own(o, "view") ?? null, `${path}.view`),
    import_source: importSourceEntry(
      c,
      own(o, "import_source") ?? null,
      `${path}.import_source`,
    ),
    file: c.string(o, "file", path, isArchivePath),
  };
  return doc;
}

function blobEntry(c: Checker, raw: unknown, path: string) {
  const o = c.object(raw, path);
  if (!o) return null;
  const blob: LibraryJsonBlob = {
    hash: c.string(o, "hash", path, isHash),
    mime: c.string(o, "mime", path, (v) => MIME.test(v)),
    size: c.int(o, "size", path, 0, MAX_BLOB_BYTES),
    width: c.nullableInt(o, "width", path, 0, MAX_PIXELS),
    height: c.nullableInt(o, "height", path, 0, MAX_PIXELS),
    created_at: c.time(o, "created_at", path),
    origin: c.string(o, "origin", path, (v) => ORIGIN.test(v)),
  };
  return blob;
}

function docBlobEntry(c: Checker, raw: unknown, path: string) {
  const o = c.object(raw, path);
  if (!o) return null;
  const row: LibraryJsonDocBlob = {
    doc_id: c.string(o, "doc_id", path, isSafeId),
    hash: c.string(o, "hash", path, isHash),
    kind: c.oneOf(o, "kind", path, BLOB_KINDS),
    dropped_at: c.nullableTime(o, "dropped_at", path),
  };
  return row;
}

function entries<T>(
  c: Checker,
  top: Raw,
  key: string,
  max: number,
  read: (c: Checker, raw: unknown, path: string) => T | null,
): T[] {
  return c
    .array(own(top, key), key, max)
    .flatMap((raw, i) => read(c, raw, `${key}[${i}]`) ?? []);
}

/** Every value of `key` that appears more than once. */
function duplicates<T>(items: readonly T[], key: (item: T) => string) {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const item of items) {
    const k = key(item);
    if (seen.has(k)) twice.add(k);
    seen.add(k);
  }
  return [...twice];
}

function checkTrash(
  c: Checker,
  row: Pick<LibraryJsonDoc, "trashed_at" | "trash_group" | "trashed_from">,
  path: string,
) {
  if (
    row.trashed_at === null &&
    (row.trash_group !== null || row.trashed_from !== null)
  )
    c.problem(path, "Trash columns set without trashed_at");
}

function checkFolders(c: Checker, folders: readonly LibraryJsonFolder[]) {
  const byId = new Map(folders.map((f) => [f.id, f]));
  for (const id of duplicates(folders, (f) => f.id))
    c.problem("folders", `id ${id} appears twice`);
  folders.forEach((folder, i) => {
    const path = `folders[${i}]`;
    checkTrash(c, folder, path);
    if (folder.parent_id !== null && !byId.has(folder.parent_id))
      c.problem(path, `parent ${folder.parent_id} is not in the file`);
    if (folder.trashed_from !== null && !byId.has(folder.trashed_from))
      c.problem(path, `trashed_from ${folder.trashed_from} is not in the file`);
    // Walk up, never further than the limit: a cycle revisits a folder.
    const seen = new Set([folder.id]);
    for (
      let at = folder.parent_id;
      at !== null;
      at = byId.get(at)?.parent_id ?? null
    ) {
      if (seen.has(at)) {
        c.problem(path, "folder cycle");
        return;
      }
      seen.add(at);
      if (seen.size > MAX_FOLDER_DEPTH) {
        c.problem(path, `nested deeper than ${MAX_FOLDER_DEPTH} levels`);
        return;
      }
    }
  });
  return byId;
}

function checkDocs(
  c: Checker,
  docs: readonly LibraryJsonDoc[],
  folders: ReadonlyMap<string, LibraryJsonFolder>,
  tagNames: ReadonlySet<string>,
) {
  for (const id of duplicates(docs, (d) => d.id))
    c.problem("docs", `id ${id} appears twice`);
  for (const key of duplicates(docs, (d) => d.link_key))
    c.problem("docs", `link_key ${key} appears twice`);
  // Case- and normalization-insensitive: on macOS and Windows "A.tinydoc"
  // and "a.tinydoc" (or NFC and NFD spellings) are one file.
  for (const file of duplicates(docs, (d) =>
    d.file.normalize("NFC").toLowerCase(),
  ))
    c.problem("docs", `file ${JSON.stringify(file)} appears twice`);
  // Desktop's unique index import_sources_root_path: a restore would fail
  // half-way on a repeated (root_id, relative_path).
  const sourced = docs.flatMap((d) =>
    d.import_source?.root_id != null && d.import_source.relative_path != null
      ? [d.import_source]
      : [],
  );
  for (const key of duplicates(
    sourced,
    (s) => `${s.root_id}\u0000${s.relative_path}`,
  ))
    c.problem(
      "docs",
      `import source ${JSON.stringify(key.replace("\u0000", " "))} appears twice`,
    );
  docs.forEach((doc, i) => {
    const path = `docs[${i}]`;
    checkTrash(c, doc, path);
    if (doc.pinned !== (doc.pin_key !== null))
      c.problem(path, "pinned and pin_key disagree");
    if (doc.folder_id !== null && !folders.has(doc.folder_id))
      c.problem(path, `folder ${doc.folder_id} is not in the file`);
    if (doc.trashed_from !== null && !folders.has(doc.trashed_from))
      c.problem(path, `trashed_from ${doc.trashed_from} is not in the file`);
    for (const name of doc.tags)
      if (!tagNames.has(name))
        c.problem(`${path}.tags`, `${JSON.stringify(name)} is not in tags`);
    for (const name of duplicates(doc.tags, (t) => t))
      c.problem(`${path}.tags`, `${JSON.stringify(name)} appears twice`);
  });
}

/**
 * Validates a parsed `library.json`. `library` is null when `problems`
 * isn't empty or the format is unknown; `tooNew` is set for a higher
 * `format`, which the reader reports before anything else.
 */
export function validateLibraryJson(
  value: unknown,
): Validated & { tooNew: number | null } {
  const c = new Checker();
  const done = (library: LibraryJson | null, tooNew: number | null = null) => ({
    library: c.problems.length === 0 ? library : null,
    problems: c.problems,
    warnings: c.warnings,
    dropped: c.dropped,
    tooNew,
  });
  const top = c.object(value, "library.json");
  if (!top) return done(null);
  const format = own(top, "format");
  if (Number.isSafeInteger(format) && (format as number) > LIBRARY_JSON_FORMAT)
    return done(null, format as number);
  if (format !== LIBRARY_JSON_FORMAT) {
    c.problem("format", showValue(format));
    return done(null);
  }
  const L = LIBRARY_JSON_LIMITS;
  const library: LibraryJson = {
    format: LIBRARY_JSON_FORMAT,
    library_id: c.string(top, "library_id", "library.json", isSafeId),
    exported_at: c.time(top, "exported_at", "library.json"),
    folders: entries(c, top, "folders", L.folders, folderEntry),
    tags: entries(c, top, "tags", L.tags, tagEntry),
    docs: entries(c, top, "docs", L.docs, docEntry),
    blobs: entries(c, top, "blobs", L.blobs, blobEntry),
    doc_blobs: entries(c, top, "doc_blobs", L.docBlobs, docBlobEntry),
  };
  const folders = checkFolders(c, library.folders);
  for (const key of duplicates(library.tags, (t) => tagNameKey(t.name)))
    c.problem("tags", `two tags share the name key ${JSON.stringify(key)}`);
  checkDocs(c, library.docs, folders, new Set(library.tags.map((t) => t.name)));
  for (const hash of duplicates(library.blobs, (b) => b.hash))
    c.problem("blobs", `hash ${hash} appears twice`);
  const docIds = new Set(library.docs.map((d) => d.id));
  const hashes = new Set(library.blobs.map((b) => b.hash));
  library.doc_blobs.forEach((row, i) => {
    if (!docIds.has(row.doc_id))
      c.problem(`doc_blobs[${i}]`, `document ${row.doc_id} is not in the file`);
    if (!hashes.has(row.hash))
      c.problem(`doc_blobs[${i}]`, `blob ${row.hash} is not in the file`);
  });
  for (const key of duplicates(
    library.doc_blobs,
    (r) => `${r.doc_id} ${r.hash} ${r.kind}`,
  ))
    c.problem("doc_blobs", `${key} appears twice`);
  return done(library);
}
