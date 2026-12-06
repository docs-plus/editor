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
 */
import { win32 } from "node:path";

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
