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

import { realpathSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";

import type { RenderedMarkdown } from "../../backup-thread/protocol";
import type { StorageCall } from "../doc-handlers";
import { type BackupFs, folderProblemOf } from "./doc-files";
import {
  type MirrorDoc,
  type MirrorResult,
  readManifest,
  runMirror,
} from "./mirror";
import { childPath } from "./names";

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
  /** Its `Deleted/` or `assets/` is a link or junction: never written through. */
  | "unsafe"
  /** The library couldn't be read, or anything else. */
  | "unavailable";

export type MirrorStatus = {
  folder: string;
  lastBackup: number | null;
  running: boolean;
  problem: BackupProblem | null;
  /** Documents gone from the library whose files the brake kept in place. */
  heldBack: number;
};

export type BackupsDeps = {
  call: StorageCall;
  fs: BackupFs;
  render: (input: {
    state: Uint8Array;
    tags: readonly string[];
    createdAt: number;
    modifiedAt: number;
  }) => Promise<RenderedMarkdown>;
  /** Stops the Markdown thread (quit, folder changed). */
  stopRender: () => void;
  /** The folder now (the person's choice, or the default). */
  folder: () => string;
  /** True while `folder()` is the default one, which may be created. */
  isDefaultFolder: () => boolean;
  /** The open library's id, once storage is ready. */
  libraryId: () => string | null;
  /**
   * The chosen folder a pass has already written a manifest to (main's
   * prefs), so an empty mount point in its place is "missing", not a new
   * folder to fill; `markReady` records it after the first good pass.
   */
  readyFolder: () => string | null;
  markReady: (folder: string) => void;
  /** Backups started or stopped failing: app health `backups_failing`. */
  onProblemChange?: (problem: BackupProblem | null) => void;
  now: () => number;
  log: (event: string, fields?: Record<string, string | number>) => void;
  setTimer?: (ms: number, run: () => void) => () => void;
};

export type Backups = ReturnType<typeof createBackups>;

/**
 * Current backup files another library wrote in this folder (a reinstall,
 * or a folder another computer also uses): what the reinstall sheet offers
 * to restore (UX §5.1).
 */
export type ForeignBackups = {
  /** The other libraries' ids, for remembering "Start Empty" / "Not Now". */
  libraries: string[];
  /** When that library last brought the folder up to date, if known. */
  at: number | null;
  /** Its `.tinydoc` files still in the folder (absolute paths). */
  files: string[];
};

/** One document's readable file (Show in Finder, UX §5.6). */
export type DocBackup = {
  /** The `.md` (else the `.tinydoc`) in the backup folder, or null. */
  path: string | null;
  /** The document's title, for the "no backup file yet" sheet. */
  title: string | null;
  /** The document isn't in the library. */
  gone: boolean;
  /**
   * Why there is no file when the folder itself is failing (the §5.6
   * "Backups failing" sheet); null when it isn't (one file failed: a pill).
   */
  problem: BackupProblem | null;
};

const defaultTimer = (ms: number, run: () => void) => {
  const timer = setTimeout(run, ms);
  timer.unref?.();
  return () => clearTimeout(timer);
};

/** A folder's real path (links resolved), or its resolved path when it can't be. */
function realOf(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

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
  let heldBack = 0;
  /** Settings asked to move the held documents' files to `Deleted/`. */
  let releaseRequested = false;
  /** Restores reading from the folder now: passes move nothing meanwhile. */
  let movesPaused = 0;
  /** A restore (Settings or the reinstall sheet) is running. */
  let restoring = false;
  /** A pause began at some point during the running pass. */
  let pausedDuring = false;
  /** Stems in the folder a restore just brought back (adopted next pass). */
  const adoptRequested = new Set<string>();
  /** Tells main when backups start or stop failing (app health, plan §5.5). */
  const setProblem = (next: BackupProblem | null) => {
    if (next === problem) return;
    problem = next;
    deps.onProblemChange?.(next);
  };
  /** Folders swept for temp files this session (the first pass only). */
  const swept = new Set<string>();
  /**
   * Something may have changed since the last good pass: a metadata
   * change (`index.changed`) or a content write. A scheduled pass with
   * nothing new skips listing the library at all.
   */
  let dirty = true;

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

  const mirrorDeps = (libraryId: string, isStopped: () => boolean) => ({
    fs: deps.fs,
    state: (docId: string) => deps.call("stateOf", { docId }),
    identity: (docId: string) => deps.call("docIdentity", { docId }),
    readAsset: (hex: string) => deps.call("readAsset", { hex }),
    render: deps.render,
    now: deps.now,
    stopped: isStopped,
    libraryId,
  });

  /** A document's readable file in `folder`, by the manifest: `.md`, else `.tinydoc`. */
  const fileOf = async (folder: string, id: string): Promise<string | null> => {
    const entry = (await readManifest(deps.fs, folder)).docs.get(id);
    if (!entry || entry.held !== undefined) return null;
    for (const name of [`${entry.stem}.md`, `${entry.stem}.tinydoc`]) {
      const path = childPath(folder, name);
      if ((await deps.fs.kind(path).catch(() => "missing")) === "other")
        return path;
    }
    return null;
  };

  const pass = async (force: boolean): Promise<MirrorResult> => {
    const mine = generation;
    const folder = deps.folder();
    const started = deps.now();
    const isDefault = deps.isDefaultFolder();
    dirty = false;
    pausedDuring = movesPaused > 0;
    // Requests for this pass; given back if it fails.
    const release = releaseRequested;
    const adopt = [...adoptRequested];
    releaseRequested = false;
    adoptRequested.clear();
    let result: MirrorResult;
    try {
      const libraryId = deps.libraryId();
      if (libraryId === null) throw new Error("library not open");
      if (isDefault) await deps.fs.mkdir(folder);
      const list = await docs();
      result = await runMirror(
        folder,
        list,
        mirrorDeps(libraryId, () => stopped || mine !== generation),
        {
          force,
          sweep: !swept.has(folder),
          requireManifest: !isDefault && deps.readyFolder() === folder,
          releaseHeld: release && movesPaused === 0,
          // Checked when the pass reaches its moves (a restore may start
          // while it renders).
          holdMoves: () => movesPaused > 0,
          adopt: movesPaused > 0 ? [] : adopt,
        },
      );
      swept.add(folder);
    } catch (error) {
      result = { ok: false, problem: folderProblemOf(error) ?? "unavailable" };
    }
    // Anything not finished is looked at again next time.
    if (
      !result.ok ||
      result.pending > 0 ||
      result.failed > 0 ||
      result.markdownFailed > 0
    )
      dirty = true;
    // Not done (failed, or held back for a restore): asked again next pass.
    if (
      (!result.ok || movesPaused > 0 || pausedDuring) &&
      mine === generation
    ) {
      releaseRequested ||= release;
      for (const stem of adopt) adoptRequested.add(stem);
    }
    // A pass for a folder that has since changed says nothing about the new one.
    if (mine !== generation) return result;
    if (result.ok) {
      setProblem(null);
      heldBack = result.heldBack;
      lastBackup = result.lastBackup;
      lastBackupFolder = folder;
      if (!isDefault && deps.readyFolder() !== folder) deps.markReady(folder);
      deps.log("mirror_pass", {
        written: result.written,
        markdown_failed: result.markdownFailed,
        failed: result.failed,
        moved: result.moved,
        held: result.heldBack,
        assets_removed: result.assetsRemoved,
        pending: result.pending,
        ms: Math.round(deps.now() - started),
      });
    } else {
      if (problem !== result.problem)
        deps.log("mirror_failed", { problem: result.problem });
      setProblem(result.problem);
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
      // Nothing changed since the last good pass: skip listing the library.
      const next = dirty ? run(false) : Promise.resolve();
      void next.finally(() => schedule(MIRROR_INTERVAL_MS));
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

    /**
     * Backups another library wrote here that this one hasn't adopted
     * (UX §5.1 reinstall): read before this library's first pass claims
     * the manifest, so their date is still the old library's. Null when
     * there are none.
     */
    async foreignBackups(
      declined: readonly string[] = [],
    ): Promise<ForeignBackups | null> {
      while (running) await running.catch(() => undefined);
      const libraryId = deps.libraryId();
      if (libraryId === null) return null;
      const folder = deps.folder();
      const manifest = await readManifest(deps.fs, folder);
      if (!manifest.found) return null;
      const theirs = manifest.library !== libraryId;
      // Each stem with the library that wrote it ("unknown" for an older
      // build's record). This library's own and declined ones are left out.
      const candidates: Array<[string, string]> = [
        ...(theirs
          ? [...manifest.docs.values()].map((entry): [string, string] => [
              entry.stem,
              manifest.library ?? "unknown",
            ])
          : []),
        ...[...manifest.others].map(([stem, origin]): [string, string] => [
          stem,
          origin || "unknown",
        ]),
      ].filter(
        ([, origin]) => origin !== libraryId && !declined.includes(origin),
      );
      const files: string[] = [];
      const libraries = new Set<string>();
      for (const [stem, origin] of candidates) {
        const path = childPath(folder, `${stem}.tinydoc`);
        if ((await deps.fs.kind(path).catch(() => "missing")) !== "other")
          continue;
        files.push(path);
        libraries.add(origin);
      }
      if (files.length === 0) return null;
      return {
        libraries: [...libraries],
        at: theirs ? manifest.at : null,
        files,
      };
    },

    /**
     * Show in Finder for one document (UX §5.6): its readable file, after
     * mirroring that one document now if it has none yet ("no mirror
     * yet"). Runs between passes, never beside one. `path` is the `.md`
     * (else the `.tinydoc`); null with the reason when there is none.
     */
    async mirrorDoc(docId: string): Promise<DocBackup> {
      while (running) await running.catch(() => undefined);
      const mine = generation;
      let answer: DocBackup = {
        path: null,
        title: null,
        gone: false,
        problem: null,
      };
      const op = (async (): Promise<MirrorResult> => {
        const folder = deps.folder();
        const libraryId = deps.libraryId();
        if (libraryId === null)
          return { ok: false, problem: "unavailable" } as const;
        const id = docId.toLowerCase();
        const doc = (await docs()).find((entry) => entry.id === id);
        if (!doc) {
          answer = { ...answer, gone: true };
          return { ok: false, problem: "unavailable" } as const;
        }
        answer = {
          ...answer,
          path: await fileOf(folder, id),
          title: doc.title,
        };
        if (answer.path) return { ok: false, problem: "unavailable" } as const;
        if (deps.isDefaultFolder()) await deps.fs.mkdir(folder);
        const result = await runMirror(
          folder,
          [doc],
          // Like a pass: quitting or a new folder stops it.
          mirrorDeps(libraryId, () => stopped || mine !== generation),
          {
            force: true,
            partial: true,
            sweep: false,
            // Its files are missing although the manifest lists them
            // (deleted by hand, or a write that failed): write them again.
            rewrite: [id],
            requireManifest:
              !deps.isDefaultFolder() && deps.readyFolder() === folder,
          },
        );
        if (!result.ok && mine === generation) setProblem(result.problem);
        answer = {
          ...answer,
          path: await fileOf(folder, id),
          problem: result.ok ? null : result.problem,
        };
        return result;
      })();
      running = op.finally(() => {
        running = null;
      });
      await running.catch(() => undefined);
      return answer;
    },

    /**
     * Runs `work` (a restore reading backup files) with no file moved,
     * released or purged by a pass meanwhile, so a file it hasn't read yet
     * can't move to `Deleted/` under it.
     */
    async withMovesPaused<T>(work: () => Promise<T>): Promise<T> {
      movesPaused += 1;
      pausedDuring = true;
      try {
        return await work();
      } finally {
        movesPaused -= 1;
      }
    },

    /** A restore is running (Settings refuses a second one before its picker). */
    restoreBusy(): boolean {
      return restoring;
    },

    /**
     * One restore at a time, whichever starts it (Settings or the
     * reinstall sheet), with file moves paused while it reads. Refused
     * (`rate_limited`) while another runs.
     */
    async exclusiveRestore<T>(work: () => Promise<T>): Promise<T> {
      if (restoring)
        throw Object.assign(new Error("a restore is running"), {
          code: "rate_limited",
        });
      restoring = true;
      try {
        return await this.withMovesPaused(work);
      } finally {
        restoring = false;
      }
    },

    /** Settings' "Move to Deleted": the held documents' files go now. */
    releaseHeld(): Promise<MirrorResult> {
      releaseRequested = true;
      return run(true);
    },

    /**
     * A restore imported these files. Those directly in the backup folder
     * are adopted: their files move to `Deleted/`, since the restored
     * documents are written under new stems (no two current copies).
     */
    adopt(paths: readonly string[]): void {
      const folder = deps.folder();
      for (const path of paths) {
        const name = basename(path);
        if (realOf(dirname(path)) !== realOf(folder)) continue;
        if (!name.endsWith(".tinydoc")) continue;
        adoptRequested.add(name.slice(0, -".tinydoc".length));
      }
      if (adoptRequested.size > 0) void run(true);
    },

    /** Something in the library changed (metadata or content): the next pass looks. */
    noteChange(): void {
      dirty = true;
    },

    /** True when a pass can run (the library is open and not quitting). */
    canRun(): boolean {
      return !stopped && deps.libraryId() !== null;
    },

    /** One pass now; `force` takes documents being edited too (Back up now). */
    runNow(force = true): Promise<MirrorResult> {
      return run(force);
    },

    /** The folder changed: the running pass stops; a new one starts at once. */
    folderChanged(): void {
      generation += 1;
      dirty = true;
      setProblem(null);
      heldBack = 0;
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
      return {
        folder,
        lastBackup,
        running: running !== null,
        problem,
        heldBack,
      };
    },
  };
}
