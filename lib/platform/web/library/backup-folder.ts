/**
 * The backup folder (web library §6.3, W8), Chromium only: a folder the
 * person picks with `showDirectoryPicker()`, where the library mirrors
 * itself in the Export all layout (§6.1): each document as `.tinydoc` and
 * `.md` under `Documents/`, each image once under `assets/`, and
 * `library.json`. **Import…** of the folder restores everything (§6.4).
 *
 * - The handle lives in `meta` (`backup_folder`) with the folder's name,
 *   when the last mirror that worked started (`lastOkAt`), the files it
 *   wrote for each document (`paths`), a hash of the `library.json` it
 *   wrote (`jsonHash`), and whether the last mirror failed.
 * - A mirror writes a document when it changed since `lastOkAt` or its
 *   files moved (a move, Trash, restore or folder rename changes the path
 *   without changing the document), and removes the old files, which
 *   `paths` says this library wrote, once `library.json` no longer lists
 *   them. Paths compare as macOS and Windows do (`nameKey`): a rename that
 *   only changes capitals removes the old name before writing the new. Images are written only when their
 *   file is missing (content-addressed, so never stale). `library.json`
 *   goes last, so a folder never lists a file that isn't there yet. With
 *   nothing to write, the run writes nothing.
 * - Each start asks `queryPermission`: `granted` mirrors silently;
 *   anything else is `needs_permission`, and only a click may
 *   `requestPermission` (**Reconnect**).
 * - Each file is written through `createWritable()`, which writes a swap
 *   file and replaces the target on `close()`: a crash leaves the previous
 *   copy.
 * - The conflict guard: `.tinydocy-backup.json { library_id }`. A folder
 *   whose marker names another library is refused, and so is a folder
 *   without our marker that isn't empty (a desktop backup folder writes no
 *   marker; files starting with "." don't count).
 * - Choosing a folder and each mirror run under the maintenance lock
 *   (`tinydocy-lib/maintenance`), and a mirror saves its record only while
 *   the folder is still the chosen one (`isSameEntry`).
 *
 * Known gaps (W8 is cut-first): files of a document deleted for good stay
 * in the folder, and there is no Disconnect.
 */
import {
  assetArchivePath,
  BackupPaths,
  type DocumentFiles,
} from "@/lib/archive/backup-layout";
import { isAssetMime } from "@/lib/assets/limits";
import { nameKey } from "@/lib/filenames";
import { LIBRARY_JSON_NAME } from "@/lib/library-format/schema";
import type { LocksLike } from "@/lib/web-locks";

import {
  backupJson,
  documentBytes,
  readBlobBytes,
  tagNamesByDoc,
} from "./export-all";
import type { LibraryDb } from "./library-db";
import { readWebLibraryStores } from "./library-json";
import { META_KEYS, type MetaRow, STORES } from "./library-schema";
import { MAINTENANCE_LOCK, withMaintenance } from "./web-lease";

export const FOLDER_MARKER_NAME = ".tinydocy-backup.json";
export const BACKUP_FOLDER_META_KEY = "backup_folder";

export const OTHER_LIBRARY_TEXT =
  "This folder holds backups from another library. Choose an empty folder, or a folder used only by this browser.";
/** Proposed copy (not in §6.3): owner to confirm. */
export const NOT_EMPTY_TEXT =
  "This folder already has files in it. Choose an empty folder, or make a new one.";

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
  removeEntry(name: string): Promise<void>;
  keys(): AsyncIterable<string>;
  isSameEntry?(other: FolderHandle): Promise<boolean>;
  queryPermission?(descriptor: PermissionDescriptor): Promise<Permission>;
  requestPermission?(descriptor: PermissionDescriptor): Promise<Permission>;
}

export type FolderRecord = {
  handle: FolderHandle;
  name: string;
  /** When the last mirror that worked started reading. */
  lastOkAt: number | null;
  /** The files the last mirrors wrote, by document id. */
  paths: Record<string, DocumentFiles>;
  /** SHA-256 of the last `library.json` written (with `exported_at` 0). */
  jsonHash: string | null;
  /** Images whose bytes this browser doesn't have: not tried again. */
  unreadable: string[];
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

/** The picker's options: Chromium reopens it where this id last was. */
export const PICKER_OPTIONS = {
  id: "tinydocy-backup",
  mode: "readwrite",
} as const;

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

/** A document file this library writes: under `Documents/` or `Trash/`. */
const OUR_FILE = /^(Documents|Trash)\/.+\.(tinydoc|md)$/;

/**
 * The record's `paths`, keeping only well-formed pairs: one bad entry
 * must not fail every run, and a path outside our files is never removed.
 */
function validPaths(value: unknown): Record<string, DocumentFiles> {
  const out: Record<string, DocumentFiles> = {};
  if (typeof value !== "object" || value === null) return out;
  for (const [id, entry] of Object.entries(value)) {
    const files = entry as Partial<DocumentFiles> | null;
    if (
      typeof files?.tinydoc === "string" &&
      typeof files.md === "string" &&
      OUR_FILE.test(files.tinydoc) &&
      OUR_FILE.test(files.md)
    )
      out[id] = { tinydoc: files.tinydoc, md: files.md };
  }
  return out;
}

/** A record from storage, with the fields older records lack. */
function withDefaults(record: FolderRecord): FolderRecord {
  return {
    ...record,
    lastOkAt: typeof record.lastOkAt === "number" ? record.lastOkAt : null,
    paths: validPaths(record.paths),
    jsonHash: typeof record.jsonHash === "string" ? record.jsonHash : null,
    unreadable: Array.isArray(record.unreadable) ? record.unreadable : [],
    failed: record.failed === true,
  };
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
      return isRecord(value) ? withDefaults(value) : null;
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

/** Files the OS puts in any folder (Windows, and macOS's custom icon). */
const OS_LITTER = new Set(["desktop.ini", "thumbs.db", "icon\r"]);

/**
 * Anything in the folder but hidden files ("." first, as `.DS_Store`)
 * and the OS's own litter (`desktop.ini`, `Thumbs.db`, `Icon\r`).
 */
async function hasVisibleEntries(folder: FolderHandle): Promise<boolean> {
  for await (const name of folder.keys())
    if (!name.startsWith(".") && !OS_LITTER.has(name.toLowerCase()))
      return true;
  return false;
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

/**
 * Runs `fn` holding the maintenance lock, waiting for a mirror in another
 * tab to finish. Without Web Locks it just runs.
 */
async function exclusive<T>(
  locks: LocksLike | null,
  fn: () => Promise<T>,
): Promise<T> {
  if (!locks) return fn();
  return (await locks.request(MAINTENANCE_LOCK, fn)) as T;
}

export type ChooseResult =
  | "connected"
  | "cancelled"
  | "other_library"
  | "not_empty";

/**
 * **Back up to a folder…** (and **Choose another folder…**). `picking` is
 * the picker's promise, started by the click before anything else (the
 * browser needs the gesture). A folder holding another library's backups,
 * or files that aren't ours, is refused (§6.3 conflict guard). The choice
 * is saved under the maintenance lock, so a mirror running meanwhile
 * can't put the old folder back.
 */
export async function chooseFolder(options: {
  store: FolderRecordStore;
  picking: Promise<FolderHandle>;
  libraryId: string;
  locks: LocksLike | null;
}): Promise<ChooseResult> {
  let folder: FolderHandle;
  try {
    folder = await options.picking;
  } catch (error) {
    if (isNamed(error, "AbortError")) return "cancelled";
    throw error;
  }
  const owner = await readMarker(folder);
  if (owner !== null && owner !== options.libraryId) return "other_library";
  if (owner === null && (await hasVisibleEntries(folder))) return "not_empty";
  return exclusive(options.locks, async () => {
    if (owner === null) await writeMarker(folder, options.libraryId);
    await options.store.set({
      handle: folder,
      name: folder.name,
      lastOkAt: null,
      paths: {},
      jsonHash: null,
      unreadable: [],
      failed: false,
    });
    return "connected" as const;
  });
}

/**
 * **Reconnect**: `requestPermission` needs the click, so the caller starts
 * it on the handle it already holds and passes the promise.
 */
export async function reconnectFolder(
  requesting: Promise<Permission> | undefined,
): Promise<boolean> {
  return ((await requesting) ?? "granted") === "granted";
}

/** Writes and removes files by archive path under `root`. */
class FolderFiles {
  private readonly dirs = new Map<string, Promise<FolderHandle>>();

  constructor(private readonly root: FolderHandle) {}

  private dir(path: string, create: boolean): Promise<FolderHandle> {
    if (path === "") return Promise.resolve(this.root);
    const key = `${create ? "+" : "-"}${path}`;
    let dir = this.dirs.get(key);
    if (!dir) {
      const cut = path.lastIndexOf("/");
      dir = this.dir(cut < 0 ? "" : path.slice(0, cut), create).then((parent) =>
        parent.getDirectoryHandle(path.slice(cut + 1), { create }),
      );
      // A failed lookup isn't cached: the folder may appear later.
      dir.catch(() => this.dirs.delete(key));
      this.dirs.set(key, dir);
    }
    return dir;
  }

  private split(path: string): [string, string] {
    const cut = path.lastIndexOf("/");
    return [cut < 0 ? "" : path.slice(0, cut), path.slice(cut + 1)];
  }

  async write(path: string, data: Uint8Array): Promise<void> {
    const [dir, name] = this.split(path);
    await writeFile(await this.dir(dir, true), name, data);
  }

  async has(path: string): Promise<boolean> {
    const [dir, name] = this.split(path);
    try {
      await (await this.dir(dir, false)).getFileHandle(name);
      return true;
    } catch {
      return false;
    }
  }

  async remove(path: string): Promise<void> {
    const [dir, name] = this.split(path);
    try {
      await (await this.dir(dir, false)).removeEntry(name);
    } catch (error) {
      if (!isNamed(error, "NotFoundError")) throw error;
    }
  }
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

export type MirrorRun = {
  /** Documents written (changed, or their files moved). */
  written: number;
  /** Old files removed after a move, Trash, restore or rename. */
  removed: number;
  images: number;
  /** Nothing had changed: nothing was written. */
  skipped: boolean;
};

/**
 * One mirror of `record` into its folder (§6.3): returns the record to
 * save. Documents first, images, then `library.json`.
 */
async function mirrorOnce(
  library: LibraryDb,
  record: FolderRecord,
  startedAt: number,
): Promise<{ run: MirrorRun; next: FolderRecord }> {
  const stores = await readWebLibraryStores(library);
  const layout = new BackupPaths(stores.folders);
  const files = new Map<string, DocumentFiles>();
  for (const doc of stores.docs) files.set(doc.id, layout.document(doc));
  const folder = new FolderFiles(record.handle);

  const changed = stores.docs.filter((doc) => {
    const now = files.get(doc.id) as DocumentFiles;
    const before = record.paths[doc.id];
    return (
      record.lastOkAt === null ||
      doc.modified_at > record.lastOkAt ||
      before?.tinydoc !== now.tinydoc ||
      before?.md !== now.md
    );
  });
  const images: { hash: string; mime: string; path: string }[] = [];
  const unreadable = new Set(record.unreadable);
  for (const blob of stores.blobs) {
    if (!isAssetMime(blob.mime) || unreadable.has(blob.hash)) continue;
    const path = assetArchivePath(blob.hash, blob.mime);
    if (!(await folder.has(path)))
      images.push({ hash: blob.hash, mime: blob.mime, path });
  }
  // `exported_at` changes every run: the hash leaves it out.
  const jsonHash = await sha256(backupJson(stores, 0, files));
  const run: MirrorRun = { written: 0, removed: 0, images: 0, skipped: false };
  if (
    changed.length === 0 &&
    images.length === 0 &&
    jsonHash === record.jsonHash
  ) {
    return {
      run: { ...run, skipped: true },
      next: { ...record, failed: false },
    };
  }

  // Compared as the file system does on macOS and Windows: by `nameKey`
  // (case-insensitive, NFC).
  const current = new Set<string>();
  for (const target of files.values()) {
    current.add(nameKey(target.tinydoc));
    current.add(nameKey(target.md));
  }
  const tags = tagNamesByDoc(stores);
  const paths: Record<string, DocumentFiles> = {};
  for (const doc of stores.docs) {
    const kept = record.paths[doc.id];
    if (kept) paths[doc.id] = kept;
  }
  /** Old files to remove once `library.json` no longer lists them. */
  const stale: string[] = [];
  for (const doc of changed) {
    const target = files.get(doc.id) as DocumentFiles;
    const bytes = await documentBytes(library, doc, tags.get(doc.id) ?? []);
    if (bytes === null) continue; // deleted for good meanwhile
    const before = record.paths[doc.id];
    const moves: [string, string][] = before
      ? [
          [before.tinydoc, target.tinydoc],
          [before.md, target.md],
        ]
      : [];
    // A rename that changes only capitals is the same file on macOS and
    // Windows: the old name goes first, or removing it after would delete
    // the file just written.
    for (const [old, now] of moves) {
      if (old === now || nameKey(old) !== nameKey(now)) continue;
      await folder.remove(old);
      run.removed += 1;
    }
    await folder.write(target.tinydoc, bytes.tinydoc);
    if (bytes.md) await folder.write(target.md, bytes.md);
    paths[doc.id] = target;
    run.written += 1;
    for (const [old, now] of moves) {
      if (nameKey(old) === nameKey(now) || current.has(nameKey(old))) continue;
      stale.push(old);
    }
  }
  for (const image of images) {
    const bytes = await readBlobBytes(library, image.hash);
    if (!bytes) {
      unreadable.add(image.hash);
      continue;
    }
    await folder.write(image.path, bytes);
    run.images += 1;
  }
  // `library.json` lists only files that are now in the folder; the old
  // files of moved documents go after it, so it never lists a removed one.
  await folder.write(
    LIBRARY_JSON_NAME,
    new TextEncoder().encode(backupJson(stores, startedAt, files)),
  );
  for (const old of stale) {
    await folder.remove(old);
    run.removed += 1;
  }
  return {
    run,
    next: {
      ...record,
      lastOkAt: startedAt,
      paths,
      jsonHash,
      unreadable: [...unreadable],
      failed: false,
    },
  };
}

export type MirrorResult =
  | { ran: false; reason: "none" | "permission" | "busy" | "unsupported" }
  | ({ ran: true; ok: true } & MirrorRun)
  | { ran: true; ok: false };

/** The record still names this folder (no other choice was saved since). */
async function sameFolder(
  store: FolderRecordStore,
  handle: FolderHandle,
): Promise<boolean> {
  const latest = await store.get();
  if (!latest) return false;
  if (latest.handle === handle) return true;
  return (await latest.handle.isSameEntry?.(handle)) ?? false;
}

/**
 * Mirrors what changed since the last mirror (everything the first time),
 * as this browser's maintenance tab. A failure marks the folder `failing`
 * until a later mirror works.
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
  const locked = await withMaintenance(
    options.locks,
    async (): Promise<MirrorResult> => {
      const record = await store.get();
      if (!record) return { ran: false, reason: "none" };
      const startedAt = now();
      try {
        const libraryId = await readLibraryId(library);
        const owner = await readMarker(record.handle);
        if (owner !== null && owner !== libraryId)
          throw new Error("the folder holds another library's backups");
        if (owner === null) await writeMarker(record.handle, libraryId);
        const { run, next } = await mirrorOnce(library, record, startedAt);
        const save = !run.skipped || record.failed;
        if (save && (await sameFolder(store, record.handle)))
          await store.set(next);
        return { ran: true, ok: true, ...run };
      } catch {
        if (await sameFolder(store, record.handle).catch(() => false))
          await store.set({ ...record, failed: true }).catch(() => {});
        return { ran: true, ok: false };
      }
    },
  );
  return locked.ran ? locked.value : { ran: false, reason: locked.reason };
}
