/**
 * The layout of a web library backup zip (web library §6.1, W7). Pure:
 * the web Export all writes it and Import reads it; desktop can share it.
 *
 * ```text
 * library.json                                         (LJ1)
 * Documents/<folder path>/<clean title>-<short id>.tinydoc
 * Documents/<folder path>/<clean title>-<short id>.md  (front matter: tags, created, modified)
 * Trash/<clean title>-<short id>.tinydoc|.md            (documents in Trash, flat)
 * assets/<hex>.<ext>                                   (each image once; `.tinydoc` headers say "external")
 * ```
 *
 * Names follow `lib/filenames.ts` (desktop's rules): cleaned titles and
 * folder names, at most 240 characters a path, and no two files in a
 * folder that macOS or Windows would treat as the same name.
 */
import type { AssetMime } from "@/lib/assets/limits";
import { documentPath, nameKey } from "@/lib/filenames";

export const BACKUP_DOCUMENTS_DIR = "Documents";
export const BACKUP_TRASH_DIR = "Trash";
export const BACKUP_ASSETS_DIR = "assets";

const ASSET_EXTENSIONS: Record<AssetMime, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

const HEX = /^[0-9a-f]{64}$/;

/** `TinyDocy backup 2026-11-30.zip`, in the person's local date. */
export function backupZipName(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const day = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
  return `TinyDocy backup ${day}.zip`;
}

/** `assets/<hex>.<ext>` for one image. */
export function assetArchivePath(hex: string, mime: AssetMime): string {
  if (!HEX.test(hex)) throw new Error("not a SHA-256 hex digest");
  return `${BACKUP_ASSETS_DIR}/${hex}.${ASSET_EXTENSIONS[mime]}`;
}

/** The image digest an `assets/<hex>.<ext>` path names, or null. */
export function assetHexOfPath(path: string): string | null {
  const match = /^assets\/([0-9a-f]{64})\.(png|jpg|webp|gif)$/.exec(path);
  return match ? match[1] : null;
}

export type DocumentFiles = { tinydoc: string; md: string };

/** A folder as the layout needs it: its name and parent. */
export type LayoutFolder = {
  id: string;
  parent_id: string | null;
  name: string;
};

/** Folder nesting deeper than this is cut (the library allows 4 levels). */
const MAX_FOLDER_DEPTH = 16;

/**
 * Hands out each document's two paths, unique within their folder. One per
 * archive: it remembers every name it gave.
 */
export class BackupPaths {
  private readonly byId: ReadonlyMap<string, LayoutFolder>;
  private readonly taken = new Set<string>();

  constructor(folders: readonly LayoutFolder[]) {
    this.byId = new Map(folders.map((folder) => [folder.id, folder]));
  }

  /** The folder names from the top down to `folderId` (a cycle or a missing parent ends it). */
  folderNames(folderId: string | null): string[] {
    const names: string[] = [];
    const seen = new Set<string>();
    let id = folderId;
    while (id !== null && !seen.has(id) && names.length < MAX_FOLDER_DEPTH) {
      seen.add(id);
      const folder = this.byId.get(id);
      if (!folder) break;
      names.unshift(folder.name);
      id = folder.parent_id;
    }
    return names;
  }

  /** The `.tinydoc` and `.md` paths for one document. */
  document(doc: {
    id: string;
    title: string;
    folder_id: string | null;
    trashed_at: number | null;
  }): DocumentFiles {
    const trashed = doc.trashed_at !== null;
    const root = trashed ? BACKUP_TRASH_DIR : BACKUP_DOCUMENTS_DIR;
    const folders = [root, ...(trashed ? [] : this.folderNames(doc.folder_id))];
    const hex = doc.id.toLowerCase().replace(/[^0-9a-z]/g, "");
    if (hex.length === 0) throw new Error("not a document id");
    for (const shortId of [hex.slice(0, 8), hex]) {
      const tinydoc = documentPath(folders, doc.title, {
        extension: "tinydoc",
        shortId,
      });
      const md = `${tinydoc.slice(0, -".tinydoc".length)}.md`;
      if (this.taken.has(nameKey(tinydoc)) || this.taken.has(nameKey(md)))
        continue;
      this.taken.add(nameKey(tinydoc));
      this.taken.add(nameKey(md));
      return { tinydoc, md };
    }
    throw new Error("two documents share an id");
  }
}
