import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import * as Y from "yjs";

import { openBunSqlite } from "@/desktop/dev/bun-sqlite-driver";
import { copyLibraryBatched } from "@/desktop/storage/engine/copy-library";
import { DAILY_KEEP, localDate } from "@/desktop/storage/engine/daily-copy";
import { IDLE_MS, type Library } from "@/desktop/storage/engine/library";
import {
  createClock,
  createTempDir,
  createTestHost,
  openTestLibrary,
  type TestClock,
} from "@/tests/helpers/storage-library";

const DAY = 24 * 60 * 60 * 1000;

let temp: ReturnType<typeof createTempDir>;
let clock: TestClock;
let library: Library;

beforeEach(() => {
  temp = createTempDir();
  clock = createClock();
  library = openTestLibrary(temp.dir, createTestHost(clock));
});
afterEach(() => {
  library.shutdown();
  temp.cleanUp();
});

function write(docId: string, text: string) {
  if (!library.isOpen(docId)) library.load(docId, "w1");
  const doc = new Y.Doc();
  doc.getText("t").insert(0, text);
  library.append(docId, "w1", {
    origin: "local",
    update: Y.encodeStateAsUpdate(doc),
  });
}

describe("daily copies (D-A6)", () => {
  test("waits for 30 s without a write", async () => {
    write(library.createDoc().id, "x");
    clock.advance(IDLE_MS - 1);
    expect((await library.runIdleJobs()).dailyCopy).toBeNull();
    clock.advance(1);
    expect((await library.runIdleJobs()).dailyCopy).toBe(
      `library-${localDate(clock.now)}.sqlite`,
    );
  });

  test("takes one copy a day and keeps the newest 7", async () => {
    const docId = library.createDoc().id;
    const taken: string[] = [];
    for (let day = 0; day < 10; day += 1) {
      write(docId, `day ${day}`);
      clock.advance(IDLE_MS);
      const first = (await library.runIdleJobs()).dailyCopy;
      expect(first).not.toBeNull();
      taken.push(localDate(clock.now));
      expect((await library.runIdleJobs()).dailyCopy).toBeNull();
      clock.advance(DAY);
    }
    expect(library.listDailyCopies()).toEqual(taken.slice(-DAILY_KEEP));
  });

  test("a copy restores one document's state as of that day", async () => {
    const docId = library.createDoc().id;
    write(docId, "before");
    clock.advance(IDLE_MS);
    await library.runIdleJobs();
    const day = localDate(clock.now);
    write(docId, "after");
    const restored = new Y.Doc();
    Y.applyUpdate(restored, library.readDailyCopy(day, docId));
    expect(restored.getText("t").toString()).toBe("before");
  });

  test("survives a leftover partial copy", async () => {
    const host = createTestHost(clock);
    host.mkdirp(host.join(temp.dir, "daily"));
    const partial = host.join(
      temp.dir,
      "daily",
      `library-${localDate(clock.now)}.sqlite.partial`,
    );
    host.createExclusive(partial, "junk");
    clock.advance(IDLE_MS);
    expect((await library.runIdleJobs()).dailyCopy).not.toBeNull();
    expect(host.exists(partial)).toBe(false);
  });

  test("refuses a malformed date", async () => {
    expect(() =>
      library.readDailyCopy("../../etc", crypto.randomUUID()),
    ).toThrow();
  });
});

describe("daily copy off the writer (begin, copy, complete or fail)", () => {
  function idle() {
    clock.advance(IDLE_MS);
  }

  test("begin waits for idle, hands out one job at a time, and nothing until it ends", async () => {
    write(library.createDoc().id, "x");
    expect(library.beginDailyCopy()).toBeNull();
    idle();
    const job = library.beginDailyCopy();
    expect(job?.partial).toEndWith(".sqlite.partial");
    expect(job?.source).toBe(library.path);
    expect(library.beginDailyCopy()).toBeNull();
  });

  test("a copy made on its own read-only connection completes like the inline one", async () => {
    const docId = library.createDoc().id;
    write(docId, "copied");
    idle();
    const job = library.beginDailyCopy();
    if (!job) throw new Error("no job");
    await copyLibraryBatched(openBunSqlite, job.source, job.partial, {
      // A timer, not setImmediate: see copy-library.test.ts's `tick`.
      yieldNow: () => new Promise((resolve) => setTimeout(resolve, 0)),
    });
    // The writer keeps committing while the copy is out.
    write(docId, " later");
    expect(library.completeDailyCopy(job)).toBe(
      `library-${localDate(clock.now)}.sqlite`,
    );
    expect(library.listDailyCopies()).toEqual([localDate(clock.now)]);
    const restored = new Y.Doc();
    Y.applyUpdate(restored, library.readDailyCopy(localDate(clock.now), docId));
    expect(restored.getText("t").toString()).toBe("copied");
    expect(library.beginDailyCopy()).toBeNull(); // done for today
  });

  test("a failed or abandoned copy leaves no partial, keeps older copies and retries", async () => {
    const docId = library.createDoc().id;
    write(docId, "day one");
    idle();
    await library.runIdleJobs();
    const kept = library.listDailyCopies();
    clock.advance(DAY);
    write(docId, " day two");
    idle();
    const job = library.beginDailyCopy();
    if (!job) throw new Error("no job");
    const host = createTestHost(clock);
    host.createExclusive(job.partial, "half a copy");
    host.createExclusive(`${job.partial}-journal`, "its rollback journal");
    library.failDailyCopy(job, "quit");
    expect(host.exists(job.partial)).toBe(false);
    expect(host.exists(`${job.partial}-journal`)).toBe(false);
    expect(library.listDailyCopies()).toEqual(kept);
    expect(library.stats().lastDailyCopyError).toBe("quit");
    expect(library.beginDailyCopy()).not.toBeNull();
  });

  test("opening the library sweeps partial copies a killed process left", async () => {
    const host = createTestHost(clock);
    library.shutdown();
    host.mkdirp(host.join(temp.dir, "daily"));
    const partial = host.join(
      temp.dir,
      "daily",
      "library-2026-11-16.sqlite.partial",
    );
    host.createExclusive(partial, "junk");
    library = openTestLibrary(temp.dir, host);
    expect(host.exists(partial)).toBe(false);
  });
});

test("a partial copy Windows won't delete yet doesn't stop the library opening", async () => {
  const host = createTestHost(clock);
  library.shutdown();
  host.mkdirp(host.join(temp.dir, "daily"));
  const partial = host.join(
    temp.dir,
    "daily",
    "library-2026-11-16.sqlite.partial",
  );
  host.createExclusive(partial, "still open elsewhere");
  const busy = createTestHost(clock, {
    remove(path) {
      if (path.endsWith(".partial"))
        throw Object.assign(new Error("EBUSY: resource busy or locked"), {
          code: "EBUSY",
        });
      host.remove(path);
    },
  });
  library = openTestLibrary(temp.dir, busy);
  expect(host.exists(partial)).toBe(true);
  library.shutdown();
  // Once the handle is gone, the next open sweeps it.
  library = openTestLibrary(temp.dir, host);
  expect(host.exists(partial)).toBe(false);
});

describe("Back up now (Settings › Storage, P2.9b)", () => {
  test("takes today's copy while busy, and again to replace it", async () => {
    const docId = library.createDoc().id;
    write(docId, "first");
    const job = library.beginBackupNow();
    expect(job?.date).toBe(localDate(clock.now));
    // One copy at a time.
    expect(library.beginBackupNow()).toBeNull();
    await copyLibraryBatched(openBunSqlite, job!.source, job!.partial, {
      yieldNow: async () => {},
    });
    library.completeDailyCopy(job!);
    write(docId, "second");
    const again = library.beginBackupNow();
    expect(again).not.toBeNull();
    await copyLibraryBatched(openBunSqlite, again!.source, again!.partial, {
      yieldNow: async () => {},
    });
    library.completeDailyCopy(again!);
    expect(library.listDailyCopies()).toEqual([localDate(clock.now)]);
    const restored = new Y.Doc();
    Y.applyUpdate(restored, library.readDailyCopy(localDate(clock.now), docId));
    // Both writes are in today's replaced copy (their order is Yjs's).
    const text = restored.getText("t").toString();
    expect(text).toHaveLength("firstsecond".length);
    expect(text).toContain("first");
    expect(text).toContain("second");
    expect(library.stats().lastDailyCopy).toBe(localDate(clock.now));
  });
});

describe("Back up now keeps today's first snapshot (#216 review)", () => {
  test("the day's first copy survives as .prev, and is pruned with its day", async () => {
    const docId = library.createDoc().id;
    write(docId, "morning");
    clock.advance(IDLE_MS);
    await library.runIdleJobs();
    const day = localDate(clock.now);
    write(docId, " afternoon");
    const job = library.beginBackupNow();
    await copyLibraryBatched(openBunSqlite, job!.source, job!.partial, {
      yieldNow: async () => {},
    });
    library.completeDailyCopy(job!);
    const folder = join(temp.dir, "daily");
    expect(readdirSync(folder).sort()).toEqual([
      `library-${day}.prev.sqlite`,
      `library-${day}.sqlite`,
    ]);
    // The restore list still shows one entry a day.
    expect(library.listDailyCopies()).toEqual([day]);
    // Another Back up now keeps the day's FIRST copy as .prev (#216 review).
    const first = readFileSync(join(folder, `library-${day}.prev.sqlite`));
    write(docId, " evening");
    const again = library.beginBackupNow();
    await copyLibraryBatched(openBunSqlite, again!.source, again!.partial, {
      yieldNow: async () => {},
    });
    library.completeDailyCopy(again!);
    expect(
      readFileSync(join(folder, `library-${day}.prev.sqlite`)).equals(first),
    ).toBe(true);
    expect(readdirSync(folder).sort()).toEqual([
      `library-${day}.prev.sqlite`,
      `library-${day}.sqlite`,
    ]);
    // A week later the day and its .prev go together.
    for (let i = 0; i < DAILY_KEEP; i += 1) {
      clock.advance(DAY);
      write(docId, ` day ${i}`);
      clock.advance(IDLE_MS);
      await library.runIdleJobs();
    }
    expect(readdirSync(folder).some((file) => file.includes(day))).toBe(false);
  });
});

describe("meta('prefs') (P2.9b)", () => {
  test("reads null until written, then what was written", () => {
    expect(library.readPrefs()).toBeNull();
    library.writePrefs('{"v":1,"zoom":125}');
    expect(library.readPrefs()).toBe('{"v":1,"zoom":125}');
  });

  test("refuses an oversized payload", () => {
    expect(() => library.writePrefs("x".repeat(16 * 1024 + 1))).toThrow();
  });
});
