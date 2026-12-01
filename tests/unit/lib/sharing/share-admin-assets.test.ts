/**
 * S-A2 edge cases for `share-admin`'s image commands, on an in-memory
 * database and a temp asset folder: review copies are private, a block
 * reason is one printable line, a tampered quarantine copy never goes back
 * on the serving path, and bytes another share links survive a takedown.
 */
import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { quarantineDir, takeDownShare } from "@/lib/sharing/share-admin";
import {
  assetFilePath,
  restoreShareAssets,
} from "@/lib/sharing/share-admin-assets";
import { runShareAdmin } from "@/scripts/share-admin";
import { hexOf, pngBytes } from "@/tests/helpers/share-asset-images";
import { createShareDb, seedShare } from "@/tests/helpers/share-db";

let db: Database;
let baseDir: string;
let assetsDir: string;
let out: string[];

function addAsset(shareId: string, bytes: Uint8Array): string {
  const hex = hexOf(bytes);
  const file = assetFilePath(assetsDir, hex);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  db.prepare(
    `INSERT OR IGNORE INTO assets (hash, mime, size, width, height, first_seen_at)
     VALUES (?, 'image/png', ?, 8, 8, 1)`,
  ).run(hex, bytes.byteLength);
  db.prepare(
    "INSERT INTO share_assets (share_id, hash, size, uploaded_at) VALUES (?, ?, ?, 1)",
  ).run(shareId, hex, bytes.byteLength);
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
    takeDownShare(db, shareId, { preserveDir, assetsDir });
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
    ).toEqual({ linked: 0, skippedBlocked: 0 });
    expect(existsSync(assetFilePath(assetsDir, hex))).toBe(false);
  });
});
