/**
 * Format 4 (P4.4d): `share_blobs`, what the server has for a share. Rows
 * are kept only for a share a `remotes` row still has, go with that row
 * (Stop sharing, a purge's cascade, a reset's new share id), and a
 * joiner's verified download stores the bytes and the row together.
 */

import { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { join } from "node:path";

import { StorageError } from "@/desktop/storage/engine/errors";
import type { Library } from "@/desktop/storage/engine/library";
import { LIBRARY_FILE } from "@/desktop/storage/engine/library";
import { FORMAT_VERSION } from "@/desktop/storage/engine/schema";
import { sha256Hex } from "@/lib/assets/hash";
import { contractImage } from "@/tests/helpers/blob-store-contract";
import { holdDoc, TEST_OWNER } from "@/tests/helpers/engine-blob-store";
import { writeFormat1Library } from "@/tests/helpers/format-1-library";
import {
  createClock,
  createTempDir,
  createTestHost,
  openTestLibrary,
  type TestClock,
} from "@/tests/helpers/storage-library";

const SHARE = "0b0c5f0e-6a4b-4c1d-9e2f-3a4b5c6d7e8f";
const RESET = "1c1d6f1f-7b5c-4d2e-8f30-4b5c6d7e8f90";
const SERVER = "wss://ws.tiny.docs.plus";
const sealed = (byte: number) => new Uint8Array(48).fill(byte);
const H1 = "a".repeat(64);
const H2 = "b".repeat(64);

let temp: ReturnType<typeof createTempDir>;
let clock: TestClock;
let library: Library;

beforeEach(() => {
  temp = createTempDir();
  clock = createClock();
  library = openTestLibrary(temp.dir, createTestHost(clock), { idleMs: 0 });
});
afterEach(() => {
  try {
    library.shutdown();
  } catch {
    // already shut down
  }
  temp.cleanUp();
});

function share(docId: string, shareId = SHARE) {
  return library.putRemote({
    docId,
    server: SERVER,
    shareId,
    role: "edit",
    status: "live",
    statusReason: null,
    secrets: { edit: sealed(1), view: null, owner: sealed(2) },
  });
}

function codeOf(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    expect(error).toBeInstanceOf(StorageError);
    return (error as StorageError).code;
  }
}

describe("format 4", () => {
  test("a fresh library is at format 4 with the table and its trigger", () => {
    expect(FORMAT_VERSION).toBe(4);
    expect(library.status.formatVersion).toBe(4);
    library.shutdown();
    const db = new Database(join(temp.dir, LIBRARY_FILE));
    const names = db
      .query(
        "SELECT type, name FROM sqlite_master WHERE name LIKE 'share_blobs%' ORDER BY name",
      )
      .all();
    db.close();
    expect(names).toEqual([
      { type: "table", name: "share_blobs" },
      { type: "trigger", name: "share_blobs_follow_remotes" },
    ]);
  });

  test("a format-1 library migrates to 4 with the same schema text as a fresh one", () => {
    library.shutdown();
    const older = createTempDir();
    try {
      writeFormat1Library(older.dir, { docs: 2, folders: 1 });
      openTestLibrary(older.dir, createTestHost(clock)).shutdown();
      const schemaOf = (dir: string) => {
        const db = new Database(join(dir, LIBRARY_FILE));
        const rows = db
          .query(
            "SELECT sql FROM sqlite_master WHERE name LIKE 'share_blobs%' ORDER BY name",
          )
          .all();
        db.close();
        return rows;
      };
      expect(schemaOf(older.dir)).toEqual(schemaOf(temp.dir));
    } finally {
      older.cleanUp();
    }
  });
});

describe("share_blobs", () => {
  test("confirms only for a share a remotes row holds, in the order asked", () => {
    const doc = library.createDoc();
    expect(library.confirmShareBlobs(SHARE, [H1])).toBe(0);
    share(doc.id);
    expect(library.confirmShareBlobs(SHARE, [H2, H1])).toBe(2);
    expect(
      library.confirmedShareBlobs(SHARE, [H1, H2, "c".repeat(64)]),
    ).toEqual([H1, H2]);
    expect(library.confirmedShareBlobs(RESET, [H1])).toEqual([]);
  });

  test("refuses a malformed hash or too many", () => {
    const doc = library.createDoc();
    share(doc.id);
    expect(codeOf(() => library.confirmShareBlobs(SHARE, ["ZZ"]))).toBe(
      "invalid_argument",
    );
    expect(
      codeOf(() =>
        library.confirmedShareBlobs(SHARE, new Array(501).fill(H1) as string[]),
      ),
    ).toBe("invalid_argument");
  });

  test("forget drops the rows a 404 contradicted", () => {
    const doc = library.createDoc();
    share(doc.id);
    library.confirmShareBlobs(SHARE, [H1, H2]);
    expect(library.forgetShareBlobs(SHARE, [H1])).toBe(1);
    expect(library.confirmedShareBlobs(SHARE, [H1, H2])).toEqual([H2]);
  });

  test("rows go with the share: stop, a reset's new id, and a purge", () => {
    const a = library.createDoc();
    share(a.id);
    library.confirmShareBlobs(SHARE, [H1]);
    // A status change keeps them.
    library.setRemoteStatus(a.id, "paused", "too_large");
    expect(library.confirmedShareBlobs(SHARE, [H1])).toEqual([H1]);
    // Reset: a new share id for the document drops the old id's rows.
    share(a.id, RESET);
    expect(library.confirmedShareBlobs(SHARE, [H1])).toEqual([]);
    library.confirmShareBlobs(RESET, [H1]);
    // Stop sharing deletes the row and, through the trigger, its images.
    library.deleteRemote(a.id);
    expect(library.confirmedShareBlobs(RESET, [H1])).toEqual([]);

    const b = library.createDoc();
    share(b.id);
    library.confirmShareBlobs(SHARE, [H2]);
    library.trashDoc(b.id);
    library.purgeDoc(b.id);
    expect(library.confirmedShareBlobs(SHARE, [H2])).toEqual([]);
  });
});

describe("asset sizes and joiner downloads", () => {
  test("sizes only the images stored with their bytes", async () => {
    const doc = library.createDoc();
    holdDoc(library, doc.id);
    const bytes = contractImage(1);
    const { hex } = library.putAsset(TEST_OWNER, {
      docId: doc.id,
      bytes,
      mime: "image/png",
      hex: await sha256Hex(bytes),
      origin: "insert",
    });
    expect(library.assetSizes([H1, hex])).toEqual([
      { hex, size: bytes.byteLength },
    ]);
  });

  test("docBlobHashes names only the document's own images, dropped or not", async () => {
    const doc = library.createDoc();
    holdDoc(library, doc.id);
    const hex = (
      await (async () => {
        const bytes = contractImage(9);
        return library.putAsset(TEST_OWNER, {
          docId: doc.id,
          bytes,
          mime: "image/png",
          hex: await sha256Hex(bytes),
          origin: "insert",
        });
      })()
    ).hex;
    const other = library.createDoc();
    expect(library.docBlobHashes(doc.id, [hex, H1])).toEqual([hex]);
    expect(library.docBlobHashes(other.id, [hex])).toEqual([]);
    // Dropped by a recount (undo can bring it back): still its own.
    library.recountAssets(doc.id, TEST_OWNER, []);
    expect(library.docBlobHashes(doc.id, [hex])).toEqual([hex]);
  });

  test("a joiner's download is stored as fetched with its share's row", async () => {
    const doc = library.createDoc();
    share(doc.id);
    const bytes = contractImage(2);
    const hex = await sha256Hex(bytes);
    const stored = library.putSharedAsset(
      { docId: doc.id, bytes, mime: "image/png", hex },
      SHARE,
    );
    expect(stored.hex).toBe(hex);
    expect(library.hasAssets([hex])).toEqual([hex]);
    expect(library.confirmedShareBlobs(SHARE, [hex])).toEqual([hex]);
    library.shutdown();
    const db = new Database(join(temp.dir, LIBRARY_FILE));
    expect(
      db.query("SELECT origin FROM blobs WHERE hash = ?").get(hex),
    ).toEqual({ origin: "fetched" });
    db.close();
  });

  test("a download is refused without the share, or with the wrong bytes", async () => {
    const doc = library.createDoc();
    const bytes = contractImage(3);
    const hex = await sha256Hex(bytes);
    expect(
      codeOf(() =>
        library.putSharedAsset(
          { docId: doc.id, bytes, mime: "image/png", hex },
          SHARE,
        ),
      ),
    ).toBe("not_found");
    share(doc.id);
    expect(
      codeOf(() =>
        library.putSharedAsset(
          { docId: doc.id, bytes, mime: "image/png", hex: H1 },
          SHARE,
        ),
      ),
    ).toBe("invalid_image");
    expect(library.hasAssets([hex, H1])).toEqual([]);
  });
});
