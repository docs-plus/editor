/**
 * The import engine (IM1; onboarding design §4.3–§4.6): one engine, two
 * hosts. Desktop and the web library give it an {@link ImportSource}
 * (what was chosen, read by index) and an {@link ImportTarget} (where
 * documents go); everything between is here and pure.
 *
 * 1. **Preflight** ({@link preflightImport}): classify the manifest, apply
 *    the limits, read and hash each document (SHA-256 of its bytes) to
 *    find the ones imported before, and count the images they use.
 * 2. **Run** ({@link runImport}): one document at a time, convert in the
 *    killable worker, finish on this thread (HTML, images, marks), make
 *    folders as their first document lands, commit. Cancel stops between
 *    documents; what was committed stays, and the report says so.
 *
 * Titles are never used to find duplicates: two notes may share a title.
 */
import type { JSONContent } from "@tiptap/core";

import { sha256Hex } from "@/lib/assets/hash";
import { nameKey, uniqueName } from "@/lib/filenames";

import type { DraftResult } from "./convert-document";
import type { EncodeResult } from "./encode-draft";
import { type FinishDeps, finishDraft, type ImageResolution } from "./finish";
import { imageRefsOf } from "./image-refs";
import {
  baseNameOf,
  dirOf,
  type EntryKind,
  entryKindOf,
  extensionOf,
  type ImportLimits,
  isDocumentKind,
  isSkippedPath,
  MAX_BYTES_BY_KIND,
  MAX_INLINE_IMAGE_CHARS_PER_DOC,
  type ManifestEntry,
  nameFromSegment,
} from "./manifest";
import { EMBED_SCHEME } from "./markdown-prepass";
import {
  emptyReport,
  type ImportRefusal,
  type ImportReport,
  type SkippedFile,
} from "./report";
import type { ImportFailure } from "./single-file";

export interface ImportSource {
  /** The chosen folder's (or zip's) name; null for loose files. */
  label: string | null;
  entries: readonly ManifestEntry[];
  /** Files the source has, when it listed only some (a folder past the cap). */
  total?: number;
  /** `total` is only a lower bound: the listing stopped at a bound. */
  totalAtLeast?: boolean;
  /** The app the files came from, for `import_sources` (`obsidian`). */
  sourceApp?: "file" | "obsidian";
  /** The entry's bytes. Rejects when it can't be read now. */
  read(index: number): Promise<Uint8Array>;
}

export type ImportedBefore = {
  hash: string;
  docId: string;
  title: string;
  importedAt: number | null;
};

export type CommitDocument = {
  entry: ManifestEntry;
  folderId: string | null;
  title: string;
  state: Uint8Array;
  schema: number;
  lineage: string | null;
  tags: string[];
  createdAt: number | null;
  modifiedAt: number | null;
  savedAt: number | null;
  /** The entry's path in the import, for `import_sources` (LK5). */
  sourcePath: string;
  sourceHash: string;
  sourceApp: "file" | "obsidian";
};

export type CommitOutcome = {
  outcome: "imported" | "existing" | "cancelled";
  id: string | null;
};

export interface ImportTarget {
  /** Live (not trashed) documents imported from these hashes, newest per hash. */
  findImported(hashes: readonly string[]): Promise<ImportedBefore[]>;
  /** Names of the folders in `parentId` (null: the root), for " (2)". */
  folderNames(parentId: string | null): readonly string[];
  /** A new folder's id; null when refused (too deep, not ready). */
  createFolder(name: string, parentId: string | null): Promise<string | null>;
  commit(doc: CommitDocument): Promise<CommitOutcome>;
}

/** The import worker, as the engine needs it (`convert-client.ts`). */
type Encode = (
  json: JSONContent,
  title: string,
) => Promise<
  | EncodeResult
  | { ok: false; failure: "too_slow" | "unreadable" | "too_large" | "corrupt" }
>;

export interface DocumentConverter {
  /** Takes ownership of `bytes`. */
  convertDocument(
    name: string,
    bytes: Uint8Array,
  ): Promise<DraftResult | { ok: false; failure: "too_slow" | "unreadable" }>;
  /** The last step in the worker (finished JSON to a state); in-thread when absent. */
  encodeDocument?: Encode;
}

export type PreflightDoc = {
  entry: ManifestEntry;
  kind: EntryKind;
  hash: string | null;
  before: ImportedBefore | null;
  /** Image entries (by index) its text references, as far as the preflight sees. */
  images: number[];
};

export type Preflight = {
  label: string | null;
  refused: ImportRefusal | null;
  documents: PreflightDoc[];
  /** Every image in the set, by path (what references resolve against). */
  images: ManifestEntry[];
  /** Images the documents reference (§5.2 "28 images used by them"). */
  imagesUsed: number;
  skipped: SkippedFile[];
  duplicates: number;
  /** Files considered: documents, skipped files and used images. */
  total: number;
};

export type PreflightOptions = {
  limits: ImportLimits;
  /** Word import is available (IM3). */
  docx: boolean;
  signal?: AbortSignal;
  /** Called after each document is read, for the Scanning pill. */
  onScan?: (done: number, total: number) => void;
};

const DATA_IMAGE = /^data:image\/(png|jpeg|gif|webp);base64,/i;

function aborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** Resolves image references inside the import set (§4.3 "Attachments"). */
export class ImageIndex {
  private readonly byPath = new Map<string, ManifestEntry>();
  private readonly byLowerPath = new Map<string, ManifestEntry>();
  private readonly byName = new Map<string, ManifestEntry[]>();

  constructor(images: readonly ManifestEntry[]) {
    for (const image of images) {
      this.byPath.set(image.path, image);
      this.byLowerPath.set(image.path.toLowerCase(), image);
      const name = baseNameOf(image.path).toLowerCase();
      const list = this.byName.get(name) ?? [];
      list.push(image);
      this.byName.set(name, list);
    }
    for (const list of this.byName.values())
      list.sort((a, b) => a.path.length - b.path.length);
  }

  /**
   * The image `src` points to from the note at `notePath`: relative to the
   * note's folder first, then from the top of the import, then (for
   * `![[name]]`) Obsidian's rule, the file with that name anywhere,
   * shortest path first. Never outside the import set.
   */
  find(src: string, notePath: string): ManifestEntry | null {
    const embed = src.startsWith(EMBED_SCHEME);
    let ref = embed ? src.slice(EMBED_SCHEME.length) : src;
    try {
      ref = decodeURIComponent(ref);
    } catch {
      // Keep it as written.
    }
    ref = ref.replace(/\\/g, "/").split(/[?#]/)[0];
    const candidates: string[] = [];
    const fromNote = normalise(`${dirOf(notePath)}/${ref}`);
    if (fromNote) candidates.push(fromNote);
    const fromTop = normalise(ref);
    if (fromTop) candidates.push(fromTop);
    for (const path of candidates) {
      const found =
        this.byPath.get(path) ?? this.byLowerPath.get(path.toLowerCase());
      if (found) return found;
    }
    const name = baseNameOf(ref).toLowerCase();
    const byName = this.byName.get(name) ?? [];
    if (embed || !ref.includes("/")) {
      const suffix = `/${ref.toLowerCase()}`;
      return (
        byName.find(
          (image) =>
            !ref.includes("/") ||
            `/${image.path.toLowerCase()}`.endsWith(suffix),
        ) ?? null
      );
    }
    return null;
  }
}

/** `a/./b/../c` → `a/c`; null when it climbs out of the import. */
function normalise(path: string): string | null {
  const out: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      if (out.length === 0) return null;
      out.pop();
    } else {
      out.push(segment);
    }
  }
  return out.length ? out.join("/") : null;
}

function skippedOf(
  entry: ManifestEntry,
  kind: EntryKind,
  docx: boolean,
): SkippedFile | null {
  // A zip inside the import: only one level is opened (§4.7).
  if (kind === "unsupported" || kind === "archive")
    return { path: entry.path, kind, reason: "unsupported", size: entry.size };
  if (kind === "docx" && !docx)
    return { path: entry.path, kind, reason: "docx_off", size: entry.size };
  const limit = MAX_BYTES_BY_KIND[kind];
  if (entry.size > limit)
    return {
      path: entry.path,
      kind,
      reason: "too_large",
      size: entry.size,
      limit,
    };
  return null;
}

/**
 * The preflight (§5.1 step 2, §5.2): what will be imported, skipped and
 * found again. Reads each document once to hash it. Refuses the whole
 * import over the entry or byte limits, or when nothing can be imported.
 */
export async function preflightImport(
  source: ImportSource,
  target: Pick<ImportTarget, "findImported">,
  options: PreflightOptions,
): Promise<Preflight> {
  const preflight: Preflight = {
    label: source.label,
    refused: null,
    documents: [],
    images: [],
    imagesUsed: 0,
    skipped: [],
    duplicates: 0,
    total: 0,
  };
  const { limits } = options;
  const listed = Math.max(source.total ?? 0, source.entries.length);
  const atLeast = source.totalAtLeast === true;
  if (listed > limits.maxEntries || (atLeast && listed >= limits.maxEntries)) {
    preflight.refused = {
      reason: "too_many_files",
      count: listed,
      max: limits.maxEntries,
      ...(atLeast ? { atLeast } : {}),
    };
    return preflight;
  }
  let bytes = 0;
  for (const entry of source.entries) {
    if (isSkippedPath(entry.path)) continue;
    const kind = entryKindOf(entry.path);
    if (kind === "image") {
      if (entry.size <= MAX_BYTES_BY_KIND.image) preflight.images.push(entry);
      continue;
    }
    const skipped = skippedOf(entry, kind, options.docx);
    if (skipped) {
      preflight.skipped.push(skipped);
      continue;
    }
    if (!isDocumentKind(kind)) continue;
    bytes += entry.size;
    preflight.documents.push({
      entry,
      kind,
      hash: null,
      before: null,
      images: [],
    });
  }
  for (const image of preflight.images) bytes += image.size;
  if (bytes > limits.maxTotalBytes) {
    preflight.refused = { reason: "too_large", max: limits.maxTotalBytes };
    return preflight;
  }
  // An export pair (`a.md` beside `a.tinydoc`, as TinyDocy writes them)
  // imports once, from the `.tinydoc`.
  const tinydocs = new Set(
    preflight.documents
      .filter((doc) => doc.kind === "tinydoc")
      .map((doc) => doc.entry.path.replace(/\.tinydoc$/i, "").toLowerCase()),
  );
  if (tinydocs.size > 0)
    preflight.documents = preflight.documents.filter(
      (doc) =>
        doc.kind !== "markdown" ||
        !tinydocs.has(
          doc.entry.path.replace(/\.(md|markdown)$/i, "").toLowerCase(),
        ),
    );
  if (preflight.documents.length === 0) {
    preflight.refused = { reason: "nothing" };
    preflight.total = preflight.skipped.length;
    return preflight;
  }

  // Read each document once: its hash finds earlier imports, its text
  // the images it uses.
  const images = new ImageIndex(preflight.images);
  const used = new Set<number>();
  const decoder = new TextDecoder();
  let done = 0;
  for (const doc of preflight.documents) {
    if (aborted(options.signal)) break;
    try {
      const data = await source.read(doc.entry.index);
      doc.hash = await sha256Hex(data);
      if (doc.kind === "markdown") {
        for (const ref of imageRefsOf(decoder.decode(data))) {
          const image = images.find(ref, doc.entry.path);
          if (!image) continue;
          used.add(image.index);
          doc.images.push(image.index);
        }
      }
    } catch {
      // Reported when the run reads it again.
    }
    done += 1;
    options.onScan?.(done, preflight.documents.length);
  }
  const hashes = [
    ...new Set(
      preflight.documents
        .map((doc) => doc.hash)
        .filter((hash): hash is string => hash !== null),
    ),
  ];
  const found = hashes.length > 0 ? await target.findImported(hashes) : [];
  const byHash = new Map(found.map((row) => [row.hash, row]));
  for (const doc of preflight.documents) {
    doc.before = doc.hash ? (byHash.get(doc.hash) ?? null) : null;
    if (doc.before) preflight.duplicates += 1;
  }
  preflight.imagesUsed = used.size;
  preflight.total =
    preflight.documents.length + preflight.skipped.length + used.size;
  return preflight;
}

/** Kind labels of the skipped files ("PDF", "DOCX"), for the preflight. */
export function skippedKinds(preflight: Preflight): string[] {
  return [
    ...new Set(
      preflight.skipped.map(
        (file) => extensionOf(file.path).toUpperCase() || "?",
      ),
    ),
  ].slice(0, 4);
}

/** Whether the preflight sheet is shown first (§5.1: a folder, a zip, or > 10 files). */
export function showsPreflight(preflight: Preflight): boolean {
  return preflight.label !== null || preflight.documents.length > 10;
}

export type RunOptions = {
  source: ImportSource;
  target: ImportTarget;
  converter: DocumentConverter;
  preflight: Preflight;
  /** Where the import goes (null: the Library root). */
  folderId: string | null;
  /** "Import them again" was checked. */
  reimport: boolean;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number) => void;
  /** The renderer's HTML sanitiser (`htmlToBlocks`). */
  htmlToBlocks?: FinishDeps["htmlToBlocks"];
  /** The image pipeline: bytes in, a stored `src` out (a data URL). */
  prepareImage?: (bytes: Uint8Array, path: string) => Promise<string>;
};

const failureReason = (
  failure: ImportFailure | "too_slow" | "unreadable",
): SkippedFile["reason"] => failure;

function reasonOfError(error: unknown): SkippedFile["reason"] {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "import_too_large" || code === "document_too_large")
    return "too_large";
  if (code === "unknown_schema") return "too_new";
  if (code === "corrupt") return "corrupt";
  return "unreadable";
}

/**
 * Conversions that time out before the import stops: each costs the
 * worker's full 20 s, so a folder of crafted files would otherwise hold
 * the import for minutes. Counted over the whole import, so trivial files
 * between crafted ones don't reset it (reviews of #359).
 */
export const MAX_SLOW_FILES = 3;

/**
 * Imports the preflight's documents (§5.1 step 3). Never throws for one
 * file; a commit refused for a reason that stops everything (disk full,
 * read-only library) rethrows after the report so far is kept on the
 * error as `report`.
 */
export async function runImport(options: RunOptions): Promise<ImportReport> {
  const { source, target, converter, preflight, signal } = options;
  const report = emptyReport(preflight.label, preflight.total);
  report.skipped.push(...preflight.skipped);
  const plan = preflight.documents.filter((doc) => {
    if (doc.before && !options.reimport) {
      report.duplicates += 1;
      return false;
    }
    return true;
  });
  report.documents = plan.length;
  const images = new ImageIndex(preflight.images);
  // Prepared images, kept only while a later document still uses them.
  const imageCache = new Map<number, Promise<ImageResolution>>();
  const usesLeft = new Map<number, number>();
  for (const doc of plan)
    for (const index of new Set(doc.images))
      usesLeft.set(index, (usesLeft.get(index) ?? 0) + 1);
  const folders = new Map<string, string | null>();
  const merged = new Set<string>();
  /** The import's own folder (§4.3), made when its first document lands. */
  const rootFolder = async (): Promise<string | null> => {
    if (preflight.label === null) return options.folderId;
    const taken = new Set(target.folderNames(options.folderId).map(nameKey));
    const name = uniqueName(nameFromSegment(preflight.label, false), taken, {
      folder: true,
    });
    const created = await target.createFolder(name, options.folderId);
    report.folderId = created;
    return created ?? options.folderId;
  };

  /** The folder for a directory, made on first use; deeper ones merge up. */
  const folderFor = async (dir: string): Promise<string | null> => {
    const known = folders.get(dir);
    if (known !== undefined) return known;
    if (dir === "") {
      const root = await rootFolder();
      folders.set("", root);
      return root;
    }
    const parentDir = dirOf(dir);
    const parent = await folderFor(parentDir);
    if (merged.has(parentDir)) {
      merged.add(dir);
      folders.set(dir, parent);
      return parent;
    }
    const created = await target.createFolder(
      nameFromSegment(baseNameOf(dir), false),
      parent,
    );
    if (created === null) merged.add(dir);
    folders.set(dir, created ?? parent);
    return created ?? parent;
  };

  /**
   * One document's image resolvers (sources in the import set or inline,
   * and bytes a Word file carries), sharing its inline budget.
   */
  const resolverFor = (notePath: string, touched: Set<number>) => {
    let spent = 0;
    const fit = (resolved: ImageResolution): ImageResolution => {
      if (!resolved.ok) return resolved;
      if (spent + resolved.src.length > MAX_INLINE_IMAGE_CHARS_PER_DOC)
        return { ok: false, reason: "over_budget" };
      spent += resolved.src.length;
      return resolved;
    };
    // Once the budget is spent, nothing more goes through the pipeline.
    const full = () => spent >= MAX_INLINE_IMAGE_CHARS_PER_DOC;
    const over: ImageResolution = { ok: false, reason: "over_budget" };
    return {
      resolve: async (src: string): Promise<ImageResolution> => {
        if (DATA_IMAGE.test(src))
          return full() ? over : fit(await prepareInline(src));
        const image = images.find(src, notePath);
        if (!image) return { ok: false, reason: "missing" };
        touched.add(image.index);
        return full() ? over : fit(await cachedImage(image));
      },
      prepareBytes: async (bytes: Uint8Array) =>
        full() ? over : fit(await prepareBytes(bytes)),
    };
  };

  const cachedImage = (image: ManifestEntry): Promise<ImageResolution> => {
    {
      let pending = imageCache.get(image.index);
      if (!pending) {
        pending = (async (): Promise<ImageResolution> => {
          try {
            const bytes = await source.read(image.index);
            if (!options.prepareImage) return { ok: false, reason: "failed" };
            return {
              ok: true,
              src: await options.prepareImage(bytes, image.path),
            };
          } catch {
            return { ok: false, reason: "failed" };
          }
        })();
        imageCache.set(image.index, pending);
      }
      return pending;
    }
  };

  /** After a document: forget the images no later document uses. */
  const release = (doc: PreflightDoc, touched: Set<number>) => {
    for (const index of new Set(doc.images)) {
      const left = (usesLeft.get(index) ?? 1) - 1;
      usesLeft.set(index, left);
      if (left <= 0) imageCache.delete(index);
    }
    for (const index of touched)
      if ((usesLeft.get(index) ?? 0) <= 0) imageCache.delete(index);
  };

  /** Image bytes (a Word file's, or a decoded data URL), through the pipeline. */
  const prepareBytes = async (bytes: Uint8Array): Promise<ImageResolution> => {
    if (!options.prepareImage) return { ok: false, reason: "failed" };
    try {
      return { ok: true, src: await options.prepareImage(bytes, "image") };
    } catch {
      return { ok: false, reason: "failed" };
    }
  };
  /** A data URL in Markdown, through the pipeline. */
  const prepareInline = async (src: string): Promise<ImageResolution> => {
    try {
      const base64 = src.slice(src.indexOf(",") + 1);
      return prepareBytes(
        Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)),
      );
    } catch {
      return { ok: false, reason: "failed" };
    }
  };

  let done = 0;
  let slow = 0;
  options.onProgress?.(0, plan.length);
  for (const doc of plan) {
    if (slow >= MAX_SLOW_FILES) {
      report.cancelled = true;
      report.stoppedSlow = true;
      break;
    }
    if (aborted(signal)) {
      report.cancelled = true;
      break;
    }
    const { entry } = doc;
    const skip = (reason: SkippedFile["reason"], size = entry.size) =>
      report.skipped.push({ path: entry.path, kind: doc.kind, reason, size });
    const touched = new Set<number>();
    try {
      const bytes = await source.read(entry.index);
      const size = bytes.byteLength;
      const hash = await sha256Hex(bytes);
      // The bytes move to the worker; only their size and hash stay.
      const converted = await converter.convertDocument(
        baseNameOf(entry.path),
        bytes,
      );
      if (aborted(signal)) {
        report.cancelled = true;
        break;
      }
      if (!converted.ok) {
        skip(failureReason(converted.failure), size);
        if (converted.failure === "too_slow") slow += 1;
        continue;
      }
      const { draft } = converted;
      const docImages = resolverFor(entry.path, touched);
      const finished = await finishDraft(draft, {
        htmlToBlocks: options.htmlToBlocks,
        resolveImage: docImages.resolve,
        prepareImageBytes: docImages.prepareBytes,
        encode: converter.encodeDocument
          ? (json, title) =>
              (converter.encodeDocument as Encode)(json, title).then(
                (result): EncodeResult =>
                  result.ok
                    ? result
                    : {
                        ok: false,
                        failure:
                          result.failure === "too_large"
                            ? "too_large"
                            : "corrupt",
                      },
              )
          : undefined,
      });
      const dir = dirOf(entry.path);
      const folderId = await folderFor(dir);
      const result = await target.commit({
        entry,
        folderId,
        title: finished.title.slice(0, 200),
        state: finished.state,
        schema: finished.schema,
        lineage: draft.lineage,
        tags: draft.tags,
        createdAt: wholeMs(draft.createdAt),
        modifiedAt: wholeMs(draft.modifiedAt ?? entry.modifiedAt),
        savedAt: draft.savedAt,
        sourcePath: entry.path,
        sourceHash: hash,
        sourceApp: source.sourceApp ?? "file",
      });
      if (result.outcome === "imported" && result.id) {
        report.imported.push({
          id: result.id,
          path: entry.path,
          title: finished.title,
        });
        if (merged.has(dir)) report.mergedDocuments += 1;
        report.noteLinks += draft.notes.noteLinks;
        report.noteLinkExample ??= draft.notes.noteLinkExample;
        report.droppedProperties += draft.notes.droppedProperties;
        report.droppedTags += draft.notes.droppedTags;
        report.wordComments += draft.notes.wordComments;
        report.splitTables += draft.notes.splitTables;
        report.imagesMissing += finished.imagesMissing;
        report.imagesFailed += finished.imagesFailed;
        report.imagesOverBudget += finished.imagesOverBudget;
        report.removedLinks += finished.removedLinks;
        report.removedMedia += finished.removedMedia;
      } else if (result.outcome === "existing" && result.id) {
        report.existing.push(result.id);
      }
    } catch (error) {
      if (isStopping(error)) {
        report.cancelled = true;
        (error as { report?: ImportReport }).report = report;
        throw error;
      }
      skip(reasonOfError(error));
    } finally {
      release(doc, touched);
      done += 1;
      options.onProgress?.(done, plan.length);
    }
  }
  return report;
}

/** Epoch milliseconds as a whole number (file times can be fractional). */
function wholeMs(value: number | null): number | null {
  return value === null || !Number.isFinite(value) ? null : Math.trunc(value);
}

/** Errors that stop the whole import (§5.2 "Disk full", read-only). */
export function isStopping(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return (
    code === "disk_full" ||
    code === "quota_exceeded" ||
    code === "library_too_new" ||
    code === "read_only"
  );
}
