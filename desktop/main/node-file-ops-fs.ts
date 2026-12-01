/**
 * The real `FileOpsFs` (`file-ops.ts`): `node:fs`, Electron-free, so the
 * import, export and Restore from backup… code and their unit tests share
 * one implementation of the no-symlink, no-FIFO read and the atomic write.
 */
import { randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  opendir,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import type { FileOpsFs, FileStat } from "./file-ops";
import type { DirEntry } from "./folder-walk";

const statOf = (stat: Stats): FileStat => ({
  isFile: stat.isFile(),
  isSymbolicLink: stat.isSymbolicLink(),
  size: stat.size,
  mtimeMs: stat.mtimeMs,
  dev: stat.dev,
  ino: stat.ino,
});

/**
 * `O_NOFOLLOW`: a final symlink fails the open (ELOOP). `O_NONBLOCK`: a
 * FIFO swapped in never blocks main. Windows has neither flag; there the
 * dev/ino check against the pick still catches a swap.
 */
const READ_FLAGS =
  constants.O_RDONLY |
  (constants.O_NOFOLLOW ?? 0) |
  (constants.O_NONBLOCK ?? 0);

export const nodeFileOpsFs: FileOpsFs = {
  lstat: async (path) => statOf(await lstat(path)),
  async open(path) {
    const handle = await open(path, READ_FLAGS);
    try {
      const stat = statOf(await handle.stat());
      return {
        stat,
        async read(max) {
          const buffer = new Uint8Array(Math.min(max, stat.size + 1));
          let filled = 0;
          // Reads until the end or `max`: a file that grew since the fstat
          // fills the spare byte, and the caller refuses it.
          while (filled < buffer.length) {
            const { bytesRead } = await handle.read(
              buffer,
              filled,
              buffer.length - filled,
              filled,
            );
            if (bytesRead === 0) break;
            filled += bytesRead;
          }
          return buffer.subarray(0, filled);
        },
        close: () => handle.close(),
      };
    } catch (error) {
      await handle.close().catch(() => undefined);
      throw error;
    }
  },
  async readdir(path, max) {
    // `opendir` reads in batches, so a huge folder is read only to `max`.
    const dir = await opendir(path);
    const entries: DirEntry[] = [];
    try {
      for await (const entry of dir) {
        entries.push({
          name: entry.name,
          isFile: entry.isFile(),
          isDirectory: entry.isDirectory(),
          isSymbolicLink: entry.isSymbolicLink(),
        });
        if (entries.length >= max) break;
      }
    } finally {
      await dir.close().catch(() => undefined);
    }
    return entries;
  },
  async writeFileAtomic(path, data) {
    const temp = join(dirname(path), `.${basename(path)}.${randomUUID()}.tmp`);
    try {
      await writeFile(temp, data, { flag: "wx" });
      await rename(temp, path);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
  },
  async makeDir(path) {
    try {
      await mkdir(path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
  },
  async removeDir(path) {
    await rm(path, { recursive: true, force: true });
  },
};
