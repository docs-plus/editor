import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import {
  bootstrapDocumentActivityTable,
  upsertDocumentActivity,
} from "@/lib/security/activity-store";
import { closeDocumentSoftly } from "@/lib/security/closed-documents";
import {
  PURGE_KEEP_MAX,
  parsePurgeKeepDocuments,
} from "@/lib/security/purge-keep";
import { shareDocumentName } from "@/lib/sharing/share-name";
import {
  bootstrapSharesTable,
  getShare,
  recordShareStored,
} from "@/lib/sharing/share-store";
import {
  backupDatabase,
  consumeDeployMarker,
  DEPLOY_MARKER_NAME,
  FIRST_BACKUP_NAME,
  PURGE_BACKUP_RETENTION_DAYS,
  parsePurgeMode,
  previewRetentionPurge,
  readPurgeKeepList,
  runRetentionPurge,
} from "@/scripts/purge-retention";
import { seedShare } from "@/tests/helpers/share-db";

const DAY = 24 * 60 * 60 * 1000;
const STALE = "44444444-4444-4444-4444-444444444444";
const FRESH = "55555555-5555-5555-5555-555555555555";

/** A database with one stale document, one fresh one and the playground. */
function seed(target: Database): void {
  target.exec("CREATE TABLE documents (name TEXT PRIMARY KEY, data BLOB)");
  bootstrapDocumentActivityTable(target);
  const insert = target.prepare(
    "INSERT INTO documents (name, data) VALUES (?, ?)",
  );
  for (const name of ["playground", STALE, FRESH]) {
    insert.run(name, Buffer.from("{}"));
  }
  upsertDocumentActivity(target, "playground", 10, 0);
  upsertDocumentActivity(target, STALE, 10, 0);
  upsertDocumentActivity(target, FRESH, 10, 40 * DAY);
}

const documentNames = (target: Database) =>
  (
    target.prepare("SELECT name FROM documents ORDER BY name").all() as Array<{
      name: string;
    }>
  ).map((row) => row.name);

let db: Database;
describe("runRetentionPurge", () => {
  afterEach(() => {
    db?.close();
  });

  it("purges stale non-system documents based on cutoff", () => {
    db = new Database(":memory:");
    db.exec(`
      CREATE TABLE documents (
        name TEXT PRIMARY KEY,
        data BLOB
      )
    `);
    bootstrapDocumentActivityTable(db);

    const insertDoc = db.prepare(
      "INSERT INTO documents (name, data) VALUES (?, ?)",
    );
    insertDoc.run("playground", Buffer.from("{}"));
    insertDoc.run("11111111-1111-1111-1111-111111111111", Buffer.from("{}"));
    insertDoc.run("22222222-2222-2222-2222-222222222222", Buffer.from("{}"));

    upsertDocumentActivity(db, "playground", 10, 1_000);
    upsertDocumentActivity(
      db,
      "11111111-1111-1111-1111-111111111111",
      10,
      1_000,
    );
    upsertDocumentActivity(
      db,
      "22222222-2222-2222-2222-222222222222",
      10,
      100_000,
    );

    const result = runRetentionPurge(db, {
      retentionDays: 1,
      // cutoff = nowMs - 1 day = 100_000 → only the 1_000 row is stale
      nowMs: 100_000 + 24 * 60 * 60 * 1000,
      batchSize: 50,
    });

    expect(result.deletedNames).toEqual([
      "11111111-1111-1111-1111-111111111111",
    ]);
    const remaining = db.prepare("SELECT name FROM documents").all() as Array<{
      name: string;
    }>;
    expect(remaining.map((row) => row.name).sort()).toEqual([
      "22222222-2222-2222-2222-222222222222",
      "playground",
    ]);
  });

  it("tombstones purged documents and keeps tombstones past the retention cutoff", () => {
    db = new Database(":memory:");
    db.exec("CREATE TABLE documents (name TEXT PRIMARY KEY, data BLOB)");
    bootstrapDocumentActivityTable(db);
    const id = "33333333-3333-3333-3333-333333333333";
    db.prepare("INSERT INTO documents (name, data) VALUES (?, ?)").run(
      id,
      Buffer.from("{}"),
    );
    upsertDocumentActivity(db, id, 10, 0);
    const DAY = 24 * 60 * 60 * 1000;
    const tombstone = () =>
      db
        .prepare("SELECT deleted_at FROM document_tombstones WHERE name = ?")
        .get(id);

    runRetentionPurge(db, { retentionDays: 30, nowMs: 31 * DAY });
    expect(tombstone()).toEqual({ deleted_at: 31 * DAY });

    // A later purge past the 30-day document cutoff keeps the tombstone...
    runRetentionPurge(db, { retentionDays: 30, nowMs: 31 * DAY + 60 * DAY });
    expect(tombstone()).not.toBeNull();
    // ...until TOMBSTONE_RETENTION_DAYS (default 90) have passed.
    runRetentionPurge(db, { retentionDays: 30, nowMs: 31 * DAY + 91 * DAY });
    expect(tombstone()).toBeNull();
  });
  it("closed documents are tombstoned after CLOSED_RETENTION_DAYS", () => {
    db = new Database(":memory:");
    db.exec("CREATE TABLE documents (name TEXT PRIMARY KEY, data BLOB)");
    bootstrapDocumentActivityTable(db);
    const id = "44444444-4444-4444-8444-444444444444";
    const DAY = 24 * 60 * 60 * 1000;
    db.prepare("INSERT INTO documents (name, data) VALUES (?, ?)").run(
      id,
      Buffer.from("{}"),
    );
    closeDocumentSoftly(db, id, "Closed", "global-tabs", 0);
    const tombstone = () =>
      db.prepare("SELECT 1 FROM document_tombstones WHERE name = ?").get(id);

    const early = runRetentionPurge(db, { nowMs: 6 * DAY });
    expect(early.closedNames).toEqual([]);
    expect(tombstone()).toBeNull();

    const late = runRetentionPurge(db, { nowMs: 7 * DAY + 1 });
    expect(late.closedNames).toEqual([id]);
    expect(tombstone()).not.toBeNull();
  });
});

describe("PURGE_KEEP_DOCUMENTS", () => {
  afterEach(() => {
    db?.close();
  });

  const tombstoned = (name: string) =>
    db.prepare("SELECT 1 FROM document_tombstones WHERE name = ?").get(name) !==
    null;

  it("keeps a listed document past retention and purges the others", () => {
    db = new Database(":memory:");
    seed(db);
    upsertDocumentActivity(db, FRESH, 10, 0);
    const options = {
      retentionDays: 30,
      nowMs: 50 * DAY,
      keep: new Set([STALE]),
    };

    const result = runRetentionPurge(db, options);

    expect(result.deletedNames).toEqual([FRESH]);
    expect(result.keptNames).toEqual([STALE]);
    expect(documentNames(db)).toEqual([STALE, "playground"].sort());
    expect(tombstoned(STALE)).toBe(false);
    expect(tombstoned(FRESH)).toBe(true);
  });

  it("never lets kept documents take a batch's place", () => {
    db = new Database(":memory:");
    seed(db);
    upsertDocumentActivity(db, FRESH, 10, 1);
    // Out of the way: a system document still takes a slot (filtered later).
    upsertDocumentActivity(db, "playground", 10, 50 * DAY);

    const result = runRetentionPurge(db, {
      retentionDays: 30,
      nowMs: 50 * DAY,
      batchSize: 1,
      keep: new Set([STALE]),
    });

    expect(result.deletedNames).toEqual([FRESH]);
  });

  it("keeps a listed document closed past its restore window, dropping the closure", () => {
    db = new Database(":memory:");
    seed(db);
    closeDocumentSoftly(db, STALE, "Stale", "global-tabs", 0);
    closeDocumentSoftly(db, FRESH, "Fresh", "global-tabs", 0);
    const options = { nowMs: 8 * DAY, keep: new Set([STALE]) };

    expect(previewRetentionPurge(db, options).wouldDeleteClosedNames).toEqual([
      FRESH,
    ]);
    const result = runRetentionPurge(db, options);

    expect(result.closedNames).toEqual([FRESH]);
    expect(documentNames(db)).toContain(STALE);
    expect(tombstoned(STALE)).toBe(false);
    expect(db.prepare("SELECT name FROM document_closures").all()).toEqual([]);
  });

  it("previews kept documents without deleting them", () => {
    db = new Database(":memory:");
    seed(db);
    const options = {
      retentionDays: 30,
      nowMs: 50 * DAY,
      keep: new Set([STALE]),
    };

    const preview = previewRetentionPurge(db, options);

    expect(preview).toMatchObject({
      wouldDeleteNames: [],
      staleTotal: 0,
      keptCount: 1,
      keptNames: [STALE],
    });
    expect(documentNames(db)).toContain(STALE);
  });

  it("takes exact, valid names only, deduplicated and capped", () => {
    const many = Array.from(
      { length: PURGE_KEEP_MAX + 2 },
      (_, i) => `doc-${i}`,
    );
    const list = parsePurgeKeepDocuments(
      ` ${STALE}, ,${STALE},playground,global-tabs-x,../etc,a*,${"x".repeat(65)},${many.join(",")}`,
    );

    expect(list.names.has(STALE)).toBe(true);
    expect(list.names.size).toBe(PURGE_KEEP_MAX);
    expect(list.invalid).toEqual([
      "playground",
      "global-tabs-x",
      "../etc",
      "a*",
      "x".repeat(65),
    ]);
    expect(list.overLimit).toEqual(many.slice(PURGE_KEEP_MAX - 1));
    expect(parsePurgeKeepDocuments(undefined).names.size).toBe(0);
    expect(parsePurgeKeepDocuments("").invalid).toEqual([]);
  });

  it("logs ignored entries", () => {
    const list = readPurgeKeepList(`${STALE},not a name`);
    expect([...list.names]).toEqual([STALE]);
    expect(list.invalid).toEqual(["not a name"]);
  });
});

describe("parsePurgeMode", () => {
  it("defaults to dry-run", () => {
    expect(parsePurgeMode(undefined)).toBe("dry-run");
    expect(parsePurgeMode("")).toBe("dry-run");
  });

  it.each(["off", "dry-run", "on"] as const)("accepts %p", (mode) => {
    expect(parsePurgeMode(mode)).toBe(mode);
  });

  it.each(["yes", "true", "ON", "dryrun"])("refuses %p", (value) => {
    expect(() => parsePurgeMode(value)).toThrow("PURGE_MODE");
  });
});

describe("previewRetentionPurge", () => {
  afterEach(() => {
    db?.close();
  });

  it("reports what a purge would delete and changes nothing", () => {
    db = new Database(":memory:");
    seed(db);
    db.prepare(
      "INSERT INTO document_tombstones (name, deleted_at) VALUES (?, ?)",
    ).run("66666666-6666-6666-6666-666666666666", -50 * DAY);
    // Cutoffs: documents idle since before day 20, tombstones before day -40.
    const options = { retentionDays: 30, nowMs: 50 * DAY };

    const preview = previewRetentionPurge(db, options);

    expect(preview).toEqual({
      wouldDeleteCount: 1,
      wouldDeleteNames: [STALE],
      staleTotal: 1,
      expiredTombstoneCount: 1,
      wouldDeleteClosedNames: [],
      keptCount: 0,
      keptNames: [],
    });
    expect(documentNames(db)).toEqual([STALE, FRESH, "playground"].sort());
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM document_tombstones").get(),
    ).toEqual({ n: 1 });

    // The real purge deletes exactly what the preview listed.
    expect(runRetentionPurge(db, options).deletedNames).toEqual(
      preview.wouldDeleteNames,
    );
  });

  it("previews closed documents past the window and changes nothing", () => {
    db = new Database(":memory:");
    seed(db);
    closeDocumentSoftly(db, FRESH, "Fresh", "global-tabs", 40 * DAY);
    const options = { retentionDays: 30, nowMs: 48 * DAY };

    const preview = previewRetentionPurge(db, options);

    expect(preview.wouldDeleteClosedNames).toEqual([FRESH]);
    expect(documentNames(db)).toContain(FRESH);
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM document_closures").get(),
    ).toEqual({ n: 1 });
    // The real purge deletes exactly what the preview listed.
    expect(runRetentionPurge(db, options).closedNames).toEqual([FRESH]);
  });

  it("counts the whole backlog but lists only one batch", () => {
    db = new Database(":memory:");
    seed(db);
    upsertDocumentActivity(db, FRESH, 10, 0);
    // A system document in the batch would take its slot (the purge skips it).
    upsertDocumentActivity(db, "playground", 10, 50 * DAY);

    const preview = previewRetentionPurge(db, {
      retentionDays: 30,
      nowMs: 50 * DAY,
      batchSize: 1,
    });

    expect(preview.wouldDeleteCount).toBe(1);
    expect(preview.staleTotal).toBe(2);
  });

  it("creates no tables in a database that has none", () => {
    db = new Database(":memory:");

    expect(previewRetentionPurge(db)).toEqual({
      wouldDeleteCount: 0,
      wouldDeleteNames: [],
      staleTotal: 0,
      expiredTombstoneCount: 0,
      wouldDeleteClosedNames: [],
      keptCount: 0,
      keptNames: [],
    });
    expect(db.prepare("SELECT name FROM sqlite_master").all()).toEqual([]);
  });
});

describe("backupDatabase", () => {
  let dir: string;
  afterEach(() => {
    db?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const setupFile = () => {
    dir = mkdtempSync(path.join(tmpdir(), "purge-backup-"));
    const dbPath = path.join(dir, "db.sqlite");
    db = new Database(dbPath);
    seed(db);
    return dbPath;
  };
  const backupsIn = () => readdirSync(path.join(dir, "backups")).sort();

  it("writes dated copies, the first run included", () => {
    const dbPath = setupFile();

    const first = backupDatabase(db, dbPath, { nowMs: Date.UTC(2026, 10, 1) });
    const second = backupDatabase(db, dbPath, {
      nowMs: Date.UTC(2026, 10, 10, 3, 17),
    });

    expect(first).toBe(
      path.join(dir, "backups", "db-2026-11-01T00-00-00-000Z.sqlite"),
    );
    expect(second).toBe(
      path.join(dir, "backups", "db-2026-11-10T03-17-00-000Z.sqlite"),
    );
    for (const file of [first, second]) {
      const copy = new Database(file, { readonly: true });
      expect(documentNames(copy)).toEqual(documentNames(db));
      copy.close();
    }
    expect(backupsIn()).not.toContainEqual(expect.stringMatching(/partial/));
  });

  // 401 backups: CI runners under load took 5.3 s, over the 5 s default.
  it(`deletes dated backups after ${PURGE_BACKUP_RETENTION_DAYS} days, however many there are`, () => {
    const dbPath = setupFile();
    const start = Date.UTC(2026, 10, 1);

    // One, then 20 a day for 20 days (a busy deploy day included).
    backupDatabase(db, dbPath, { nowMs: start });
    for (let day = 0; day < 20; day++) {
      for (let run = 0; run < 20; run++) {
        backupDatabase(db, dbPath, {
          nowMs: start + day * DAY + (run + 1) * 60_000,
        });
      }
    }

    const kept = backupsIn();
    const now = start + 19 * DAY + 20 * 60_000;
    const cutoff = now - PURGE_BACKUP_RETENTION_DAYS * DAY;
    const dated = kept;
    // Every dated backup inside the window survives, every older one is gone.
    expect(dated).toHaveLength(20 * 14 + 1);
    expect(
      dated[0] >=
        `db-${new Date(cutoff).toISOString().replace(/[:.]/g, "-")}.sqlite`,
    ).toBe(true);
  }, 30_000);

  it("removes copies a killed run left half-written", () => {
    const dbPath = setupFile();
    mkdirSync(path.join(dir, "backups"));
    writeFileSync(
      path.join(dir, "backups", "db-2026-11-01T03-17-00-000Z.sqlite.partial"),
      "half a copy",
    );

    backupDatabase(db, dbPath, { nowMs: Date.UTC(2026, 10, 16) });

    expect(backupsIn()).toEqual(["db-2026-11-16T00-00-00-000Z.sqlite"]);
  });

  it("never deletes an existing db-first.sqlite", () => {
    const dbPath = setupFile();
    mkdirSync(path.join(dir, "backups"));
    writeFileSync(path.join(dir, "backups", FIRST_BACKUP_NAME), "kept");

    backupDatabase(db, dbPath, { nowMs: Date.UTC(2020, 0, 1) });
    backupDatabase(db, dbPath, { nowMs: Date.UTC(2026, 10, 16) });

    expect(backupsIn()).toEqual([
      "db-2026-11-16T00-00-00-000Z.sqlite",
      FIRST_BACKUP_NAME,
    ]);
  });

  // Production's db-first.sqlite predates shared documents. If it is ever
  // deleted (a complete takedown), no later run may write a new permanent
  // copy, which would hold shares for good.
  it("never writes a new db-first.sqlite when it is missing", () => {
    const dbPath = setupFile();

    for (let day = 0; day < 30; day++)
      backupDatabase(db, dbPath, { nowMs: Date.UTC(2026, 10, 1) + day * DAY });

    expect(backupsIn()).not.toContain(FIRST_BACKUP_NAME);
    expect(backupsIn()).toHaveLength(PURGE_BACKUP_RETENTION_DAYS + 1);
  });

  it("throws when the backup cannot be written", () => {
    dir = mkdtempSync(path.join(tmpdir(), "purge-backup-"));
    const dbPath = path.join(dir, "db.sqlite");
    db = new Database(dbPath);
    seed(db);
    writeFileSync(path.join(dir, "backups"), "not a directory");

    expect(() => backupDatabase(db, dbPath)).toThrow();
  });
});

describe("consumeDeployMarker", () => {
  let dir: string;
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const marker = (writtenAtSeconds: number) => {
    dir = mkdtempSync(path.join(tmpdir(), "purge-marker-"));
    writeFileSync(path.join(dir, DEPLOY_MARKER_NAME), `${writtenAtSeconds}\n`);
    return path.join(dir, "db.sqlite");
  };

  it("is true for a fresh marker next to the database, and deletes it", () => {
    const dbPath = marker(1_000);

    expect(consumeDeployMarker(dbPath, 1_005_000)).toBe(true);
    expect(existsSync(path.join(dir, DEPLOY_MARKER_NAME))).toBe(false);
    expect(consumeDeployMarker(dbPath, 1_006_000)).toBe(false);
  });

  it("ignores and deletes a stale marker", () => {
    const dbPath = marker(1_000);

    expect(consumeDeployMarker(dbPath, 1_000_000 + 11 * 60_000)).toBe(false);
    expect(existsSync(path.join(dir, DEPLOY_MARKER_NAME))).toBe(false);
  });

  it("is false without a marker", () => {
    dir = mkdtempSync(path.join(tmpdir(), "purge-marker-"));

    expect(consumeDeployMarker(path.join(dir, "db.sqlite"))).toBe(false);
  });
});

describe("purge-retention CLI", () => {
  const SCRIPT = path.resolve(process.cwd(), "scripts/purge-retention.ts");
  let dir: string;
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** A file database whose stale document is past the 30-day default. */
  const setup = () => {
    dir = mkdtempSync(path.join(tmpdir(), "purge-cli-"));
    const dbPath = path.join(dir, "db.sqlite");
    const target = new Database(dbPath);
    seed(target);
    upsertDocumentActivity(target, FRESH, 10, Date.now());
    target.close();
    return dbPath;
  };

  const run = (
    dbPath: string,
    mode: string | undefined,
    extra: Record<string, string> = {},
  ) => {
    const env: Record<string, string> = {
      PATH: process.env.PATH ?? "",
      DB_PATH: dbPath,
      ...extra,
    };
    if (mode !== undefined) env.PURGE_MODE = mode;
    const result = Bun.spawnSync(["bun", SCRIPT], { env });
    return { ...result, stderr: result.stderr.toString() };
  };

  const namesIn = (dbPath: string) => {
    const target = new Database(dbPath);
    const names = documentNames(target);
    target.close();
    return names;
  };

  it.each([
    ["unset", undefined, "retention_purge_dry_run"],
    ["dry-run", "dry-run", "retention_purge_dry_run"],
    ["off", "off", "retention_purge_skipped"],
  ])("deletes nothing when PURGE_MODE is %s", (_label, mode, event) => {
    const dbPath = setup();

    const result = run(dbPath, mode);

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(event);
    expect(namesIn(dbPath)).toContain(STALE);
    expect(existsSync(path.join(dir, "backups"))).toBe(false);
  });

  it("lists the documents a dry run would delete", () => {
    const dbPath = setup();

    const { stderr } = run(dbPath, "dry-run");

    const entry = JSON.parse(stderr.trim().split("\n").at(-1) ?? "{}");
    expect(entry.wouldDeleteNames).toEqual([STALE]);
  });

  it("a dry run reports kept documents and ignored entries", () => {
    const dbPath = setup();

    const { stderr } = run(dbPath, "dry-run", {
      PURGE_KEEP_DOCUMENTS: `${STALE},bad name`,
    });

    const lines = stderr
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(
      lines.find((l) => l.event === "retention_purge_keep_ignored"),
    ).toMatchObject({
      invalid: ["bad name"],
    });
    const entry = lines.at(-1);
    expect(entry).toMatchObject({
      event: "retention_purge_dry_run",
      keepListSize: 1,
      wouldDeleteNames: [],
      keptCount: 1,
      keptNames: [STALE],
    });
  });

  it("keeps listed documents when PURGE_MODE is on, and logs them", () => {
    const dbPath = setup();

    const { stderr } = run(dbPath, "on", { PURGE_KEEP_DOCUMENTS: STALE });

    expect(namesIn(dbPath)).toContain(STALE);
    const done = stderr
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .find((l) => l.event === "retention_purge_completed");
    expect(done).toMatchObject({
      deletedCount: 0,
      keptCount: 1,
      keptNames: [STALE],
    });
  });

  it("backs up, then purges, when PURGE_MODE is on", () => {
    const dbPath = setup();

    const result = run(dbPath, "on");

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("retention_purge_backup_written");
    expect(result.stderr).toContain("retention_purge_completed");
    expect(namesIn(dbPath)).not.toContain(STALE);
    const backups = readdirSync(path.join(dir, "backups"));
    expect(backups).toEqual([
      expect.stringMatching(/^db-\d{4}-\d{2}-\d{2}T[\d-]+Z\.sqlite$/),
    ]);
    expect(namesIn(path.join(dir, "backups", backups[0]))).toContain(STALE);
  });

  /** A share asset the sweep found unlinked two days ago. */
  const withOldAsset = (dbPath: string) => {
    const target = new Database(dbPath);
    bootstrapSharesTable(target);
    const hex = "ab".repeat(32);
    const twoDaysAgo = Date.now() - 2 * DAY;
    target
      .prepare(
        "INSERT INTO assets (hash, mime, size, width, height, first_seen_at, unlinked_at) VALUES (?, 'image/png', 3, 1, 1, ?, ?)",
      )
      .run(hex, twoDaysAgo, twoDaysAgo);
    target.close();
    const file = path.join(dir, "assets", "ab", hex);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "png");
    utimesSync(file, twoDaysAgo / 1000, twoDaysAgo / 1000);
    return file;
  };

  it("a dry run counts share assets it would sweep and deletes none (P4.4d-1b)", () => {
    const dbPath = setup();
    const file = withOldAsset(dbPath);

    const { stderr } = run(dbPath, "dry-run");

    const entry = JSON.parse(stderr.trim().split("\n").at(-1) ?? "{}");
    expect(entry.assetSweep).toMatchObject({ unlinkedAssets: 1 });
    expect(existsSync(file)).toBe(true);
  });

  it("sweeps unlinked share assets after the purge when PURGE_MODE is on", () => {
    const dbPath = setup();
    const file = withOldAsset(dbPath);

    const result = run(dbPath, "on");

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("share_asset_sweep_completed");
    expect(existsSync(file)).toBe(false);
    // The backup taken first still has the row.
    const [name] = readdirSync(path.join(dir, "backups"));
    const backup = new Database(path.join(dir, "backups", name));
    expect(backup.query("SELECT COUNT(*) AS n FROM assets").get()).toEqual({
      n: 1,
    });
    backup.close();
  });

  /** Two shares: one unedited for 31 days, one edited a day ago. */
  const withShares = (dbPath: string) => {
    const target = new Database(dbPath);
    bootstrapSharesTable(target);
    const ids = [31, 1].map((daysAgo) => {
      const { shareId } = seedShare(target, Date.now() - 40 * DAY);
      target
        .prepare("INSERT INTO documents (name, data) VALUES (?, ?)")
        .run(shareDocumentName(shareId), Buffer.from("{}"));
      recordShareStored(target, shareId, 2, Date.now() - daysAgo * DAY);
      return shareId;
    });
    target.close();
    return { expired: ids[0], live: ids[1] };
  };

  const statusOf = (dbPath: string, shareId: string) => {
    const target = new Database(dbPath);
    const share = getShare(target, shareId);
    target.close();
    return share?.status;
  };

  it("a dry run lists the expired shares and ends none", () => {
    const dbPath = setup();
    const { expired, live } = withShares(dbPath);

    const { stderr } = run(dbPath, "dry-run");

    const entry = JSON.parse(stderr.trim().split("\n").at(-1) ?? "{}");
    expect(entry.shareExpiry).toEqual({
      expiredShareIds: [expired],
      busyShareIds: [],
    });
    expect(statusOf(dbPath, expired)).toBe("committed");
    expect(statusOf(dbPath, live)).toBe("committed");
  });

  it("ends the expired shares after the purge when PURGE_MODE is on", () => {
    const dbPath = setup();
    const { expired, live } = withShares(dbPath);

    const result = run(dbPath, "on");

    expect(result.exitCode).toBe(0);
    const events = result.stderr
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const order = events.map((entry) => entry.event);
    expect(order.indexOf("share_expiry_completed")).toBeGreaterThan(
      order.indexOf("retention_purge_completed"),
    );
    expect(order.indexOf("share_asset_sweep_completed")).toBeGreaterThan(
      order.indexOf("share_expiry_completed"),
    );
    expect(
      events.find((entry) => entry.event === "share_expiry_completed"),
    ).toMatchObject({
      endedCount: 1,
      endedIds: [expired],
      busyCount: 0,
      busyIds: [],
    });
    expect(statusOf(dbPath, expired)).toBe("ended");
    expect(namesIn(dbPath)).not.toContain(shareDocumentName(expired));
    expect(statusOf(dbPath, live)).toBe("committed");
    expect(namesIn(dbPath)).toContain(shareDocumentName(live));
  });

  /** An image only `shareId` links, stored a week ago. */
  const withImage = (dbPath: string, shareId: string) => {
    const target = new Database(dbPath);
    const hex = "cd".repeat(32);
    const weekAgo = Date.now() - 7 * DAY;
    target
      .prepare(
        "INSERT INTO assets (hash, mime, size, width, height, first_seen_at) VALUES (?, 'image/png', 3, 1, 1, ?)",
      )
      .run(hex, weekAgo);
    target
      .prepare(
        "INSERT INTO share_assets (share_id, hash, size, uploaded_at, referenced_at) VALUES (?, ?, 3, ?, ?)",
      )
      .run(shareId, hex, weekAgo, weekAgo);
    target.close();
    const file = path.join(dir, "assets", "cd", hex);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, "png");
    utimesSync(file, weekAgo / 1000, weekAgo / 1000);
    return { hex, file };
  };

  const eventsOf = (stderr: string) =>
    stderr
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));

  it("an expired share's images go through the sweep: unlinked the day it ends, deleted the next", () => {
    const dbPath = setup();
    const { expired } = withShares(dbPath);
    const { hex, file } = withImage(dbPath, expired);

    const first = run(dbPath, "on");

    expect(first.exitCode).toBe(0);
    expect(statusOf(dbPath, expired)).toBe("ended");
    expect(
      eventsOf(first.stderr).find(
        (entry) => entry.event === "share_asset_sweep_completed",
      ),
    ).toMatchObject({ newlyUnlinked: 1, unlinkedAssets: 0 });
    expect(existsSync(file)).toBe(true);

    // A day passes.
    const target = new Database(dbPath);
    target
      .prepare("UPDATE assets SET unlinked_at = unlinked_at - ? WHERE hash = ?")
      .run(DAY, hex);
    target.close();
    const second = run(dbPath, "on");

    expect(
      eventsOf(second.stderr).find(
        (entry) => entry.event === "share_asset_sweep_completed",
      ),
    ).toMatchObject({ unlinkedAssets: 1 });
    expect(existsSync(file)).toBe(false);
  });

  it("still ends expired shares and sweeps when the document purge fails", () => {
    const dbPath = setup();
    const { expired } = withShares(dbPath);
    const file = withOldAsset(dbPath);
    const target = new Database(dbPath);
    target.exec(
      `CREATE TRIGGER refuse_purge BEFORE DELETE ON documents WHEN OLD.name = '${STALE}' BEGIN SELECT RAISE(ABORT, 'refused'); END`,
    );
    target.close();

    const result = run(dbPath, "on");

    expect(result.exitCode).toBe(1);
    const order = eventsOf(result.stderr).map((entry) => entry.event);
    expect(order).toEqual([
      "retention_purge_backup_written",
      "retention_purge_failed",
      "share_expiry_completed",
      "share_asset_sweep_completed",
    ]);
    expect(namesIn(dbPath)).toContain(STALE);
    expect(statusOf(dbPath, expired)).toBe("ended");
    expect(existsSync(file)).toBe(false);
  });

  it("ends no share when PURGE_MODE is off", () => {
    const dbPath = setup();
    const { expired } = withShares(dbPath);

    run(dbPath, "off");

    expect(statusOf(dbPath, expired)).toBe("committed");
  });

  // scripts/deploy.sh writes the marker just before PM2 registers the app.
  it("exits without purging or backing up when a deploy started it", () => {
    const dbPath = setup();
    const markerFile = path.join(dir, DEPLOY_MARKER_NAME);
    writeFileSync(markerFile, `${Math.floor(Date.now() / 1000)}\n`);

    const result = run(dbPath, "on");

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("retention_purge_registered");
    expect(namesIn(dbPath)).toContain(STALE);
    expect(existsSync(path.join(dir, "backups"))).toBe(false);
    expect(existsSync(markerFile)).toBe(false);

    // The next run (the cron) purges.
    expect(run(dbPath, "on").stderr).toContain("retention_purge_completed");
    expect(namesIn(dbPath)).not.toContain(STALE);
  });

  it("deletes, ends and sweeps nothing when the backup fails", () => {
    const dbPath = setup();
    const { expired } = withShares(dbPath);
    const file = withOldAsset(dbPath);
    writeFileSync(path.join(dir, "backups"), "not a directory");

    const result = run(dbPath, "on");

    expect(result.exitCode).toBe(1);
    expect(eventsOf(result.stderr).map((entry) => entry.event)).toEqual([
      "retention_purge_backup_failed",
    ]);
    expect(namesIn(dbPath)).toContain(STALE);
    expect(statusOf(dbPath, expired)).toBe("committed");
    expect(existsSync(file)).toBe(true);
  });

  it("refuses an unknown PURGE_MODE", () => {
    const dbPath = setup();

    const result = run(dbPath, "yes");

    expect(result.exitCode).not.toBe(0);
    expect(namesIn(dbPath)).toContain(STALE);
  });
});
