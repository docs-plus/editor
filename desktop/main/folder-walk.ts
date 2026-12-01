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
 *   time, or when `signal` aborts (the window closed); each folder read
 *   is raced against the deadline and the abort, and every folder chosen
 *   in one pick shares one budget ({@link walkBudget}). A walk that stops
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

/**
 * One pick's walking budget: every folder chosen in a pick shares it, so
 * picking ten folders doesn't buy ten times the bounds (review of #367).
 */
export type WalkBudget = {
  limits: WalkLimits;
  deadline: number;
  folders: number;
  entries: number;
  signal?: AbortSignal;
  now: () => number;
};

export function walkBudget({
  limits = {},
  signal,
  now = Date.now,
}: {
  limits?: Partial<WalkLimits>;
  signal?: AbortSignal;
  now?: () => number;
} = {}): WalkBudget {
  const bounds = { ...WALK_LIMITS, ...limits };
  return {
    limits: bounds,
    deadline: now() + bounds.maxMs,
    folders: 0,
    entries: 0,
    signal,
    now,
  };
}

/** Out of budget: aborted, too many folders or entries, or out of time. */
function spent(budget: WalkBudget): boolean {
  return (
    budget.signal?.aborted === true ||
    budget.folders >= budget.limits.maxFolders ||
    budget.entries >= budget.limits.maxEntries ||
    budget.now() > budget.deadline
  );
}

const STOPPED = Symbol("stopped");

/**
 * One folder read, raced against the budget's deadline and its abort, so
 * a read that hangs (a network share, a slow disk) can't hold the walk.
 */
function bounded<T>(
  budget: WalkBudget,
  read: Promise<T>,
): Promise<T | typeof STOPPED> {
  const left = Math.max(0, budget.deadline - budget.now());
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(STOPPED), left);
    const onAbort = () => finish(STOPPED);
    budget.signal?.addEventListener("abort", onAbort);
    let done = false;
    function finish(value: T | typeof STOPPED, error?: unknown) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      budget.signal?.removeEventListener("abort", onAbort);
      if (error !== undefined) reject(error);
      else resolve(value);
    }
    if (budget.signal?.aborted) finish(STOPPED);
    read.then(
      (value) => finish(value),
      (error: unknown) => finish(STOPPED, error ?? new Error("read failed")),
    );
  });
}

export async function walkFolder(
  fs: WalkFs,
  root: string,
  {
    maxFiles,
    budget = walkBudget(),
  }: { maxFiles: number; budget?: WalkBudget },
): Promise<Walk> {
  const walk: Walk = { files: [], total: 0, stopped: false, obsidian: false };
  const stop = () => {
    walk.stopped = true;
    return walk;
  };
  let level: { dir: string; rel: string }[] = [{ dir: root, rel: "" }];
  for (let depth = 0; level.length > 0 && depth <= MAX_WALK_DEPTH; depth += 1) {
    const next: typeof level = [];
    for (const { dir, rel } of level) {
      if (spent(budget)) return stop();
      budget.folders += 1;
      let entries: DirEntry[] | typeof STOPPED;
      try {
        // One more than is left, so a folder past the bound is noticed.
        entries = await bounded(
          budget,
          fs.readdir(dir, budget.limits.maxEntries - budget.entries + 1),
        );
      } catch {
        continue;
      }
      if (entries === STOPPED) return stop();
      budget.entries += entries.length;
      if (budget.entries > budget.limits.maxEntries) return stop();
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
