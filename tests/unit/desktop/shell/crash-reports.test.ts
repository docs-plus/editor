/**
 * The crash reporter (test and release strategy §4.6): dumps stay on the
 * computer. Nothing is uploaded and there is nowhere to upload to; the
 * OS's own crash reporting is left as the person set it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { CrashReporterStartOptions } from "electron";

import {
  CRASH_DUMPS_KEEP,
  CRASH_DUMPS_MAX_AGE_MS,
  CRASH_REPORTER_OPTIONS,
  localCrashDumpsDir,
  pruneCrashDumps,
  setCrashDumpsDir,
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

describe("the Windows dumps folder (#456 review)", () => {
  test("is made with its parents before Crashpad is pointed at it", () => {
    const calls: string[] = [];
    const ok = setCrashDumpsDir(
      "C:\\L\\TinyDocy\\Crashpad",
      { setPath: (_name, path) => calls.push(`setPath ${path}`) },
      (event) => calls.push(event),
      (dir) => calls.push(`mkdir ${dir}`),
    );
    expect(ok).toBe(true);
    expect(calls).toEqual([
      "mkdir C:\\L\\TinyDocy\\Crashpad",
      "setPath C:\\L\\TinyDocy\\Crashpad",
    ]);
  });

  test("one that can't be made keeps Electron's default, logged", () => {
    const calls: string[] = [];
    const ok = setCrashDumpsDir(
      "C:\\L\\TinyDocy\\Crashpad",
      { setPath: () => calls.push("setPath") },
      (event) => calls.push(event),
      () => {
        throw new Error("EACCES");
      },
    );
    expect(ok).toBe(false);
    expect(calls).toEqual(["crash_dumps_dir_failed"]);
  });

  test("the real folder is made with its parents", () => {
    const base = mkdtempSync(join(tmpdir(), "crash-dir-"));
    const dir = join(base, "TinyDocy", "Crashpad");
    let set = "";
    expect(
      setCrashDumpsDir(dir, { setPath: (_n, path) => (set = path) }, () => {}),
    ).toBe(true);
    expect(existsSync(dir)).toBe(true);
    expect(set).toBe(dir);
    rmSync(base, { recursive: true, force: true });
  });
});

describe("pruning dumps (#456 review: retention)", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const NOW = Date.UTC(2026, 11, 6);
  let base = "";
  afterEach(() => {
    if (base) rmSync(base, { recursive: true, force: true });
    base = "";
  });

  /** A dump (and its `.meta`) in `sub`, last changed `daysAgo` before NOW. */
  function dump(sub: string, name: string, daysAgo: number) {
    const dir = join(base, sub);
    mkdirSync(dir, { recursive: true });
    const when = new Date(NOW - daysAgo * DAY);
    for (const ext of [".dmp", ".meta"]) {
      const path = join(dir, `${name}${ext}`);
      writeFileSync(path, "x");
      utimesSync(path, when, when);
    }
  }
  const left = (sub: string) =>
    existsSync(join(base, sub)) ? readdirSync(join(base, sub)).sort() : [];

  test("keeps the newest ten across folders and deletes the rest with their .meta", async () => {
    base = mkdtempSync(join(tmpdir(), "crash-prune-"));
    for (let i = 0; i < 8; i++) dump("completed", `c${i}`, i);
    for (let i = 0; i < 4; i++) dump("pending", `p${i}`, 8 + i);
    expect(await pruneCrashDumps(base, NOW)).toBe(2);
    expect(CRASH_DUMPS_KEEP).toBe(10);
    expect(left("completed")).toHaveLength(16);
    // The two oldest (p2, p3) went, with their .meta.
    expect(left("pending")).toEqual(["p0.dmp", "p0.meta", "p1.dmp", "p1.meta"]);
  });

  test("deletes any dump older than 30 days, even under ten", async () => {
    base = mkdtempSync(join(tmpdir(), "crash-prune-"));
    dump("completed", "new", 1);
    dump("completed", "old", 31);
    dump("reports", "win-old", 45);
    expect(CRASH_DUMPS_MAX_AGE_MS).toBe(30 * DAY);
    expect(await pruneCrashDumps(base, NOW)).toBe(2);
    expect(left("completed")).toEqual(["new.dmp", "new.meta"]);
    expect(left("reports")).toEqual([]);
  });

  test("a missing folder is nothing to do, never an error", async () => {
    expect(await pruneCrashDumps(join(tmpdir(), "no-such-crashpad"), NOW)).toBe(
      0,
    );
  });
});
