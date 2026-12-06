/**
 * The purge's share expiry (`endExpiredShares`): it ends exactly the shares
 * `isShareExpired` calls expired, and never one edited since it listed it.
 */
import type { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { isTombstoned } from "@/lib/security/activity-store";
import { shareDocumentName } from "@/lib/sharing/share-name";
import {
  endExpiredShares,
  endShare,
  endShareIfExpired,
  findExpiredShareIds,
  getShare,
  isShareExpired,
  PENDING_SHARE_TTL_MS,
  recordShareStored,
  type ShareRow,
} from "@/lib/sharing/share-store";
import { isSqliteBusyError } from "@/lib/sqlite-open";
import { createShareDb, seedShare } from "@/tests/helpers/share-db";

const DAY = 24 * 60 * 60 * 1000;
const EXPIRY = 30 * DAY;
const NOW = 1_000 * DAY;

/** A share created at `createdAt`, first stored at `storedAt` if given. */
function share(db: Database, createdAt: number, storedAt?: number): string {
  const { shareId } = seedShare(db, createdAt);
  if (storedAt !== undefined) {
    db.prepare("INSERT INTO documents (name, data) VALUES (?, ?)").run(
      shareDocumentName(shareId),
      new Uint8Array([1, 2, 3]),
    );
    recordShareStored(db, shareId, 3, storedAt);
  }
  return shareId;
}

const row = (db: Database, shareId: string) =>
  getShare(db, shareId) as ShareRow;

const stored = (db: Database, shareId: string) =>
  db
    .prepare("SELECT 1 FROM documents WHERE name = ?")
    .get(shareDocumentName(shareId)) !== null;

/** Every kind of share, each side of both cutoffs. */
function seedAll(db: Database) {
  const pendingCutoff = NOW - PENDING_SHARE_TTL_MS;
  const committedCutoff = NOW - EXPIRY;
  const ids = {
    pendingFresh: share(db, NOW - 60_000),
    pendingAtCutoff: share(db, pendingCutoff),
    pendingOld: share(db, pendingCutoff - 1),
    committedFresh: share(db, NOW - 40 * DAY, NOW - DAY),
    committedAtCutoff: share(db, NOW - 40 * DAY, committedCutoff),
    committedOld: share(db, NOW - 40 * DAY, committedCutoff - 1),
    endedOld: share(db, NOW - 90 * DAY, NOW - 80 * DAY),
  };
  endShare(db, ids.endedOld, "sharing_stopped", NOW - 70 * DAY);
  return ids;
}

describe("findExpiredShareIds", () => {
  it("lists exactly the shares isShareExpired calls expired", () => {
    const db = createShareDb();
    const ids = seedAll(db);

    const expired = findExpiredShareIds(db, NOW, EXPIRY);

    const all = Object.values(ids);
    expect(expired.sort()).toEqual(
      all.filter((id) => isShareExpired(row(db, id), NOW, EXPIRY)).sort(),
    );
    expect(expired.sort()).toEqual([ids.pendingOld, ids.committedOld].sort());
    db.close();
  });

  it("writes nothing", () => {
    const db = createShareDb();
    seedAll(db);
    const before = db.prepare("SELECT * FROM shares ORDER BY share_id").all();

    findExpiredShareIds(db, NOW, EXPIRY);

    expect(db.prepare("SELECT * FROM shares ORDER BY share_id").all()).toEqual(
      before,
    );
    db.close();
  });
});

describe("endExpiredShares", () => {
  it("ends only the expired shares, as a connection would", () => {
    const db = createShareDb();
    const ids = seedAll(db);

    const { endedIds: ended, busyIds } = endExpiredShares(db, NOW, EXPIRY);

    expect(busyIds).toEqual([]);
    expect(ended.sort()).toEqual([ids.pendingOld, ids.committedOld].sort());
    for (const id of ended) {
      expect(row(db, id)).toMatchObject({
        status: "ended",
        ended_reason: "expired",
        ended_at: NOW,
      });
      expect(stored(db, id)).toBe(false);
      expect(isTombstoned(db, shareDocumentName(id))).toBe(true);
    }
    for (const id of [
      ids.pendingFresh,
      ids.pendingAtCutoff,
      ids.committedFresh,
      ids.committedAtCutoff,
    ]) {
      expect(row(db, id).status).not.toBe("ended");
      expect(isTombstoned(db, shareDocumentName(id))).toBe(false);
    }
    expect(stored(db, ids.committedFresh)).toBe(true);
    expect(stored(db, ids.committedAtCutoff)).toBe(true);
    // An ended share keeps its reason and date.
    expect(row(db, ids.endedOld)).toMatchObject({
      ended_reason: "sharing_stopped",
      ended_at: NOW - 70 * DAY,
    });
    db.close();
  });

  it("ends nothing on a second run", () => {
    const db = createShareDb();
    seedAll(db);
    endExpiredShares(db, NOW, EXPIRY);

    expect(endExpiredShares(db, NOW, EXPIRY)).toEqual({
      endedIds: [],
      busyIds: [],
    });
    db.close();
  });

  it("ends nothing when no share has expired", () => {
    const db = createShareDb();
    share(db, NOW - 60_000);
    share(db, NOW - 40 * DAY, NOW - DAY);

    expect(endExpiredShares(db, NOW, EXPIRY)).toEqual({
      endedIds: [],
      busyIds: [],
    });
    db.close();
  });
});

describe("endShareIfExpired", () => {
  it("refuses a share that is not expired, or already ended", () => {
    const db = createShareDb();
    const ids = seedAll(db);

    expect(endShareIfExpired(db, ids.committedFresh, NOW, EXPIRY)).toBe(false);
    expect(endShareIfExpired(db, ids.pendingFresh, NOW, EXPIRY)).toBe(false);
    expect(endShareIfExpired(db, ids.endedOld, NOW, EXPIRY)).toBe(false);
    expect(endShareIfExpired(db, "missing", NOW, EXPIRY)).toBe(false);
    expect(row(db, ids.committedFresh).status).toBe("committed");
    expect(row(db, ids.endedOld).ended_reason).toBe("sharing_stopped");
    db.close();
  });
});

// The purge and Hocus are two processes on one WAL file.
describe("share expiry against a second connection (real SQLite file)", () => {
  let dir: string;
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const open = () => {
    dir = mkdtempSync(path.join(tmpdir(), "share-expiry-"));
    const file = path.join(dir, "db.sqlite");
    const purge = createShareDb(file);
    const hocus = createShareDb(file);
    return { purge, hocus };
  };

  it("keeps a share edited after the purge listed it", () => {
    const { purge, hocus } = open();
    const id = share(purge, NOW - 40 * DAY, NOW - EXPIRY - DAY);
    expect(findExpiredShareIds(purge, NOW, EXPIRY)).toEqual([id]);

    // Hocus stores an edit before the purge ends the share.
    recordShareStored(hocus, id, 4, NOW - 1_000);

    expect(endShareIfExpired(purge, id, NOW, EXPIRY)).toBe(false);
    expect(row(hocus, id)).toMatchObject({
      status: "committed",
      last_edit_at: NOW - 1_000,
    });
    expect(stored(hocus, id)).toBe(true);
    expect(isTombstoned(hocus, shareDocumentName(id))).toBe(false);
    purge.close();
    hocus.close();
  });

  it("keeps a pending share first saved after the purge listed it", () => {
    const { purge, hocus } = open();
    const id = share(purge, NOW - 2 * PENDING_SHARE_TTL_MS);
    expect(findExpiredShareIds(purge, NOW, EXPIRY)).toEqual([id]);

    recordShareStored(hocus, id, 4, NOW - 1_000);

    expect(endShareIfExpired(purge, id, NOW, EXPIRY)).toBe(false);
    expect(row(hocus, id).status).toBe("committed");
    purge.close();
    hocus.close();
  });

  it("ends an expired share for every connection, and an edit after that changes nothing", () => {
    const { purge, hocus } = open();
    const id = share(purge, NOW - 40 * DAY, NOW - EXPIRY - DAY);

    expect(endExpiredShares(purge, NOW, EXPIRY)).toEqual({
      endedIds: [id],
      busyIds: [],
    });

    expect(row(hocus, id)).toMatchObject({
      status: "ended",
      ended_reason: "expired",
    });
    expect(stored(hocus, id)).toBe(false);
    expect(isTombstoned(hocus, shareDocumentName(id))).toBe(true);
    // A late store from Hocus never reopens it.
    recordShareStored(hocus, id, 4, NOW + 1_000);
    expect(row(hocus, id).status).toBe("ended");
    purge.close();
    hocus.close();
  });

  it("waits for a write Hocus holds, then re-checks", () => {
    const { purge, hocus } = open();
    purge.exec("PRAGMA busy_timeout = 0");
    const id = share(purge, NOW - 40 * DAY, NOW - EXPIRY - DAY);

    hocus.exec("BEGIN IMMEDIATE");
    recordShareStored(hocus, id, 4, NOW - 1_000);
    // Hocus holds the write lock: the purge can't end the share meanwhile.
    expect(() => endShareIfExpired(purge, id, NOW, EXPIRY)).toThrow();
    hocus.exec("COMMIT");

    expect(endShareIfExpired(purge, id, NOW, EXPIRY)).toBe(false);
    expect(row(purge, id).status).toBe("committed");
    purge.close();
    hocus.close();
  });

  /**
   * The purge's connection, whose first `busyTries` share transactions
   * fail with the real `SQLITE_BUSY` error Hocus holding the lock gives.
   */
  const busyAtFirst = (purge: Database, hocus: Database, busyTries: number) => {
    purge.exec("PRAGMA busy_timeout = 0");
    hocus.exec("BEGIN IMMEDIATE");
    let busy: unknown;
    try {
      purge.exec("BEGIN IMMEDIATE");
    } catch (error) {
      busy = error;
    }
    hocus.exec("ROLLBACK");
    expect(isSqliteBusyError(busy)).toBe(true);
    let left = busyTries;
    return new Proxy(purge, {
      get(target, key) {
        if (key !== "transaction") {
          const value = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        }
        return (run: () => unknown) => {
          const transaction = target.transaction(run);
          return {
            immediate: () => {
              if (left > 0) {
                left -= 1;
                throw busy;
              }
              return transaction.immediate();
            },
          };
        };
      },
    });
  };

  it("retries a share whose end finds the write lock taken", () => {
    const { purge, hocus } = open();
    const id = share(purge, NOW - 40 * DAY, NOW - EXPIRY - DAY);

    expect(endExpiredShares(busyAtFirst(purge, hocus, 2), NOW, EXPIRY)).toEqual(
      { endedIds: [id], busyIds: [] },
    );
    expect(row(hocus, id).status).toBe("ended");
    purge.close();
    hocus.close();
  });

  it("skips a share that stays busy and ends the rest", () => {
    const { purge, hocus } = open();
    const first = share(purge, NOW - 40 * DAY, NOW - EXPIRY - 2 * DAY);
    const second = share(purge, NOW - 40 * DAY, NOW - EXPIRY - DAY);

    expect(endExpiredShares(busyAtFirst(purge, hocus, 3), NOW, EXPIRY)).toEqual(
      { endedIds: [second], busyIds: [first] },
    );
    expect(row(hocus, first).status).toBe("committed");
    expect(row(hocus, second).status).toBe("ended");
    // The next run ends it.
    expect(endExpiredShares(purge, NOW, EXPIRY)).toEqual({
      endedIds: [first],
      busyIds: [],
    });
    purge.close();
    hocus.close();
  });
});
