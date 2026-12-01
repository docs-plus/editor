/**
 * **Export all** for the web library (web library §6.1, W7): the whole
 * library as one zip, `TinyDocy backup <YYYY-MM-DD>.zip`, in the layout of
 * `lib/archive/backup-layout.ts`:
 *
 * - `library.json` first (LJ1, through `writeLibraryJson`), with each
 *   document's `.tinydoc` path, so an import plans from the first entry;
 * - each document (Trash included) as `.tinydoc` (`TINYDOC2`, images
 *   `"external"`) and `.md`, read from storage without opening it
 *   (`readStoredState`), so no editor mounts and no lease is taken;
 * - each image once, as `assets/<hex>.<ext>`, stored, not deflated.
 *
 * The Markdown body comes from the `md` cache when it reflects the
 * document's `modified_at`, else from the headless serializer; the front
 * matter (tags, dates) always comes from the library at export time. A document whose
 * Markdown can't be made still gets its `.tinydoc` (counted in
 * `markdownFailed`). Files stream to the sink one at a time, so memory
 * stays near the largest document; a cancel aborts the sink and records
 * nothing.
 *
 * On success, in one transaction (a failure there leaves the saved zip and
 * reports `recorded: false`): `meta.last_full_export_at` (the reminder
 * clock, §6.2; a snooze ends) and each exported document's `exported_at`,
 * both set to when the export **started** reading, as `recordFullExport`.
 * Never in the zip (D5): share secrets, the backup-folder handle,
 * `device_id` or identity, none of which `library.json` carries.
 */
import {
  assetArchivePath,
  BackupPaths,
  type DocumentFiles,
} from "@/lib/archive/backup-layout";
import {
  createZipWriter,
  ZIP_IMPORT_LIMITS,
  type ZipSink,
} from "@/lib/archive/zip";
import { isAssetMime } from "@/lib/assets/limits";
import type { MarkdownExportMeta } from "@/lib/headless/markdown-export";
import { LIBRARY_JSON_NAME } from "@/lib/library-format/schema";
import { writeLibraryJson } from "@/lib/library-format/write";
import { encodeTinydoc } from "@/lib/tinydoc/format";

import { REMINDER_META_KEYS } from "./backup-reminders";
import type { LibraryDb } from "./library-db";
import {
  libraryJsonFromWeb,
  readWebLibraryStores,
  type WebLibraryStores,
} from "./library-json";
import { type DocRow, STORES } from "./library-schema";
import {
  freshBody,
  type MarkdownBody,
  markdownFile,
  readMdRow,
  renderStoredBody,
} from "./md-cache";
import { readStoredState } from "./stored-state";

export type ExportProgress = { done: number; total: number };

export type ExportResult = {
  /** Documents written (`.tinydoc`, and `.md` unless it failed). */
  exported: number;
  /** Documents whose Markdown couldn't be made. */
  markdownFailed: number;
  /** Documents deleted for good while the export ran (left out). */
  purged: number;
  /** Images written to `assets/`. */
  images: number;
  /** Images listed in the library whose bytes are missing here. */
  imagesMissing: number;
  /** Documents open in other tabs that didn't answer the save request. */
  fromLastSave: number;
  /**
   * The zip was saved but the library couldn't record it (storage full):
   * the reminder clock and `exported_at` didn't move.
   */
  recorded: boolean;
};

export type ExportAllOptions = {
  library: LibraryDb;
  sink: ZipSink;
  now?: () => number;
  signal?: AbortSignal;
  onProgress?: (progress: ExportProgress) => void;
  /**
   * Asks the tabs editing documents to save first (the session's
   * `requestFlush`); resolves with how many didn't answer in time, whose
   * last save is exported.
   */
  flushOthers?: () => Promise<number>;
  /** The stale-cache fallback; default the headless serializer. */
  render?: (state: Uint8Array) => Promise<MarkdownBody>;
};

/** "Exporting 34 of 120…" (§6.1 progress pill). */
export function exportProgressText({ done, total }: ExportProgress): string {
  return `Exporting ${Math.min(done + 1, total)} of ${total}…`;
}

/** The §6.1 done message; the second sentence only when it is true. */
export function exportDoneText(result: ExportResult): string {
  const docs = result.exported === 1 ? "document" : "documents";
  let text = `Exported ${result.exported} ${docs}.`;
  if (result.fromLastSave === 1) {
    text += " 1 document open in another tab was exported from its last save.";
  } else if (result.fromLastSave > 1) {
    text += ` ${result.fromLastSave} documents open in other tabs were exported from their last save.`;
  }
  // Proposed copy (not in §6.1): owner to confirm.
  if (!result.recorded)
    text +=
      " This browser couldn’t note the backup, so a reminder may still show.";
  return text;
}

/**
 * A library too big for one archive the import could read back
 * (`ZIP_IMPORT_LIMITS`), refused before anything is written.
 */
export class ExportTooLargeError extends Error {
  constructor(
    readonly files: number,
    readonly bytes: number,
  ) {
    super("too large for one backup file");
    this.name = "ExportTooLargeError";
  }
}

/** Proposed copy (not in §6.1 or §9): owner to confirm. */
export const EXPORT_TOO_LARGE_TEXT =
  "This library is too large to export as one file. Empty the Trash or delete documents you don't need, then try again.";

/**
 * Refuses up front a library whose zip would pass the import limits: its
 * file count, or its documents' and images' stored sizes (Markdown roughly
 * doubles a document). The writer would refuse it part-way anyway.
 */
function assertFitsOneArchive(stores: WebLibraryStores): void {
  const files = 1 + stores.docs.length * 2 + stores.blobs.length;
  const bytes =
    stores.docs.reduce((sum, doc) => sum + doc.size_bytes * 2, 0) +
    stores.blobs.reduce((sum, blob) => sum + blob.size, 0);
  if (
    files > ZIP_IMPORT_LIMITS.maxEntries ||
    bytes > ZIP_IMPORT_LIMITS.maxTotalBytes
  )
    throw new ExportTooLargeError(files, bytes);
}

function docExists(library: LibraryDb, id: string): Promise<boolean> {
  return library.run<boolean>(
    [STORES.docs],
    "readonly",
    null,
    (tx, { done, guard }) => {
      const request = tx.objectStore(STORES.docs).getKey(id);
      request.onsuccess = guard(() => done(request.result !== undefined));
    },
  );
}

/** A cancelled export: `DOMException` `AbortError`, as `fetch` uses. */
function abortError(): DOMException {
  return new DOMException("The export was cancelled.", "AbortError");
}

/** Tag names by document id (S8b: names, not ids). */
export function tagNamesByDoc(stores: WebLibraryStores): Map<string, string[]> {
  const names = new Map(stores.tags.map((tag) => [tag.id, tag.name]));
  const out = new Map<string, string[]>();
  for (const { doc_id, tag_id } of stores.docTags) {
    const name = names.get(tag_id);
    if (name === undefined) continue;
    const list = out.get(doc_id);
    if (list) list.push(name);
    else out.set(doc_id, [name]);
  }
  return out;
}

/** An empty document, for a row whose content was never stored. */
async function emptyState(): Promise<Uint8Array> {
  const Y = await import("yjs");
  return Y.encodeStateAsUpdate(new Y.Doc());
}

/** An image's bytes, or null when they're missing or not the right size. */
export function readBlobBytes(
  library: LibraryDb,
  hex: string,
): Promise<Uint8Array | null> {
  return library.run<Uint8Array | null>(
    [STORES.blobs],
    "readonly",
    null,
    (tx, { done, guard }) => {
      const request = tx.objectStore(STORES.blobs).get(hex);
      request.onsuccess = guard(() => {
        const row = request.result as
          | { size?: number; data?: unknown }
          | undefined;
        const data = row?.data;
        done(
          data instanceof Uint8Array && data.byteLength === row?.size
            ? data
            : null,
        );
      });
    },
  );
}

/** `library.json` for these stores, each document pointing at its file. */
export function backupJson(
  stores: WebLibraryStores,
  exportedAt: number,
  files: ReadonlyMap<string, DocumentFiles>,
): string {
  return writeLibraryJson(
    libraryJsonFromWeb(stores, {
      exportedAt,
      fileOf: (doc) => (files.get(doc.id) as DocumentFiles).tinydoc,
    }),
  );
}

/** A document's backup files, made without opening it. */
export type DocumentBytes = {
  tinydoc: Uint8Array;
  /** Null when its Markdown couldn't be made. */
  md: Uint8Array | null;
};

/**
 * One document's `.tinydoc` and `.md` (§6.1), read from storage: the
 * Markdown body from a fresh `md` cache, else `render`; tags and dates
 * from the library now. Null when the document was deleted for good.
 */
export async function documentBytes(
  library: LibraryDb,
  doc: DocRow,
  tags: readonly string[],
  render: (state: Uint8Array) => Promise<MarkdownBody> = renderStoredBody,
): Promise<DocumentBytes | null> {
  let state = await readStoredState(library, doc.id);
  if (state === null) {
    if (!(await docExists(library, doc.id))) return null;
    state = await emptyState();
  }
  const tinydoc = encodeTinydoc({
    state,
    lineage: doc.lineage,
    schema: doc.schema,
    savedAt: doc.modified_at,
    assets: "external",
  });
  const meta: MarkdownExportMeta = {
    tags: [...tags],
    createdAt: doc.created_at,
    modifiedAt: doc.modified_at,
  };
  let body = freshBody(await readMdRow(library, doc.id), doc);
  if (body === null) {
    try {
      body = await render(state);
    } catch {
      return { tinydoc, md: null };
    }
  }
  // Tags and dates come from the library now, never from the cache.
  const markdown = await markdownFile(body, meta);
  return { tinydoc, md: new TextEncoder().encode(markdown) };
}

/** One transaction: the reminder clock and each document's `exported_at`. */
async function markExported(
  library: LibraryDb,
  docIds: readonly string[],
  at: number,
): Promise<void> {
  if (library.readOnly) return;
  await library.run(
    [STORES.meta, STORES.docs],
    "readwrite",
    "strict",
    (tx, { done, guard }) => {
      done(undefined);
      const meta = tx.objectStore(STORES.meta);
      meta.put({ key: REMINDER_META_KEYS.lastFullExportAt, value: at });
      meta.put({ key: REMINDER_META_KEYS.snoozedUntil, value: null });
      const docs = tx.objectStore(STORES.docs);
      for (const id of docIds) {
        const row = docs.get(id);
        row.onsuccess = guard(() => {
          const doc = row.result as DocRow | undefined;
          if (doc) docs.put({ ...doc, exported_at: at });
        });
      }
    },
  );
}

/**
 * Writes the whole library to `sink` as a backup zip. Rejects with an
 * `AbortError` when `signal` aborts (the sink is aborted, nothing is
 * recorded), or with the sink's or the library's error.
 */
export async function exportAll(
  options: ExportAllOptions,
): Promise<ExportResult> {
  const { library, sink, signal } = options;
  const now = options.now ?? Date.now;
  const render = options.render ?? renderStoredBody;
  if (signal?.aborted) throw abortError();

  const fromLastSave = (await options.flushOthers?.()) ?? 0;
  // The backup's moment is when reading starts: a document edited while
  // the export runs has a later `modified_at`, so it still counts as
  // changed since this backup (§6.2).
  const exportedAt = now();
  const stores = await readWebLibraryStores(library);
  const paths = new BackupPaths(stores.folders);
  const files = new Map<string, DocumentFiles>();
  for (const doc of stores.docs) files.set(doc.id, paths.document(doc));
  const json = backupJson(stores, exportedAt, files);
  const tags = tagNamesByDoc(stores);
  assertFitsOneArchive(stores);

  const writer = await createZipWriter(sink);
  const result: ExportResult = {
    exported: 0,
    markdownFailed: 0,
    purged: 0,
    images: 0,
    imagesMissing: 0,
    fromLastSave,
    recorded: true,
  };
  const total = stores.docs.length;
  const exportedIds: string[] = [];
  try {
    await writer.add(LIBRARY_JSON_NAME, new TextEncoder().encode(json));
    for (const doc of stores.docs) {
      if (signal?.aborted) throw abortError();
      options.onProgress?.({ done: result.exported, total });
      const target = files.get(doc.id) as DocumentFiles;
      const bytes = await documentBytes(
        library,
        doc,
        tags.get(doc.id) ?? [],
        render,
      );
      if (bytes === null) {
        // Deleted for good while the export ran: left out and counted.
        // (`library.json` lists it, so an import reports it as missing.)
        result.purged += 1;
        continue;
      }
      await writer.add(target.tinydoc, bytes.tinydoc);
      if (bytes.md) await writer.add(target.md, bytes.md);
      else result.markdownFailed += 1;
      result.exported += 1;
      exportedIds.push(doc.id);
    }
    for (const blob of stores.blobs) {
      if (signal?.aborted) throw abortError();
      const bytes = isAssetMime(blob.mime)
        ? await readBlobBytes(library, blob.hash)
        : null;
      if (!bytes || !isAssetMime(blob.mime)) {
        result.imagesMissing += 1;
        continue;
      }
      // Images are already compressed: stored, not deflated.
      await writer.add(assetArchivePath(blob.hash, blob.mime), bytes, {
        compress: false,
      });
      result.images += 1;
    }
    if (signal?.aborted) throw abortError();
    options.onProgress?.({ done: total, total });
    await writer.finish();
  } catch (error) {
    await writer.abort(error);
    throw error;
  }
  // The zip is saved: a library that can't record it (storage full) says
  // so in the result, never as a failed export.
  try {
    await markExported(library, exportedIds, exportedAt);
  } catch {
    result.recorded = false;
  }
  return result;
}
