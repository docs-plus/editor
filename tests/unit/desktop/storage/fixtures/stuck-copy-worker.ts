/**
 * A stand-in copy thread for `stuck-copy-quit.test.ts` (#223): it creates
 * the partial file and its rollback journal and holds them open, the way
 * the real copy's connection does mid-transaction, then sits in one native
 * call for {@link STUCK_MS} that neither a stop message nor `terminate()`
 * can interrupt (a slow write, `integrity_check` or the `COMMIT` fsync on a
 * loaded Windows disk).
 */
import { spawnSync } from "node:child_process";
import { openSync, writeSync } from "node:fs";
import { workerData } from "node:worker_threads";

import { writeCopyStep } from "@/desktop/storage/copy-stop";
import type { CopyWorkerData } from "@/desktop/storage/copy-worker";

import { STUCK_MS } from "./stuck-copy";

const { partial, progress } = workerData as CopyWorkerData;
const fd = openSync(partial, "w");
writeSync(fd, "half a copy");
const journal = openSync(`${partial}-journal`, "w");
writeSync(journal, "its rollback journal");
if (progress) writeCopyStep(progress, "integrity");
// A child process the thread waits for natively: the event loop can't run.
spawnSync(process.execPath, ["-e", `await Bun.sleep(${STUCK_MS})`]);
