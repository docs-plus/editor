/**
 * The crash reporter (test and release strategy §4.6): dumps stay on the
 * computer. Nothing is uploaded and there is nowhere to upload to; the
 * OS's own crash reporting is left as the person set it.
 */
import { describe, expect, test } from "bun:test";

import type { CrashReporterStartOptions } from "electron";

import {
  CRASH_REPORTER_OPTIONS,
  localCrashDumpsDir,
  startCrashReporter,
} from "@/desktop/main/crash-reports";

describe("the crash reporter", () => {
  test("starts local only: no upload, no server, the OS handler kept", () => {
    expect(CRASH_REPORTER_OPTIONS).toEqual({
      uploadToServer: false,
      ignoreSystemCrashHandler: false,
    });
    expect("submitURL" in CRASH_REPORTER_OPTIONS).toBe(false);
  });

  test("starts the reporter once, with those options", () => {
    const calls: CrashReporterStartOptions[] = [];
    const events: string[] = [];
    const started = startCrashReporter(
      { start: (options) => calls.push(options) },
      (event) => events.push(event),
    );
    expect(started).toBe(true);
    expect(calls).toEqual([CRASH_REPORTER_OPTIONS]);
    expect(events).toEqual([]);
  });

  test("a reporter that won't start is logged, never thrown", () => {
    const events: string[] = [];
    const started = startCrashReporter(
      {
        start: () => {
          throw new Error("no crashpad");
        },
      },
      (event) => events.push(event),
    );
    expect(started).toBe(false);
    expect(events).toEqual(["crash_reporter_failed"]);
  });

  test("on Windows, dumps stay local beside the library, not roaming", () => {
    const env = { LOCALAPPDATA: "C:\\Users\\a\\AppData\\Local" };
    expect(localCrashDumpsDir("win32", env, false)).toBe(
      "C:\\Users\\a\\AppData\\Local\\TinyDocy\\Crashpad",
    );
    expect(localCrashDumpsDir("win32", env, true)).toBeNull();
    expect(localCrashDumpsDir("win32", {}, false)).toBeNull();
    expect(localCrashDumpsDir("darwin", env, false)).toBeNull();
    expect(localCrashDumpsDir("linux", env, false)).toBeNull();
  });
});
