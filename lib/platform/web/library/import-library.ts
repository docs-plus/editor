/**
 * **Import…** for the web library (web library §6.4, W7). Accepts what the
 * person picks or drops: `.tinydoc`, `.md`/`.markdown`, `.txt`, a backup
 * zip, or a folder (`webkitdirectory`: a backup folder or any folder of
 * documents). Everything is untrusted:
 * - zips go through the capped hostile-zip reader (`lib/archive/zip.ts`);
 *   every path, from a zip or a folder, must pass `checkArchivePath`;
 * - every document goes through the import converter (the P2.8 import
 *   guard: size, schema, migrations, link and media filtering), in a
 *   worker in the app;
 * - images are stored through the `BlobStore`, which re-checks the size
 *   and magic bytes and recomputes the hash, so a swapped file is dropped
 *   and that image shows as missing.
 *
 * **A backup with `library.json`** (at its root, or one folder down) is
 * restored with its folders, tags, pins and views (S8c):
 * - into an **empty** library, every id and lineage is kept;
 * - into a **non-empty** one, lineage is kept and an id (or `link_key`)
 *   is minted only when it is taken; a folder whose name its new
 *   siblings already use gets " (2)"; tags merge by name.
 *
 * **Loose files** become new documents at the top level. A `.tinydoc`
 * whose lineage a document here already has is not imported: it comes
 * back as a {@link LineageMatch} for the dialog ("This is a backup of
 * "Q4 plan" from 12 Nov." [Open current] [Restore this version…] [Keep as
 * separate copy]). `.md` files that sit beside a `.tinydoc` of the same
 * name (an export pair) are skipped.
 *
 * Each document is written with its content in one transaction, so a
 * failed or interrupted import never leaves an empty shell.
 */
import { assetHexOfPath } from "@/lib/archive/backup-layout";
import { checkArchivePath, readZipEntries, ZipError } from "@/lib/archive/zip";
import { sha256Hex } from "@/lib/assets/hash";
import type { AssetMime } from "@/lib/assets/limits";
import { nameKey, uniqueName } from "@/lib/filenames";
import type { Converter } from "@/lib/import/convert-client";
import {
  type ImportSource as EngineSource,
  type ImportTarget,
  preflightImport,
  runImport,
} from "@/lib/import/engine";
import type { FinishDeps } from "@/lib/import/finish";
import {
  cleanImportPath,
  IMPORT_LIMITS,
  type ManifestEntry,
} from "@/lib/import/manifest";
import type { ImportReport as EngineReport } from "@/lib/import/report";
import type { ConvertedFile } from "@/lib/import/single-file";
import { zipImportSource } from "@/lib/import/zip-source";
import { canCreateFolderIn, indexFolders } from "@/lib/library/folder-rules";
import { cleanTagName, tagNameKey } from "@/lib/library/tag-rules";
import { readLibraryJson } from "@/lib/library-format/read";
import {
  LIBRARY_JSON_NAME,
  type LibraryJson,
  LibraryJsonError,
} from "@/lib/library-format/schema";
import type { BlobStore } from "@/lib/platform/blob-store";
import { normalizeSearchText } from "@/lib/search/normalize";

import type { LibraryDb } from "./library-db";
import { bumpRev, mintLinkKey } from "./library-docs";
import {
  readWebLibraryStores,
  type WebLibraryStores,
  webStoresFromLibraryJson,
} from "./library-json";
import {
  type DocRow,
  type DocViewRow,
  type FolderRow,
  type ImportSourceRow,
  listKey,
  NO_KEY,
  STORES,
  staleFlag,
  type TagRow,
} from "./library-schema";

/** One picked or dropped file; `path` is `webkitRelativePath` or the name. */
export type ImportFile = { path: string; blob: Blob };

export type ImportProblem = {
  path: string;
  reason:
    | "unsupported"
    | "too_large"
    | "corrupt"
    | "too_new"
    | "too_slow"
    | "unreadable"
    | "unsafe_path"
    | "missing_file"
    /** More files than an import takes (IM4). */
    | "too_many_files";
};

/** A `.tinydoc` of a document already here (§6.4 lineage dialog). */
export type LineageMatch = {
  path: string;
  file: ConvertedFile;
  existing: { id: string; title: string; modifiedAt: number };
};

export type ImportReport = {
  imported: number;
  /** Ids of the documents created, in order. */
  docIds: string[];
  failed: ImportProblem[];
  matches: LineageMatch[];
  /** Images stored. */
  images: number;
  /** Backups restored from their `library.json`. */
  restored: number;
  /**
   * The import engine's report for everything that wasn't a backup
   * (IM4): what changed and why files were skipped, for the report sheet.
   */
  engine?: EngineReport;
};

export type ImportOptions = {
  library: LibraryDb;
  blobs: BlobStore;
  files: readonly ImportFile[];
  /** The import converter (`createImportConverter()` in the app). */
  converter: Pick<Converter, "convert" | "convertDocument" | "encodeDocument">;
  /** Where loose files go (IM4; null: the top level). */
  folderId?: string | null;
  /** "Import them again": files imported before aren't skipped. */
  reimport?: boolean;
  /**
   * The files came from a drop that stopped at a bound
   * (`collectDroppedFiles`): the whole drop is refused as too many files.
   */
  stopped?: boolean;
  /** The renderer's sanitiser for HTML in Markdown and Word files. */
  htmlToBlocks: FinishDeps["htmlToBlocks"];
  /** The image pipeline for images the notes use (a stored `src`). */
  prepareImage: (bytes: Uint8Array, path: string) => Promise<string>;
  now?: () => number;
  newId?: () => string;
  signal?: AbortSignal;
  onProgress?: (done: number) => void;
};

const IMAGE_MIME: Record<string, AssetMime> = {
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
};

/** Largest single file read from a folder (the `.tinydoc` cap). */
const MAX_FOLDER_FILE_BYTES = 64 * 1024 * 1024;

type Entry = { path: string; read(): Promise<Uint8Array> };

/** Where entries come from: a zip (streamed, re-readable) or picked files. */
type Source = {
  label: string;
  entries(): AsyncGenerator<Entry>;
  /** The same files for the import engine, read by index (IM4). */
  engine(): Promise<EngineSource>;
};

function zipSource(file: ImportFile): Source {
  return {
    label: file.path,
    async engine() {
      if (file.blob.size > IMPORT_LIMITS.web.maxArchiveBytes)
        throw new ZipError("too_large");
      const bytes = new Uint8Array(await file.blob.arrayBuffer());
      return zipImportSource(baseName(file.path), bytes, IMPORT_LIMITS.web);
    },
    async *entries() {
      for await (const entry of readZipEntries(file.blob)) {
        yield { path: entry.path, read: async () => entry.data };
      }
    },
  };
}

/** Drops one top folder every path shares (a picked folder's own name). */
function stripSharedTop(paths: readonly string[]): (path: string) => string {
  const first = paths[0]?.split("/");
  if (!first || first.length < 2) return (path) => path;
  const top = `${first[0]}/`;
  return paths.every((path) => path.startsWith(top))
    ? (path) => path.slice(top.length)
    : (path) => path;
}

function filesSource(
  files: readonly ImportFile[],
  problems: ImportProblem[],
): Source {
  const paths = files.map((file) => file.path);
  const strip = stripSharedTop(paths);
  // A picked or dropped folder: its name labels the import's new folder.
  const top = paths[0]?.split("/")[0] ?? "";
  const folder = strip(paths[0] ?? "") !== (paths[0] ?? "") ? top : null;
  const safe: { path: string; blob: Blob }[] = [];
  for (const file of files) {
    const path = strip(file.path);
    if (checkArchivePath(path) !== null) {
      problems.push({ path: file.path.slice(0, 200), reason: "unsafe_path" });
      continue;
    }
    safe.push({ path, blob: file.blob });
  }
  return {
    label: "files",
    async engine() {
      const entries: ManifestEntry[] = [];
      safe.forEach((file, index) => {
        const path = cleanImportPath(file.path);
        if (path)
          entries.push({
            index,
            path,
            size: file.blob.size,
            modifiedAt:
              file.blob instanceof File ? file.blob.lastModified || null : null,
          });
      });
      return {
        label: folder,
        entries,
        sourceApp: entries.some((entry) => entry.path.startsWith(".obsidian/"))
          ? "obsidian"
          : "file",
        read: async (index) => {
          const blob = safe[index].blob;
          if (blob.size > MAX_FOLDER_FILE_BYTES)
            throw new ImportReadError("too_large");
          return new Uint8Array(await blob.arrayBuffer());
        },
      };
    },
    async *entries() {
      for (const file of safe) {
        yield {
          path: file.path,
          read: async () => {
            if (file.blob.size > MAX_FOLDER_FILE_BYTES)
              throw new ImportReadError("too_large");
            return new Uint8Array(await file.blob.arrayBuffer());
          },
        };
      }
    },
  };
}

/**
 * `files` by `nameKey`, leaving out every key two paths share, so a
 * case-insensitive match never picks one of two look-alike files.
 */
export function uniqueByNameKey<T>(
  files: ReadonlyMap<string, T>,
): Map<string, T> {
  const out = new Map<string, T>();
  const shared = new Set<string>();
  for (const [path, value] of files) {
    const key = nameKey(path);
    if (out.has(key)) shared.add(key);
    else out.set(key, value);
  }
  for (const key of shared) out.delete(key);
  return out;
}

class ImportReadError extends Error {
  constructor(readonly reason: ImportProblem["reason"]) {
    super(reason);
  }
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** `library.json` at the root or one folder down: its folder, or null. */
function manifestRoot(path: string): string | null {
  if (path === LIBRARY_JSON_NAME) return "";
  const parts = path.split("/");
  return parts.length === 2 && parts[1] === LIBRARY_JSON_NAME
    ? `${parts[0]}/`
    : null;
}

const join = (root: string, path: string) => `${root}${path}`;

const ZIP_TOO_LARGE = new Set([
  "too_large",
  "entry_too_large",
  "bomb",
  "too_many_entries",
]);

/** How a refused zip shows in the import details. */
function zipProblem(error: ZipError): ImportProblem["reason"] {
  if (error.code === "unsafe_path") return "unsafe_path";
  return ZIP_TOO_LARGE.has(error.code) ? "too_large" : "corrupt";
}

function abortError(): DOMException {
  return new DOMException("The import was cancelled.", "AbortError");
}

type LineageDoc = Pick<DocRow, "id" | "title" | "modified_at" | "trashed_at">;

/** The library as it is before this import (ids, names and lineages taken). */
type Existing = {
  stores: WebLibraryStores;
  docIds: Set<string>;
  linkKeys: Set<string>;
  folderIds: Set<string>;
  lineages: Map<string, LineageDoc>;
  tagsByKey: Map<string, TagRow>;
};

async function readExisting(library: LibraryDb): Promise<Existing> {
  const stores = await readWebLibraryStores(library);
  const lineages = new Map<string, LineageDoc>();
  for (const doc of stores.docs) {
    // A document in Trash is still "here": the dialog opens it from Trash.
    const known = lineages.get(doc.lineage);
    if (!known || known.trashed_at !== null) lineages.set(doc.lineage, doc);
  }
  return {
    stores,
    docIds: new Set(stores.docs.map((doc) => doc.id)),
    linkKeys: new Set(stores.docs.map((doc) => doc.link_key)),
    folderIds: new Set(stores.folders.map((folder) => folder.id)),
    lineages,
    tagsByKey: new Map(stores.tags.map((tag) => [tag.name_key, tag])),
  };
}

/** What a restored document carries besides its row and content. */
type DocExtras = {
  tagIds?: readonly string[];
  view?: DocViewRow;
  importSource?: ImportSourceRow;
};

/**
 * Writes one document's row, its content, tag links, view and import
 * source together: a failure or a cancel never leaves part of it.
 */
function insertDoc(
  library: LibraryDb,
  row: DocRow,
  state: Uint8Array,
  extras: DocExtras = {},
): Promise<void> {
  return library.run(
    [
      STORES.docs,
      STORES.snapshots,
      STORES.docTags,
      STORES.docView,
      STORES.importSources,
      STORES.meta,
    ],
    "readwrite",
    "strict",
    (tx, { done }) => {
      done(undefined);
      tx.objectStore(STORES.docs).add(row);
      tx.objectStore(STORES.snapshots).put({
        doc_id: row.id,
        data: state,
        rev: crypto.randomUUID(),
        upto_seq: 0,
      });
      const docTags = tx.objectStore(STORES.docTags);
      for (const tagId of new Set(extras.tagIds ?? []))
        docTags.put({ doc_id: row.id, tag_id: tagId });
      if (extras.view)
        tx.objectStore(STORES.docView).put({ ...extras.view, doc_id: row.id });
      if (extras.importSource)
        tx.objectStore(STORES.importSources).put({
          ...extras.importSource,
          doc_id: row.id,
        });
      bumpRev(tx);
    },
  );
}

/** Tag ids for `names`, creating the ones the library lacks (by name). */
async function ensureTags(
  library: LibraryDb,
  existing: Existing,
  names: readonly string[],
  now: number,
  newId: () => string,
): Promise<string[]> {
  const ids: string[] = [];
  const created: TagRow[] = [];
  for (const raw of names) {
    const name = cleanTagName(raw);
    if (!name) continue;
    const key = tagNameKey(name);
    let tag = existing.tagsByKey.get(key);
    if (!tag) {
      tag = { id: newId(), name, name_key: key, color: null, created_at: now };
      existing.tagsByKey.set(key, tag);
      created.push(tag);
    }
    ids.push(tag.id);
  }
  if (created.length > 0) {
    await library.run([STORES.tags], "readwrite", "strict", (tx, { done }) => {
      done(undefined);
      for (const tag of created) tx.objectStore(STORES.tags).put(tag);
    });
  }
  return ids;
}

function fresh(
  id: string | undefined,
  taken: Set<string>,
  mint: () => string,
): string {
  let value = id && !taken.has(id) ? id : mint();
  while (taken.has(value)) value = mint();
  taken.add(value);
  return value;
}

function newDocRow(input: {
  id: string;
  linkKey: string;
  file: ConvertedFile;
  lineage: string;
  now: number;
  size: number;
}): DocRow {
  const { file, now } = input;
  const title = file.title;
  return {
    id: input.id,
    title,
    title_key: normalizeSearchText(title),
    folder_id: null,
    sort_key: "",
    pin_key: null,
    pinned: false,
    created_at: file.createdAt ?? now,
    modified_at: file.modifiedAt ?? file.savedAt ?? now,
    opened_at: now,
    trashed_at: null,
    trash_group: null,
    trashed_from: null,
    schema: file.schema,
    lineage: input.lineage,
    size_bytes: input.size,
    snippet: "",
    exported_at: null,
    md_at: null,
    link_key: input.linkKey,
    kind: "doc",
    head_seq: 0,
    derived_seq: null,
    links_hash: null,
    headings_hash: null,
    stale: staleFlag(0, null),
    list_key: listKey(null, null),
  };
}

/** The hashes a converted document's images reference. */
async function refsOf(state: Uint8Array): Promise<string[]> {
  const [Y, { collectAssetRefs }] = await Promise.all([
    import("yjs"),
    import("@/lib/assets/doc-asset-refs"),
  ]);
  const doc = new Y.Doc();
  try {
    Y.applyUpdate(doc, state);
    return collectAssetRefs(doc);
  } finally {
    doc.destroy();
  }
}

async function convertEntry(
  options: ImportOptions,
  entry: Entry,
): Promise<
  { ok: true; file: ConvertedFile } | { ok: false; problem: ImportProblem }
> {
  let bytes: Uint8Array;
  try {
    bytes = await entry.read();
  } catch (error) {
    const reason =
      error instanceof ImportReadError ? error.reason : "unreadable";
    return { ok: false, problem: { path: entry.path, reason } };
  }
  const result = await options.converter.convert(baseName(entry.path), bytes);
  return result.ok
    ? { ok: true, file: result.file }
    : { ok: false, problem: { path: entry.path, reason: result.failure } };
}

/** Stores the images new documents reference, from the source's `assets/`. */
async function storeImages(
  options: ImportOptions,
  source: Source,
  wanted: Map<string, string[]>,
  report: ImportReport,
  { finishing = false }: { finishing?: boolean } = {},
): Promise<void> {
  if (wanted.size === 0) return;
  for await (const entry of source.entries()) {
    // After a cancel, the documents already imported still get their images.
    if (!finishing && options.signal?.aborted) throw abortError();
    const tail = entry.path.split("/").slice(-2).join("/");
    const hex = assetHexOfPath(tail);
    const docs = hex ? wanted.get(hex) : undefined;
    if (!hex || !docs) continue;
    wanted.delete(hex);
    const mime = IMAGE_MIME[tail.slice(tail.lastIndexOf(".") + 1)];
    try {
      const bytes = await entry.read();
      // A file named for one image but holding another is never stored.
      if ((await sha256Hex(bytes)) !== hex) continue;
      for (const docId of docs)
        await options.blobs.put(docId, bytes, mime, "import");
      report.images += 1;
    } catch {
      // Refused (type, size, storage): the image shows as missing.
    }
    if (wanted.size === 0) return;
  }
}

/** Restores a backup from its `library.json` (see the module comment). */
async function restoreBackup(
  options: ImportOptions,
  source: Source,
  json: LibraryJson,
  root: string,
  existing: Existing,
  report: ImportReport,
): Promise<void> {
  const { library } = options;
  const newId = options.newId ?? (() => crypto.randomUUID());
  const empty = existing.docIds.size === 0 && existing.folderIds.size === 0;
  const rows = webStoresFromLibraryJson(json, { mintTagId: newId });

  // Folders: ids kept unless taken; names made unique among new siblings.
  const folderIdMap = new Map<string, string>();
  for (const folder of rows.folders)
    folderIdMap.set(
      folder.id,
      empty ? folder.id : fresh(folder.id, existing.folderIds, newId),
    );
  if (empty) for (const id of folderIdMap.values()) existing.folderIds.add(id);
  const siblingNames = new Map<string, Set<string>>();
  for (const folder of existing.stores.folders) {
    const key = folder.parent_id ?? "";
    const names = siblingNames.get(key) ?? new Set<string>();
    names.add(nameKey(folder.name));
    siblingNames.set(key, names);
  }
  const folders: FolderRow[] = rows.folders.map((folder) => {
    const parent = folder.parent_id
      ? (folderIdMap.get(folder.parent_id) ?? null)
      : null;
    const names = siblingNames.get(parent ?? "") ?? new Set<string>();
    const name = uniqueName(folder.name, names, { folder: true });
    names.add(nameKey(name));
    siblingNames.set(parent ?? "", names);
    const trashedFrom = folder.trashed_from
      ? (folderIdMap.get(folder.trashed_from) ?? null)
      : null;
    return {
      ...folder,
      id: folderIdMap.get(folder.id) as string,
      parent_id: parent,
      parent_key: parent ?? NO_KEY,
      name,
      trashed_from: trashedFrom,
    };
  });

  // Tags merge by name: an existing tag keeps its id and colour.
  const tagIdMap = new Map<string, string>();
  const newTags: TagRow[] = [];
  for (const tag of rows.tags) {
    const known = existing.tagsByKey.get(tag.name_key);
    if (known) {
      tagIdMap.set(tag.id, known.id);
    } else {
      existing.tagsByKey.set(tag.name_key, tag);
      tagIdMap.set(tag.id, tag.id);
      newTags.push(tag);
    }
  }
  await library.run(
    [STORES.folders, STORES.tags],
    "readwrite",
    "strict",
    (tx, { done }) => {
      done(undefined);
      for (const folder of folders) tx.objectStore(STORES.folders).add(folder);
      for (const tag of newTags) tx.objectStore(STORES.tags).put(tag);
    },
  );

  // Documents, as their `.tinydoc`s stream past: by exact path first, then
  // by `nameKey`, as macOS and Windows match names (a folder there keeps
  // the case it was made with, so a backup folder whose library folder was
  // renamed "work" → "Work" still holds "work/"). The `nameKey` fallback
  // is used only when one document has that key: a `library.json` may
  // list two files that differ only in case, and each must get its own.
  const byFile = new Map(
    json.docs.map((doc) => [join(root, doc.file), doc] as const),
  );
  const byKey = uniqueByNameKey(byFile);
  const rowById = new Map(rows.docs.map((row) => [row.id, row]));
  const tagsByDoc = new Map<string, string[]>();
  for (const link of rows.docTags) {
    const list = tagsByDoc.get(link.doc_id) ?? [];
    list.push(tagIdMap.get(link.tag_id) ?? link.tag_id);
    tagsByDoc.set(link.doc_id, list);
  }
  // A view from another library's backup never turns remote images on
  // here (offline data-model §7.2): that choice belongs to this library.
  const foreign = json.library_id !== existing.stores.libraryId;
  const viewByDoc = new Map(
    rows.docViews.map((view) => [
      view.doc_id,
      foreign ? { ...view, remote_images: false } : view,
    ]),
  );
  const sourceByDoc = new Map(
    rows.importSources.map((row) => [row.doc_id, row]),
  );
  const docIdMap = new Map<string, string>();
  const done = new Set<string>();
  try {
    for await (const entry of source.entries()) {
      if (options.signal?.aborted) throw abortError();
      const doc = byFile.get(entry.path) ?? byKey.get(nameKey(entry.path));
      if (!doc || done.has(doc.id)) continue;
      done.add(doc.id);
      const converted = await convertEntry(options, entry);
      if (!converted.ok) {
        report.failed.push(converted.problem);
        continue;
      }
      const row = rowById.get(doc.id) as DocRow;
      const id = empty ? doc.id : fresh(doc.id, existing.docIds, newId);
      if (empty) existing.docIds.add(id);
      const folderId = row.folder_id
        ? (folderIdMap.get(row.folder_id) ?? null)
        : null;
      const trashedFrom = row.trashed_from
        ? (folderIdMap.get(row.trashed_from) ?? null)
        : null;
      const restored: DocRow = {
        ...row,
        id,
        link_key: fresh(row.link_key, existing.linkKeys, mintLinkKey),
        folder_id: folderId,
        trashed_from: trashedFrom,
        list_key: listKey(folderId, row.trashed_at),
        schema: converted.file.schema,
        size_bytes: converted.file.state.byteLength,
      };
      try {
        await insertDoc(library, restored, converted.file.state, {
          tagIds: tagsByDoc.get(doc.id) ?? [],
          view: viewByDoc.get(doc.id),
          importSource: sourceByDoc.get(doc.id),
        });
      } catch {
        report.failed.push({ path: entry.path, reason: "unreadable" });
        continue;
      }
      docIdMap.set(doc.id, id);
      report.imported += 1;
      report.docIds.push(id);
      options.onProgress?.(report.imported);
    }
    for (const doc of json.docs)
      if (!done.has(doc.id))
        report.failed.push({
          path: join(root, doc.file),
          reason: "missing_file",
        });
  } finally {
    // Images: each restored document's live references, from `assets/`,
    // also after a cancel, for the documents already restored.
    const wanted = new Map<string, string[]>();
    for (const link of json.doc_blobs) {
      const id = docIdMap.get(link.doc_id);
      if (!id || link.dropped_at !== null) continue;
      const list = wanted.get(link.hash) ?? [];
      if (!list.includes(id)) list.push(id);
      wanted.set(link.hash, list);
    }
    await storeImages(options, source, wanted, report, { finishing: true });
  }
  report.restored += 1;
}

/**
 * Only a `.tinydoc` carries `asset:` refs (Markdown and Word images are
 * inline); its refs are read now, so no document's state is kept for the
 * rest of the import (review of #371).
 */
async function noteAssetRefs(
  doc: { entry: { path: string }; state: Uint8Array },
  docId: string,
  assetRefs: Map<string, string[]>,
): Promise<void> {
  if (!/\.tinydoc$/i.test(doc.entry.path)) return;
  const refs = await refsOf(doc.state);
  if (refs.length > 0) assetRefs.set(docId, refs);
}

/** How an engine skip shows in W7's problem list. */
function problemOf(
  reason: EngineReport["skipped"][number]["reason"],
): ImportProblem["reason"] {
  return reason === "docx_off" ? "unsupported" : reason;
}

/**
 * The import engine's target over this library (IM4; onboarding §4.6):
 * folders, documents with their content, tags and `import_sources` row
 * (path, app and hash, so a second import skips what came in before),
 * each document in one transaction. A `.tinydoc` of a document already
 * here isn't written: it becomes a lineage match for the dialog.
 */
function engineTarget(
  options: ImportOptions,
  existing: Existing,
  report: ImportReport,
  /** A `.tinydoc`'s `asset:` refs by document, for its images from `assets/`. */
  assetRefs: Map<string, string[]>,
): ImportTarget {
  const { library } = options;
  const now = (options.now ?? Date.now)();
  const newId = options.newId ?? (() => crypto.randomUUID());
  const folders = [...existing.stores.folders];
  return {
    async findImported(hashes) {
      const live = new Map(
        existing.stores.docs
          .filter((doc) => doc.trashed_at === null)
          .map((doc) => [doc.id, doc]),
      );
      const wanted = new Set(hashes);
      const best = new Map<
        string,
        {
          hash: string;
          docId: string;
          title: string;
          importedAt: number | null;
        }
      >();
      for (const row of existing.stores.importSources) {
        const hash = row.source_hash;
        const doc = live.get(row.doc_id);
        if (!hash || !wanted.has(hash) || !doc) continue;
        const known = best.get(hash);
        if (known && (known.importedAt ?? 0) >= (row.imported_at ?? 0))
          continue;
        best.set(hash, {
          hash,
          docId: doc.id,
          title: doc.title,
          importedAt: row.imported_at,
        });
      }
      return [...best.values()];
    },
    folderNames: (parentId) =>
      folders
        .filter((f) => f.parent_id === parentId && f.trashed_at === null)
        .map((f) => f.name),
    async createFolder(name, parentId) {
      const index = indexFolders(
        folders
          .filter((f) => f.trashed_at === null)
          .map((f) => ({
            id: f.id,
            name: f.name,
            parentId: f.parent_id,
            createdAt: f.created_at,
          })),
      );
      if (!canCreateFolderIn(index, parentId)) return null;
      const row: FolderRow = {
        id: fresh(undefined, existing.folderIds, newId),
        parent_id: parentId,
        parent_key: parentId ?? NO_KEY,
        name,
        sort_key: "",
        created_at: now,
        modified_at: now,
        trashed_at: null,
        trash_group: null,
        trashed_from: null,
        sort: null,
        view: null,
        group: null,
      };
      await library.run(
        [STORES.folders],
        "readwrite",
        "strict",
        (tx, { done }) => {
          done(undefined);
          tx.objectStore(STORES.folders).add(row);
        },
      );
      folders.push(row);
      return row.id;
    },
    async commit(doc) {
      const file: ConvertedFile = {
        title: doc.title,
        tags: doc.tags,
        createdAt: doc.createdAt,
        modifiedAt: doc.modifiedAt,
        state: doc.state,
        schema: doc.schema,
        lineage: doc.lineage,
        savedAt: doc.savedAt,
        removedLinks: 0,
        removedMedia: 0,
      };
      const known = doc.lineage
        ? existing.lineages.get(doc.lineage)
        : undefined;
      if (known) {
        await noteAssetRefs(doc, known.id, assetRefs);
        report.matches.push({
          path: doc.sourcePath,
          file,
          existing: {
            id: known.id,
            title: known.title,
            modifiedAt: known.modified_at,
          },
        });
        return { outcome: "existing", id: known.id };
      }
      const tagIds = await ensureTags(library, existing, doc.tags, now, newId);
      const row = newDocRow({
        id: fresh(undefined, existing.docIds, newId),
        linkKey: fresh(undefined, existing.linkKeys, mintLinkKey),
        file,
        lineage: doc.lineage ?? crypto.randomUUID(),
        now,
        size: doc.state.byteLength,
      });
      row.folder_id = doc.folderId;
      row.list_key = listKey(doc.folderId, null);
      // Never opened yet: an import doesn't fill Recent (review of #359).
      row.opened_at = null;
      await insertDoc(library, row, doc.state, {
        tagIds,
        importSource: {
          doc_id: row.id,
          relative_path: doc.sourcePath.slice(0, 1024),
          source_app: doc.sourceApp,
          source_hash: doc.sourceHash,
          imported_at: now,
          root_id: null,
        },
      });
      // A second copy of the same document in this import is a match too.
      if (doc.lineage)
        existing.lineages.set(doc.lineage, {
          id: row.id,
          title: row.title,
          modified_at: now,
          trashed_at: null,
        });
      await noteAssetRefs(doc, row.id, assetRefs);
      report.imported += 1;
      report.docIds.push(row.id);
      options.onProgress?.(report.imported);
      return { outcome: "imported", id: row.id };
    },
  };
}

/**
 * Imports what isn't a backup through the import engine (IM4): the same
 * preflight, conversion, folders, duplicate skip and report as desktop.
 * A loose `.tinydoc`'s images come from the `assets/` folder beside it,
 * as a backup's do.
 */
async function importLoose(
  options: ImportOptions,
  source: Source,
  existing: Existing,
  report: ImportReport,
): Promise<void> {
  let engine: EngineSource;
  try {
    const opened = await source.engine();
    // A damaged `library.json` was reported already; it isn't a document.
    engine = {
      ...opened,
      entries: opened.entries.filter(
        (entry) => manifestRoot(entry.path) === null,
      ),
    };
  } catch (error) {
    if (error instanceof ZipError) throw error;
    report.failed.push({ path: source.label, reason: "unreadable" });
    return;
  }
  const assetRefs = new Map<string, string[]>();
  const target = engineTarget(options, existing, report, assetRefs);
  const preflight = await preflightImport(engine, target, {
    limits: IMPORT_LIMITS.web,
    docx: true,
    signal: options.signal,
  });
  if (preflight.refused && preflight.refused.reason !== "nothing") {
    report.failed.push({
      path: source.label,
      reason:
        preflight.refused.reason === "too_many_files"
          ? "too_many_files"
          : "too_large",
    });
    return;
  }
  let result: EngineReport;
  try {
    result = await runImport({
      source: engine,
      target,
      converter: options.converter,
      preflight,
      folderId: options.folderId ?? null,
      reimport: options.reimport ?? false,
      signal: options.signal,
      htmlToBlocks: options.htmlToBlocks,
      prepareImage: options.prepareImage,
    });
  } finally {
    const wanted = new Map<string, string[]>();
    for (const [docId, refs] of assetRefs)
      for (const hex of refs) {
        const list = wanted.get(hex) ?? [];
        list.push(docId);
        wanted.set(hex, list);
      }
    await storeImages(options, source, wanted, report, { finishing: true });
  }
  report.engine = result;
  for (const file of result.skipped)
    report.failed.push({ path: file.path, reason: problemOf(file.reason) });
  if (result.cancelled) throw abortError();
}

async function addDocument(
  library: LibraryDb,
  existing: Existing,
  file: ConvertedFile,
  lineage: string | null,
  now: number,
  newId: () => string,
): Promise<string> {
  const tagIds = await ensureTags(library, existing, file.tags, now, newId);
  const row = newDocRow({
    id: fresh(undefined, existing.docIds, newId),
    linkKey: fresh(undefined, existing.linkKeys, mintLinkKey),
    file,
    lineage: lineage ?? crypto.randomUUID(),
    now,
    size: file.state.byteLength,
  });
  await insertDoc(library, row, file.state, { tagIds });
  return row.id;
}

/**
 * **Keep as separate copy** from the lineage dialog: the backup becomes a
 * new document with a new lineage, so it never matches its original again.
 * Its images are already in the store when the file carried them.
 */
export async function keepAsSeparateCopy(
  library: LibraryDb,
  match: LineageMatch,
  now = Date.now(),
): Promise<string> {
  library.assertWritable();
  const existing = await readExisting(library);
  return addDocument(
    library,
    existing,
    match.file,
    crypto.randomUUID(),
    now,
    () => crypto.randomUUID(),
  );
}

/** The dialog's sentence: `This is a backup of "Q4 plan" from 12 Nov.` */
export function lineageDialogText(
  match: LineageMatch,
  locale?: string,
): string {
  const title = match.existing.title || "Untitled";
  const at = match.file.savedAt ?? match.file.modifiedAt;
  if (at === null) return `This is a backup of "${title}".`;
  const date = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
  }).format(at);
  return `This is a backup of "${title}" from ${date}.`;
}

export const LINEAGE_ACTIONS = {
  openCurrent: "Open current",
  restore: "Restore this version…",
  keepCopy: "Keep as separate copy",
} as const;

/** "Imported 118 documents. 2 files couldn't be read." */
export function importSummaryText(
  report: Pick<ImportReport, "imported" | "failed">,
): string {
  const docs = report.imported === 1 ? "document" : "documents";
  let text = `Imported ${report.imported} ${docs}.`;
  const failed = report.failed.length;
  if (failed === 1) text += " 1 file couldn't be read.";
  else if (failed > 1) text += ` ${failed} files couldn't be read.`;
  return text;
}

/**
 * Imports `files` into the library. Zips are read one by one; the other
 * files are one folder. Rejects with an `AbortError` when `signal`
 * aborts (what was imported stays, each document whole); the error's
 * `report` says what was.
 */
export async function importIntoLibrary(
  options: ImportOptions,
): Promise<ImportReport> {
  options.library.assertWritable();
  const report: ImportReport = {
    imported: 0,
    docIds: [],
    failed: [],
    matches: [],
    images: 0,
    restored: 0,
  };
  // A drop that stopped at a bound is refused whole, zips and all, as too
  // many files (as the desktop walk), before anything is read.
  if (options.stopped) {
    report.failed.push({ path: "files", reason: "too_many_files" });
    return report;
  }
  const existing = await readExisting(options.library);
  const zips = options.files.filter((file) => /\.zip$/i.test(file.path));
  const others = options.files.filter((file) => !/\.zip$/i.test(file.path));
  const sources = [
    ...zips.map(zipSource),
    ...(others.length > 0 ? [filesSource(others, report.failed)] : []),
  ];
  for (const source of sources) {
    if (options.signal?.aborted) throw Object.assign(abortError(), { report });
    try {
      // First pass: the whole source, before anything is written, so a
      // damaged entry anywhere refuses the zip instead of leaving a
      // half-restored library; and `library.json`. A damaged one is
      // reported, and the documents import as loose files; one from a
      // newer TinyDocy is reported and the source is skipped.
      const paths: string[] = [];
      let manifest: { root: string; json: LibraryJson } | null = null;
      let tooNew = false;
      for await (const entry of source.entries()) {
        const root = manifestRoot(entry.path);
        if (root === null || manifest || tooNew) {
          paths.push(entry.path);
          continue;
        }
        try {
          manifest = {
            root,
            json: readLibraryJson(await entry.read()).library,
          };
        } catch (error) {
          tooNew =
            error instanceof LibraryJsonError && error.code === "too_new";
          report.failed.push({
            path: entry.path,
            reason: tooNew ? "too_new" : "corrupt",
          });
        }
      }
      if (tooNew) continue;
      if (manifest) {
        await restoreBackup(
          options,
          source,
          manifest.json,
          manifest.root,
          existing,
          report,
        );
      } else {
        await importLoose(options, source, existing, report);
      }
    } catch (error) {
      // A cancel keeps what was imported; the report says what that is.
      if ((error as { name?: string }).name === "AbortError") {
        (error as { report?: ImportReport }).report = report;
        throw error;
      }
      if (error instanceof ZipError) {
        report.failed.push({ path: source.label, reason: zipProblem(error) });
        continue;
      }
      throw error;
    }
  }
  return report;
}
