/**
 * File operations in main (P2.8b): import, export, daily copies and Show
 * in Finder. Electron-free, like `doc-handlers`: the dialogs, the shell and
 * the file system are injected (`file-ops-electron.ts` passes the real
 * ones; the unit tests pass fakes).
 *
 * The rules (architecture §7 "No path from the renderer, ever"; onboarding
 * §4.6, §4.7):
 * - **Paths stay here.** A dialog or Open With makes an import **job**
 *   owned by one window; the renderer sees base names and indexes only.
 *   An export answers with an opaque token, which `shell.reveal` takes.
 * - **Files are re-checked when read**: still a regular file (`lstat`, no
 *   symlink), the same real path, under the size cap for its kind.
 * - **Each file commits once**, and only into a job this window owns.
 *   The storage worker runs the import guard before anything is written.
 * - **No parsing in main.** The renderer converts the bytes (`lib/import`);
 *   main never decodes Yjs or Markdown.
 * - **Images (P2.8+).** An export finds its images by scanning the bytes
 *   for `asset:sha256-<hex>` refs and reads them from the library; a
 *   `.tinydoc` import's images are read from the picked file's container
 *   (`TINYDOC2`, not Yjs) and verified here, then again by the worker.
 */
import {
  collectAssetRefsInBytes,
  rewriteAssetRefs,
} from "@/lib/assets/asset-ref";
import { sha256Hex } from "@/lib/assets/hash";
import type { AssetMime } from "@/lib/assets/limits";
import { checkImageBytes } from "@/lib/assets/sniff";
import {
  exportImageFileName,
  imageDataUrl,
  imageFolderName,
  relativeImageLink,
} from "@/lib/export/export-images";
import { shortDate } from "@/lib/import/dates";
import { entryKindOf, MAX_BYTES_BY_KIND } from "@/lib/import/manifest";
import { readTinydocAssets } from "@/lib/tinydoc/assets";
import {
  decodeTinydoc,
  encodedTinydocSize,
  encodeTinydoc,
} from "@/lib/tinydoc/format";

import type { IpcResult } from "../shared/errors";
import { fail, ok } from "../shared/errors";
import type {
  CallArgs,
  CallResult,
  ExportFormat,
  ExportTooLarge,
  ImportJob,
  ImportJobFile,
  ImportRefusal,
  ImportSourceMatch,
} from "../shared/ipc-contract";
import {
  MAX_ASSET_HASHES,
  MAX_EXPORT_TOTAL_BYTES,
  MAX_FILE_NAME_LENGTH,
  MAX_IMPORT_FILES,
} from "../shared/limits";
import { errorCodeOf, type StorageCall } from "./doc-handlers";
import { type DirEntry, walkBudget, walkFolder } from "./folder-walk";

export { shortDate };

/**
 * The extensions the Import dialog offers: documents, and images so notes
 * can be picked with the pictures they use (`lib/import/manifest.ts`).
 */
export const IMPORT_EXTENSIONS = [
  "md",
  "markdown",
  "txt",
  "tinydoc",
  "docx",
  "zip",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
] as const;

/**
 * A job lives this long after its last read or commit (review of #359:
 * a long import must not run out), then its files can't be read or
 * committed.
 */
export const IMPORT_JOB_TTL_MS = 10 * 60 * 1000;
/** Jobs per window; the oldest goes first. */
export const MAX_JOBS_PER_WINDOW = 8;
/** Export tokens kept per window, for `shell.reveal`. */
export const MAX_EXPORT_TOKENS = 20;

export type FileStat = {
  isFile: boolean;
  isSymbolicLink: boolean;
  size: number;
  mtimeMs: number;
  /** Device and inode: the file a job pinned when it was made. */
  dev: number;
  ino: number;
};

/** A file opened for reading; its stat is the open handle's (`fstat`). */
export type OpenedFile = {
  stat: FileStat;
  /** Reads from the start, at most `max` bytes. */
  read(max: number): Promise<Uint8Array>;
  close(): Promise<void>;
};

export type FileOpsFs = {
  /** Never follows a link (`lstat`). */
  lstat(path: string): Promise<FileStat>;
  /**
   * Opens without following a final symlink and without blocking on a
   * FIFO (`O_RDONLY | O_NOFOLLOW | O_NONBLOCK`), so one lookup decides
   * which file is read.
   */
  open(path: string): Promise<OpenedFile>;
  /** Writes to a temp file beside `path`, then renames it over `path`. */
  writeFileAtomic(path: string, data: Uint8Array): Promise<void>;
  /**
   * Makes the new folder `path` (a Markdown export's image folder). False
   * when something already has that name (a folder, a file, a link): the
   * export then tries another name, so it never writes into or through
   * anything that was there. Other errors throw.
   */
  makeDir(path: string): Promise<boolean>;
  /** Removes a folder this export made, with what it wrote in it. */
  removeDir(path: string): Promise<void>;
  /**
   * A folder's entries, typed without following links (IM2's walk), at
   * most `max` of them: the folder is read no further.
   */
  readdir(path: string, max: number): Promise<DirEntry[]>;
};

/** One image an export writes: verified digest, sniffed type, bytes. */
export type ExportImage = { hex: string; mime: AssetMime; bytes: Uint8Array };

/** An export's images before any is read: refs in order, sizes, total. */
type ImagePlan = {
  refs: string[];
  /** Stored sizes from the `blobs` rows, by digest. */
  stored: Map<string, number>;
  /** A Markdown export's inline images the page sent, by digest. */
  sent: Map<string, Uint8Array>;
  /** The document's bytes plus every image's. */
  bytes: number;
};

/** The longest stored type's name: a `.tinydoc` size estimate's upper bound. */
const LONGEST_MIME = "image/jpeg";

/** `<name>-images`, then `-2` … up to this before an export gives up. */
const MAX_FOLDER_TRIES = 100;

const utf8 = new TextDecoder();
const toUtf8 = new TextEncoder();

/** An HTML export's page with each found image as a data URL. */
function htmlWithImages(
  data: Uint8Array,
  found: readonly ExportImage[],
): Uint8Array {
  return rewriteText(
    data,
    new Map(
      found.map((image) => [image.hex, imageDataUrl(image.bytes, image.mime)]),
    ),
  );
}

/** `rewriteAssetRefs` over UTF-8 bytes (a Markdown or HTML export). */
function rewriteText(
  data: Uint8Array,
  map: ReadonlyMap<string, string>,
): Uint8Array {
  if (map.size === 0) return data;
  return toUtf8.encode(rewriteAssetRefs(utf8.decode(data), map));
}

export type BackupChoice = "current" | "copy" | "cancel";

export type BackupInfo =
  | { title: string; savedAt: number }
  | { title: string; fileDate: number };

/** The backup sheet's message: the header's date is "from", a file date is only "dated". */
export function backupMessage(
  info: BackupInfo,
  now: number = Date.now(),
): string {
  const title = info.title || "Untitled";
  return "savedAt" in info
    ? `This is a backup of “${title}” from ${shortDate(info.savedAt, now)}.`
    : `This is a backup of “${title}” (file dated ${shortDate(info.fileDate, now)}).`;
}

export type FileOpsDeps = {
  call: StorageCall;
  fs: FileOpsFs;
  /**
   * The native open dialog for this window; null when cancelled. `folder`:
   * File › Import Folder… (Windows and Linux, whose dialogs can't offer
   * files and folders at once; macOS's Import… takes both).
   */
  pickImportFiles(
    windowId: number,
    options?: { folder?: boolean },
  ): Promise<string[] | null>;
  /** `path.join`: the folder walk, export image folders. */
  joinPath(...parts: string[]): string;
  /** The native save dialog; null when cancelled. */
  pickExportPath(
    windowId: number,
    suggestedName: string,
    format: ExportFormat,
  ): Promise<string | null>;
  /**
   * "This is a backup of “Q4 plan” from 12 Nov." (plan §5.3). `savedAt`
   * is the file's own header time; without it only the file system's
   * date is known, and the sheet says so.
   */
  askAboutBackup(windowId: number, info: BackupInfo): Promise<BackupChoice>;
  /** `shell.showItemInFolder`. */
  reveal(path: string): void;
  /**
   * A fresh temp path for a file to share, named `name` (Send a Copy ›
   * Share…), or null where there is no Share menu (Windows, Linux).
   */
  shareTempPath(name: string): Promise<string | null>;
  /** Opens the macOS Share menu with the file at `path`; false if it can't. */
  showShareMenu(windowId: number, path: string): Promise<boolean>;
  /** The library folder (Show Library in Finder). */
  libraryDir: string;
  baseName(path: string): string;
  dirName(path: string): string;
  now(): number;
  log(event: string, fields?: Record<string, string | number>): void;
};

type JobEntry = {
  path: string;
  name: string;
  /** The entry's manifest path: its base name for picked files. */
  relPath: string;
  size: number;
  mtimeMs: number;
  /** The file picked: reads must open this same file. */
  fileId: { dev: number; ino: number } | null;
  refused: ImportRefusal | null;
  /**
   * What was committed from it: `""` for the file itself, else the path
   * inside it (a zip holds many documents, IM2).
   */
  committed: Set<string>;
};

type Job = {
  id: string;
  windowId: number;
  label: string | null;
  /** Files the chosen folders hold, when more than were listed. */
  total: number;
  sourceApp: "file" | "obsidian";
  /** A walk stopped at a bound: `total` is a lower bound. */
  totalAtLeast: boolean;
  createdAt: number;
  /** The last read or commit; the job expires `IMPORT_JOB_TTL_MS` after it. */
  usedAt: number;
  entries: JobEntry[];
};

/**
 * The size cap for a file of this name, or null when it isn't importable
 * (the per-kind caps of `lib/import/manifest.ts`, onboarding §4.5).
 */
export function importCapFor(name: string): number | null {
  const kind = entryKindOf(name);
  return kind === "unsupported" ? null : MAX_BYTES_BY_KIND[kind];
}

/**
 * A suggested export name: one path component, no control or bidi
 * characters, no separators, no leading dot, the format's extension. The
 * renderer already cleaned it (`lib/filenames.ts`); this is main's own
 * floor, since the name reaches the OS dialog.
 */
export function safeExportName(name: string, format: ExportFormat): string {
  const ext = `.${format}`;
  let stem = name
    .normalize("NFC")
    // biome-ignore lint/suspicious/noControlCharactersInRegex: removing them is the point
    .replace(/[\u0000-\u001F\u007F-\u009F؜​-‏‪-‮⁦-⁩﻿]/g, "")
    .replace(/[/\\:*?"<>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (stem.toLowerCase().endsWith(ext)) stem = stem.slice(0, -ext.length);
  stem = stem.replace(/^[.\s]+/, "").replace(/[.\s]+$/, "");
  if (!stem) stem = "Untitled";
  return `${stem.slice(0, MAX_FILE_NAME_LENGTH - ext.length)}${ext}`;
}

/** No TinyDocy file predates this; a header date before it is not believed. */
const EARLIEST_SAVE = Date.UTC(2025, 0, 1);
/** A clock a little ahead is fine; a header date further ahead is not. */
const FUTURE_SLACK_MS = 24 * 60 * 60 * 1000;

/** A header's `savedAt` worth showing as the backup's date, else null. */
export function plausibleSavedAt(
  savedAt: number | null,
  now: number,
): number | null {
  return savedAt !== null &&
    savedAt >= EARLIEST_SAVE &&
    savedAt <= now + FUTURE_SLACK_MS
    ? savedAt
    : null;
}

export type FileOps = ReturnType<typeof createFileOps>;

export function createFileOps(deps: FileOpsDeps) {
  const jobs = new Map<string, Job>();
  /** Jobs from files opened with the app, until their window takes them. */
  const offered = new Map<number, ImportJob[]>();
  /** Folder walks in progress, by window, so a closed window stops them. */
  const walks = new Map<number, AbortController[]>();
  const exports = new Map<number, Map<string, string>>();

  const sweep = () => {
    const now = deps.now();
    for (const [id, job] of jobs)
      if (now - job.usedAt > IMPORT_JOB_TTL_MS) jobs.delete(id);
  };

  const describeFile = async (
    path: string,
    relPath?: string,
  ): Promise<JobEntry> => {
    const name = deps.baseName(path).slice(0, MAX_FILE_NAME_LENGTH);
    const entry: JobEntry = {
      path,
      name,
      relPath: relPath ?? name,
      size: 0,
      mtimeMs: 0,
      fileId: null,
      refused: null,
      committed: new Set(),
    };
    const cap = importCapFor(name);
    if (cap === null) return { ...entry, refused: "unsupported" };
    try {
      const stat = await deps.fs.lstat(path);
      if (stat.isSymbolicLink || !stat.isFile)
        return { ...entry, refused: "unreadable" };
      return {
        ...entry,
        size: stat.size,
        mtimeMs: stat.mtimeMs,
        fileId: { dev: stat.dev, ino: stat.ino },
        refused: stat.size > cap ? "too_large" : null,
      };
    } catch {
      return { ...entry, refused: "unreadable" };
    }
  };

  /**
   * Makes a job of `paths` for `windowId` (a dialog or Open With); null
   * when the window closed while its folders were walked.
   */
  const createJob = async (
    windowId: number,
    paths: readonly string[],
  ): Promise<ImportJob | null> => {
    // A walk stops when its window closes (forgetWindow).
    const walking = new AbortController();
    walks.set(windowId, [...(walks.get(windowId) ?? []), walking]);
    try {
      return await buildJob(windowId, paths, walking.signal);
    } finally {
      const left = (walks.get(windowId) ?? []).filter(
        (other) => other !== walking,
      );
      if (left.length > 0) walks.set(windowId, left);
      else walks.delete(windowId);
    }
  };

  const buildJob = async (
    windowId: number,
    paths: readonly string[],
    signal: AbortSignal,
  ): Promise<ImportJob | null> => {
    sweep();
    const owned = [...jobs.values()]
      .filter((job) => job.windowId === windowId)
      .sort((a, b) => a.createdAt - b.createdAt);
    while (owned.length >= MAX_JOBS_PER_WINDOW) {
      const oldest = owned.shift();
      if (oldest) jobs.delete(oldest.id);
    }
    // A chosen folder is walked (IM2); its files' paths start inside it,
    // or with its name when it was chosen with other things.
    const picked: { path: string; relPath?: string }[] = [];
    let label: string | null = null;
    let total = 0;
    let sourceApp: Job["sourceApp"] = "file";
    let totalAtLeast = false;
    // Every folder in this pick shares one walking budget.
    const budget = walkBudget({ signal, now: deps.now });
    for (const path of paths) {
      let isFolder = false;
      try {
        const stat = await deps.fs.lstat(path);
        // Never a link to a folder: only a real one is walked.
        isFolder =
          !stat.isSymbolicLink && !stat.isFile && (await isDirectory(path));
      } catch {
        isFolder = false;
      }
      if (!isFolder) {
        picked.push({ path });
        total += 1;
        continue;
      }
      const name = deps.baseName(path).slice(0, MAX_FILE_NAME_LENGTH);
      const alone = paths.length === 1;
      if (alone) label = name;
      const walk = await walkFolder(
        {
          readdir: (dir, max) => deps.fs.readdir(dir, max),
          join: deps.joinPath,
        },
        path,
        { maxFiles: Math.max(0, MAX_IMPORT_FILES - picked.length), budget },
      );
      if (signal.aborted) return null;
      if (walk.obsidian) sourceApp = "obsidian";
      total += walk.total;
      // Stopped at a bound: too large to import at once, whatever it holds.
      if (walk.stopped) totalAtLeast = true;
      for (const file of walk.files)
        picked.push({
          path: file.path,
          relPath: alone ? file.relPath : `${name}/${file.relPath}`,
        });
    }
    if (totalAtLeast) total = Math.max(total, MAX_IMPORT_FILES);
    const entries = await Promise.all(
      picked
        .slice(0, MAX_IMPORT_FILES)
        .map((file) => describeFile(file.path, file.relPath)),
    );
    // The window may have closed while the files were described.
    if (signal.aborted) return null;
    const job: Job = {
      id: crypto.randomUUID(),
      windowId,
      label,
      total,
      totalAtLeast,
      sourceApp,
      createdAt: deps.now(),
      usedAt: deps.now(),
      entries,
    };
    jobs.set(job.id, job);
    deps.log("import_job", {
      files: entries.length,
      refused: entries.filter((entry) => entry.refused).length,
    });
    return {
      jobId: job.id,
      label: job.label,
      total: job.total,
      totalAtLeast: job.totalAtLeast,
      sourceApp: job.sourceApp,
      files: entries.map(
        (entry, index): ImportJobFile => ({
          index,
          name: entry.name,
          path: entry.relPath,
          size: entry.size,
          modifiedAt: Math.trunc(entry.mtimeMs) || null,
          refused: entry.refused,
        }),
      ),
    };
  };

  /** Whether a path is a folder (a link to one is not). */
  const isDirectory = async (path: string): Promise<boolean> => {
    try {
      await deps.fs.readdir(path, 1);
      return true;
    } catch {
      return false;
    }
  };

  /** The job, if this window owns it and it is live. */
  const jobOf = (windowId: number, jobId: string): Job | null => {
    sweep();
    const job = jobs.get(jobId);
    return job && job.windowId === windowId ? job : null;
  };

  /** The entry, if this window owns the live job and the file is importable. */
  const entryOf = (
    windowId: number,
    jobId: string,
    index: number,
  ): JobEntry | null => {
    const job = jobOf(windowId, jobId);
    const entry = job?.entries[index];
    if (!job || !entry || entry.refused !== null || entry.committed.has(""))
      return null;
    // Every read and commit goes through here: the job lives on.
    job.usedAt = deps.now();
    return entry;
  };

  const forward = async <T>(run: () => Promise<T>): Promise<IpcResult<T>> => {
    try {
      return ok(await run());
    } catch (error) {
      return fail(errorCodeOf(error));
    }
  };

  /** The commit itself, with the file already claimed by the caller. */
  /**
   * A job's file, re-checked at read time: the same file that was picked
   * (dev and inode), still regular, never through a link, under its cap.
   */
  const readEntry = async (entry: JobEntry): Promise<IpcResult<Uint8Array>> => {
    const cap = importCapFor(entry.name) ?? 0;
    let file: OpenedFile;
    try {
      file = await deps.fs.open(entry.path);
    } catch {
      // ELOOP: the name is a symlink now (O_NOFOLLOW).
      return fail("not_found");
    }
    try {
      // One lookup: the open handle is what gets checked and read, so a
      // swap (link, FIFO, another file) after the pick can't slip in.
      const { stat } = file;
      if (stat.isSymbolicLink || !stat.isFile) return fail("forbidden");
      if (
        !entry.fileId ||
        stat.dev !== entry.fileId.dev ||
        stat.ino !== entry.fileId.ino
      )
        return fail("forbidden");
      if (stat.size > cap) return fail("import_too_large");
      // A file still growing: never more than the cap is read.
      const bytes = await file.read(cap + 1);
      if (bytes.byteLength > cap) return fail("import_too_large");
      return ok(bytes);
    } catch {
      return fail("not_found");
    } finally {
      await file.close().catch(() => undefined);
    }
  };

  /**
   * A `.tinydoc`'s verified images (P2.8+), read again from the picked
   * file: the renderer sends only the converted state, and main checks
   * every digest and type itself. None when the file can't be read now:
   * its images then show as missing.
   */
  const tinydocImages = async (entry: JobEntry) => {
    if (entryKindOf(entry.name) !== "tinydoc") return [];
    const read = await readEntry(entry);
    if (!read.ok) return [];
    const decoded = decodeTinydoc(read.value);
    if (!decoded.ok) return [];
    const { assets, dropped } = await readTinydocAssets(decoded.file);
    if (dropped > 0) deps.log("import_assets_dropped", { dropped });
    return assets;
  };

  const commitClaimed = async (
    windowId: number,
    args: CallArgs<"import.commit">,
    entry: JobEntry,
    sourceApp: Job["sourceApp"],
  ): Promise<IpcResult<CallResult<"import.commit">>> => {
    if (args.lineage !== null) {
      const found = await forward(() =>
        deps.call("findLineage", { lineage: args.lineage as string }),
      );
      if (!found.ok) return found;
      if (found.value) {
        const savedAt = plausibleSavedAt(args.savedAt, deps.now());
        const choice = await deps.askAboutBackup(windowId, {
          title: found.value.title,
          ...(savedAt !== null ? { savedAt } : { fileDate: entry.mtimeMs }),
        });
        if (choice === "cancel") return ok({ outcome: "cancelled", id: null });
        if (choice === "current")
          return ok({ outcome: "existing", id: found.value.id });
        // "Open as Separate Copy": the engine mints a new lineage.
      }
    }
    const images = await tinydocImages(entry);
    const created = await forward(() =>
      deps.call("importDoc", {
        ...(images.length > 0 ? { images } : {}),
        input: {
          title: args.title,
          folderId: args.folderId,
          schema: args.schema,
          lineage: args.lineage,
          tags: args.tags,
          createdAt: args.createdAt,
          modifiedAt: args.modifiedAt,
          sourceName: entry.name,
          sourcePath: args.sourcePath ?? entry.relPath,
          sourceHash: args.sourceHash,
          sourceApp,
        },
        state: args.state,
      }),
    );
    if (!created.ok) return created;
    deps.log("import_committed");
    return ok({ outcome: "imported", id: created.value.id });
  };

  /**
   * The images `content` refers to (`asset:sha256-<hex>`, scanned as bytes:
   * main never parses the document), each once, in the order they appear,
   * with their stored sizes from the `blobs` rows: no image is read yet.
   * A ref the library lacks may be one of `inline` (a Markdown export's
   * data URLs). `bytes` is the total the export would carry.
   */
  const planImages = async (
    content: Uint8Array,
    inline: readonly { hex: string; bytes: Uint8Array }[],
  ): Promise<IpcResult<ImagePlan>> => {
    const found = new Set<string>();
    collectAssetRefsInBytes(content, found);
    if (found.size > MAX_ASSET_HASHES) return fail("too_large");
    const refs = [...found];
    const sizes = await forward(() => deps.call("assetSizes", { hexes: refs }));
    if (!sizes.ok) return sizes;
    const stored = new Map(sizes.value.map((row) => [row.hex, row.size]));
    const sent = new Map(inline.map((image) => [image.hex, image.bytes]));
    let bytes = content.byteLength;
    for (const hex of refs)
      bytes += stored.get(hex) ?? sent.get(hex)?.byteLength ?? 0;
    return ok({ refs, stored, sent, bytes });
  };

  /**
   * One planned image's bytes, read now and checked (type and digest) like
   * any `put`; null when the library and the page both lack good bytes.
   */
  const loadImage = async (
    plan: ImagePlan,
    hex: string,
  ): Promise<IpcResult<ExportImage | null>> => {
    let bytes: Uint8Array | undefined;
    if (plan.stored.has(hex)) {
      const read = await forward(() => deps.call("readAsset", { hex }));
      if (!read.ok) return read;
      bytes = read.value?.bytes;
    }
    bytes ??= plan.sent.get(hex);
    const check = bytes ? checkImageBytes(bytes) : null;
    if (!bytes || !check?.ok || (await sha256Hex(bytes)) !== hex)
      return ok(null);
    return ok({ hex, mime: check.mime, bytes });
  };

  /** Every planned image in memory: only under {@link MAX_EXPORT_TOTAL_BYTES}. */
  const loadAll = async (
    plan: ImagePlan,
  ): Promise<IpcResult<{ found: ExportImage[]; missing: number }>> => {
    const found: ExportImage[] = [];
    let missing = 0;
    for (const hex of plan.refs) {
      const image = await loadImage(plan, hex);
      if (!image.ok) return image;
      if (image.value) found.push(image.value);
      else missing += 1;
    }
    return ok({ found, missing });
  };

  /** Over the cap: how large, against what. */
  const tooLarge = (bytes: number): ExportTooLarge | null =>
    bytes > MAX_EXPORT_TOTAL_BYTES
      ? { bytes, limit: MAX_EXPORT_TOTAL_BYTES }
      : null;

  /**
   * A `.tinydoc`'s whole size before any image is read, framing included,
   * as the import's cap counts it. The planned images' types aren't known
   * until they are read, so each counts as the longest stored type's name
   * (`image/jpeg`): the estimate is never under the file.
   */
  const tinydocSize = (
    plan: ImagePlan,
    state: Uint8Array,
    identity: { lineage: string; schema: number },
  ): number =>
    encodedTinydocSize({
      stateBytes: state.byteLength,
      ...identity,
      savedAt: deps.now(),
      assets: plan.refs
        .filter((hex) => plan.stored.has(hex))
        .map((hex) => ({
          hex,
          mime: LONGEST_MIME,
          size: plan.stored.get(hex) ?? 0,
        })),
    });

  /**
   * A Markdown export's images beside `path`, read and written one at a
   * time (never all in memory), into a **new** `<name>-images` folder (or
   * `<name>-images-2`, … when the name is taken). Returns the links to
   * rewrite and the count missing. The folder is made only for the first
   * image; on a failure it is removed with what was written in it.
   */
  const writeImageFolder = async (
    path: string,
    plan: ImagePlan,
  ): Promise<{
    links: Map<string, string>;
    missing: number;
    /** The folder it made, or null when no image was written. */
    dir: string | null;
  }> => {
    const links = new Map<string, string>();
    let missing = 0;
    let folder: { name: string; dir: string } | null = null;
    try {
      for (const hex of plan.refs) {
        const image = await loadImage(plan, hex);
        if (!image.ok) throw Object.assign(new Error("read"), image.error);
        if (!image.value) {
          missing += 1;
          continue;
        }
        folder ??= await makeImageFolder(path);
        const file = exportImageFileName(
          links.size + 1,
          image.value.hex,
          image.value.mime,
        );
        await deps.fs.writeFileAtomic(
          deps.joinPath(folder.dir, file),
          image.value.bytes,
        );
        links.set(hex, relativeImageLink(folder.name, file));
      }
    } catch (error) {
      if (folder) await deps.fs.removeDir(folder.dir).catch(() => undefined);
      throw error;
    }
    return { links, missing, dir: folder?.dir ?? null };
  };

  /** A fresh image folder next to `path`: the first free suffixed name. */
  const makeImageFolder = async (path: string) => {
    const base = imageFolderName(deps.baseName(path));
    const parent = deps.dirName(path);
    for (let n = 1; n <= MAX_FOLDER_TRIES; n++) {
      const name = n === 1 ? base : `${base}-${n}`;
      const dir = deps.joinPath(parent, name);
      if (await deps.fs.makeDir(dir)) return { name, dir };
    }
    throw Object.assign(new Error("No free folder name"), { code: "EEXIST" });
  };

  return {
    createJob,

    /** Files opened with the app: a job the window takes with `import.offered`. */
    async offer(windowId: number, paths: readonly string[]): Promise<void> {
      const job = await createJob(windowId, paths);
      if (job) offered.set(windowId, [...(offered.get(windowId) ?? []), job]);
    },

    takeOffered(windowId: number): ImportJob[] {
      const taken = offered.get(windowId) ?? [];
      offered.delete(windowId);
      return taken.filter((job) => jobs.has(job.jobId));
    },

    async pick(
      windowId: number,
      options: { folder?: boolean } = {},
    ): Promise<IpcResult<ImportJob | null>> {
      const paths = await deps.pickImportFiles(windowId, options);
      if (!paths || paths.length === 0) return ok(null);
      return ok(await createJob(windowId, paths));
    },

    async read(
      windowId: number,
      { jobId, index }: CallArgs<"import.read">,
    ): Promise<IpcResult<Uint8Array>> {
      const entry = entryOf(windowId, jobId, index);
      if (!entry) return fail("forbidden");
      return readEntry(entry);
    },

    async commit(
      windowId: number,
      args: CallArgs<"import.commit">,
    ): Promise<IpcResult<CallResult<"import.commit">>> {
      const job = jobOf(windowId, args.jobId);
      const entry = entryOf(windowId, args.jobId, args.index);
      if (!job || !entry) return fail("forbidden");
      // A zip's documents commit one by one, each named by its path
      // inside the zip; any other file commits once. Main can't check that
      // path (it never unzips, K6): it is only the label LK5 resolves and
      // the claim key, never a place on disk.
      const archive = entryKindOf(entry.name) === "archive";
      const part = archive ? args.sourcePath : "";
      if (part === null || entry.committed.has(part)) return fail("forbidden");
      // Claimed before the first await, so a second commit of the same
      // file, sent while this one waits, is refused. Given back unless it
      // imported or opened something, whatever went wrong on the way.
      entry.committed.add(part);
      let kept = false;
      try {
        // A zip's own vault is the renderer's word (main never opens a
        // zip, K6); a walked folder's is main's own, and a picked file's
        // is always "file".
        const sourceApp =
          archive && args.sourceApp === "obsidian" ? "obsidian" : job.sourceApp;
        const result = await commitClaimed(windowId, args, entry, sourceApp);
        kept = result.ok && result.value.outcome !== "cancelled";
        return result;
      } catch (error) {
        return fail(errorCodeOf(error));
      } finally {
        if (!kept) entry.committed.delete(part);
      }
    },

    /** Live documents imported before from these file hashes (IM1). */
    findSources({
      hashes,
    }: CallArgs<"import.findSources">): Promise<
      IpcResult<ImportSourceMatch[]>
    > {
      return forward(() => deps.call("findImportSources", { hashes }));
    },

    listDays(): Promise<IpcResult<string[]>> {
      return forward(async () =>
        (await deps.call("listDailyCopies", {})).sort().reverse(),
      );
    },

    readDay({
      date,
      docId,
    }: CallArgs<"restore.readDay">): Promise<IpcResult<Uint8Array>> {
      return forward(() => deps.call("readDailyCopy", { date, docId }));
    },

    async exportFile(
      windowId: number,
      { name, format, data, docId, images }: CallArgs<"dialog.export">,
    ): Promise<IpcResult<CallResult<"dialog.export">>> {
      let identity: { lineage: string; schema: number } | null = null;
      if (format === "tinydoc") {
        // The header's lineage and schema come from the library, never
        // from the page (S8: the header carries no document id).
        const found = await forward(() =>
          deps.call("docIdentity", { docId: docId as string }),
        );
        if (!found.ok) return found;
        identity = found.value;
      }
      // Every image the content refers to, in document order (P2.8+),
      // with stored sizes: a single-file export over the cap is refused
      // before the dialog, without reading an image.
      const planned = await planImages(data, images ?? []);
      if (!planned.ok) return planned;
      const plan = planned.value;
      const over =
        format === "md"
          ? null
          : tooLarge(identity ? tinydocSize(plan, data, identity) : plan.bytes);
      if (over) {
        deps.log("export_too_large", { format, bytes: over.bytes });
        return ok({ saved: false, tooLarge: over });
      }
      const suggested = safeExportName(name, format);
      const path = await deps.pickExportPath(windowId, suggested, format);
      if (!path) return ok({ saved: false });
      let bytes = data;
      let written = 0;
      let missing = 0;
      // The image folder this export made: removed if the `.md` fails.
      let madeDir: string | null = null;
      try {
        if (format === "md") {
          // Images first, one at a time; the `.md` last, so a failure
          // leaves no file pointing at a folder that isn't there.
          const folder = await writeImageFolder(path, plan);
          madeDir = folder.dir;
          written = folder.links.size;
          missing = folder.missing;
          bytes = rewriteText(data, folder.links);
        } else {
          const loaded = await loadAll(plan);
          if (!loaded.ok) return loaded;
          const { found } = loaded.value;
          written = found.length;
          missing = loaded.value.missing;
          bytes = identity
            ? encodeTinydoc({
                state: data,
                ...identity,
                savedAt: deps.now(),
                assets: found,
              })
            : htmlWithImages(data, found);
        }
        await deps.fs.writeFileAtomic(path, bytes);
      } catch (error) {
        if (madeDir) await deps.fs.removeDir(madeDir).catch(() => undefined);
        const code = (error as { code?: unknown } | null)?.code;
        deps.log("export_failed", { code: String(code ?? "?").slice(0, 16) });
        return fail(code === "ENOSPC" ? "disk_full" : "io_error");
      }
      const tokens = exports.get(windowId) ?? new Map<string, string>();
      exports.set(windowId, tokens);
      const token = crypto.randomUUID();
      tokens.set(token, path);
      while (tokens.size > MAX_EXPORT_TOKENS) {
        const oldest = tokens.keys().next().value;
        if (oldest === undefined) break;
        tokens.delete(oldest);
      }
      deps.log("export_saved", { format, images: written, missing });
      return ok({
        saved: true,
        name: deps.baseName(path),
        token,
        missingImages: missing,
      });
    },

    /**
     * Send a Copy › Share… (§8.1): the page with its images inline, in a
     * temp folder main made, then the macOS Share menu. Mail, Messages and
     * AirDrop take a copy of the file.
     */
    async share(
      windowId: number,
      { name, data }: CallArgs<"share.file">,
    ): Promise<IpcResult<CallResult<"share.file">>> {
      const planned = await planImages(data, []);
      if (!planned.ok) return planned;
      const over = tooLarge(planned.value.bytes);
      if (over) return ok({ shown: false, missingImages: 0, tooLarge: over });
      const path = await deps.shareTempPath(safeExportName(name, "html"));
      if (!path) return ok({ shown: false, missingImages: 0 });
      const loaded = await loadAll(planned.value);
      if (!loaded.ok) return loaded;
      const { found, missing } = loaded.value;
      try {
        await deps.fs.writeFileAtomic(path, htmlWithImages(data, found));
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        deps.log("share_failed", { code: String(code ?? "?").slice(0, 16) });
        return fail(code === "ENOSPC" ? "disk_full" : "io_error");
      }
      const shown = await deps.showShareMenu(windowId, path);
      deps.log("share_shown", { shown: shown ? 1 : 0, missing });
      return ok({ shown, missingImages: missing });
    },

    reveal(
      windowId: number,
      { target, token }: CallArgs<"shell.reveal">,
    ): IpcResult<{ shown: boolean }> {
      const path =
        target === "library"
          ? deps.libraryDir
          : token
            ? exports.get(windowId)?.get(token)
            : undefined;
      if (!path) return ok({ shown: false });
      deps.reveal(path);
      deps.log("reveal", { target: target ?? "export" });
      return ok({ shown: true });
    },

    /** The window closed: its jobs and export tokens go. */
    forgetWindow(windowId: number): void {
      for (const walking of walks.get(windowId) ?? []) walking.abort();
      walks.delete(windowId);
      for (const [id, job] of jobs)
        if (job.windowId === windowId) jobs.delete(id);
      exports.delete(windowId);
      offered.delete(windowId);
    },
  };
}
