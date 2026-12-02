/**
 * #223's killed copy: runs the batched daily copy on `bun:sqlite` from
 * `source` into `partial`, prints `JOURNAL` at the first yield where the
 * copy's rollback journal exists (its transaction is open), then stops dead
 * and waits to be SIGKILLed, as a crash or a terminate mid-copy would.
 *
 *   bun copy-kill-child.ts <source> <partial>
 */
import { existsSync, writeSync } from "node:fs";

import { openBunSqlite } from "@/desktop/dev/bun-sqlite-driver";
import { copyLibraryBatched } from "@/desktop/storage/engine/copy-library";
import { partialCopyFiles } from "@/desktop/storage/engine/daily-copy";

const [source, partial] = process.argv.slice(2);
const [, journal] = partialCopyFiles(partial);

function hang(): never {
  const cell = new Int32Array(new SharedArrayBuffer(4));
  for (;;) Atomics.wait(cell, 0, 0);
}

await copyLibraryBatched(openBunSqlite, source, partial, {
  batchRows: 1,
  yieldNow: async () => {
    if (!existsSync(journal)) return;
    writeSync(1, "JOURNAL\n");
    hang();
  },
});
writeSync(1, "FINISHED\n");
