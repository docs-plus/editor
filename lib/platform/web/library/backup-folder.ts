/**
 * The backup folder (web library §6.3, W8), Chromium only: a folder the
 * person picks with `showDirectoryPicker()`, where the library mirrors
 * itself in the Export all layout (§6.1): `library.json`, each changed
 * document as `.tinydoc` and `.md` under `Documents/`, and each image once
 * under `assets/`. **Import…** of the folder restores everything (§6.4).
 *
 * - The handle lives in `meta` (`backup_folder`), with the folder's name,
 *   when the last mirror started (`last_ok_at`, so the next one writes only
 *   documents changed since) and whether it failed.
 * - Each start asks `queryPermission`: `granted` mirrors silently;
 *   anything else is `needs_permission`, and only a click may
 *   `requestPermission` (**Reconnect**).
 * - Each file is written through `createWritable()`, which writes a swap
 *   file and replaces the target on `close()`: a crash leaves the previous
 *   copy. Images are content-addressed, so one already there is skipped.
 * - The conflict guard: `.tinydocy-backup.json { library_id }`. A folder
 *   whose marker names another library (a desktop backup folder, another
 *   browser) is refused.
 * - Mirrors run as this browser's maintenance tab (`tinydocy-lib/
 *   maintenance`), never beside another tab's.
 *
 * Known gaps, kept small on purpose (W8 is cut-first): a renamed, moved or
 * deleted document leaves its old files behind (`library.json` lists only
 * the current ones, so an import ignores them).
 */
import type { ZipWriter } from "@/lib/archive/zip";

import { writeBackup } from "./export-all";
import type { LibraryDb } from "./library-db";
import { META_KEYS, type MetaRow, STORES } from "./library-schema";
import { type LocksLike, withMaintenance } from "./web-lease";

export const FOLDER_MARKER_NAME = ".tinydocy-backup.json";
export const BACKUP_FOLDER_META_KEY = "backup_folder";
/** How often an open library mirrors its changes. */
export const MIRROR_INTERVAL_MS = 5 * 60_000;

export const OTHER_LIBRARY_TEXT =
  "This folder holds backups from another library. Choose an empty folder, or a folder used only by this browser.";

type Permission = "granted" | "denied" | "prompt";
type PermissionDescriptor = { mode: "readwrite" };

interface WritableLike {
  write(data: Uint8Array | string): Promise<void>;
  close(): Promise<void>;
  abort?(reason?: unknown): Promise<void>;
}

export interface FileHandleLike {
  getFile(): Promise<{ size: number; text(): Promise<string> }>;
  createWritable(): Promise<WritableLike>;
}

/** The parts of `FileSystemDirectoryHandle` the mirror uses. */
export interface FolderHandle {
  readonly name: string;
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<FolderHandle>;
  getFileHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<FileHandleLike>;
  queryPermission?(descriptor: PermissionDescriptor): Promise<Permission>;
  requestPermission?(descriptor: PermissionDescriptor): Promise<Permission>;
}

export type FolderRecord = {
  handle: FolderHandle;
  name: string;
  /** When the last mirror that worked started reading. */
  lastOkAt: number | null;
  failed: boolean;
};

/** Where the record lives: `meta` in the library; tests pass memory. */
export interface FolderRecordStore {
  get(): Promise<FolderRecord | null>;
  set(record: FolderRecord | null): Promise<void>;
}

export type DirectoryPicker = (options: {
  id: string;
  mode: "readwrite";
}) => Promise<FolderHandle>;

/** `showDirectoryPicker`, where the browser has it (Chromium). */
export function directoryPicker(
  host: unknown = globalThis,
): DirectoryPicker | null {
  const picker = (host as { showDirectoryPicker?: DirectoryPicker })
    .showDirectoryPicker;
  return typeof picker === "function" ? picker.bind(host) : null;
}

const READWRITE: PermissionDescriptor = { mode: "readwrite" };

function isRecord(value: unknown): value is FolderRecord {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Partial<FolderRecord>;
  return (
    typeof row.handle === "object" &&
    row.handle !== null &&
    typeof row.name === "string"
  );
}

function readMeta(library: LibraryDb, key: string): Promise<unknown> {
  return library.run<unknown>(
    [STORES.meta],
    "readonly",
    null,
    (tx, { done, guard }) => {
      const request = tx.objectStore(STORES.meta).get(key);
      request.onsuccess = guard(() =>
        done((request.result as MetaRow | undefined)?.value),
      );
    },
  );
}

/** The record in the library's `meta` (the handle is structured-cloneable). */
export function metaFolderStore(library: LibraryDb): FolderRecordStore {
  return {
    get: async () => {
      const value = await readMeta(library, BACKUP_FOLDER_META_KEY);
      return isRecord(value) ? value : null;
    },
    set: (record) =>
      library.run<void>(
        [STORES.meta],
        "readwrite",
        "strict",
        (tx, { done }) => {
          done(undefined);
          const meta = tx.objectStore(STORES.meta);
          if (record) meta.put({ key: BACKUP_FOLDER_META_KEY, value: record });
          else meta.delete(BACKUP_FOLDER_META_KEY);
        },
      ),
  };
}

/** This library's `library_id`, which the folder's marker must name. */
export async function readLibraryId(library: LibraryDb): Promise<string> {
  const id = await readMeta(library, META_KEYS.libraryId);
  if (typeof id !== "string") throw new Error("library has no library_id");
  return id;
}

export type FolderStatus =
  | { kind: "none" }
  | { kind: "connected"; name: string; lastOkAt: number | null }
  | { kind: "needs_permission"; name: string }
  | { kind: "failing"; name: string };

/** What the storage card shows, and whether reminders are moot (§6.2). */
export async function folderStatus(
  store: FolderRecordStore,
): Promise<FolderStatus> {
  const record = await store.get();
  if (!record) return { kind: "none" };
  const permission =
    (await record.handle.queryPermission?.(READWRITE)) ?? "granted";
  if (permission !== "granted")
    return { kind: "needs_permission", name: record.name };
  if (record.failed) return { kind: "failing", name: record.name };
  return { kind: "connected", name: record.name, lastOkAt: record.lastOkAt };
}

const isNamed = (error: unknown, name: string) =>
  typeof error === "object" &&
  error !== null &&
  (error as { name?: unknown }).name === name;

/**
 * The marker's `library_id`: null when the folder has no marker, "" when
 * it has one this library can't read (treated as another library's).
 */
async function readMarker(folder: FolderHandle): Promise<string | null> {
  let file: FileHandleLike;
  try {
    file = await folder.getFileHandle(FOLDER_MARKER_NAME);
  } catch (error) {
    if (isNamed(error, "NotFoundError")) return null;
    throw error;
  }
  try {
    const parsed: unknown = JSON.parse(await (await file.getFile()).text());
    const id = (parsed as { library_id?: unknown } | null)?.library_id;
    return typeof id === "string" ? id : "";
  } catch {
    return "";
  }
}

async function writeFile(
  folder: FolderHandle,
  name: string,
  data: Uint8Array | string,
): Promise<void> {
  const file = await folder.getFileHandle(name, { create: true });
  const writable = await file.createWritable();
  try {
    await writable.write(data);
    await writable.close();
  } catch (error) {
    // The swap file goes; the previous copy stays.
    await writable.abort?.(error);
    throw error;
  }
}

function writeMarker(folder: FolderHandle, libraryId: string): Promise<void> {
  return writeFile(
    folder,
    FOLDER_MARKER_NAME,
    `${JSON.stringify({ library_id: libraryId })}\n`,
  );
}

export type ChooseResult = "connected" | "cancelled" | "other_library";

/**
 * **Back up to a folder…** (and **Choose another folder…**): from a click,
 * so the picker may open. A folder holding another library's backups is
 * refused (§6.3 conflict guard).
 */
export async function chooseFolder(options: {
  store: FolderRecordStore;
  picker: DirectoryPicker;
  libraryId: string;
}): Promise<ChooseResult> {
  let folder: FolderHandle;
  try {
    folder = await options.picker({ id: "tinydocy-backup", mode: "readwrite" });
  } catch (error) {
    if (isNamed(error, "AbortError")) return "cancelled";
    throw error;
  }
  const owner = await readMarker(folder);
  if (owner !== null && owner !== options.libraryId) return "other_library";
  if (owner === null) await writeMarker(folder, options.libraryId);
  await options.store.set({
    handle: folder,
    name: folder.name,
    lastOkAt: null,
    failed: false,
  });
  return "connected";
}

/** **Reconnect**: `requestPermission` needs this click (§6.3). */
export async function reconnectFolder(
  store: FolderRecordStore,
): Promise<boolean> {
  const record = await store.get();
  if (!record) return false;
  const permission =
    (await record.handle.requestPermission?.(READWRITE)) ?? "granted";
  return permission === "granted";
}

/**
 * The backup's files as files in `root`, through the `ZipWriter` shape
 * `writeBackup` writes to. An image already there is skipped: its name is
 * its content's hash.
 */
export function folderWriter(root: FolderHandle): ZipWriter {
  const dirs = new Map<string, Promise<FolderHandle>>();
  const dirOf = (path: string): Promise<FolderHandle> => {
    if (path === "") return Promise.resolve(root);
    let dir = dirs.get(path);
    if (!dir) {
      const cut = path.lastIndexOf("/");
      const parent = cut < 0 ? "" : path.slice(0, cut);
      dir = dirOf(parent).then((handle) =>
        handle.getDirectoryHandle(path.slice(cut + 1), { create: true }),
      );
      dirs.set(path, dir);
    }
    return dir;
  };
  return {
    async add(path, data) {
      const cut = path.lastIndexOf("/");
      const dir = await dirOf(cut < 0 ? "" : path.slice(0, cut));
      const name = path.slice(cut + 1);
      if (path.startsWith("assets/")) {
        try {
          const existing = await dir.getFileHandle(name);
          if ((await existing.getFile()).size === data.byteLength) return;
        } catch {
          // Not there yet: written below.
        }
      }
      await writeFile(dir, name, data);
    },
    async finish() {},
    async abort() {},
  };
}

export type MirrorResult =
  | { ran: false; reason: "none" | "permission" | "busy" | "unsupported" }
  | { ran: true; ok: true; written: number }
  | { ran: true; ok: false };

/**
 * Mirrors the documents changed since the last mirror (all of them the
 * first time), as this browser's maintenance tab. A failure marks the
 * folder `failing` until a later mirror works.
 */
export async function mirrorToFolder(options: {
  library: LibraryDb;
  store: FolderRecordStore;
  locks: LocksLike | null;
  now?: () => number;
}): Promise<MirrorResult> {
  const { library, store } = options;
  const now = options.now ?? Date.now;
  const status = await folderStatus(store);
  if (status.kind === "none") return { ran: false, reason: "none" };
  if (status.kind === "needs_permission")
    return { ran: false, reason: "permission" };
  const run = await withMaintenance(options.locks, async () => {
    const record = await store.get();
    if (!record) return { ran: false, reason: "none" } as const;
    const startedAt = now();
    try {
      const libraryId = await readLibraryId(library);
      const owner = await readMarker(record.handle);
      if (owner !== null && owner !== libraryId)
        throw new Error("the folder holds another library's backups");
      if (owner === null) await writeMarker(record.handle, libraryId);
      const result = await writeBackup({
        library,
        open: () => folderWriter(record.handle),
        changedSince: record.lastOkAt,
        oneArchive: false,
        now: () => startedAt,
      });
      await store.set({ ...record, lastOkAt: startedAt, failed: false });
      return { ran: true, ok: true, written: result.exported } as const;
    } catch {
      await store.set({ ...record, failed: true }).catch(() => {});
      return { ran: true, ok: false } as const;
    }
  });
  return run.ran ? run.value : { ran: false, reason: run.reason };
}
