/**
 * The readable backup folder's scheduler and status (P2.9b; plan §3.2,
 * §5.5 "Backups failing"; UX §7 Storage). Electron-free: storage, the file
 * system, the Markdown thread and the clock are injected.
 *
 * - A pass runs a minute after launch, then every few minutes, and at
 *   once for Back up now and after the folder changes. Only documents
 *   changed since their last copy are written (`mirror.ts`).
 * - One pass at a time. A pass asked for while one runs waits for it,
 *   then runs once more.
 * - The default folder is created if missing; a folder the person chose
 *   is never created (an unplugged drive's mount point stays empty), and
 *   reads as missing instead.
 * - A failing folder is reported in the status, never thrown: the library
 *   itself is never affected (architecture §5.4 "Backup failures").
 */
import type { StorageCall } from "../doc-handlers";
import type { BackupFs } from "./doc-files";
import {
  type MirrorDoc,
  type MirrorResult,
  readManifest,
  runMirror,
} from "./mirror";

/** The first pass, after launch settles. */
export const MIRROR_FIRST_PASS_MS = 60_000;
/** Then one pass this often. */
export const MIRROR_INTERVAL_MS = 5 * 60_000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type BackupProblem =
  /** The folder can't be written (EACCES, EPERM, a read-only volume). */
  | "permission"
  | "disk_full"
  /** The chosen folder isn't there (an unplugged drive, a deleted folder). */
  | "missing"
  /** The library couldn't be read, or anything else. */
  | "unavailable";

export type MirrorStatus = {
  folder: string;
  lastBackup: number | null;
  running: boolean;
  problem: BackupProblem | null;
};

export type BackupsDeps = {
  call: StorageCall;
  fs: BackupFs;
  render: (input: {
    state: Uint8Array;
    tags: readonly string[];
    createdAt: number;
    modifiedAt: number;
  }) => Promise<string>;
  /** Stops the Markdown thread (quit, folder changed). */
  stopRender: () => void;
  /** The folder now (the person's choice, or the default). */
  folder: () => string;
  /** True while `folder()` is the default one, which may be created. */
  isDefaultFolder: () => boolean;
  now: () => number;
  log: (event: string, fields?: Record<string, string | number>) => void;
  setTimer?: (ms: number, run: () => void) => () => void;
};

export type Backups = ReturnType<typeof createBackups>;

const defaultTimer = (ms: number, run: () => void) => {
  const timer = setTimeout(run, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
};

export function createBackups(deps: BackupsDeps) {
  const setTimer = deps.setTimer ?? defaultTimer;
  let running: Promise<MirrorResult> | null = null;
  let followUp: Promise<MirrorResult> | null = null;
  let followUpForce = false;
  let generation = 0;
  let stopped = false;
  let cancelTimer: (() => void) | null = null;
  let lastBackup: number | null = null;
  let lastBackupFolder: string | null = null;
  let problem: BackupProblem | null = null;

  const docs = async (): Promise<MirrorDoc[]> => {
    const [sidebar, trash] = await Promise.all([
      deps.call("sidebar", {}),
      deps.call("trashList", {}),
    ]);
    const tagNames = new Map(sidebar.tags.map((tag) => [tag.id, tag.name]));
    return [
      ...sidebar.docs.map((doc) => ({
        id: doc.id,
        title: doc.title,
        createdAt: doc.createdAt,
        modifiedAt: doc.modifiedAt,
        tags: doc.tagIds.flatMap((id) => tagNames.get(id) ?? []),
      })),
      ...trash.trashed.map((doc) => ({
        id: doc.id,
        title: doc.title,
        createdAt: doc.createdAt,
        modifiedAt: doc.modifiedAt,
        tags: [],
      })),
    ].filter((doc) => UUID.test(doc.id));
  };

  const pass = async (force: boolean): Promise<MirrorResult> => {
    const mine = generation;
    const folder = deps.folder();
    const started = deps.now();
    let result: MirrorResult;
    try {
      if (deps.isDefaultFolder()) await deps.fs.mkdir(folder);
      const list = await docs();
      result = await runMirror(
        folder,
        list,
        {
          fs: deps.fs,
          state: (docId) => deps.call("stateOf", { docId }),
          identity: (docId) => deps.call("docIdentity", { docId }),
          readAsset: (hex) => deps.call("readAsset", { hex }),
          render: deps.render,
          now: deps.now,
          stopped: () => stopped || mine !== generation,
        },
        { force },
      );
    } catch (error) {
      const code = (error as { code?: unknown } | null)?.code;
      result = {
        ok: false,
        problem:
          code === "EACCES" || code === "EPERM" || code === "EROFS"
            ? "permission"
            : code === "ENOSPC"
              ? "disk_full"
              : "unavailable",
      };
    }
    // A pass for a folder that has since changed says nothing about the new one.
    if (mine !== generation) return result;
    if (result.ok) {
      problem = null;
      lastBackup = result.lastBackup;
      lastBackupFolder = folder;
      deps.log("mirror_pass", {
        written: result.written,
        failed: result.markdownFailed,
        moved: result.moved,
        pending: result.pending,
        ms: Math.round(deps.now() - started),
      });
    } else {
      if (problem !== result.problem)
        deps.log("mirror_failed", { problem: result.problem });
      problem = result.problem;
    }
    return result;
  };

  const run = (force: boolean): Promise<MirrorResult> => {
    if (running) {
      // One more pass after this one, forced if any caller asked.
      followUpForce ||= force;
      followUp ??= running.then(() => {
        const next = followUpForce;
        followUp = null;
        followUpForce = false;
        return run(next);
      });
      return followUp;
    }
    running = pass(force).finally(() => {
      running = null;
    });
    return running;
  };

  const schedule = (ms: number) => {
    cancelTimer?.();
    if (stopped) return;
    cancelTimer = setTimer(ms, () => {
      void run(false).finally(() => schedule(MIRROR_INTERVAL_MS));
    });
  };

  return {
    /** Starts the passes (after storage is ready and prefs are loaded). */
    start(): void {
      stopped = false;
      schedule(MIRROR_FIRST_PASS_MS);
    },

    /** Quit: no new pass, and the running one stops between documents. */
    stop(): void {
      stopped = true;
      cancelTimer?.();
      cancelTimer = null;
      deps.stopRender();
    },

    /** One pass now; `force` takes documents being edited too (Back up now). */
    runNow(force = true): Promise<MirrorResult> {
      return run(force);
    },

    /** The folder changed: the running pass stops; a new one starts at once. */
    folderChanged(): void {
      generation += 1;
      problem = null;
      lastBackup = null;
      lastBackupFolder = null;
      void run(true);
    },

    /** Creates the default folder (Show before the first pass). */
    async ensureDefaultFolder(): Promise<void> {
      if (deps.isDefaultFolder())
        await deps.fs.mkdir(deps.folder()).catch(() => undefined);
    },

    async status(): Promise<MirrorStatus> {
      const folder = deps.folder();
      if (lastBackupFolder !== folder) {
        // Before this launch's first pass: the folder's own record.
        lastBackup =
          (await readManifest(deps.fs, folder).catch(() => null))?.at ?? null;
        lastBackupFolder = folder;
      }
      return { folder, lastBackup, running: running !== null, problem };
    },
  };
}
