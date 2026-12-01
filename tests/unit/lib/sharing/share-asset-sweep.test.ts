/**
 * P4.4d-1b: the daily asset sweep (image store design §4.6) on a real
 * database, a temporary assets folder and real stored share states. A link
 * the stored document references is kept and touched; one unreferenced
 * past the grace is dropped; an unlinked file past the grace is deleted;
 * a dry run changes nothing; and the sweep can't delete a file under an
 * upload of the same bytes.
 */
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as Y from "yjs";

import { formatAssetRef } from "@/lib/assets/asset-ref";
import {
  deleteUnlinkedAsset,
  linkAsset,
} from "@/lib/sharing/share-asset-store";
import { sweepShareAssets } from "@/lib/sharing/share-asset-sweep";
import { shareDocumentName } from "@/lib/sharing/share-name";
import { hexOf, pngBytes } from "@/tests/helpers/share-asset-images";
import { createShareDb, seedShare } from "@/tests/helpers/share-db";

const HOUR = 60 * 60 * 1000;
const GRACE = 24 * HOUR;
const QUOTA = {
  maxShareAssetBytes: 1_000_000,
  maxShareAssets: 100,
  maxAssetStoreBytes: 10_000_000,
};

let db: Database;
let dir: string;
let now: number;

beforeEach(() => {
  db = createShareDb();
  dir = mkdtempSync(join(tmpdir(), "asset-sweep-"));
  now = Date.UTC(2026, 11, 1, 3, 17);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const fileOf = (hex: string) => join(dir, hex.slice(0, 2), hex);

/** Makes `path` look `ageMs` old. */
function age(path: string, ageMs: number) {
  const seconds = (now - ageMs) / 1000;
  utimesSync(path, seconds, seconds);
}

/** An uploaded, linked asset written `ageMs` ago. */
function upload(shareId: string, seed: number, ageMs = 2 * GRACE) {
  const bytes = pngBytes(seed, seed);
  const hex = hexOf(bytes);
  const result = linkAsset(
    db,
    shareId,
    {
      hash: hex,
      mime: "image/png",
      size: bytes.byteLength,
      width: seed,
      height: seed,
    },
    QUOTA,
    now - ageMs,
    () => {
      mkdirSync(join(dir, hex.slice(0, 2)), { recursive: true });
      writeFileSync(fileOf(hex), bytes);
    },
  );
  expect(result.kind).toBe("linked");
  age(fileOf(hex), ageMs);
  return { hex, size: bytes.byteLength };
}

/** Stores `shareId`'s document holding images with these hashes. */
function storeDocument(shareId: string, hexes: string[]) {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  for (const hex of hexes) {
    const image = new Y.XmlElement("image");
    image.setAttribute("src", formatAssetRef(hex));
    fragment.push([image]);
  }
  db.prepare("INSERT OR REPLACE INTO documents (name, data) VALUES (?, ?)").run(
    shareDocumentName(shareId),
    Y.encodeStateAsUpdate(doc),
  );
  doc.destroy();
}

const links = () =>
  db
    .query(
      "SELECT share_id, hash, referenced_at FROM share_assets ORDER BY hash",
    )
    .all() as {
    share_id: string;
    hash: string;
    referenced_at: number | null;
  }[];

const sweep = (apply: boolean) =>
  sweepShareAssets(db, { dir, nowMs: now, graceMs: GRACE, apply });

const snapshot = () =>
  JSON.stringify({
    links: links(),
    assets: db.query("SELECT * FROM assets ORDER BY hash").all(),
    files: readdirSync(dir, { recursive: true }).map(String).sort(),
  });

describe("sweepShareAssets", () => {
  it("keeps and touches referenced links; drops ones unreferenced past the grace; keeps recent ones", () => {
    const { shareId } = seedShare(db, now);
    const kept = upload(shareId, 1);
    const dropped = upload(shareId, 2);
    const recent = upload(shareId, 3, HOUR);
    storeDocument(shareId, [kept.hex]);

    const report = sweep(true);
    expect(report).toMatchObject({
      sharesScanned: 1,
      linksReferenced: 1,
      staleLinks: 1,
      // The dropped link's asset now has no link and is old: deleted too.
      unlinkedAssets: 1,
      unlinkedBytes: dropped.size,
    });
    expect(
      links()
        .map((l) => l.hash)
        .sort(),
    ).toEqual([kept.hex, recent.hex].sort());
    expect(links().find((l) => l.hash === kept.hex)?.referenced_at).toBe(now);
    expect(existsSync(fileOf(dropped.hex))).toBe(false);
    expect(existsSync(fileOf(kept.hex))).toBe(true);
    expect(existsSync(fileOf(recent.hex))).toBe(true);
  });

  it("a dry run counts the same and changes nothing at all", () => {
    const { shareId } = seedShare(db, now);
    const kept = upload(shareId, 1);
    upload(shareId, 2);
    storeDocument(shareId, [kept.hex]);
    mkdirSync(join(dir, "tmp"), { recursive: true });
    writeFileSync(join(dir, "tmp", "left-over"), "x");
    age(join(dir, "tmp", "left-over"), 2 * GRACE);
    const before = snapshot();
    const dry = sweep(false);
    expect(snapshot()).toBe(before);
    expect(dry).toMatchObject({
      linksReferenced: 1,
      staleLinks: 1,
      tmpFiles: 1,
    });
    // The real run then drops the link; its asset goes on the next day's run.
    expect(sweep(true)).toMatchObject({ staleLinks: 1, tmpFiles: 1 });
  });

  it("an unreadable stored state keeps every link of that share", () => {
    const { shareId } = seedShare(db, now);
    const asset = upload(shareId, 4);
    db.prepare("INSERT INTO documents (name, data) VALUES (?, ?)").run(
      shareDocumentName(shareId),
      new Uint8Array([0xff, 0x00, 0x13]),
    );
    expect(sweep(true)).toMatchObject({ sharesUnreadable: 1, staleLinks: 0 });
    expect(links().map((l) => l.hash)).toEqual([asset.hex]);
  });

  it("deletes stray files (no row) and leftover uploads only past the grace", () => {
    const stray = hexOf(pngBytes(9, 9));
    mkdirSync(join(dir, stray.slice(0, 2)), { recursive: true });
    writeFileSync(fileOf(stray), pngBytes(9, 9));
    age(fileOf(stray), 2 * GRACE);
    const fresh = hexOf(pngBytes(8, 8));
    mkdirSync(join(dir, fresh.slice(0, 2)), { recursive: true });
    writeFileSync(fileOf(fresh), pngBytes(8, 8));
    mkdirSync(join(dir, "tmp"), { recursive: true });
    writeFileSync(join(dir, "tmp", "in-progress"), "x");
    expect(sweep(true)).toMatchObject({ strayFiles: 1, tmpFiles: 0 });
    expect(existsSync(fileOf(stray))).toBe(false);
    expect(existsSync(fileOf(fresh))).toBe(true);
    expect(existsSync(join(dir, "tmp", "in-progress"))).toBe(true);
  });

  it("does nothing where shares never ran", () => {
    const empty = new Database(":memory:");
    expect(
      sweepShareAssets(empty, { dir, nowMs: now, graceMs: GRACE, apply: true }),
    ).toMatchObject({ sharesScanned: 0, unlinkedAssets: 0 });
    empty.close();
  });
});

describe("race safety against an upload of the same bytes", () => {
  it("a link made after the sweep decided puts the file back, inside its transaction", () => {
    const { shareId } = seedShare(db, now);
    const { shareId: other } = seedShare(db, now);
    const old = upload(shareId, 5);
    db.prepare("DELETE FROM share_assets WHERE hash = ?").run(old.hex);
    // An upload of the same bytes has its verified copy in tmp/.
    const tmp = join(dir, "tmp", "incoming");
    mkdirSync(join(dir, "tmp"), { recursive: true });
    writeFileSync(tmp, pngBytes(5, 5));
    // The sweep deletes the unlinked asset first…
    expect(sweep(true).unlinkedAssets).toBe(1);
    expect(existsSync(fileOf(old.hex))).toBe(false);
    // …then the upload's link step finds the file gone and places its copy.
    const result = linkAsset(
      db,
      other,
      { hash: old.hex, mime: "image/png", size: old.size, width: 5, height: 5 },
      QUOTA,
      now,
      () => {
        if (!existsSync(fileOf(old.hex))) {
          mkdirSync(join(dir, old.hex.slice(0, 2)), { recursive: true });
          renameSync(tmp, fileOf(old.hex));
        }
      },
    );
    expect(result.kind).toBe("linked");
    expect(existsSync(fileOf(old.hex))).toBe(true);
  });

  it("a sweep delete re-checks for a link inside its transaction", () => {
    const { shareId } = seedShare(db, now);
    const asset = upload(shareId, 6);
    let removed = false;
    expect(
      deleteUnlinkedAsset(
        db,
        asset.hex,
        () => true,
        () => {
          removed = true;
        },
      ),
    ).toBe(false);
    expect(removed).toBe(false);
    expect(existsSync(fileOf(asset.hex))).toBe(true);
  });

  it("a file the link step refreshed within the grace is kept", () => {
    const { shareId } = seedShare(db, now);
    const asset = upload(shareId, 7);
    db.prepare("DELETE FROM share_assets WHERE hash = ?").run(asset.hex);
    // Touched (re-placed) an hour ago: not stale yet.
    age(fileOf(asset.hex), HOUR);
    expect(sweep(true).unlinkedAssets).toBe(0);
    expect(existsSync(fileOf(asset.hex))).toBe(true);
  });
});
