/**
 * Writing one document's readable files into a backup or export folder
 * (architecture D-A7; image store §5.4): `<stem>.tinydoc` (`TINYDOC2`,
 * images external) and `<stem>.md`, each to a temp file and then renamed,
 * plus each image once as `assets/<hex>.<ext>`, which the Markdown links
 * to. Shared by the mirror and Export all…. Electron-free.
 */
import { findAssetRefs, rewriteAssetRefs } from "@/lib/assets/asset-ref";
import { encodeTinydoc } from "@/lib/tinydoc/format";

import {
  assetFileName,
  assetHexOf,
  BACKUP_ASSETS_DIR,
  childPath,
  docFileNames,
} from "./names";

/** The file system the backup code uses; `node-backup-fs.ts` is the real one. */
export type BackupFs = {
  /** Creates the folder and its parents; fine if it exists. */
  mkdir(path: string): Promise<void>;
  /** Creates one new folder; EEXIST when anything is already there. */
  makeDir(path: string): Promise<void>;
  /** Removes a folder only if it is empty (`rmdir`); throws otherwise. */
  removeEmptyDir(path: string): Promise<void>;
  /** A directory (following a link only for the folder itself). */
  isDirectory(path: string): Promise<boolean>;
  /** Names in a folder; empty when it doesn't exist. */
  list(path: string): Promise<string[]>;
  /** A regular file's text, at most `max` bytes, or null when missing. */
  readText(path: string, max: number): Promise<string | null>;
  /** Temp file beside `path`, fsync, then rename over it. */
  writeAtomic(path: string, data: Uint8Array | string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  /** Removes a file; fine if it is already gone. */
  remove(path: string): Promise<void>;
  /** What is at `path`, never following a link (`lstat`). */
  kind(path: string): Promise<"missing" | "directory" | "link" | "other">;
};

/** A subfolder of ours that is a link or junction: never written through. */
export const UNSAFE_CODE = "TINYDOCY_UNSAFE_FOLDER";

/**
 * Creates a subfolder of the backup folder (`Deleted/`, `assets/`), and
 * refuses one that is a link or a junction: a `rm` or `rename` through it
 * would reach outside the folder.
 */
export async function ensureDir(fs: BackupFs, path: string): Promise<void> {
  if ((await fs.kind(path)) === "missing") await fs.mkdir(path);
  await assertNotLink(fs, path);
}

/** Throws {@link UNSAFE_CODE} when `path` exists and isn't a plain folder. */
export async function assertNotLink(fs: BackupFs, path: string): Promise<void> {
  const kind = await fs.kind(path);
  if (kind !== "missing" && kind !== "directory")
    throw Object.assign(new Error("backup subfolder is a link"), {
      code: UNSAFE_CODE,
    });
}

/** What one document's files are made from. */
export type RenderedDoc = {
  state: Uint8Array;
  lineage: string;
  schema: number;
  /** The Markdown, with `asset:sha256-…` image refs still in it; null if it failed. */
  markdown: string | null;
  /** The images the document references (written even without Markdown). */
  hexes: readonly string[];
};

/** What writing one document left in `assets/`. */
export type WrittenDoc = {
  /** The images its files link to (each present in `assets/`). */
  refs: string[];
  /** Image files this write created (hex, file name). */
  wrote: Array<[string, string]>;
};

/** Image files already in a folder's `assets/` (hex → file name). */
export type AssetIndex = Map<string, string>;

export async function readAssetIndex(
  fs: BackupFs,
  folder: string,
): Promise<AssetIndex> {
  const index: AssetIndex = new Map();
  for (const name of await fs.list(childPath(folder, BACKUP_ASSETS_DIR))) {
    const hex = assetHexOf(name);
    if (hex) index.set(hex, name);
  }
  return index;
}

/**
 * Writes the files of one document. Its images are written first (once:
 * `assets` lists those already there), so a `.md` never links to a file
 * that isn't there yet, and they are written even when the Markdown
 * failed. An image the library no longer has keeps its `asset:` ref.
 */
export async function writeDocFiles(
  fs: BackupFs,
  folder: string,
  stem: string,
  doc: RenderedDoc,
  savedAt: number,
  assets: AssetIndex,
  readAsset: (
    hex: string,
  ) => Promise<{ bytes: Uint8Array; mime: string } | null>,
): Promise<WrittenDoc> {
  const names = docFileNames(stem);
  const written: WrittenDoc = { refs: [], wrote: [] };
  await fs.writeAtomic(
    childPath(folder, names.tinydoc),
    encodeTinydoc({
      state: doc.state,
      lineage: doc.lineage,
      schema: doc.schema,
      savedAt,
      assets: "external",
    }),
  );
  const links = new Map<string, string>();
  const hexes = new Set([
    ...doc.hexes,
    ...(doc.markdown ? findAssetRefs(doc.markdown) : []),
  ]);
  for (const hex of hexes) {
    let name = assets.get(hex);
    if (!name) {
      const asset = await readAsset(hex);
      const fileName = asset ? assetFileName(hex, asset.mime) : null;
      if (!asset || !fileName) continue;
      const dir = childPath(folder, BACKUP_ASSETS_DIR);
      await ensureDir(fs, dir);
      await fs.writeAtomic(childPath(dir, fileName), asset.bytes);
      assets.set(hex, fileName);
      written.wrote.push([hex, fileName]);
      name = fileName;
    }
    links.set(hex, `${BACKUP_ASSETS_DIR}/${name}`);
    written.refs.push(hex);
  }
  if (doc.markdown === null) return written;
  await fs.writeAtomic(
    childPath(folder, names.md),
    rewriteAssetRefs(doc.markdown, links),
  );
  return written;
}

/** A file-system error's code (`EACCES`…), or null. */
export function fsCode(error: unknown): string | null {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" ? code : null;
}

/** Why a folder can't be written, from an error's code; null for a per-file problem. */
export type FolderProblem = "permission" | "disk_full" | "missing" | "unsafe";

export function folderProblemOf(error: unknown): FolderProblem | null {
  switch (fsCode(error)) {
    case "EACCES":
    case "EPERM":
    case "EROFS":
      return "permission";
    case "ENOSPC":
    case "EDQUOT":
      return "disk_full";
    case "ENOENT":
    case "ENOTDIR":
      return "missing";
    case UNSAFE_CODE:
      return "unsafe";
    default:
      return null;
  }
}
