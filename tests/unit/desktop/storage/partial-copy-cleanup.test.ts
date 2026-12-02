/**
 * #223: a daily copy that is killed or terminated mid-transaction leaves its
 * partial file and SQLite's rollback journal next to it. Nothing may be left
 * behind for good, and the next copy must start from a clean file.
 *
 * The real kill runs on this OS; the Windows cases (a file that can't be
 * deleted while a handle is open, `\` paths) run on a host that behaves like
 * Windows: `path.win32` joins and EBUSY for a held file.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync } from "node:fs";
import { join, win32 } from "node:path";

import * as Y from "yjs";

import { openBunSqlite } from "@/desktop/dev/bun-sqlite-driver";
import { removePartialUntil } from "@/desktop/storage/copy-stop";
import {
  DAILY_COPY_BLOCKED,
  DAILY_DIR,
  localDate,
  partialCopyFiles,
  planDailyCopy,
  sweepPartialCopies,
} from "@/desktop/storage/engine/daily-copy";
import type { StorageHost } from "@/desktop/storage/engine/host";
import { IDLE_MS } from "@/desktop/storage/engine/library";
import {
  crash,
  createClock,
  createTempDir,
  createTestHost,
  openTestLibrary,
  type TestClock,
} from "@/tests/helpers/storage-library";

const ROOT = join(import.meta.dir, "../../../..");
const CHILD = join(import.meta.dir, "fixtures/copy-kill-child.ts");

const busy = (path: string) =>
  Object.assign(new Error(`EBUSY: resource busy or locked, unlink '${path}'`), {
    code: "EBUSY",
  });

describe("a copy killed mid-transaction (real SIGKILL)", () => {
  let temp: ReturnType<typeof createTempDir>;
  let clock: TestClock;

  beforeEach(() => {
    temp = createTempDir("tinydocy-copy-kill-");
    clock = createClock();
  });
  afterEach(() => temp.cleanUp());

  test("leaves a journal that the next open sweeps, and the next copy is whole", async () => {
    const host = createTestHost(clock);
    let library = openTestLibrary(temp.dir, host);
    const docId = library.createDoc().id;
    library.load(docId, "w1");
    const doc = new Y.Doc();
    doc.getText("t").insert(0, "kept");
    library.append(docId, "w1", {
      origin: "local",
      update: Y.encodeStateAsUpdate(doc),
    });
    clock.advance(IDLE_MS);
    const job = library.beginDailyCopy();
    if (!job) throw new Error("no job");

    const child = Bun.spawn({
      cmd: [process.execPath, CHILD, job.source, job.partial],
      cwd: ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    let seen = "";
    for await (const chunk of child.stdout) {
      seen += new TextDecoder().decode(chunk);
      if (seen.includes("JOURNAL")) break;
    }
    child.kill("SIGKILL");
    await child.exited;
    if (!seen.includes("JOURNAL"))
      throw new Error(
        `no journal: ${seen} ${await new Response(child.stderr).text()}`,
      );

    // What the kill left: the partial and its journal, under today's name.
    const daily = join(temp.dir, DAILY_DIR);
    const name = `library-${localDate(clock.now)}.sqlite`;
    expect(readdirSync(daily).sort()).toEqual([
      `${name}.partial`,
      `${name}.partial-journal`,
    ]);

    // The process died with it: the next open sweeps both…
    crash(library);
    library = openTestLibrary(temp.dir, host);
    expect(readdirSync(daily)).toEqual([]);

    // …and the same day's copy, retried, is complete and readable.
    clock.advance(IDLE_MS);
    const { dailyCopy } = await library.runIdleJobs();
    expect(dailyCopy).toBe(name);
    expect(readdirSync(daily)).toEqual([name]);
    const restored = new Y.Doc();
    Y.applyUpdate(restored, library.readDailyCopy(localDate(clock.now), docId));
    expect(restored.getText("t").toString()).toBe("kept");
    library.shutdown();
  });
});

/**
 * A daily folder as Windows keeps it: `\` paths, and a file whose handle is
 * still open (a copy thread a quit terminated mid-call) can't be deleted.
 */
function windowsFolder(clock: TestClock) {
  const dir = "C:\\Users\\Ada\\AppData\\Roaming\\TinyDocy";
  const folder = win32.join(dir, DAILY_DIR);
  const files = new Set<string>();
  const held = new Set<string>();
  const removed: string[] = [];
  const host: StorageHost = createTestHost(clock, {
    platform: "win32",
    join: (...parts) => win32.join(...parts),
    mkdirp: () => {},
    exists: (path) => files.has(path),
    list: (path) =>
      [...files]
        .filter((file) => win32.dirname(file) === path)
        .map((file) => win32.basename(file)),
    remove: (path) => {
      if (held.has(path)) throw busy(path);
      files.delete(path);
      removed.push(win32.basename(path));
    },
  });
  return { dir, folder, files, held, removed, host };
}

function metaDb() {
  const db = openBunSqlite(":memory:", { readOnly: false });
  db.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)");
  return db;
}

describe("a held leftover blocking today's copy", () => {
  let temp: ReturnType<typeof createTempDir>;
  let clock: TestClock;

  beforeEach(() => {
    temp = createTempDir("tinydocy-copy-blocked-");
    clock = createClock();
  });
  afterEach(() => temp.cleanUp());

  test("shows as the copy's error, not a quietly ageing last copy, until it goes", () => {
    const held = new Set<string>();
    const real = createTestHost(clock);
    const host = createTestHost(clock, {
      remove: (path) => {
        if (held.has(path)) throw busy(path);
        real.remove(path);
      },
    });
    const library = openTestLibrary(temp.dir, host);
    clock.advance(IDLE_MS);
    host.mkdirp(host.join(temp.dir, DAILY_DIR));
    const partial = host.join(
      temp.dir,
      DAILY_DIR,
      `library-${localDate(clock.now)}.sqlite.partial`,
    );
    host.createExclusive(partial, "a terminated thread's copy");
    held.add(partial);
    expect(library.beginDailyCopy()).toBeNull();
    expect(library.stats().lastDailyCopyError).toBe(DAILY_COPY_BLOCKED);
    expect(library.beginBackupNow()).toBeNull();
    held.delete(partial);
    const job = library.beginDailyCopy();
    expect(job?.partial).toBe(partial);
    if (job) library.failDailyCopy(job, "quit");
    library.shutdown();
  });
});

describe("on Windows (simulated)", () => {
  const clock = createClock();
  const today = `library-${localDate(clock.now)}.sqlite`;

  test("the sweep deletes partials and journals, each database before its journal", () => {
    const { dir, folder, files, removed, host } = windowsFolder(clock);
    for (const name of [
      "library-2026-11-15.sqlite",
      "library-2026-11-16.sqlite.partial-journal",
      "library-2026-11-16.sqlite.partial",
      `${today}.partial-journal`,
    ])
      files.add(win32.join(folder, name));
    sweepPartialCopies(host, dir);
    expect(removed).toEqual([
      "library-2026-11-16.sqlite.partial",
      "library-2026-11-16.sqlite.partial-journal",
      `${today}.partial-journal`,
    ]);
    expect([...files]).toEqual([
      `${folder}\\library-2026-11-15.sqlite`, // a real copy stays
    ]);
  });

  test("the sweep keeps a journal while its database is still held", () => {
    const { dir, folder, files, held, removed, host } = windowsFolder(clock);
    const [partial, journal] = partialCopyFiles(
      win32.join(folder, `${today}.partial`),
    );
    files.add(partial);
    files.add(journal);
    held.add(partial);
    sweepPartialCopies(host, dir);
    expect(removed).toEqual([]);
    expect(files).toEqual(new Set([partial, journal]));
  });

  test("no copy starts over a partial or journal that is still held, and one does once they go", () => {
    const { dir, folder, files, held, host } = windowsFolder(clock);
    const db = metaDb();
    const [partial, journal] = partialCopyFiles(
      win32.join(folder, `${today}.partial`),
    );
    for (const stuck of [partial, journal]) {
      files.add(stuck);
      held.add(stuck);
      expect(planDailyCopy(db, host, dir, "library.sqlite", clock.now)).toEqual(
        { blocked: true, date: localDate(clock.now) },
      );
      held.delete(stuck);
    }
    const job = planDailyCopy(db, host, dir, "library.sqlite", clock.now);
    expect(job).toMatchObject({
      partial: `${folder}\\${today}.partial`,
      target: `${folder}\\${today}`,
    });
    expect(files.size).toBe(0);
    db.close();
  });

  test("the quit's release deletes the partial, then its journal, retrying while busy", async () => {
    const folder = "C:\\Users\\Ada\\AppData\\Roaming\\TinyDocy\\daily";
    const [partial, journal] = partialCopyFiles(
      win32.join(folder, `${today}.partial`),
    );
    const files = new Set([partial, journal]);
    // The terminated thread's handles close 2 attempts in, on each file.
    const attempts = new Map<string, number>();
    const deleted: string[] = [];
    const remove = async (path: string) => {
      const tries = (attempts.get(path) ?? 0) + 1;
      attempts.set(path, tries);
      if (tries <= 2) throw busy(path);
      files.delete(path);
      deleted.push(path);
    };
    let t = 0;
    const now = () => (t += 10);
    expect(await removePartialUntil(partial, 1000, { now, remove })).toBe(true);
    expect(files.size).toBe(0);
    expect(deleted).toEqual([partial, journal]);
    expect(attempts.get(journal)).toBe(3);
  });

  test("a partial held past the deadline keeps its journal for the next open", async () => {
    const folder = "C:\\Users\\Ada\\AppData\\Roaming\\TinyDocy\\daily";
    const [partial, journal] = partialCopyFiles(
      win32.join(folder, `${today}.partial`),
    );
    const tried: string[] = [];
    let t = 0;
    const removed = await removePartialUntil(partial, 100, {
      now: () => (t += 30),
      remove: async (path) => {
        tried.push(path);
        throw busy(path);
      },
    });
    expect(removed).toBe(false);
    expect(tried).not.toContain(journal);
  });
});
