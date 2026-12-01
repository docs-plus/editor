/**
 * Names and paths in the readable backup folder (P2.9b; architecture
 * D-A7 and §5.4 `mirror.ts`, `filenames.ts`; image store §5.4). Pure and
 * Electron-free, so the unit tests drive every rule.
 *
 * Every file the mirror, Restore from backup… and Export all… touch is a
 * **single path component** under a folder main chose (the default, or a
 * native picker's answer), checked here before any `join`. A name read
 * back from the folder (the manifest, a directory listing) is checked the
 * same way, so a hand-edited manifest can never point outside the folder.
 */
import { isAbsolute, join, normalize, relative, resolve } from "node:path";

import { fileName, MAX_PATH_CHARS, nameKey, uniqueName } from "@/lib/filenames";

/** The mirror's own record of what it wrote (one JSON file per folder). */
export const MIRROR_MANIFEST = ".tinydocy-backup.json";
/** Copies of documents deleted forever, kept {@link DELETED_RETENTION_MS}. */
export const DELETED_DIR = "Deleted";
/** Image files, written once each (`<hex>.<ext>`). */
export const BACKUP_ASSETS_DIR = "assets";
/** The default folder's name, in the home folder (plan §3.2). */
export const DEFAULT_BACKUP_FOLDER_NAME = "TinyDocy Backups";
export const DELETED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^[0-9a-f]{64}$/;

/** Characters no name of ours ever holds (Windows' set, C0, DEL). */
// biome-ignore lint/suspicious/noControlCharactersInRegex: refusing them is the point
const FORBIDDEN = /[<>:"/\\|?*\u0000-\u001F\u007F]/;
const RESERVED =
  /^(con|prn|aux|nul|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])$/i;

/**
 * True for one safe path component: no separator, control or Windows
 * character, not `.` or `..`, no leading dot (never hidden, never a
 * traversal), no trailing dot or space, not a device name, within 255
 * characters. The manifest's own name is the one dotted exception, and
 * callers name it directly.
 */
export function isSafeName(name: unknown): name is string {
  if (typeof name !== "string" || name.length === 0 || name.length > 255)
    return false;
  if (FORBIDDEN.test(name)) return false;
  if (/^[.\s]/.test(name) || /[.\s]$/.test(name)) return false;
  const dot = name.indexOf(".");
  const base = (dot === -1 ? name : name.slice(0, dot)).trimEnd();
  return !RESERVED.test(base);
}

/**
 * `folder/name` for a checked name, and only if the result stays directly
 * inside `folder` (a second line of defence after {@link isSafeName}).
 */
export function childPath(folder: string, name: string): string {
  if (!isSafeName(name) && name !== MIRROR_MANIFEST)
    throw new Error("unsafe backup file name");
  const base = resolve(folder);
  const path = resolve(base, name);
  if (relative(base, path) !== name) throw new Error("backup path escapes");
  return path;
}

/**
 * The mirror's file stem for a document: `<clean title>-<first 8 of id>`,
 * or the whole id (no dashes) when `long`, for the rare document whose
 * short stem another one already has.
 */
export function mirrorStem(title: string, docId: string, long = false): string {
  if (!UUID.test(docId)) throw new Error("not a document id");
  const hex = docId.toLowerCase().replaceAll("-", "");
  // `.tinydoc` is the longer extension, so the `.md` name fits too.
  const name = fileName(title, {
    extension: "tinydoc",
    shortId: long ? hex : hex.slice(0, 8),
    maxChars: MAX_PATH_CHARS - DELETED_DIR.length - 1,
  });
  return name.slice(0, -".tinydoc".length);
}

/** Both files of a stem. */
export function docFileNames(stem: string): { tinydoc: string; md: string } {
  return { tinydoc: `${stem}.tinydoc`, md: `${stem}.md` };
}

const ASSET_EXTENSIONS: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

/** `<hex>.<ext>` for a stored image, or null for a type we don't store. */
export function assetFileName(hex: string, mime: string): string | null {
  const ext = ASSET_EXTENSIONS[mime];
  return HEX64.test(hex) && ext ? `${hex}.${ext}` : null;
}

/** The hex of an `assets/` file name we wrote, else null. */
export function assetHexOf(name: string): string | null {
  const match = /^([0-9a-f]{64})\.(png|jpg|gif|webp)$/.exec(name);
  return match ? match[1] : null;
}

export type BackupFolderProblem =
  /** Not an absolute path. */
  | "not_absolute"
  /** A file system root (`/`, `C:\`): never write there. */
  | "root"
  /** The library's own folder, inside it, or a folder that holds it. */
  | "library";

const isWithin = (child: string, parent: string): boolean => {
  const rel = relative(parent, child);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
};

/**
 * Why `folder` can't hold backups, or null. A backup inside the library
 * would be deleted with it by a cleaner app (plan §5.2), and a folder that
 * holds the library would mirror into the app data.
 */
export function backupFolderProblem(
  folder: string,
  libraryDir: string,
): BackupFolderProblem | null {
  if (!isAbsolute(folder)) return "not_absolute";
  const path = normalize(folder);
  const parent = resolve(path, "..");
  if (parent === resolve(path)) return "root";
  const library = normalize(libraryDir);
  if (isWithin(path, library) || isWithin(library, path)) return "library";
  return null;
}

/** The default backup folder: `~/TinyDocy Backups` (plan §3.2). */
export function defaultBackupFolder(home: string): string {
  return join(home, DEFAULT_BACKUP_FOLDER_NAME);
}

/**
 * Export all's stem for a document: the clean title, then ` (2)`, ` (3)`…
 * when another document already took it (`taken` holds the `nameKey`s of
 * names given so far; the answer is added).
 */
export function exportStem(title: string, taken: Set<string>): string {
  const unique = uniqueName(fileName(title, { extension: "tinydoc" }), taken);
  taken.add(nameKey(unique));
  return unique.slice(0, -".tinydoc".length);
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

/**
 * Export all's folder: "TinyDocy Export 15 Nov" (UX §5.4), or
 * "TinyDocy Export 15 Nov (2)"… when the picked folder already has one.
 */
export function exportFolderName(
  now: number,
  taken: readonly string[] = [],
): string {
  const date = new Date(now);
  const name = `TinyDocy Export ${date.getDate()} ${MONTHS[date.getMonth()]}`;
  return uniqueName(name, new Set(taken.map(nameKey)), { folder: true });
}
