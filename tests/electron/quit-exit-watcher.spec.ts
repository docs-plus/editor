/**
 * #430 regression: `app.exit()` can't end the process while teardown joins
 * a worker thread stuck in one native call (a storage worker terminated in
 * a SQLite step or checkpoint). Main's timers are gone by then, so the exit
 * watcher, a process outside main, must end it.
 *
 * `TINYDOCY_TEST_STRANDED_THREAD=1` (a test hook) recreates that: once
 * storage has shut down, quit leaves a thread inside a SQLite query that
 * takes minutes, terminated and not waited for. Without the watcher the
 * app is still running when this spec gives up (the reviewer's probe on
 * Electron 45.3.2 saw it alive at 12.8 s).
 *
 * The watcher must also wait for the updater's install step (`beforeExit`),
 * which can block main for seconds (an AppImage install copies the new
 * image and runs it). `TINYDOCY_TEST_SLOW_BEFORE_EXIT_MS` (a test hook)
 * blocks it 1 s past `EXIT_BACKSTOP_MS`: the quit must still end on its
 * own, with code 0.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "@playwright/test";

import { EXIT_BACKSTOP_MS } from "../../desktop/main/exit-watcher";
import { firstPage, type Launched, launch, parseEvents } from "./helpers";

/** The quit coordinator's watchdog (`WATCHDOG_MS`): 3 s flush + 2 s shutdown + 1 s. */
const QUIT_BUDGET_MS = 6000;
/** A Windows PowerShell watcher starts in about a second on a cold runner. */
const WATCHER_START_MS = 3000;
/**
 * Longer than a watcher's start plus `EXIT_BACKSTOP_MS`, by a margin: a
 * watcher armed before `beforeExit` would kill main during it, even one
 * that took `WATCHER_START_MS` to start (PowerShell on a cold runner).
 */
const SLOW_BEFORE_EXIT_MS = EXIT_BACKSTOP_MS + WATCHER_START_MS + 1000;
/** Without the watcher the app is still running when this gives up. */
const HUNG_AFTER_MS = QUIT_BUDGET_MS + EXIT_BACKSTOP_MS + 9000;

let current: Launched | null = null;

test.afterEach(async () => {
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  const proc = launched.app.process();
  // On Windows Playwright's process is main's parent, not main: killing it
  // alone leaves a hung main behind, holding Playwright's stdio open.
  if (process.platform === "win32" && typeof proc.pid === "number")
    Bun.spawnSync(["taskkill", "/PID", String(proc.pid), "/T", "/F"]);
  else proc.kill("SIGKILL");
  await launched.exited;
});

test("#430: a thread teardown can't join is ended by the exit watcher", async () => {
  current = await launch({ env: { TINYDOCY_TEST_STRANDED_THREAD: "1" } });
  const { app, stdout, exited, userData } = current;
  await firstPage(app);

  const started = Date.now();
  await app.evaluate(({ app: electronApp }) => {
    setTimeout(() => electronApp.quit(), 0);
  });
  const code = await Promise.race([
    exited,
    new Promise<"hung">((resolve) =>
      setTimeout(() => resolve("hung"), HUNG_AFTER_MS),
    ),
  ]);
  const wallMs = Date.now() - started;
  const marks = parseEvents(stdout).filter((e) =>
    ["quit_start", "storage_closed", "exit"].includes(String(e.event)),
  );
  console.log(
    `[quit-watcher] ${process.platform} wall ${wallMs} ms, code ${code}`,
    JSON.stringify(marks),
  );

  expect(code).not.toBe("hung");
  // Killed, not exited: SIGKILL (no code) on macOS and Linux; on Windows
  // TerminateProcess, and the code is that of main's parent (255 on CI).
  expect(code).not.toBe(0);
  expect(wallMs).toBeLessThan(
    QUIT_BUDGET_MS + EXIT_BACKSTOP_MS + WATCHER_START_MS,
  );
  expect(marks.map((m) => m.event)).toEqual([
    "quit_start",
    "storage_closed",
    "exit",
  ]);
  expect(marks.at(-1)?.watcher).toBe("spawned");
  // main can't log once it is stuck; the watcher leaves the trace.
  const log = join(userData, "exit-watcher.log");
  expect(existsSync(log)).toBe(true);
  expect(readFileSync(log, "utf8")).toMatch(/^forced_exit \S+Z\r?\n$/);
});

test("#430: the exit watcher is armed only after a slow beforeExit", async () => {
  current = await launch({
    env: { TINYDOCY_TEST_SLOW_BEFORE_EXIT_MS: String(SLOW_BEFORE_EXIT_MS) },
  });
  const { app, stdout, exited, userData } = current;
  await firstPage(app);

  const started = Date.now();
  await app.evaluate(({ app: electronApp }) => {
    setTimeout(() => electronApp.quit(), 0);
  });
  const code = await Promise.race([
    exited,
    new Promise<"hung">((resolve) =>
      setTimeout(() => resolve("hung"), HUNG_AFTER_MS),
    ),
  ]);
  const wallMs = Date.now() - started;
  const exit = parseEvents(stdout).find((e) => e.event === "exit");
  console.log(
    `[quit-watcher-slow] ${process.platform} wall ${wallMs} ms, code ${code}`,
    JSON.stringify(exit),
  );

  // A watcher armed before beforeExit would kill main during it (no code).
  expect(code).toBe(0);
  expect(wallMs).toBeGreaterThanOrEqual(SLOW_BEFORE_EXIT_MS);
  expect(exit?.watcher).toBe("spawned");
  expect(existsSync(join(userData, "exit-watcher.log"))).toBe(false);
});
