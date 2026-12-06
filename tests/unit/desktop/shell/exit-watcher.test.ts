/**
 * #430: the exit watcher, the process that ends main when `app.exit()`
 * hangs in teardown. The command is checked as data; the scripts run for
 * real: the POSIX one under a stand-in main that hangs or exits, and the
 * Windows one under PowerShell 7 (`pwsh`) when it is installed.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  armExitWatcher,
  EXIT_BACKSTOP_MS,
  type ExitWatcherCommand,
  exitWatcherCommand,
  FORCED_EXIT_LINE,
  takeForcedExits,
} from "@/desktop/main/exit-watcher";

const PARENT = join(import.meta.dir, "fixtures/exit-watcher-parent.ts");
const DELAY_MS = 400;

const dirs: string[] = [];
const pids: number[] = [];
afterEach(() => {
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function logPath(): string {
  const dir = mkdtempSync(join(tmpdir(), "tinydocy-exit-watcher-"));
  dirs.push(dir);
  return join(dir, "exit-watcher.log");
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Whether any process is left in the process group `pgid` leads. */
function groupAlive(pgid: number): boolean {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch {
    return false;
  }
}

async function until(check: () => boolean, ms: number): Promise<boolean> {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (check()) return true;
    await Bun.sleep(20);
  }
  return check();
}

const target = {
  pid: 4321,
  delayMs: EXIT_BACKSTOP_MS,
  logPath: "/data/exit-watcher.log",
  spawnedAt: new Date("2026-12-05T10:00:00.000Z"),
  env: {
    NODE_ENV: "production",
    SystemRoot: "D:\\Win",
    PATH: "/opt/evil:/usr/bin",
    HOME: "/home/x",
  } as NodeJS.ProcessEnv,
};

describe("exitWatcherCommand", () => {
  test.each(["darwin", "linux"] as const)(
    "%s: /bin/sh watching its stdin pipe, values only in its env",
    (platform) => {
      const command = exitWatcherCommand({ ...target, platform });
      expect(command.file).toBe("/bin/sh");
      expect(command.args[0]).toBe("-c");
      expect(command.args).toHaveLength(2);
      expect(command.args[1]).toContain("cat >/dev/null");
      expect(command.args[1]).toContain('kill -9 "$TINYDOCY_EXIT_PID"');
      for (const value of ["4321", "/data/exit-watcher.log"])
        expect(command.args[1]).not.toContain(value);
      expect(command.options).toMatchObject({
        detached: true,
        windowsHide: true,
        stdio: ["pipe", "ignore", "ignore"],
      });
      // Not main's PATH (or anything else of main's environment).
      expect(command.options.env as Record<string, string>).toEqual({
        PATH: "/usr/bin:/bin:/run/current-system/sw/bin",
        TINYDOCY_EXIT_PID: "4321",
        TINYDOCY_EXIT_DELAY_S: "5",
        TINYDOCY_EXIT_LOG: "/data/exit-watcher.log",
      });
      expect(
        exitWatcherCommand({ ...target, platform, delayMs: 1500 }).options.env
          ?.TINYDOCY_EXIT_DELAY_S,
      ).toBe("1.5");
    },
  );

  test("win32: System32's Windows PowerShell, reading no stdin", () => {
    const command = exitWatcherCommand({ ...target, platform: "win32" });
    expect(command.file).toBe(
      "D:\\Win\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
    );
    expect(command.args.slice(0, -1)).toEqual([
      "-NoLogo",
      "-NoProfile",
      "-NonInteractive",
      "-InputFormat",
      "None",
      "-Command",
    ]);
    const script = command.args.at(-1) ?? "";
    expect(script).toContain("Stop-Process -InputObject $p -Force");
    // main's death ends the watcher (job object): the line comes first.
    expect(script.indexOf("Add-Content")).toBeLessThan(
      script.indexOf("Stop-Process"),
    );
    // A failed log write must not end the script before the kill.
    expect(script).toMatch(/try \{ Add-Content [^}]*\} catch \{\}/);
    expect(script).not.toContain("4321");
    // Not detached: a detached powershell.exe never ran its script on the
    // Windows runners, and a child Node doesn't detach is in main's job.
    expect(command.options).toMatchObject({
      detached: false,
      windowsHide: true,
      stdio: "ignore",
    });
    expect(command.options.env).toMatchObject({
      SystemRoot: "D:\\Win",
      TINYDOCY_EXIT_PID: "4321",
      TINYDOCY_EXIT_DELAY_S: "5",
      TINYDOCY_EXIT_LOG: "/data/exit-watcher.log",
      TINYDOCY_EXIT_SPAWNED_AT: "2026-12-05T10:00:00.000Z",
    });
    // Wait-Process takes whole seconds: rounded up, at least 1.
    for (const [ms, seconds] of [
      [1500, "2"],
      [200, "1"],
    ] as const)
      expect(
        exitWatcherCommand({ ...target, platform: "win32", delayMs: ms })
          .options.env?.TINYDOCY_EXIT_DELAY_S,
      ).toBe(seconds);
    expect(
      exitWatcherCommand({
        ...target,
        platform: "win32",
        env: {} as NodeJS.ProcessEnv,
      }).file,
    ).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  });
});

describe("armExitWatcher", () => {
  test("spawns the command and unrefs the child and its stdin", () => {
    const calls: unknown[] = [];
    const unrefs: string[] = [];
    const listeners: string[] = [];
    const command = exitWatcherCommand({ ...target, platform: "linux" });
    armExitWatcher((file, args, options) => {
      calls.push([file, args, options]);
      return {
        on: ((event: string) => {
          listeners.push(event);
        }) as never,
        unref: () => unrefs.push("child"),
        stdin: { unref: () => unrefs.push("stdin") } as never,
      };
    }, command);
    expect(calls).toEqual([[command.file, command.args, command.options]]);
    expect(unrefs.sort()).toEqual(["child", "stdin"]);
    // A watcher that fails later (no shell) must not throw in main.
    expect(listeners).toContain("error");
  });

  test("a spawn that throws reaches the caller (the coordinator marks it)", () => {
    expect(() =>
      armExitWatcher(
        () => {
          throw new Error("EAGAIN");
        },
        exitWatcherCommand({ ...target, platform: "linux" }),
      ),
    ).toThrow("EAGAIN");
  });
});

describe("takeForcedExits", () => {
  test("counts the watcher's lines and clears the log", () => {
    const path = logPath();
    writeFileSync(
      path,
      `${FORCED_EXIT_LINE} 2026-12-05T10:00:00Z\n${FORCED_EXIT_LINE} 2026-12-05T11:00:00Z\n`,
    );
    expect(takeForcedExits(path)).toBe(2);
    expect(existsSync(path)).toBe(false);
    expect(takeForcedExits(path)).toBe(0);
  });
});

async function runParent(mode: "hang" | "exit", log: string) {
  const started = performance.now();
  const parent = Bun.spawn(["bun", PARENT, mode, String(DELAY_MS), log], {
    stdout: "pipe",
    stderr: "inherit",
  });
  pids.push(parent.pid);
  const reader = parent.stdout.getReader();
  let text = "";
  while (!/watcher (\d+)\n/.test(text)) {
    const { value, done } = await reader.read();
    if (done) break;
    text += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  const watcher = Number(/watcher (\d+)/.exec(text)?.[1]);
  pids.push(watcher);
  return { parent, watcher, started };
}

describe.skipIf(process.platform === "win32")(
  "the POSIX watcher, for real",
  () => {
    test("kills a main that hangs after the delay, and logs it", async () => {
      const log = logPath();
      const { parent, watcher, started } = await runParent("hang", log);
      await parent.exited;
      const took = performance.now() - started;
      expect(parent.signalCode).toBe("SIGKILL");
      expect(took).toBeGreaterThanOrEqual(DELAY_MS);
      expect(took).toBeLessThan(DELAY_MS + 3000);
      expect(await until(() => existsSync(log), 2000)).toBe(true);
      expect(readFileSync(log, "utf8")).toMatch(
        new RegExp(`^${FORCED_EXIT_LINE} \\d{4}-\\d\\d-\\d\\dT[\\d:]+Z\\n$`),
      );
      expect(await until(() => !alive(watcher), 2000)).toBe(true);
    });

    test("never kills a main that exits, and ends with it", async () => {
      const log = logPath();
      const { parent, watcher } = await runParent("exit", log);
      expect(await parent.exited).toBe(0);
      expect(parent.signalCode).toBeNull();
      // The watcher sees its pipe close and ends well before the delay,
      // its `sleep` too: on macOS a leftover child kept the Crashpad
      // handler, and the stderr it holds, alive for the delay (#456).
      expect(await until(() => !alive(watcher), DELAY_MS / 2)).toBe(true);
      expect(await until(() => !groupAlive(watcher), DELAY_MS / 2)).toBe(true);
      await Bun.sleep(DELAY_MS + 200);
      expect(existsSync(log)).toBe(false);
    });
  },
);

const pwsh = Bun.which("pwsh");

/** Runs the Windows script under `pwsh`, watching `pid`. */
function runWindowsScript(
  pid: number,
  log: string,
  spawnedAt: Date,
  delayMs = 1000,
) {
  const command: ExitWatcherCommand = exitWatcherCommand({
    platform: "win32",
    pid,
    delayMs,
    logPath: log,
    spawnedAt,
    env: process.env,
  });
  const child = spawn(pwsh as string, command.args, {
    ...command.options,
    detached: false,
  });
  return new Promise<number | null>((resolve) =>
    child.once("exit", (code) => resolve(code)),
  );
}

function dummyMain() {
  const main = Bun.spawn(["bun", "-e", "setInterval(() => {}, 1000)"]);
  pids.push(main.pid);
  return main;
}

describe.skipIf(!pwsh)("the Windows watcher's script, under pwsh", () => {
  test("stops a main that hangs, and logs it", async () => {
    const log = logPath();
    const main = dummyMain();
    const watching = runWindowsScript(
      main.pid,
      log,
      new Date(Date.now() + 1000),
    );
    await main.exited;
    expect(main.signalCode).not.toBeNull();
    expect(await watching).toBe(0);
    expect(readFileSync(log, "utf8")).toStartWith(`${FORCED_EXIT_LINE} `);
  }, 20_000);

  test("ends with a main that exits, and leaves it be", async () => {
    const log = logPath();
    const main = dummyMain();
    const watching = runWindowsScript(
      main.pid,
      log,
      new Date(Date.now() + 1000),
      5000,
    );
    // Most often inside Wait-Process by then; if pwsh is still starting,
    // it finds no process. Either way it never stops anything.
    await Bun.sleep(1500);
    main.kill("SIGTERM");
    await main.exited;
    expect(await watching).toBe(0);
    expect(existsSync(log)).toBe(false);
  }, 20_000);

  test("never touches a PID whose process started after it was spawned", async () => {
    const log = logPath();
    const main = dummyMain();
    // As if main had quit and the PID was reused by a newer process.
    const watching = runWindowsScript(main.pid, log, new Date(0));
    expect(await watching).toBe(0);
    expect(alive(main.pid)).toBe(true);
    expect(existsSync(log)).toBe(false);
  }, 20_000);
});
