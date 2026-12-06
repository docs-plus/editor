/**
 * The exit watcher (#430): a tiny process, outside main, that ends main if
 * `app.exit()` does not.
 *
 * `app.exit()` stops main's loop at once (`quit` and the process `exit`
 * event fire before it returns), and teardown then joins every worker
 * thread. A thread stuck in one native call (a SQLite step or checkpoint
 * in a storage worker that was terminated without being waited for) holds
 * that join forever. From then on no timer in main can fire, and
 * `process.exit()` takes the same path, so nothing in main can end it.
 *
 * The quit coordinator therefore arms this watcher just before
 * `app.exit()`, after the updater's install step (`beforeExit`, which can
 * take seconds). On the normal path storage has closed or been terminated
 * by then; on the watchdog's (6 s) it may still be running a checkpoint or
 * the daily copy, which the watcher can cut short 5 s later (SQLite's WAL
 * keeps every committed row). The watcher waits `delayMs`; if main is
 * still alive then, it kills main (SIGKILL; on Windows `Stop-Process`,
 * which calls `TerminateProcess` with -1, a non-zero code Node reports as
 * 4294967295) and appends one line to `logPath`, because main can't log
 * once it is stuck. A healthy quit ends long before that, and the watcher
 * ends with it.
 *
 * It is an OS shell, not Electron: `ELECTRON_RUN_AS_NODE` is off by the
 * `RunAsNode` fuse in every build (`electron-builder.yml`), and a
 * `utilityProcess` is killed by the same teardown it would watch.
 * - **macOS, Linux:** `/bin/sh` reads its stdin pipe, which closes when
 *   main dies, however it dies. The kill is sent only while the pipe is
 *   open, so it can never reach a reused PID. It needs `sleep` and `cat`
 *   (and `date` for the log line) from {@link WATCHER_PATH}; without them
 *   it kills nothing, and the quit goes on unwatched.
 * - **Windows:** Windows PowerShell (`System32`, never `PATH`) waits on
 *   main's process for `delayMs`, then stops that same process object. It
 *   first checks that the PID's process started before the watcher was
 *   spawned, so a PID reused after a healthy quit is never touched. It is
 *   not detached: libuv puts a child it doesn't detach in its own
 *   kill-on-close job object, which only main holds, so the child ends when
 *   main ends, so the watcher never outlives
 *   main (a detached `powershell.exe`, with no console, ran nothing on the
 *   Windows runners). The line is written before the kill for the same
 *   reason, and a failed write never stops the kill. Only cmdlets and core types, so it runs under Constrained
 *   Language Mode too. Where PowerShell is blocked (AppLocker, WDAC), the
 *   watcher never starts and the quit goes on unwatched.
 *
 * Values go through the environment, never into the script text.
 */
import type { ChildProcess, SpawnOptions } from "node:child_process";
import { readFileSync, rmSync } from "node:fs";

/**
 * After `app.exit()`, a main still alive this long is killed by the watcher.
 * Electron's ordinary teardown after `app.exit()` took up to 2.9 s on a
 * loaded Windows runner and 1.5 s on macOS (#449: 1 s killed a healthy
 * quit), while a hung join lasts forever, so waiting longer costs nothing.
 */
export const EXIT_BACKSTOP_MS = 5000;

/** The file in `userData` the watcher appends a line to when it kills main. */
export const EXIT_WATCHER_LOG = "exit-watcher.log";

/** The line the watcher appends when it kills main (then a UTC timestamp). */
export const FORCED_EXIT_LINE = "forced_exit";

/**
 * The line is written before the kill: main's death closes the pipe, and
 * the shell then stops this subshell at once, with its `sleep`: it signals
 * its whole process group (`-$$`; `detached` makes the shell its leader,
 * and a shell that leads none signals nothing). `kill $!` alone left the
 * `sleep` running out its delay after every healthy quit, and on macOS a
 * child inherits main's Mach exception port, so that `sleep` kept the
 * Crashpad handler (and the stderr it inherited) alive for 5 s (#456).
 */
const POSIX_SCRIPT = [
  '(sleep "$TINYDOCY_EXIT_DELAY_S"',
  ' && kill -0 "$TINYDOCY_EXIT_PID"',
  ` && { echo "${FORCED_EXIT_LINE} $(date -u +%Y-%m-%dT%H:%M:%SZ)" >> "$TINYDOCY_EXIT_LOG";`,
  ' kill -9 "$TINYDOCY_EXIT_PID"; }) 2>/dev/null &',
  "\ncat >/dev/null\nkill -TERM -$$ 2>/dev/null\n",
].join("");

const WINDOWS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "try { $p = Get-Process -Id ([int]$env:TINYDOCY_EXIT_PID) } catch { exit 0 }",
  "if ($p.StartTime -ge [datetime]$env:TINYDOCY_EXIT_SPAWNED_AT) { exit 0 }",
  "Wait-Process -InputObject $p -Timeout ([int]$env:TINYDOCY_EXIT_DELAY_S) -ErrorAction SilentlyContinue",
  "if ($p.HasExited) { exit 0 }",
  // A log that can't be written (read-only, full, blocked) never stops the kill.
  `try { Add-Content -LiteralPath $env:TINYDOCY_EXIT_LOG -Value ('${FORCED_EXIT_LINE} ' + (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ssZ')) } catch {}`,
  "Stop-Process -InputObject $p -Force",
].join("; ");

/**
 * The POSIX watcher's `PATH`: fixed system folders only, never main's.
 * NixOS keeps `sleep`, `cat` and `date` in `/run/current-system/sw/bin`
 * (root-owned there; on other systems no user can create it under `/run`).
 */
export const WATCHER_PATH = "/usr/bin:/bin:/run/current-system/sw/bin";

/** The watcher's own environment (Next's types make `NODE_ENV` required). */
const asEnv = (vars: Record<string, string | undefined>) =>
  vars as NodeJS.ProcessEnv;

export type ExitWatcherTarget = {
  platform: NodeJS.Platform;
  /** main's PID. */
  pid: number;
  delayMs: number;
  logPath: string;
  /** Taken just before the spawn (Windows' PID-reuse check). */
  spawnedAt: Date;
  /** main's environment (Windows PowerShell needs `SystemRoot` and its module paths). */
  env: NodeJS.ProcessEnv;
};

export type ExitWatcherCommand = {
  file: string;
  args: string[];
  options: SpawnOptions;
};

/** The watcher's command for `target`: a pure function, for the tests. */
export function exitWatcherCommand(
  target: ExitWatcherTarget,
): ExitWatcherCommand {
  const vars = {
    TINYDOCY_EXIT_PID: String(target.pid),
    // PowerShell's Wait-Process takes whole seconds; `sleep` takes fractions.
    TINYDOCY_EXIT_DELAY_S:
      target.platform === "win32"
        ? String(Math.max(1, Math.ceil(target.delayMs / 1000)))
        : String(target.delayMs / 1000),
    TINYDOCY_EXIT_LOG: target.logPath,
  };
  if (target.platform === "win32") {
    const root = target.env.SystemRoot || "C:\\Windows";
    return {
      file: `${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`,
      args: [
        "-NoLogo",
        "-NoProfile",
        "-NonInteractive",
        // PowerShell with a stdin it could read waits for it to close.
        "-InputFormat",
        "None",
        "-Command",
        WINDOWS_SCRIPT,
      ],
      options: {
        // In libuv's kill-on-close job, so it ends with main (module comment).
        detached: false,
        windowsHide: true,
        stdio: "ignore",
        env: asEnv({
          ...target.env,
          ...vars,
          TINYDOCY_EXIT_SPAWNED_AT: target.spawnedAt.toISOString(),
        }),
      },
    };
  }
  return {
    file: "/bin/sh",
    args: ["-c", POSIX_SCRIPT],
    options: {
      detached: true,
      windowsHide: true,
      // stdin is the pipe whose close means main is gone.
      stdio: ["pipe", "ignore", "ignore"],
      env: asEnv({ PATH: WATCHER_PATH, ...vars }),
    },
  };
}

export type SpawnLike = (
  file: string,
  args: string[],
  options: SpawnOptions,
) => Pick<ChildProcess, "on" | "unref" | "stdin">;

/**
 * Spawns the watcher. It never keeps main alive: the child and its stdin
 * are unref'd. Throws only when the spawn itself throws; a watcher that
 * fails later (no shell, PowerShell blocked) is ignored, and main exits as
 * it would have.
 */
export function armExitWatcher(
  spawn: SpawnLike,
  command: ExitWatcherCommand,
): void {
  const child = spawn(command.file, command.args, command.options);
  child.on("error", () => {});
  child.unref();
  (child.stdin as { unref?: () => void } | null)?.unref?.();
}

/**
 * How many quits the watcher ended since the last launch, read from
 * `logPath`, which is then removed. Never throws (0 when there is none).
 */
export function takeForcedExits(logPath: string): number {
  try {
    const lines = readFileSync(logPath, "utf8").split("\n");
    rmSync(logPath, { force: true });
    return lines.filter((line) => line.startsWith(FORCED_EXIT_LINE)).length;
  } catch {
    return 0;
  }
}
