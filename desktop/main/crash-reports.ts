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
 */
import type { CrashReporterStartOptions } from "electron";

export const CRASH_REPORTER_OPTIONS = {
  uploadToServer: false,
  ignoreSystemCrashHandler: false,
} as const satisfies CrashReporterStartOptions;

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
