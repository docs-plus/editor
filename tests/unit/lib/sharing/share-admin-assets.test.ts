/**
 * S-A2 edge cases for `share-admin`'s image commands, on an in-memory
 * database and a temp asset folder: review copies are private, a block
 * reason is one printable line, a tampered quarantine copy never goes back
 * on the serving path, and bytes another share links survive a takedown.
 */
import { type Database, Database as SqliteDatabase } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { DOCUMENTS_SCHEMA } from "@/lib/hocus-persistence";
import { bootstrapDocumentActivityTable } from "@/lib/security/activity-store";
import {
  quarantineDir,
  quarantineRoot,
  takeDownShare,
} from "@/lib/sharing/share-admin";
import {
  assetFilePath,
  blockAssetEverywhere,
  deleteUnlinkedAssets,
  restoreShareAssets,
} from "@/lib/sharing/share-admin-assets";
import { assetStoreBytes } from "@/lib/sharing/share-asset-store";
import { bootstrapSharesTable, endShare } from "@/lib/sharing/share-store";
import { runShareAdmin } from "@/scripts/share-admin";
import { hexOf, pngBytes } from "@/tests/helpers/share-asset-images";
import { createShareDb, seedShare } from "@/tests/helpers/share-db";

let db: Database;
let baseDir: string;
let assetsDir: string;
let out: string[];

function addAsset(
  shareId: string,
  bytes: Uint8Array,
  target: Database = db,
): string {
  const hex = hexOf(bytes);
  const file = assetFilePath(assetsDir, hex);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  target
    .prepare(
      `INSERT OR IGNORE INTO assets (hash, mime, size, width, height, first_seen_at)
     VALUES (?, 'image/png', ?, 8, 8, 1)`,
    )
    .run(hex, bytes.byteLength);
  target
    .prepare(
      "INSERT INTO share_assets (share_id, hash, size, uploaded_at) VALUES (?, ?, ?, 1)",
    )
    .run(shareId, hex, bytes.byteLength);
  return hex;
}

function run(...argv: string[]): number {
  return runShareAdmin(db, argv, baseDir, {
    out: (line) => out.push(line),
    err: (line) => out.push(line),
  });
}

beforeEach(() => {
  db = createShareDb();
  baseDir = mkdtempSync(path.join(tmpdir(), "share-admin-assets-"));
  assetsDir = path.join(baseDir, "assets");
  out = [];
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
  rmSync(baseDir, { recursive: true, force: true });
});

describe("share-admin assets", () => {
  it("writes review copies only on request, privately", () => {
    const { shareId } = seedShare(db);
    const hex = addAsset(shareId, pngBytes(8, 8, 16, 21));
    expect(run("assets", shareId)).toBe(0);
    expect(out.join("\n")).toContain(hex);
    expect(existsSync(path.join(baseDir, "review"))).toBe(false);

    expect(run("assets", shareId, "--out", path.join(baseDir, "review"))).toBe(
      0,
    );
    const folder = path.join(baseDir, "review", "assets");
    expect(readdirSync(folder)).toEqual([`${hex}.png`]);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(path.join(folder, `${hex}.png`)).mode & 0o777).toBe(0o600);
  });

  it("wants a one-line reason and a real hash to block", () => {
    const { shareId } = seedShare(db);
    const hex = addAsset(shareId, pngBytes(8, 8, 16, 22));
    expect(run("block-asset", hex, "--reason", "")).toBe(2);
    expect(run("block-asset", hex, "--reason", "a\u001b[2Jb")).toBe(2);
    expect(run("block-asset", hex, "--reason", "x".repeat(201))).toBe(2);
    expect(run("block-asset", "zz", "--reason", "ok")).toBe(2);
    expect(run("block-asset", hex.toUpperCase(), "--reason", "ok")).toBe(0);
    expect(
      db.prepare("SELECT reason FROM blocked_assets WHERE hash = ?").get(hex),
    ).toEqual({ reason: "ok" });
    // The link and the row stay, so the share's readers get 410.
    expect(
      db
        .prepare("SELECT 1 AS linked FROM share_assets WHERE hash = ?")
        .get(hex),
    ).toEqual({ linked: 1 });
    expect(existsSync(assetFilePath(assetsDir, hex))).toBe(false);
  });

  it("keeps bytes another share links when one share is taken down", () => {
    const first = seedShare(db).shareId;
    const second = seedShare(db).shareId;
    const bytes = pngBytes(8, 8, 16, 23);
    const hex = addAsset(first, bytes);
    addAsset(second, bytes);
    const result = takeDownShare(db, first, { assetsDir });
    expect(result).toMatchObject({ kind: "ended", assetsDeleted: 0 });
    expect(existsSync(assetFilePath(assetsDir, hex))).toBe(true);
  });

  it("never puts a tampered quarantine copy back", () => {
    const { shareId } = seedShare(db);
    const hex = addAsset(shareId, pngBytes(8, 8, 16, 24));
    const preserveDir = quarantineDir(baseDir, shareId);
    takeDownShare(db, shareId, {
      quarantineDir: preserveDir,
      preserve: true,
      assetsDir,
    });
    expect(existsSync(assetFilePath(assetsDir, hex))).toBe(false);
    writeFileSync(
      path.join(preserveDir, "assets", `${hex}.png`),
      pngBytes(8, 8, 16, 99),
    );
    db.prepare(
      "UPDATE shares SET status = 'ended', ended_reason = 'removed' WHERE share_id = ?",
    ).run(shareId);
    expect(
      restoreShareAssets(db, shareId, preserveDir, assetsDir, Date.now()),
    ).toEqual({ linked: 0, blocked: 0, skipped: 1 });
    expect(existsSync(assetFilePath(assetsDir, hex))).toBe(false);
  });

  it("refuses a reason with a newline or a tab", () => {
    const { shareId } = seedShare(db);
    const hex = addAsset(shareId, pngBytes(8, 8, 16, 25));
    expect(run("block-asset", hex, "--reason", "a\nForged: line")).toBe(2);
    expect(run("block-asset", hex, "--reason", "a\tb")).toBe(2);
    expect(
      db.prepare("SELECT 1 FROM blocked_assets WHERE hash = ?").get(hex),
    ).toBeNull();
  });

  it("keeps an evidence copy of a blocked file in quarantine/blocked, outside assets/", () => {
    const { shareId } = seedShare(db);
    const bytes = pngBytes(8, 8, 16, 26);
    const hex = addAsset(shareId, bytes);
    expect(run("block-asset", hex, "--reason", "report 3")).toBe(0);
    const folder = path.join(quarantineRoot(baseDir), "blocked");
    const copy = path.join(folder, `${hex}.png`);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
    expect(statSync(copy).mode & 0o777).toBe(0o600);
    expect(hexOf(new Uint8Array(readFileSync(copy)))).toBe(hex);
    expect(existsSync(assetFilePath(assetsDir, hex))).toBe(false);
    // The sweep walks only assets/: quarantine/ is never under it.
    expect(
      path.relative(assetsDir, quarantineRoot(baseDir)).startsWith(".."),
    ).toBe(true);
  });

  it("leaves blocked bytes out of the store total", () => {
    const { shareId } = seedShare(db);
    const kept = pngBytes(8, 8, 16, 27);
    const blocked = pngBytes(9, 9, 16, 28);
    addAsset(shareId, kept);
    const hex = addAsset(shareId, blocked);
    expect(assetStoreBytes(db)).toBe(kept.byteLength + blocked.byteLength);
    expect(run("block-asset", hex, "--reason", "r")).toBe(0);
    expect(assetStoreBytes(db)).toBe(kept.byteLength);
  });

  it("doesn't trust the manifest on restore", () => {
    const { shareId } = seedShare(db);
    const bytes = pngBytes(8, 8, 16, 29);
    const hex = addAsset(shareId, bytes);
    const preserveDir = quarantineDir(baseDir, shareId);
    takeDownShare(db, shareId, {
      quarantineDir: preserveDir,
      preserve: true,
      assetsDir,
    });
    const manifest = path.join(preserveDir, "assets.json");
    const probe = { hash: hex, mime: "constructor", size: -5, uploaded_at: 1 };
    writeFileSync(manifest, JSON.stringify({ not: "an array" }));
    expect(restoreShareAssets(db, shareId, preserveDir, assetsDir, 1)).toEqual({
      linked: 0,
      blocked: 0,
      skipped: 0,
    });
    // A lying type and size: the bytes decide both; junk entries are skipped.
    writeFileSync(
      manifest,
      JSON.stringify([probe, null, 7, { hash: "../../x" }]),
    );
    expect(restoreShareAssets(db, shareId, preserveDir, assetsDir, 1)).toEqual({
      linked: 1,
      blocked: 0,
      skipped: 3,
    });
    expect(
      db.prepare("SELECT mime, size FROM assets WHERE hash = ?").get(hex),
    ).toEqual({ mime: "image/png", size: bytes.byteLength });
    expect(
      db
        .prepare(
          "SELECT size FROM share_assets WHERE share_id = ? AND hash = ?",
        )
        .get(shareId, hex),
    ).toEqual({ size: bytes.byteLength });
    // Nor the file name: PNG bytes saved as .gif with a gif type still
    // come back as image/png.
    db.prepare("DELETE FROM share_assets WHERE hash = ?").run(hex);
    db.prepare("DELETE FROM assets WHERE hash = ?").run(hex);
    renameSync(
      path.join(preserveDir, "assets", `${hex}.png`),
      path.join(preserveDir, "assets", `${hex}.gif`),
    );
    writeFileSync(manifest, JSON.stringify([{ ...probe, mime: "image/gif" }]));
    expect(
      restoreShareAssets(db, shareId, preserveDir, assetsDir, 1),
    ).toMatchObject({ linked: 1 });
    expect(
      db.prepare("SELECT mime FROM assets WHERE hash = ?").get(hex),
    ).toEqual({ mime: "image/png" });
  });

  it("never dates a restored link later than now", () => {
    const { shareId } = seedShare(db);
    const hex = addAsset(shareId, pngBytes(8, 8, 16, 57));
    const preserveDir = quarantineDir(baseDir, shareId);
    takeDownShare(db, shareId, {
      quarantineDir: preserveDir,
      preserve: true,
      assetsDir,
    });
    writeFileSync(
      path.join(preserveDir, "assets.json"),
      JSON.stringify([{ hash: hex, uploaded_at: 9_000_000_000_000 }]),
    );
    restoreShareAssets(db, shareId, preserveDir, assetsDir, 5_000);
    expect(
      db
        .prepare(
          "SELECT uploaded_at FROM share_assets WHERE share_id = ? AND hash = ?",
        )
        .get(shareId, hex),
    ).toEqual({ uploaded_at: 5_000 });
  });
});

describe("restore and the bytes", () => {
  function takeDown(shareId: string) {
    const preserveDir = quarantineDir(baseDir, shareId);
    takeDownShare(db, shareId, {
      quarantineDir: preserveDir,
      preserve: true,
      assetsDir,
    });
    return preserveDir;
  }

  it("rebuilds a blocked image's swept row from the block's evidence, without the file", () => {
    const { shareId } = seedShare(db);
    const bytes = pngBytes(8, 8, 16, 52);
    const hex = addAsset(shareId, bytes);
    // Blocked first, so the takedown's copy has no file for it.
    expect(run("block-asset", hex, "--reason", "r1")).toBe(0);
    const preserveDir = takeDown(shareId);
    expect(existsSync(path.join(preserveDir, "assets", `${hex}.png`))).toBe(
      false,
    );
    // The sweep dropped the unlinked row.
    db.prepare("DELETE FROM assets WHERE hash = ?").run(hex);
    expect(
      restoreShareAssets(db, shareId, preserveDir, assetsDir, 1, {
        blockedDir: path.join(quarantineRoot(baseDir), "blocked"),
      }),
    ).toEqual({ linked: 0, blocked: 1, skipped: 0 });
    expect(
      db.prepare("SELECT mime, size FROM assets WHERE hash = ?").get(hex),
    ).toEqual({ mime: "image/png", size: bytes.byteLength });
    expect(
      db
        .prepare(
          "SELECT 1 AS linked FROM share_assets WHERE share_id = ? AND hash = ?",
        )
        .get(shareId, hex),
    ).toEqual({ linked: 1 });
    expect(existsSync(assetFilePath(assetsDir, hex))).toBe(false);
  });

  it("gives relinked rows a fresh grace (unlinked_at cleared)", () => {
    db.exec("ALTER TABLE assets ADD COLUMN unlinked_at INTEGER");
    const { shareId } = seedShare(db);
    const kept = addAsset(shareId, pngBytes(8, 8, 16, 53));
    const blocked = addAsset(shareId, pngBytes(9, 9, 16, 54));
    expect(run("block-asset", blocked, "--reason", "r2")).toBe(0);
    const preserveDir = takeDown(shareId);
    db.prepare("UPDATE assets SET unlinked_at = 123").run();
    expect(
      restoreShareAssets(db, shareId, preserveDir, assetsDir, 1),
    ).toMatchObject({ linked: 1, blocked: 1 });
    for (const hash of [kept, blocked]) {
      expect(
        db.prepare("SELECT unlinked_at FROM assets WHERE hash = ?").get(hash),
      ).toEqual({ unlinked_at: null });
    }
  });
});

describe("block-asset fails closed", () => {
  it("never lets a takedown delete a blocked file whose evidence copy failed", () => {
    const { shareId } = seedShare(db);
    const hex = addAsset(shareId, pngBytes(8, 8, 16, 58));
    writeFileSync(quarantineRoot(baseDir), "x");
    expect(run("block-asset", hex, "--reason", "r")).toBe(1);
    rmSync(quarantineRoot(baseDir));
    // The operator ends the share before re-running block-asset.
    expect(run("end", shareId, "--reason", "removed")).toBe(0);
    expect(existsSync(assetFilePath(assetsDir, hex))).toBe(true);
    // The re-run still finds the file, keeps the evidence and deletes it.
    expect(run("block-asset", hex, "--reason", "r")).toBe(0);
    expect(
      existsSync(path.join(quarantineRoot(baseDir), "blocked", `${hex}.png`)),
    ).toBe(true);
    expect(existsSync(assetFilePath(assetsDir, hex))).toBe(false);
    // Running it again points at the copy and succeeds.
    out.length = 0;
    expect(run("block-asset", hex, "--reason", "r")).toBe(0);
    expect(out.join("\n")).toContain("Evidence kept in");
  });

  it("warns and fails when neither the file nor an evidence copy exists", () => {
    const { shareId } = seedShare(db);
    const hex = addAsset(shareId, pngBytes(8, 8, 16, 59));
    rmSync(assetFilePath(assetsDir, hex));
    expect(run("block-asset", hex, "--reason", "r")).toBe(1);
    expect(out.join("\n")).toContain("nothing of the image is kept");
    expect(
      db.prepare("SELECT 1 AS b FROM blocked_assets WHERE hash = ?").get(hex),
    ).toEqual({ b: 1 });
  });

  it("rebuilds a row from .bin evidence (blocked when its row was already gone)", () => {
    const { shareId } = seedShare(db);
    const bytes = pngBytes(8, 8, 16, 60);
    const hex = addAsset(shareId, bytes);
    db.prepare("DELETE FROM assets WHERE hash = ?").run(hex);
    expect(run("block-asset", hex, "--reason", "r")).toBe(0);
    const blockedDir = path.join(quarantineRoot(baseDir), "blocked");
    expect(existsSync(path.join(blockedDir, `${hex}.bin`))).toBe(true);
    const preserveDir = quarantineDir(baseDir, shareId);
    takeDownShare(db, shareId, {
      quarantineDir: preserveDir,
      preserve: true,
      assetsDir,
    });
    expect(
      restoreShareAssets(db, shareId, preserveDir, assetsDir, 1, {
        blockedDir,
      }),
    ).toEqual({ linked: 0, blocked: 1, skipped: 0 });
    expect(
      db.prepare("SELECT mime, size FROM assets WHERE hash = ?").get(hex),
    ).toEqual({ mime: "image/png", size: bytes.byteLength });
  });

  it("keeps the block and the file when the evidence copy fails, and a re-run finishes", () => {
    const { shareId } = seedShare(db);
    const hex = addAsset(shareId, pngBytes(8, 8, 16, 55));
    // A quarantine root that is a file: the copy can't be made.
    const badRoot = path.join(baseDir, "not-a-folder");
    writeFileSync(badRoot, "x");
    const result = blockAssetEverywhere(
      db,
      hex,
      "r",
      { assetsDir, quarantineRoot: badRoot },
      1,
    );
    expect(result).toMatchObject({ kind: "blocked", fileDeleted: false });
    expect(result.kind === "blocked" && result.copyError).toBeTruthy();
    expect(
      db.prepare("SELECT 1 AS b FROM blocked_assets WHERE hash = ?").get(hex),
    ).toEqual({ b: 1 });
    expect(existsSync(assetFilePath(assetsDir, hex))).toBe(true);
    // Through the CLI: it says so and exits 1, then a re-run finishes.
    writeFileSync(quarantineRoot(baseDir), "x");
    expect(run("block-asset", hex, "--reason", "r")).toBe(1);
    expect(out.join("\n")).toContain("evidence copy failed");
    expect(existsSync(assetFilePath(assetsDir, hex))).toBe(true);
    rmSync(quarantineRoot(baseDir));
    expect(run("block-asset", hex, "--reason", "r")).toBe(0);
    expect(existsSync(assetFilePath(assetsDir, hex))).toBe(false);
  });
});

describe("a takedown racing another share's upload", () => {
  let fileDb: Database;
  let other: Database;

  beforeEach(() => {
    const file = path.join(baseDir, "db.sqlite");
    fileDb = new SqliteDatabase(file);
    fileDb.exec("PRAGMA journal_mode = WAL;");
    fileDb.exec(DOCUMENTS_SCHEMA);
    bootstrapDocumentActivityTable(fileDb);
    bootstrapSharesTable(fileDb);
    other = new SqliteDatabase(file);
    other.exec("PRAGMA busy_timeout = 0;");
  });

  afterEach(() => {
    other.close();
    fileDb.close();
  });

  it("holds the write lock from the link check to the file delete", () => {
    const first = seedShare(fileDb).shareId;
    const second = seedShare(fileDb).shareId;
    const bytes = pngBytes(8, 8, 16, 30);
    const hex = addAsset(first, bytes, fileDb);
    endShare(fileDb, first, "removed");
    let linkDuringDelete: unknown = null;
    const deleted = deleteUnlinkedAssets(fileDb, [hex], assetsDir, (file) => {
      // Another process linking share B here must wait for the lock.
      try {
        other
          .prepare(
            "INSERT INTO share_assets (share_id, hash, size, uploaded_at) VALUES (?, ?, ?, 1)",
          )
          .run(second, hex, bytes.byteLength);
      } catch (error) {
        linkDuringDelete = error;
      }
      rmSync(file, { force: true });
    });
    expect(deleted).toBe(1);
    expect(String(linkDuringDelete)).toContain("locked");
  });

  it("commits the block before touching the file, so a crash leaves it blocked", () => {
    const shareId = seedShare(fileDb).shareId;
    const hex = addAsset(shareId, pngBytes(8, 8, 16, 56), fileDb);
    let seenByOther: unknown = "not called";
    const result = blockAssetEverywhere(
      fileDb,
      hex,
      "r",
      {
        assetsDir,
        quarantineRoot: quarantineRoot(baseDir),
        copyEvidence: () => {
          // Another process sees the block already, then this one dies.
          seenByOther = other
            .prepare("SELECT 1 AS b FROM blocked_assets WHERE hash = ?")
            .get(hex);
          throw new Error("killed");
        },
      },
      1,
    );
    expect(seenByOther).toEqual({ b: 1 });
    expect(result).toMatchObject({ kind: "blocked", copyError: "killed" });
    expect(existsSync(assetFilePath(assetsDir, hex))).toBe(true);
  });

  it("keeps the file when the other share linked it first", () => {
    const first = seedShare(fileDb).shareId;
    const second = seedShare(fileDb).shareId;
    const bytes = pngBytes(8, 8, 16, 31);
    const hex = addAsset(first, bytes, fileDb);
    endShare(fileDb, first, "removed");
    other
      .prepare(
        "INSERT INTO share_assets (share_id, hash, size, uploaded_at) VALUES (?, ?, ?, 1)",
      )
      .run(second, hex, bytes.byteLength);
    expect(deleteUnlinkedAssets(fileDb, [hex], assetsDir)).toBe(0);
    expect(existsSync(assetFilePath(assetsDir, hex))).toBe(true);
    expect(
      fileDb.prepare("SELECT 1 AS row FROM assets WHERE hash = ?").get(hex),
    ).toEqual({ row: 1 });
  });
});
