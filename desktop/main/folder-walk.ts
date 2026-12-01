/**
 * The folder walk for File › Import… (IM2; onboarding design §4.6, §4.7):
 * a chosen folder becomes a list of files, each with its path relative
 * to the folder. Electron-free: the file system is injected.
 *
 * - **Links are never followed.** Entries come from `readdir` with types
 *   from `lstat`; a symbolic link (or junction) is neither listed nor
 *   descended into. Each listed file is pinned by device and inode, and
 *   `import.read` refuses a different file at that path later.
 * - **Skipped without a word:** dot files and folders (`.obsidian/`,
 *   `.trash/`, `.git/`), `__MACOSX/`, `Thumbs.db`, `desktop.ini`
 *   (`isSkippedPath`); a vault's `.obsidian/` only marks it as Obsidian.
 * - **Bounded:** at most `maxFiles` files are kept, and counting stops at
 *   `countLimit`; folders deeper than {@link MAX_WALK_DEPTH} are not
 *   entered. The walk is breadth-first, so a huge subtree can't hide
 *   the files near the top.
 */
import { isSkippedPath, MAX_PATH_SEGMENTS } from "@/lib/import/manifest";

/** Folder levels the walk enters (onboarding §4.7: walk depth ≤ 32). */
export const MAX_WALK_DEPTH = MAX_PATH_SEGMENTS - 1;

export type DirEntry = {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
  isSymbolicLink: boolean;
};

export type WalkFs = {
  /** The folder's entries, typed without following links (`withFileTypes`). */
  readdir(path: string): Promise<DirEntry[]>;
  join(...parts: string[]): string;
};

export type WalkedFile = { path: string; relPath: string };

export type Walk = {
  files: WalkedFile[];
  /** Importable-looking files seen (capped at `countLimit`). */
  total: number;
  /** The folder has `.obsidian/` at its top: an Obsidian vault. */
  obsidian: boolean;
};

export async function walkFolder(
  fs: WalkFs,
  root: string,
  {
    maxFiles,
    countLimit = 1_000_000,
  }: { maxFiles: number; countLimit?: number },
): Promise<Walk> {
  const walk: Walk = { files: [], total: 0, obsidian: false };
  let level: { dir: string; rel: string }[] = [{ dir: root, rel: "" }];
  for (let depth = 0; level.length > 0 && depth <= MAX_WALK_DEPTH; depth += 1) {
    const next: typeof level = [];
    for (const { dir, rel } of level) {
      let entries: DirEntry[];
      try {
        entries = await fs.readdir(dir);
      } catch {
        continue;
      }
      entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
      for (const entry of entries) {
        if (depth === 0 && entry.name === ".obsidian" && entry.isDirectory)
          walk.obsidian = true;
        const relPath = rel ? `${rel}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink || isSkippedPath(relPath)) continue;
        if (entry.isDirectory) {
          next.push({ dir: fs.join(dir, entry.name), rel: relPath });
        } else if (entry.isFile) {
          walk.total += 1;
          if (walk.files.length < maxFiles)
            walk.files.push({ path: fs.join(dir, entry.name), relPath });
          if (walk.total >= countLimit) return walk;
        }
      }
    }
    level = next;
  }
  return walk;
}
