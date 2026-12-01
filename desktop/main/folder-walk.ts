/**
 * The folder walk for File › Import… (IM2; onboarding design §4.6, §4.7):
 * a chosen folder becomes a list of files, each with its path relative
 * to the folder. Electron-free: the file system and the clock are injected.
 *
 * - **Links are never followed.** Entries come from `readdir` with types
 *   from `lstat`; a symbolic link (or junction) is neither listed nor
 *   descended into. Each listed file is pinned by device and inode, and
 *   `import.read` refuses a different file at that path later.
 * - **Skipped without a word:** dot files and folders (`.obsidian/`,
 *   `.trash/`, `.git/`), `__MACOSX/`, `Thumbs.db`, `desktop.ini`
 *   (`isSkippedPath`); a vault's `.obsidian/` only marks it as Obsidian.
 * - **Bounded while it walks** ({@link WALK_LIMITS}): at most `maxFiles`
 *   files are kept; the walk stops after so many folders visited, so many
 *   entries read (a folder is read only up to what is left) or so much
 *   time, or when `signal` aborts (the window closed). A walk that stops
 *   early says so (`stopped`), and the import is refused as too large.
 *   Folders deeper than {@link MAX_WALK_DEPTH} are not entered. The walk
 *   is breadth-first, so a huge subtree can't hide the files near the top.
 */
import { isSkippedPath, MAX_PATH_SEGMENTS } from "@/lib/import/manifest";

/** Folder levels the walk enters (onboarding §4.7: walk depth ≤ 32). */
export const MAX_WALK_DEPTH = MAX_PATH_SEGMENTS - 1;

/** Past any of these the walk stops (review of #367). */
export const WALK_LIMITS: Readonly<WalkLimits> = {
  maxFolders: 20_000,
  maxEntries: 200_000,
  maxMs: 10_000,
};

export type WalkLimits = {
  /** Folders read. */
  maxFolders: number;
  /** Entries read, in all folders together. */
  maxEntries: number;
  /** Time spent walking. */
  maxMs: number;
};

export type DirEntry = {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
  isSymbolicLink: boolean;
};

export type WalkFs = {
  /**
   * The folder's entries, typed without following links, **at most
   * `max`** of them (the adapter stops reading the folder there).
   */
  readdir(path: string, max: number): Promise<DirEntry[]>;
  join(...parts: string[]): string;
};

export type WalkedFile = { path: string; relPath: string };

export type Walk = {
  files: WalkedFile[];
  /** Files seen (all of them, unless `stopped`: then at least this many). */
  total: number;
  /** A bound or the signal stopped the walk before it saw everything. */
  stopped: boolean;
  /** The folder has `.obsidian/` at its top: an Obsidian vault. */
  obsidian: boolean;
};

export type WalkOptions = {
  maxFiles: number;
  limits?: Partial<WalkLimits>;
  signal?: AbortSignal;
  now?: () => number;
};

export async function walkFolder(
  fs: WalkFs,
  root: string,
  { maxFiles, limits = {}, signal, now = Date.now }: WalkOptions,
): Promise<Walk> {
  const bounds = { ...WALK_LIMITS, ...limits };
  const deadline = now() + bounds.maxMs;
  const walk: Walk = { files: [], total: 0, stopped: false, obsidian: false };
  let folders = 0;
  let entriesRead = 0;
  let level: { dir: string; rel: string }[] = [{ dir: root, rel: "" }];
  for (let depth = 0; level.length > 0 && depth <= MAX_WALK_DEPTH; depth += 1) {
    const next: typeof level = [];
    for (const { dir, rel } of level) {
      if (
        signal?.aborted ||
        folders >= bounds.maxFolders ||
        entriesRead >= bounds.maxEntries ||
        now() > deadline
      ) {
        walk.stopped = true;
        return walk;
      }
      folders += 1;
      let entries: DirEntry[];
      try {
        // One more than is left, so a folder past the bound is noticed.
        entries = await fs.readdir(dir, bounds.maxEntries - entriesRead + 1);
      } catch {
        continue;
      }
      entriesRead += entries.length;
      if (entriesRead > bounds.maxEntries) {
        walk.stopped = true;
        return walk;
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
        }
      }
    }
    level = next;
  }
  return walk;
}
