/**
 * The crash reporter on the packaged app (test and release strategy §4.6):
 * a crash writes a minidump inside `userData` and nothing is uploaded.
 */
import { readdirSync, realpathSync } from "node:fs";
import { join, relative } from "node:path";

import { expect, test } from "@playwright/test";

import { firstPage, type Launched, launch, waitForEvent } from "./helpers";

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
