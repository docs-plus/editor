/**
 * Crash reports stay on this computer (test and release strategy §4.6;
 * plan non-goal "uploading crash reports").
 *
 * Crashpad writes a minidump to `app.getPath("crashDumps")` (inside
 * `userData`) when main, a window or a helper process crashes, and never
 * uploads one: there is no `submitURL`. A dump can hold whatever was in the
 * crashed process's memory, document text included, so it leaves the
 * computer only when the person attaches it to an email themselves.
 * The operating system's own crash reporting keeps following the person's
 * system settings (`ignoreSystemCrashHandler` stays off).
 *
 * Started in main before `ready`, as Electron asks, so the first window's
 * crash is caught too. Electron-free, so the unit test pins the options.
 *
 * On Windows, `userData` is the roaming profile, which a domain can copy to
 * its profile server; a dump may hold document text, so it stays local
 * beside the library: `%LOCALAPPDATA%\TinyDocy\Crashpad`
 * ({@link localCrashDumpsDir}).
 *
 * Kept: the newest {@link CRASH_DUMPS_KEEP} dumps, none older than
 * {@link CRASH_DUMPS_MAX_AGE_MS} ({@link pruneCrashDumps}, at each start).
 * Crashpad's own limits (about 128 MB, a year) would keep far more, and a
 * dump outlives Delete Forever, Empty Trash and an uninstall.
 */
import { mkdirSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import { join, win32 } from "node:path";

import type { CrashReporterStartOptions } from "electron";

export const CRASH_REPORTER_OPTIONS = {
  uploadToServer: false,
  ignoreSystemCrashHandler: false,
} as const satisfies CrashReporterStartOptions;

/**
 * Where dumps go instead of `userData`'s `Crashpad`, or `null` to keep
 * Electron's default: on Windows (outside a test `userData`), the local,
 * non-roaming app data folder, like the library.
 */
export function localCrashDumpsDir(
  platform: NodeJS.Platform,
  env: { LOCALAPPDATA?: string },
  testUserData: boolean,
): string | null {
  if (platform !== "win32" || testUserData || !env.LOCALAPPDATA) return null;
  return win32.join(env.LOCALAPPDATA, "TinyDocy", "Crashpad");
}

/**
 * Points Crashpad at `dir`, made first with its parents (Crashpad may make
 * only the last level, and `%LOCALAPPDATA%\TinyDocy` may not exist on a
 * first launch). A folder that can't be made keeps Electron's default and
 * is logged: dumps then go to `userData`, never nowhere.
 */
export function setCrashDumpsDir(
  dir: string,
  app: { setPath(name: "crashDumps", path: string): void },
  log: (event: string) => void,
  makeDir: (dir: string) => void = (path) =>
    void mkdirSync(path, { recursive: true }),
): boolean {
  try {
    makeDir(dir);
    app.setPath("crashDumps", dir);
    return true;
  } catch {
    log("crash_dumps_dir_failed");
    return false;
  }
}

/** Dumps kept at most, newest first. */
export const CRASH_DUMPS_KEEP = 10;
/** Dumps older than this are deleted. */
export const CRASH_DUMPS_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

type Dump = { path: string; modified: number };

/** Every `.dmp` under `dir` (Crashpad's `pending/`, `completed/`, `reports/`). */
async function findDumps(dir: string): Promise<Dump[]> {
  const names = await readdir(dir, { recursive: true }).catch(() => []);
  const dumps: Dump[] = [];
  for (const name of names) {
    if (!name.endsWith(".dmp")) continue;
    const path = join(dir, name);
    const info = await stat(path).catch(() => null);
    if (info?.isFile()) dumps.push({ path, modified: info.mtimeMs });
  }
  return dumps;
}

/**
 * Deletes dumps past the newest {@link CRASH_DUMPS_KEEP} or older than
 * {@link CRASH_DUMPS_MAX_AGE_MS}, with each one's `.meta` beside it
 * (Crashpad forgets a report whose files are gone). Best effort: a file
 * that can't be read or deleted is left, and it never throws. Answers how
 * many dumps it deleted.
 */
export async function pruneCrashDumps(
  dir: string,
  now: number = Date.now(),
): Promise<number> {
  try {
    const dumps = (await findDumps(dir)).sort(
      (a, b) => b.modified - a.modified,
    );
    let deleted = 0;
    for (const [rank, dump] of dumps.entries()) {
      if (
        rank < CRASH_DUMPS_KEEP &&
        now - dump.modified <= CRASH_DUMPS_MAX_AGE_MS
      )
        continue;
      try {
        await rm(dump.path, { force: true });
        await rm(`${dump.path.slice(0, -".dmp".length)}.meta`, {
          force: true,
        });
        deleted += 1;
      } catch {
        // Held by Crashpad or another program: the next start tries again.
      }
    }
    return deleted;
  } catch {
    return 0;
  }
}

/**
 * Starts the reporter. A reporter that won't start is logged, never
 * thrown: the app runs without dumps rather than not at all.
 */
export function startCrashReporter(
  reporter: { start(options: CrashReporterStartOptions): void },
  log: (event: string) => void,
): boolean {
  try {
    reporter.start(CRASH_REPORTER_OPTIONS);
    return true;
  } catch {
    log("crash_reporter_failed");
    return false;
  }
}
