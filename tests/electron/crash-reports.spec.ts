/**
 * The crash reporter on the packaged app (test and release strategy §4.6):
 * a crash writes a minidump inside `userData` (on Windows, the local
 * `%LOCALAPPDATA%\TinyDocy\Crashpad`) and nothing is uploaded; each start
 * keeps only the newest 10 dumps, none older than 30 days.
 */
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { expect, test } from "@playwright/test";

import {
  firstPage,
  type Launched,
  launch,
  newUserData,
  waitForEvent,
} from "./helpers";

let current: Launched | null = null;
test.afterEach(async () => {
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  await launched.app.close().catch(() => undefined);
});

/** Every `.dmp` file under `dir`, at any depth. */
function minidumps(dir: string): string[] {
  try {
    return readdirSync(dir, { recursive: true, encoding: "utf8" })
      .filter((name) => name.endsWith(".dmp"))
      .map((name) => join(dir, name));
  } catch {
    return [];
  }
}

test("a window's crash leaves a minidump in userData, never uploaded", async () => {
  current = await launch();
  const { app, userData } = current;
  await firstPage(app);

  const reporter = await app.evaluate(({ app, crashReporter }) => ({
    uploads: crashReporter.getUploadToServer(),
    dumps: app.getPath("crashDumps"),
  }));
  expect(reporter.uploads).toBe(false);
  const dumps = realpathSync(reporter.dumps);
  expect(relative(realpathSync(userData), dumps).startsWith("..")).toBe(false);
  expect(minidumps(dumps)).toEqual([]);

  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.webContents.forcefullyCrashRenderer();
  });
  await waitForEvent(app, "renderer_gone");
  await expect
    .poll(() => minidumps(dumps).length, { timeout: 15_000 })
    .toBeGreaterThan(0);
});

test("each start keeps the newest ten dumps, none older than 30 days", async () => {
  const userData = newUserData();
  // Crashpad's folders, as an earlier run would have left them.
  const day = 24 * 60 * 60 * 1000;
  const seed = (sub: string, name: string, daysAgo: number) => {
    const dir = join(userData, "Crashpad", sub);
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `${name}.dmp`);
    writeFileSync(path, "MDMP");
    const when = new Date(Date.now() - daysAgo * day);
    utimesSync(path, when, when);
  };
  for (let i = 0; i < 11; i++) seed("completed", `recent-${i}`, i);
  seed("pending", "old", 40);
  current = await launch({ userData });
  await firstPage(current.app);
  const event = await waitForEvent(current.app, "crash_dumps_pruned");
  expect(event.count).toBe(2);
  const left = minidumps(join(userData, "Crashpad")).map((path) =>
    relative(userData, path),
  );
  expect(left).toHaveLength(10);
  expect(left.some((path) => path.includes("old"))).toBe(false);
  expect(left.some((path) => path.includes("recent-10"))).toBe(false);
});

test("on Windows, a crash's dump stays local, beside the library (#456 review)", async () => {
  test.skip(process.platform !== "win32", "Windows only");
  // A first launch: nothing under LOCALAPPDATA yet.
  const localAppData = mkdtempSync(join(tmpdir(), "tinydocy-local-"));
  current = await launch({
    env: {
      LOCALAPPDATA: localAppData,
      TINYDOCY_TEST_LOCAL_CRASH_DUMPS: "1",
    },
  });
  const { app, userData } = current;
  await firstPage(app);
  const expected = join(localAppData, "TinyDocy", "Crashpad");
  expect(
    realpathSync(await app.evaluate(({ app }) => app.getPath("crashDumps"))),
  ).toBe(realpathSync(expected));

  await app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0]?.webContents.forcefullyCrashRenderer();
  });
  await waitForEvent(app, "renderer_gone");
  await expect
    .poll(() => minidumps(expected).length, { timeout: 15_000 })
    .toBeGreaterThan(0);
  // Not in the roaming userData's Crashpad.
  expect(minidumps(join(userData, "Crashpad"))).toEqual([]);
});
