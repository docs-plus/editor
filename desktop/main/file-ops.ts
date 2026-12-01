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
import { readTinydocAssets } from "@/lib/tinydoc/assets";
import { decodeTinydoc, encodeTinydoc } from "@/lib/tinydoc/format";

import type { IpcResult } from "../shared/errors";
import { fail, ok } from "../shared/errors";
import type {
  CallArgs,
  CallResult,
  ExportFormat,
  ImportJob,
  ImportJobFile,
  ImportRefusal,
} from "../shared/ipc-contract";
import {
  MAX_ASSET_HASHES,
  MAX_FILE_NAME_LENGTH,
  MAX_IMPORT_FILES,
  MAX_IMPORT_MARKDOWN_BYTES,
  MAX_IMPORT_STATE_BYTES,
  MAX_IMPORT_TEXT_BYTES,
} from "../shared/limits";
import { errorCodeOf, type StorageCall } from "./doc-handlers";

/** The extensions single-file import accepts (`IMPORT_EXTENSIONS` in `lib/import`). */
export const IMPORT_EXTENSIONS = ["md", "markdown", "txt", "tinydoc"] as const;

/** A job lives this long, then its files can't be read or committed. */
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
   * Makes the folder `path` (a Markdown export's image folder) unless it
   * is already a real folder. Anything else there (a file, a symlink)
   * fails, so an export never writes through a link.
   */
  ensureDir(path: string): Promise<void>;
};

/** One image an export writes: verified digest, sniffed type, bytes. */
export type ExportImage = { hex: string; mime: AssetMime; bytes: Uint8Array };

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
  /** The native open dialog for this window; null when cancelled. */
  pickImportFiles(windowId: number): Promise<string[] | null>;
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
  joinPath(dir: string, name: string): string;
  now(): number;
  log(event: string, fields?: Record<string, string | number>): void;
};

type JobEntry = {
  path: string;
  name: string;
  size: number;
  mtimeMs: number;
  /** The file picked: reads must open this same file. */
  fileId: { dev: number; ino: number } | null;
  refused: ImportRefusal | null;
  committed: boolean;
};

type Job = {
  id: string;
  windowId: number;
  createdAt: number;
  entries: JobEntry[];
};

function extensionOf(name: string): string | null {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : null;
}

/** The size cap for a file of this name, or null when it isn't importable. */
export function importCapFor(name: string): number | null {
  const ext = extensionOf(name);
  if (!ext || !(IMPORT_EXTENSIONS as readonly string[]).includes(ext))
    return null;
  if (ext === "tinydoc") return MAX_IMPORT_STATE_BYTES;
  return ext === "txt" ? MAX_IMPORT_TEXT_BYTES : MAX_IMPORT_MARKDOWN_BYTES;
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

const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

/** "12 Nov" (UX §5.4 copy), in local time; "12 Nov 2025" outside `now`'s year. */
export function shortDate(ms: number, now: number = Date.now()): string {
  const date = new Date(ms);
  const day = `${date.getDate()} ${MONTHS[date.getMonth()]}`;
  return date.getFullYear() === new Date(now).getFullYear()
    ? day
    : `${day} ${date.getFullYear()}`;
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
  const exports = new Map<number, Map<string, string>>();

  const sweep = () => {
    const now = deps.now();
    for (const [id, job] of jobs)
      if (now - job.createdAt > IMPORT_JOB_TTL_MS) jobs.delete(id);
  };

  const describe = async (path: string): Promise<JobEntry> => {
    const name = deps.baseName(path).slice(0, MAX_FILE_NAME_LENGTH);
    const entry: JobEntry = {
      path,
      name,
      size: 0,
      mtimeMs: 0,
      fileId: null,
      refused: null,
      committed: false,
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

  /** Makes a job of `paths` for `windowId` (a dialog or Open With). */
  const createJob = async (
    windowId: number,
    paths: readonly string[],
  ): Promise<ImportJob> => {
    sweep();
    const owned = [...jobs.values()]
      .filter((job) => job.windowId === windowId)
      .sort((a, b) => a.createdAt - b.createdAt);
    while (owned.length >= MAX_JOBS_PER_WINDOW) {
      const oldest = owned.shift();
      if (oldest) jobs.delete(oldest.id);
    }
    const entries = await Promise.all(
      paths.slice(0, MAX_IMPORT_FILES).map(describe),
    );
    const job: Job = {
      id: crypto.randomUUID(),
      windowId,
      createdAt: deps.now(),
      entries,
    };
    jobs.set(job.id, job);
    deps.log("import_job", {
      files: entries.length,
      refused: entries.filter((entry) => entry.refused).length,
    });
    return {
      jobId: job.id,
      files: entries.map(
        (entry, index): ImportJobFile => ({
          index,
          name: entry.name,
          size: entry.size,
          refused: entry.refused,
        }),
      ),
    };
  };

  /** The entry, if this window owns the live job and the file is importable. */
  const entryOf = (
    windowId: number,
    jobId: string,
    index: number,
  ): JobEntry | null => {
    sweep();
    const job = jobs.get(jobId);
    if (!job || job.windowId !== windowId) return null;
    const entry = job.entries[index];
    return entry && entry.refused === null && !entry.committed ? entry : null;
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
    if (extensionOf(entry.name) !== "tinydoc") return [];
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
   * main never parses the document), each once, in the order they appear.
   * Bytes come from the library; a ref it lacks may be one of `inline` (a
   * Markdown export's data URLs), checked here like any `put`. A ref with
   * neither is counted missing and left as it is.
   */
  const gatherImages = async (
    content: Uint8Array,
    inline: readonly { hex: string; bytes: Uint8Array }[],
  ): Promise<IpcResult<{ found: ExportImage[]; missing: number }>> => {
    const refs = new Set<string>();
    collectAssetRefsInBytes(content, refs);
    if (refs.size > MAX_ASSET_HASHES) return fail("too_large");
    const sent = new Map(inline.map((image) => [image.hex, image.bytes]));
    const found: ExportImage[] = [];
    let missing = 0;
    for (const hex of refs) {
      const stored = await forward(() => deps.call("readAsset", { hex }));
      if (!stored.ok) return stored;
      const bytes = stored.value?.bytes ?? sent.get(hex);
      const check = bytes ? checkImageBytes(bytes) : null;
      if (bytes && check?.ok && (await sha256Hex(bytes)) === hex)
        found.push({ hex, mime: check.mime, bytes });
      else missing += 1;
    }
    return ok({ found, missing });
  };

  return {
    createJob,

    /** Files opened with the app: a job the window takes with `import.offered`. */
    async offer(windowId: number, paths: readonly string[]): Promise<void> {
      const job = await createJob(windowId, paths);
      offered.set(windowId, [...(offered.get(windowId) ?? []), job]);
    },

    takeOffered(windowId: number): ImportJob[] {
      const taken = offered.get(windowId) ?? [];
      offered.delete(windowId);
      return taken.filter((job) => jobs.has(job.jobId));
    },

    async pick(windowId: number): Promise<IpcResult<ImportJob | null>> {
      const paths = await deps.pickImportFiles(windowId);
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
      const entry = entryOf(windowId, args.jobId, args.index);
      if (!entry) return fail("forbidden");
      // Claimed before the first await, so a second commit of the same
      // file, sent while this one waits, is refused. Given back unless it
      // imported or opened something, whatever went wrong on the way.
      entry.committed = true;
      let kept = false;
      try {
        const result = await commitClaimed(windowId, args, entry);
        kept = result.ok && result.value.outcome !== "cancelled";
        return result;
      } catch (error) {
        return fail(errorCodeOf(error));
      } finally {
        if (!kept) entry.committed = false;
      }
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
      const suggested = safeExportName(name, format);
      const path = await deps.pickExportPath(windowId, suggested, format);
      if (!path) return ok({ saved: false });
      // Every image the content refers to, in document order (P2.8+):
      // the library's bytes, else the inline ones the page sent (Markdown).
      const gathered = await gatherImages(data, images ?? []);
      if (!gathered.ok) return gathered;
      const { found, missing } = gathered.value;
      let bytes = data;
      try {
        if (identity) {
          bytes = encodeTinydoc({
            state: data,
            ...identity,
            savedAt: deps.now(),
            assets: found,
          });
        } else if (format === "html") {
          bytes = htmlWithImages(data, found);
        } else if (found.length > 0) {
          const folder = imageFolderName(deps.baseName(path));
          const dir = deps.joinPath(deps.dirName(path), folder);
          await deps.fs.ensureDir(dir);
          const links = new Map<string, string>();
          let n = 0;
          for (const image of found) {
            n += 1;
            const file = exportImageFileName(n, image.hex, image.mime);
            await deps.fs.writeFileAtomic(
              deps.joinPath(dir, file),
              image.bytes,
            );
            links.set(image.hex, relativeImageLink(folder, file));
          }
          bytes = rewriteText(data, links);
        }
        await deps.fs.writeFileAtomic(path, bytes);
      } catch (error) {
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
      deps.log("export_saved", { format, images: found.length, missing });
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
    ): Promise<IpcResult<{ shown: boolean }>> {
      const path = await deps.shareTempPath(safeExportName(name, "html"));
      if (!path) return ok({ shown: false });
      const gathered = await gatherImages(data, []);
      if (!gathered.ok) return gathered;
      try {
        await deps.fs.writeFileAtomic(
          path,
          htmlWithImages(data, gathered.value.found),
        );
      } catch (error) {
        const code = (error as { code?: unknown } | null)?.code;
        deps.log("share_failed", { code: String(code ?? "?").slice(0, 16) });
        return fail(code === "ENOSPC" ? "disk_full" : "io_error");
      }
      const shown = await deps.showShareMenu(windowId, path);
      deps.log("share_shown", { shown: shown ? 1 : 0 });
      return ok({ shown });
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
      for (const [id, job] of jobs)
        if (job.windowId === windowId) jobs.delete(id);
      exports.delete(windowId);
      offered.delete(windowId);
    },
  };
}
