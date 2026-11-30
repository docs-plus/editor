/**
 * The `StorageHost` the worker runs with: `node:fs`, `node:os` and
 * `node:path`. Bun implements these modules too, so unit tests use the same
 * host (with `now` or `isPidAlive` overridden where a test needs to).
 */

import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import type { Hasher, StorageHost } from "./engine/host";

function sha256(): Hasher {
  const hash = createHash("sha256");
  const hasher: Hasher = {
    update(data) {
      hash.update(data);
      return hasher;
    },
    digest: () => hash.digest("hex"),
  };
  return hasher;
}

function isErrno(error: unknown, code: string): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === code
  );
}

export function createNodeHost(
  overrides: Partial<StorageHost> = {},
): StorageHost {
  return {
    platform: process.platform,
    pid: process.pid,
    homeDir: homedir(),
    env: process.env,
    now: () => Date.now(),
    join: (...parts) => join(...parts),
    realpath(path) {
      try {
        return realpathSync.native(path);
      } catch {
        return path;
      }
    },
    mkdirp: (path) => {
      mkdirSync(path, { recursive: true });
    },
    exists: (path) => existsSync(path),
    list(dir) {
      try {
        return readdirSync(dir);
      } catch (error) {
        if (isErrno(error, "ENOENT")) return [];
        throw error;
      }
    },
    // Windows reports a file busy while a handle closes or Defender scans
    // it: retry briefly (at most ~60 ms) before giving up.
    remove: (path) =>
      rmSync(path, { force: true, maxRetries: 3, retryDelay: 10 }),
    // The same Windows busy window as `remove`: retry EPERM, EBUSY and
    // EACCES a few times (at most ~60 ms) before giving up.
    rename(from, to) {
      for (let attempt = 0; ; attempt++) {
        try {
          renameSync(from, to);
          return;
        } catch (error) {
          const busy = ["EPERM", "EBUSY", "EACCES"].some((code) =>
            isErrno(error, code),
          );
          if (!busy || attempt >= 3) throw error;
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
        }
      }
    },
    readText(path) {
      try {
        return readFileSync(path, "utf8");
      } catch (error) {
        if (isErrno(error, "ENOENT")) return null;
        throw error;
      }
    },
    createExclusive(path, text) {
      try {
        writeFileSync(path, text, { flag: "wx" });
        return true;
      } catch (error) {
        if (isErrno(error, "EEXIST")) return false;
        throw error;
      }
    },
    isPidAlive(pid) {
      try {
        process.kill(pid, 0);
        return true;
      } catch (error) {
        // EPERM: it exists but belongs to someone else.
        return isErrno(error, "EPERM");
      }
    },
    sha256,
    writeFileDurable(path, bytes) {
      const fd = openSync(path, "wx", 0o600);
      try {
        let written = 0;
        while (written < bytes.byteLength)
          written += writeSync(fd, bytes, written);
        // libuv's fsync is F_FULLFSYNC on macOS.
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    },
    syncDir(path) {
      if (process.platform === "win32") return;
      const fd = openSync(path, "r");
      try {
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
    },
    readBytes(path) {
      try {
        const buffer = readFileSync(path);
        return new Uint8Array(
          buffer.buffer,
          buffer.byteOffset,
          buffer.byteLength,
        );
      } catch (error) {
        if (isErrno(error, "ENOENT")) return null;
        throw error;
      }
    },
    statFile(path) {
      try {
        const stats = lstatSync(path);
        return stats.isFile()
          ? { size: stats.size, mtimeMs: stats.mtimeMs }
          : null;
      } catch (error) {
        if (isErrno(error, "ENOENT")) return null;
        throw error;
      }
    },
    ...overrides,
  };
}
