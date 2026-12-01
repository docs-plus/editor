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
 */

import { shortDate } from "@/lib/import/dates";
import { entryKindOf, MAX_BYTES_BY_KIND } from "@/lib/import/manifest";
import { encodeTinydoc } from "@/lib/tinydoc/format";

import type { IpcResult } from "../shared/errors";
import { fail, ok } from "../shared/errors";
import type {
  CallArgs,
  CallResult,
  ImportJob,
  ImportJobFile,
  ImportRefusal,
  ImportSourceMatch,
} from "../shared/ipc-contract";
import { MAX_FILE_NAME_LENGTH, MAX_IMPORT_FILES } from "../shared/limits";
import { errorCodeOf, type StorageCall } from "./doc-handlers";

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
};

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
    format: "md" | "tinydoc",
  ): Promise<string | null>;
  /**
   * "This is a backup of “Q4 plan” from 12 Nov." (plan §5.3). `savedAt`
   * is the file's own header time; without it only the file system's
   * date is known, and the sheet says so.
   */
  askAboutBackup(windowId: number, info: BackupInfo): Promise<BackupChoice>;
  /** `shell.showItemInFolder`. */
  reveal(path: string): void;
  /** The library folder (Show Library in Finder). */
  libraryDir: string;
  baseName(path: string): string;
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
  committed: boolean;
};

type Job = {
  id: string;
  windowId: number;
  label: string | null;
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
export function safeExportName(name: string, format: "md" | "tinydoc"): string {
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
  const exports = new Map<number, Map<string, string>>();

  const sweep = () => {
    const now = deps.now();
    for (const [id, job] of jobs)
      if (now - job.usedAt > IMPORT_JOB_TTL_MS) jobs.delete(id);
  };

  const describe = async (path: string): Promise<JobEntry> => {
    const name = deps.baseName(path).slice(0, MAX_FILE_NAME_LENGTH);
    const entry: JobEntry = {
      path,
      name,
      relPath: name,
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
      label: null,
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
    if (!entry || entry.refused !== null || entry.committed) return null;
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
    const created = await forward(() =>
      deps.call("importDoc", {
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
          sourceApp: "file",
        },
        state: args.state,
      }),
    );
    if (!created.ok) return created;
    deps.log("import_committed");
    return ok({ outcome: "imported", id: created.value.id });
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
      { name, format, data, docId }: CallArgs<"dialog.export">,
    ): Promise<IpcResult<CallResult<"dialog.export">>> {
      let bytes = data;
      if (format === "tinydoc") {
        // The header's lineage and schema come from the library, never
        // from the page (S8: the header carries no document id).
        const identity = await forward(() =>
          deps.call("docIdentity", { docId: docId as string }),
        );
        if (!identity.ok) return identity;
        bytes = encodeTinydoc({
          state: data,
          ...identity.value,
          savedAt: deps.now(),
        });
      }
      const suggested = safeExportName(name, format);
      const path = await deps.pickExportPath(windowId, suggested, format);
      if (!path) return ok({ saved: false });
      try {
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
      deps.log("export_saved", { format });
      return ok({ saved: true, name: deps.baseName(path), token });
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
