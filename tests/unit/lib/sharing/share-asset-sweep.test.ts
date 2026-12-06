/**
 * P4.4d-1b: the daily asset sweep (image store design §4.6) on a real
 * database, a temporary assets folder and real stored share states.
 * Referenced links are kept and touched; links unreferenced past the grace
 * are dropped; an asset is deleted only a grace after the sweep first saw
 * it unlinked; a dry run counts the same set and changes nothing; the disk
 * walk never follows a symlink or trips on an unexpected entry; a busy
 * delete is skipped, not fatal; and an upload of the same bytes racing the
 * sweep never loses its file, also from another connection (process).
 */
import { Database } from "bun:sqlite";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  type Mock,
  spyOn,
} from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as Y from "yjs";

import { formatAssetRef } from "@/lib/assets/asset-ref";
import {
  blockAsset,
  deleteUnlinkedAsset,
  linkAsset,
} from "@/lib/sharing/share-asset-store";
import {
  QUARANTINE_DIR,
  sweepShareAssets,
} from "@/lib/sharing/share-asset-sweep";
import { ASSET_UNREFERENCED_GRACE_HOURS } from "@/lib/sharing/share-config";
import { mintShareId, shareDocumentName } from "@/lib/sharing/share-name";
import { endShare, resetShare } from "@/lib/sharing/share-store";
import { parseShareHash } from "@/lib/sharing/share-token";
import { isSqliteBusyError } from "@/lib/sqlite-open";
import { hexOf, pngBytes } from "@/tests/helpers/share-asset-images";
import { createShareDb, seedShare } from "@/tests/helpers/share-db";
import { makeShareSecrets } from "@/tests/helpers/share-secrets";

const HOUR = 60 * 60 * 1000;
const GRACE = 24 * HOUR;
const EXPIRY = 30 * GRACE;
const QUOTA = {
  maxShareAssetBytes: 1_000_000,
  maxShareAssets: 100,
  maxAssetStoreBytes: 10_000_000,
};

let db: Database;
let root: string;
let dir: string;
let now: number;

beforeEach(() => {
  db = createShareDb();
  root = mkdtempSync(join(tmpdir(), "asset-sweep-"));
  dir = join(root, "assets");
  mkdirSync(dir);
  now = Date.UTC(2026, 11, 1, 3, 17);
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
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

/** Marks an asset as unlinked since `ageMs` ago (as an earlier run did). */
function unlinkedFor(hex: string, ageMs: number) {
  db.prepare("DELETE FROM share_assets WHERE hash = ?").run(hex);
  db.prepare("UPDATE assets SET unlinked_at = ? WHERE hash = ?").run(
    now - ageMs,
    hex,
  );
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

const sweep = (apply: boolean, at = now) =>
  sweepShareAssets(db, {
    dir,
    nowMs: at,
    graceMs: GRACE,
    shareExpiryMs: EXPIRY,
    apply,
  });

const snapshot = () =>
  JSON.stringify({
    links: links(),
    assets: db.query("SELECT * FROM assets ORDER BY hash").all(),
    files: readdirSync(root, { recursive: true }).map(String).sort(),
  });

describe("links and the unlinked grace", () => {
  it("keeps and touches referenced links, drops stale ones, and deletes their asset only a grace later", () => {
    const { shareId } = seedShare(db, now);
    const kept = upload(shareId, 1);
    const dropped = upload(shareId, 2);
    const recent = upload(shareId, 3, HOUR);
    storeDocument(shareId, [kept.hex]);

    expect(sweep(true)).toMatchObject({
      sharesScanned: 1,
      linksReferenced: 1,
      staleLinks: 1,
      newlyUnlinked: 1,
      unlinkedAssets: 0,
    });
    expect(
      links()
        .map((l) => l.hash)
        .sort(),
    ).toEqual([kept.hex, recent.hex].sort());
    expect(links().find((l) => l.hash === kept.hex)?.referenced_at).toBe(now);
    // Still on disk: its grace started now.
    expect(existsSync(fileOf(dropped.hex))).toBe(true);
    expect(sweep(true, now + GRACE - HOUR).unlinkedAssets).toBe(0);
    expect(sweep(true, now + GRACE + HOUR)).toMatchObject({
      unlinkedAssets: 1,
      unlinkedBytes: dropped.size,
    });
    expect(existsSync(fileOf(dropped.hex))).toBe(false);
    expect(existsSync(fileOf(kept.hex))).toBe(true);
  });

  it("a share stopped just before the run keeps its images for the grace", () => {
    const { shareId } = seedShare(db, now);
    const image = upload(shareId, 4);
    storeDocument(shareId, [image.hex]);
    endShare(db, shareId, "sharing_stopped", now - 60_000);
    expect(sweep(true)).toMatchObject({ newlyUnlinked: 1, unlinkedAssets: 0 });
    expect(existsSync(fileOf(image.hex))).toBe(true);
  });

  // The privacy page's "images within three days": with the default grace
  // the run after the one that saw an image unlinked deletes it, even when
  // the cron starts it a little before the full day (#460 review).
  it("with the default grace, the next daily run deletes an ended share's images", () => {
    const { shareId } = seedShare(db, now);
    const image = upload(shareId, 6);
    storeDocument(shareId, [image.hex]);
    endShare(db, shareId, "sharing_stopped", now - 60_000);
    const daily = (at: number) =>
      sweepShareAssets(db, {
        dir,
        nowMs: at,
        graceMs: ASSET_UNREFERENCED_GRACE_HOURS * HOUR,
        shareExpiryMs: EXPIRY,
        apply: true,
      });

    expect(daily(now)).toMatchObject({ newlyUnlinked: 1, unlinkedAssets: 0 });
    // The next 03:17 run, a few seconds early.
    expect(daily(now + 24 * HOUR - 5_000)).toMatchObject({ unlinkedAssets: 1 });
    expect(existsSync(fileOf(image.hex))).toBe(false);
  });

  it("an image linked again within the grace (restored, re-uploaded) is never deleted", () => {
    const { shareId } = seedShare(db, now);
    const image = upload(shareId, 5);
    // Its link went: the stored document didn't have it yet (save debounce).
    storeDocument(shareId, []);
    expect(sweep(true)).toMatchObject({ staleLinks: 1, newlyUnlinked: 1 });
    // The uploader's reconciliation links it again within the day.
    expect(
      linkAsset(
        db,
        shareId,
        {
          hash: image.hex,
          mime: "image/png",
          size: image.size,
          width: 5,
          height: 5,
        },
        QUOTA,
        now + HOUR,
        () => undefined,
      ).kind,
    ).toBe("linked");
    storeDocument(shareId, [image.hex]);
    expect(sweep(true, now + 2 * GRACE).unlinkedAssets).toBe(0);
    expect(existsSync(fileOf(image.hex))).toBe(true);
  });

  it("a dry run counts the same set a real run acts on, and changes nothing", () => {
    const { shareId } = seedShare(db, now);
    const kept = upload(shareId, 6);
    upload(shareId, 7);
    const old = upload(shareId, 8);
    unlinkedFor(old.hex, 2 * GRACE);
    storeDocument(shareId, [kept.hex]);
    mkdirSync(join(dir, "tmp"));
    writeFileSync(join(dir, "tmp", "left-over"), "x");
    age(join(dir, "tmp", "left-over"), 2 * GRACE);
    const before = snapshot();
    const dry = sweep(false);
    expect(snapshot()).toBe(before);
    expect(sweep(true)).toEqual(dry);
    expect(dry).toMatchObject({
      linksReferenced: 1,
      staleLinks: 1,
      newlyUnlinked: 1,
      unlinkedAssets: 1,
      tmpFiles: 1,
    });
  });

  it("an unreadable stored state keeps every link of that share", () => {
    const { shareId } = seedShare(db, now);
    const asset = upload(shareId, 9);
    db.prepare("INSERT INTO documents (name, data) VALUES (?, ?)").run(
      shareDocumentName(shareId),
      new Uint8Array([0xff, 0x00, 0x13]),
    );
    expect(sweep(true)).toMatchObject({ sharesUnreadable: 1, staleLinks: 0 });
    expect(links().map((l) => l.hash)).toEqual([asset.hex]);
  });

  it("does nothing where shares never ran", () => {
    const empty = new Database(":memory:");
    expect(
      sweepShareAssets(empty, {
        dir,
        nowMs: now,
        graceMs: GRACE,
        shareExpiryMs: EXPIRY,
        apply: true,
      }),
    ).toMatchObject({ sharesScanned: 0, unlinkedAssets: 0 });
    empty.close();
  });
});

describe("the disk walk (#338 review)", () => {
  it("deletes stray files (no row) and leftover uploads only past the grace", () => {
    const stray = hexOf(pngBytes(20, 20));
    mkdirSync(join(dir, stray.slice(0, 2)), { recursive: true });
    writeFileSync(fileOf(stray), pngBytes(20, 20));
    age(fileOf(stray), 2 * GRACE);
    const fresh = hexOf(pngBytes(21, 21));
    mkdirSync(join(dir, fresh.slice(0, 2)), { recursive: true });
    writeFileSync(fileOf(fresh), pngBytes(21, 21));
    mkdirSync(join(dir, "tmp"));
    writeFileSync(join(dir, "tmp", "in-progress"), "x");
    expect(sweep(true)).toMatchObject({ strayFiles: 1, tmpFiles: 0 });
    expect(existsSync(fileOf(stray))).toBe(false);
    expect(existsSync(fileOf(fresh))).toBe(true);
    expect(existsSync(join(dir, "tmp", "in-progress"))).toBe(true);
  });

  it("never follows a symlinked prefix: a file outside the store survives", () => {
    const outside = join(root, "outside");
    mkdirSync(outside);
    const hex = `ab${"0".repeat(62)}`;
    writeFileSync(join(outside, hex), "precious");
    age(join(outside, hex), 2 * GRACE);
    symlinkSync(outside, join(dir, "ab"));
    // A row for it too, unlinked long ago: the row's file path also runs
    // through the symlink.
    db.prepare(
      "INSERT INTO assets (hash, mime, size, width, height, first_seen_at, unlinked_at) VALUES (?, 'image/png', 8, 1, 1, ?, ?)",
    ).run(hex, now - 3 * GRACE, now - 2 * GRACE);
    const report = sweep(true);
    expect(existsSync(join(outside, hex))).toBe(true);
    expect(report.skippedEntries).toBeGreaterThanOrEqual(1);
    expect(report.unlinkedAssets).toBe(0);
  });

  it("skips a prefix that is a file, a 64-hex folder and symlinks in tmp/, and keeps going", () => {
    writeFileSync(join(dir, "cd"), "a file where a folder should be");
    const hexDir = `ef${"1".repeat(62)}`;
    mkdirSync(join(dir, "ef", hexDir), { recursive: true });
    mkdirSync(join(dir, "tmp"));
    const outside = join(root, "outside-tmp");
    writeFileSync(outside, "keep me");
    age(outside, 2 * GRACE);
    symlinkSync(outside, join(dir, "tmp", "link"));
    mkdirSync(join(dir, "tmp", "folder"));
    // A real stray next to them is still deleted.
    const stray = hexOf(pngBytes(22, 22));
    mkdirSync(join(dir, stray.slice(0, 2)), { recursive: true });
    writeFileSync(fileOf(stray), pngBytes(22, 22));
    age(fileOf(stray), 2 * GRACE);
    const report = sweep(true);
    expect(report.skippedEntries).toBe(4);
    expect(report.strayFiles).toBe(1);
    expect(existsSync(outside)).toBe(true);
    expect(existsSync(join(dir, "ef", hexDir))).toBe(true);
  });

  it("never touches quarantine/, the blocked images kept as evidence", () => {
    const evidence = join(dir, QUARANTINE_DIR, "share-1");
    mkdirSync(evidence, { recursive: true });
    const hex = hexOf(pngBytes(25, 25));
    // Old, hex-named, with no row: anywhere else it would be a stray.
    for (const path of [join(dir, QUARANTINE_DIR, hex), join(evidence, hex)]) {
      writeFileSync(path, pngBytes(25, 25));
      age(path, 10 * GRACE);
    }
    const before = readdirSync(join(dir, QUARANTINE_DIR), { recursive: true })
      .map(String)
      .sort();
    const dry = sweep(false);
    const report = sweep(true);
    expect(
      readdirSync(join(dir, QUARANTINE_DIR), { recursive: true })
        .map(String)
        .sort(),
    ).toEqual(before);
    for (const counts of [dry, report]) {
      expect(counts.strayFiles).toBe(0);
      expect(counts.skippedEntries).toBe(0);
    }
  });

  it("a delete that stays busy is skipped and counted; the rest of the run goes on", () => {
    const { shareId } = seedShare(db, now);
    const first = upload(shareId, 23);
    const second = upload(shareId, 24);
    unlinkedFor(first.hex, 2 * GRACE);
    unlinkedFor(second.hex, 2 * GRACE);
    // Another connection holds the write lock while the sweep runs.
    const path = join(root, "db.sqlite");
    db.close();
    db = new Database(path);
    db.exec("PRAGMA busy_timeout = 0");
    // Rebuild the state in the file database.
    db.exec(
      "CREATE TABLE share_assets (share_id TEXT, hash TEXT, size INTEGER, uploaded_at INTEGER, referenced_at INTEGER, PRIMARY KEY (share_id, hash))",
    );
    db.exec(
      "CREATE TABLE assets (hash TEXT PRIMARY KEY, mime TEXT, size INTEGER, width INTEGER, height INTEGER, first_seen_at INTEGER, unlinked_at INTEGER)",
    );
    for (const asset of [first, second])
      db.prepare(
        "INSERT INTO assets VALUES (?, 'image/png', ?, 1, 1, ?, ?)",
      ).run(asset.hex, asset.size, now - 3 * GRACE, now - 2 * GRACE);
    const other = new Database(path);
    other.exec("BEGIN IMMEDIATE");
    try {
      const report = sweep(true);
      expect(report.skippedDeletes).toBe(2);
      expect(existsSync(fileOf(first.hex))).toBe(true);
    } finally {
      other.exec("ROLLBACK");
      other.close();
    }
    expect(sweep(true).unlinkedAssets).toBe(2);
  });
});

describe("blocked hashes (#357 re-review)", () => {
  it("keeps a blocked image's row and file however long it has had no link", () => {
    const { shareId } = seedShare(db, now);
    const image = upload(shareId, 40);
    blockAsset(db, image.hex, "evidence", now - 3 * GRACE);
    // `end --preserve` dropped its links long ago.
    unlinkedFor(image.hex, 3 * GRACE);
    for (const at of [now, now + 2 * GRACE, now + 10 * GRACE]) {
      expect(sweep(false, at)).toMatchObject({
        unlinkedAssets: 0,
        newlyUnlinked: 0,
      });
      expect(sweep(true, at)).toMatchObject({
        unlinkedAssets: 0,
        strayFiles: 0,
      });
    }
    expect(
      db.query("SELECT hash FROM assets WHERE hash = ?").get(image.hex),
    ).toEqual({ hash: image.hex });
    expect(existsSync(fileOf(image.hex))).toBe(true);
  });

  it("never deletes a blocked hash's stray file, nor its row through the delete helper", () => {
    const hex = hexOf(pngBytes(41, 41));
    mkdirSync(join(dir, hex.slice(0, 2)), { recursive: true });
    writeFileSync(fileOf(hex), pngBytes(41, 41));
    age(fileOf(hex), 3 * GRACE);
    blockAsset(db, hex, "evidence", now);
    expect(sweep(true).strayFiles).toBe(0);
    expect(existsSync(fileOf(hex))).toBe(true);
    let removed = false;
    expect(
      deleteUnlinkedAsset(
        db,
        hex,
        () => true,
        () => {
          removed = true;
        },
      ),
    ).toBe(false);
    expect(removed).toBe(false);
  });

  it("sweeps as usual where no blocklist table exists", () => {
    const { shareId } = seedShare(db, now);
    const image = upload(shareId, 42);
    unlinkedFor(image.hex, 2 * GRACE);
    db.exec("DROP TABLE blocked_assets");
    expect(sweep(true).unlinkedAssets).toBe(1);
    expect(existsSync(fileOf(image.hex))).toBe(false);
  });
});

describe("race safety against an upload of the same bytes", () => {
  it("a link made after the sweep deleted puts the file back, inside its transaction", () => {
    const { shareId } = seedShare(db, now);
    const { shareId: other } = seedShare(db, now);
    const old = upload(shareId, 30);
    unlinkedFor(old.hex, 2 * GRACE);
    const tmp = join(dir, "tmp", "incoming");
    mkdirSync(join(dir, "tmp"));
    writeFileSync(tmp, pngBytes(30, 30));
    expect(sweep(true).unlinkedAssets).toBe(1);
    expect(existsSync(fileOf(old.hex))).toBe(false);
    const result = linkAsset(
      db,
      other,
      {
        hash: old.hex,
        mime: "image/png",
        size: old.size,
        width: 30,
        height: 30,
      },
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
    // Linked again: its grace is reset.
    expect(
      db.query("SELECT unlinked_at FROM assets WHERE hash = ?").get(old.hex),
    ).toEqual({ unlinked_at: null });
  });

  it("a sweep delete re-checks for a link inside its transaction", () => {
    const { shareId } = seedShare(db, now);
    const asset = upload(shareId, 31);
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
});

describe("two connections, as the Hocus and editor-purge processes", () => {
  type Kind = "orphan file" | "unlinked asset";
  const KINDS: Kind[] = ["orphan file", "unlinked asset"];
  let hocus: Database;

  beforeEach(() => {
    // The sweep's connection fails fast instead of waiting on the lock.
    db.close();
    const path = join(root, "db.sqlite");
    db = createShareDb(path);
    db.exec("PRAGMA busy_timeout = 0");
    hocus = new Database(path);
    hocus.exec("PRAGMA busy_timeout = 0");
  });
  afterEach(() => hocus.close());

  /** A file older than the grace, with no row or with an unlinked one. */
  function stale(kind: Kind, seed: number) {
    const bytes = pngBytes(seed, seed);
    const hex = hexOf(bytes);
    if (kind === "orphan file") {
      mkdirSync(join(dir, hex.slice(0, 2)), { recursive: true });
      writeFileSync(fileOf(hex), bytes);
      age(fileOf(hex), 2 * GRACE);
    } else {
      upload(seedShare(db, now).shareId, seed);
      unlinkedFor(hex, 2 * GRACE);
    }
    return { hex, bytes };
  }

  /** The upload route's link on the Hocus connection: dedupe by file. */
  function link(hex: string, bytes: Uint8Array, during?: () => void) {
    const { shareId } = seedShare(hocus, now);
    const tmp = join(dir, "tmp", `incoming-${hex}`);
    mkdirSync(join(dir, "tmp"), { recursive: true });
    writeFileSync(tmp, bytes);
    return linkAsset(
      hocus,
      shareId,
      {
        hash: hex,
        mime: "image/png",
        size: bytes.byteLength,
        width: 1,
        height: 1,
      },
      QUOTA,
      now,
      () => {
        // The dedupe: a file on disk is trusted and the rename skipped.
        const present = existsSync(fileOf(hex));
        if (!present) {
          mkdirSync(join(dir, hex.slice(0, 2)), { recursive: true });
          renameSync(tmp, fileOf(hex));
        }
        // Then, before this link commits, the other process runs.
        during?.();
      },
    );
  }

  const linkedRow = (hex: string) =>
    db.query("SELECT unlinked_at FROM assets WHERE hash = ?").get(hex);

  for (const kind of KINDS) {
    it(`${kind}: a sweep while the upload's link is open deletes nothing; the next sees the link`, () => {
      const { hex, bytes } = stale(kind, kind === "orphan file" ? 50 : 51);
      let during: ReturnType<typeof sweep> | null = null;
      // The upload trusts the file on disk and skips its rename; the sweep
      // runs right after, before that link commits.
      const result = link(hex, bytes, () => {
        during = sweep(true);
      });
      expect(result.kind).toBe("linked");
      expect(during).toMatchObject({
        skippedDeletes: 1,
        unlinkedAssets: 0,
        strayFiles: 0,
      });
      expect(existsSync(fileOf(hex))).toBe(true);
      expect(sweep(true)).toMatchObject({
        skippedDeletes: 0,
        unlinkedAssets: 0,
        strayFiles: 0,
      });
      expect(existsSync(fileOf(hex))).toBe(true);
      expect(linkedRow(hex)).toEqual({ unlinked_at: null });
    });

    it(`${kind}: an upload while the sweep's delete is open waits, then puts the file back`, () => {
      const { hex, bytes } = stale(kind, kind === "orphan file" ? 52 : 53);
      let blocked: unknown = null;
      // As the sweep's own re-check: no row, or still unlinked.
      const stillStale = () =>
        kind === "unlinked asset" || linkedRow(hex) === null;
      const deleted = deleteUnlinkedAsset(db, hex, stillStale, () => {
        rmSync(fileOf(hex), { force: true });
        // The upload cannot start its link (nor check for the file) until
        // the sweep's delete commits.
        try {
          link(hex, bytes);
        } catch (error) {
          blocked = error;
        }
      });
      expect(deleted).toBe(true);
      expect(isSqliteBusyError(blocked)).toBe(true);
      expect(existsSync(fileOf(hex))).toBe(false);
      // The upload's retry finds no file and places its own.
      expect(link(hex, bytes).kind).toBe("linked");
      expect(existsSync(fileOf(hex))).toBe(true);
      expect(linkedRow(hex)).toEqual({ unlinked_at: null });
      expect(sweep(true)).toMatchObject({
        unlinkedAssets: 0,
        strayFiles: 0,
      });
      expect(existsSync(fileOf(hex))).toBe(true);
    });
  }

  it("a link committed between the sweep's check and its mark leaves unlinked_at unset", () => {
    const { shareId } = seedShare(db, now);
    const image = upload(shareId, 54);
    db.prepare("DELETE FROM share_assets WHERE hash = ?").run(image.hex);
    // The sweep reads the asset's links (none), then Hocus commits a link
    // of the same bytes, then the sweep marks.
    const racing = new Proxy(db, {
      get(target, key) {
        if (key !== "prepare") {
          const value = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        }
        return (sql: string) => {
          const statement = target.prepare(sql);
          if (!sql.startsWith("SELECT share_id FROM share_assets"))
            return statement;
          return {
            all: (...args: [string]) => {
              const rows = statement.all(...args);
              expect(link(image.hex, pngBytes(54, 54)).kind).toBe("linked");
              return rows;
            },
          };
        };
      },
    });
    const report = sweepShareAssets(racing, {
      dir,
      nowMs: now,
      graceMs: GRACE,
      shareExpiryMs: EXPIRY,
      apply: true,
    });
    expect(report.newlyUnlinked).toBe(0);
    expect(linkedRow(image.hex)).toEqual({ unlinked_at: null });
    // Linked, so never deleted however long after.
    expect(sweep(true, now + 10 * GRACE).unlinkedAssets).toBe(0);
    expect(existsSync(fileOf(image.hex))).toBe(true);
  });

  it("a busy mark is skipped and counted; the rest of the run goes on", () => {
    const { shareId } = seedShare(db, now);
    const image = upload(shareId, 55);
    db.prepare("DELETE FROM share_assets WHERE hash = ?").run(image.hex);
    hocus.exec("BEGIN IMMEDIATE");
    try {
      expect(sweep(true)).toMatchObject({
        newlyUnlinked: 0,
        skippedDeletes: 1,
      });
    } finally {
      hocus.exec("ROLLBACK");
    }
    expect(sweep(true).newlyUnlinked).toBe(1);
    expect(linkedRow(image.hex)).toEqual({ unlinked_at: now });
  });
});

describe("shares without a stored document, and a symlinked store (#338 final review)", () => {
  it("keeps the links and files of a live share with no stored document, until it ends", () => {
    const { shareId } = seedShare(db, now);
    // Uploaded long ago by the clock of its links, but the share is live.
    const image = upload(shareId, 60);
    expect(sweep(true, now + 30 * 60_000)).toMatchObject({
      sharesNotStored: 1,
      staleLinks: 0,
      newlyUnlinked: 0,
    });
    expect(links().map((row) => row.hash)).toEqual([image.hex]);
    // Ending it drops the links; the asset's grace starts then.
    endShare(db, shareId, "sharing_stopped", now + HOUR / 2);
    expect(sweep(true, now + HOUR / 2).newlyUnlinked).toBe(1);
    expect(existsSync(fileOf(image.hex))).toBe(true);
  });

  it("lets an abandoned share's links age out once it is past its expiry, though nobody ended it", () => {
    // Pending and never stored: expired an hour after its create.
    const { shareId: pending } = seedShare(db, now);
    const first = upload(pending, 63);
    // Committed once, unedited past SHARE_EXPIRY_DAYS, document gone.
    const { shareId: idle } = seedShare(db, now - 2 * EXPIRY);
    const second = upload(idle, 64);
    db.prepare(
      "UPDATE shares SET status = 'committed', last_edit_at = ? WHERE share_id = ?",
    ).run(now - 2 * EXPIRY, idle);
    expect(sweep(true, now + 2 * HOUR)).toMatchObject({
      sharesNotStored: 0,
      staleLinks: 2,
      newlyUnlinked: 2,
    });
    expect(links()).toEqual([]);
    expect(sweep(true, now + 2 * HOUR + 2 * GRACE).unlinkedAssets).toBe(2);
    for (const image of [first, second])
      expect(existsSync(fileOf(image.hex))).toBe(false);
  });

  it("keeps the links a reset copied while the new document isn't stored yet", () => {
    const { shareId } = seedShare(db, now);
    const image = upload(shareId, 61);
    storeDocument(shareId, [image.hex]);
    const secrets = makeShareSecrets();
    const next = mintShareId();
    expect(
      resetShare(
        db,
        shareId,
        {
          shareId: next,
          editHash: parseShareHash(secrets.hashes.edit_hash) as Buffer,
          viewHash: parseShareHash(secrets.hashes.view_hash) as Buffer,
          ownerHash: parseShareHash(secrets.hashes.owner_hash) as Buffer,
          schema: 3,
          createdIpHash: "ip-hash",
        },
        now,
      ),
    ).toBe(true);
    // The sweep runs before the new link's first save.
    expect(sweep(true, now + 30 * 60_000)).toMatchObject({
      sharesNotStored: 1,
      staleLinks: 0,
      unlinkedAssets: 0,
    });
    expect(links()).toMatchObject([{ share_id: next, hash: image.hex }]);
    expect(existsSync(fileOf(image.hex))).toBe(true);
  });

  describe("an assets folder that is a symlink", () => {
    let warn: Mock<typeof console.warn>;
    beforeEach(() => {
      warn = spyOn(console, "warn").mockImplementation(() => undefined);
    });
    afterEach(() => warn.mockRestore());

    it("is never walked: counted and logged", () => {
      const elsewhere = join(root, "elsewhere");
      const hex = hexOf(pngBytes(62, 62));
      mkdirSync(join(elsewhere, hex.slice(0, 2)), { recursive: true });
      writeFileSync(join(elsewhere, hex.slice(0, 2), hex), pngBytes(62, 62));
      age(join(elsewhere, hex.slice(0, 2), hex), 3 * GRACE);
      rmSync(dir, { recursive: true });
      symlinkSync(elsewhere, dir);
      expect(sweep(true)).toMatchObject({ strayFiles: 0, skippedEntries: 1 });
      expect(existsSync(join(elsewhere, hex.slice(0, 2), hex))).toBe(true);
      const events = warn.mock.calls.map(
        ([line]) => JSON.parse(String(line)).event,
      );
      expect(events).toEqual(["share_asset_sweep_assets_symlink"]);
      // A real folder logs nothing.
      warn.mockClear();
      rmSync(dir);
      mkdirSync(dir);
      sweep(true);
      expect(warn).not.toHaveBeenCalled();
    });
  });
});
