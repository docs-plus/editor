/**
 * The real {@link BackupFs}: `node:fs/promises`. A write goes to a temp file
 * beside its target (`wx`, so never through an existing link), is synced,
 * then renamed over the target, which replaces a link rather than writing
 * through it. Reads refuse links and anything but a regular file.
 */
import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  readdir,
  rename,
  rm,
  rmdir,
  stat,
} from "node:fs/promises";
import { dirname, join } from "node:path";

import type { BackupFs } from "./doc-files";

/** Temp files are `.tdy-<uuid>.tmp` (the mirror sweeps leftovers). */
export const TEMP_PREFIX = ".tdy-";
export const TEMP_FILE =
  /^\.tdy-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;

const READ_FLAGS =
  constants.O_RDONLY |
  (constants.O_NOFOLLOW ?? 0) |
  (constants.O_NONBLOCK ?? 0);

export const nodeBackupFs: BackupFs = {
  async mkdir(path) {
    await mkdir(path, { recursive: true });
  },
  async makeDir(path) {
    await mkdir(path);
  },
  async removeEmptyDir(path) {
    await rmdir(path);
  },
  async isDirectory(path) {
    try {
      return (await stat(path)).isDirectory();
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return false;
      throw error;
    }
  },
  async list(path) {
    try {
      return await readdir(path);
    } catch (error) {
      const code = (error as { code?: string }).code;
      if (code === "ENOENT" || code === "ENOTDIR") return [];
      throw error;
    }
  },
  async readText(path, max) {
    let handle: Awaited<ReturnType<typeof open>>;
    try {
      handle = await open(path, READ_FLAGS);
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return null;
      throw error;
    }
    try {
      const info = await handle.stat();
      if (!info.isFile() || info.size > max) return null;
      const buffer = Buffer.alloc(info.size);
      let filled = 0;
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
      return buffer.subarray(0, filled).toString("utf8");
    } finally {
      await handle.close().catch(() => undefined);
    }
  },
  async writeAtomic(path, data) {
    // Short and independent of the target's name, which may already use
    // the 255-byte name limit (a long or CJK title).
    const temp = join(dirname(path), `${TEMP_PREFIX}${randomUUID()}.tmp`);
    try {
      const handle = await open(temp, "wx");
      try {
        await handle.writeFile(data);
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temp, path);
    } catch (error) {
      await rm(temp, { force: true }).catch(() => undefined);
      throw error;
    }
  },
  async rename(from, to) {
    // Only a regular file of ours moves; a link someone put there stays.
    const info = await lstat(from);
    if (!info.isFile()) return;
    await rename(from, to);
  },
  async kind(path) {
    try {
      const info = await lstat(path);
      if (info.isSymbolicLink()) return "link";
      return info.isDirectory() ? "directory" : "other";
    } catch (error) {
      if ((error as { code?: string }).code === "ENOENT") return "missing";
      throw error;
    }
  },
  async remove(path) {
    try {
      const info = await lstat(path);
      if (info.isDirectory()) return;
    } catch {
      return;
    }
    await rm(path, { force: true });
  },
};
