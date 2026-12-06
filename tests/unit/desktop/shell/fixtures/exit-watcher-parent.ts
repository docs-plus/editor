/**
 * A stand-in for main in `exit-watcher.test.ts` (#430): it arms the real
 * exit watcher on itself, prints the watcher's PID, then either hangs (as
 * `app.exit()` does when teardown can't join a stuck thread) or exits.
 *
 *   bun exit-watcher-parent.ts <hang|exit> <delayMs> <logPath>
 */
import { spawn } from "node:child_process";

import {
  armExitWatcher,
  exitWatcherCommand,
} from "@/desktop/main/exit-watcher";

const [mode, delayMs, logPath] = process.argv.slice(2);

armExitWatcher(
  (file, args, options) => {
    const child = spawn(file, args, options);
    process.stdout.write(`watcher ${child.pid}\n`);
    return child;
  },
  exitWatcherCommand({
    platform: process.platform,
    pid: process.pid,
    delayMs: Number(delayMs),
    logPath,
    spawnedAt: new Date(),
    env: process.env,
  }),
);

if (mode === "hang") setInterval(() => {}, 1000);
else setTimeout(() => process.exit(0), 50);
