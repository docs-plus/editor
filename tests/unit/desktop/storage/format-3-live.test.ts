/**
 * Format 3 (P4.0): the Live tables. `remotes` keeps sealed secrets the
 * worker never opens and refuses anything malformed; `versions` keeps 14
 * automatic and 20 labelled per document, builds a pre-wipe version from the
 * rows before a remote batch, and keeps its images through GC.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import * as Y from "yjs";

import { StorageError } from "@/desktop/storage/engine/errors";
import { IDLE_MS, type Library } from "@/desktop/storage/engine/library";
import { TRASH_RETENTION_MS } from "@/desktop/storage/engine/library-index";
import type { PutRemoteInput } from "@/desktop/storage/engine/remotes";
import { FORMAT_VERSION } from "@/desktop/storage/engine/schema";
import {
  MAX_AUTO_VERSIONS,
  MAX_LABELLED_VERSIONS,
  MAX_VERSION_BYTES,
  VERSION_BUDGET_BYTES,
} from "@/desktop/storage/engine/versions";
import { formatAssetRef } from "@/lib/assets/asset-ref";
import { sha256Hex } from "@/lib/assets/hash";
import { ASSET_GC_GRACE_MS } from "@/lib/platform/blob-store";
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
const SERVER = "wss://ws.tiny.docs.plus";
const sealed = (byte: number) => new Uint8Array(48).fill(byte);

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

function codeOf(run: () => unknown): string | null {
  try {
    run();
    return null;
  } catch (error) {
    expect(error).toBeInstanceOf(StorageError);
    return (error as StorageError).code;
  }
}

function sharedInput(docId: string, extra: Partial<PutRemoteInput> = {}) {
  return {
    docId,
    server: SERVER,
    shareId: SHARE,
    role: "edit" as const,
    status: "live" as const,
    statusReason: null,
    secrets: { edit: sealed(1), view: null, owner: sealed(2) },
    ...extra,
  };
}

/** Types `text` into the document as one stored update; returns its seq. */
function type(docId: string, doc: Y.Doc, text: string): number {
  let update: Uint8Array = new Uint8Array();
  doc.once("update", (u: Uint8Array) => {
    update = u;
  });
  doc.getText("t").insert(doc.getText("t").length, text);
  return library.append(docId, "w", { origin: "local", update });
}

function textOf(state: Uint8Array): string {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc.getText("t").toString();
}

describe("format 3", () => {
  test("a format-1 library migrates through 2 and 3 and keeps its content", () => {
    library.shutdown();
    const older = createTempDir();
    try {
      writeFormat1Library(older.dir, { docs: 3, folders: 1 });
      const migrated = openTestLibrary(older.dir, createTestHost(clock));
      expect(migrated.status).toMatchObject({
        formatVersion: FORMAT_VERSION,
        readOnly: null,
      });
      expect(migrated.listRemotes()).toEqual([]);
      migrated.shutdown();
    } finally {
      older.cleanUp();
    }
  });
});

describe("remotes", () => {
  test("stores a share and never returns its secrets outside remoteSecrets", () => {
    const { id } = library.createDoc();
    clock.advance(1000);
    const row = library.putRemote(sharedInput(id));
    expect(row).toEqual({
      docId: id,
      server: SERVER,
      shareId: SHARE,
      role: "edit",
      owner: true,
      status: "live",
      statusReason: null,
      createdAt: clock.now,
      modifiedAt: clock.now,
      received: false,
    });
    expect(JSON.stringify(library.getRemote(id))).not.toContain("secret");
    expect(library.findRemote(SERVER, SHARE)).toEqual({
      docId: id,
      trashed: false,
    });
    library.trashDoc(id);
    expect(library.findRemote(SERVER, SHARE)).toEqual({
      docId: id,
      trashed: true,
    });
    library.restoreDoc(id);
    expect(
      library.findRemote(SERVER, "1b0c5f0e-6a4b-4c1d-9e2f-3a4b5c6d7e8f"),
    ).toBeNull();
    expect(library.remoteSecrets(id)).toEqual({
      edit: sealed(1),
      view: null,
      owner: sealed(2),
    });
    expect(library.listRemotes().map((r) => r.docId)).toEqual([id]);
  });

  test("received: only an update from the server counts (P4.5, #440 review)", () => {
    const { id } = library.createDoc();
    library.putRemote(
      sharedInput(id, {
        secrets: { edit: sealed(1), view: null, owner: null },
      }),
    );
    library.load(id, "w");
    // A join's window stores the schema stamp (a migration) and maybe a
    // local edit before its first sync: neither is the server's content.
    library.append(id, "w", {
      origin: "migration",
      update: Y.encodeStateAsUpdate(new Y.Doc()),
      schemaTo: 1,
    });
    type(id, new Y.Doc(), "mine");
    expect(library.getRemote(id)?.received).toBe(false);
    const server = new Y.Doc();
    server.getText("t").insert(0, "Q4 plan");
    library.append(id, "w", {
      origin: "remote",
      update: Y.encodeStateAsUpdate(server),
    });
    expect(library.getRemote(id)?.received).toBe(true);
    expect(library.listRemotes()[0]?.received).toBe(true);
  });

  test("a reset replaces the row but keeps when it was first shared", () => {
    const { id } = library.createDoc();
    const first = library.putRemote(sharedInput(id));
    clock.advance(5000);
    const next = library.putRemote(
      sharedInput(id, { shareId: "2b0c5f0e-6a4b-4c1d-9e2f-3a4b5c6d7e8f" }),
    );
    expect(next.createdAt).toBe(first.createdAt);
    expect(next.modifiedAt).toBe(clock.now);
    expect(library.findRemote(SERVER, SHARE)).toBeNull();
  });

  test("status changes persist paused reasons and refuse the wrong ones", () => {
    const { id } = library.createDoc();
    library.putRemote(sharedInput(id));
    expect(library.setRemoteStatus(id, "paused", "too_large").status).toBe(
      "paused",
    );
    expect(
      library.setRemoteStatus(id, "ended", "link_reset").statusReason,
    ).toBe("link_reset");
    expect(codeOf(() => library.setRemoteStatus(id, "paused", "busy"))).toBe(
      "invalid_argument",
    );
    expect(codeOf(() => library.setRemoteStatus(id, "live", "too_large"))).toBe(
      "invalid_argument",
    );
    expect(
      codeOf(() => library.setRemoteStatus(id, "teleported" as never, null)),
    ).toBe("invalid_argument");
    expect(
      codeOf(() => library.setRemoteStatus(crypto.randomUUID(), "live", null)),
    ).toBe("not_found");
  });

  test("refuses malformed rows", () => {
    const { id } = library.createDoc();
    const refused = (extra: Partial<PutRemoteInput>) =>
      codeOf(() => library.putRemote(sharedInput(id, extra)));
    for (const server of [
      "https://ws.tiny.docs.plus",
      "wss://ws.tiny.docs.plus/path",
      "wss://user:pass@ws.tiny.docs.plus",
      "wss://ws.tiny.docs.plus?q=1",
      "wss://*.docs.plus",
      "wss://ws.tiny.docs.plus;connect-src *",
    ])
      expect(refused({ server })).toBe("invalid_argument");
    for (const shareId of ["not-a-uuid", SHARE.toUpperCase(), `${SHARE}x`])
      expect(refused({ shareId })).toBe("invalid_argument");
    expect(
      refused({
        role: "view",
        secrets: { edit: sealed(1), view: sealed(3), owner: null },
      }),
    ).toBe("invalid_argument");
    expect(
      refused({
        role: "view",
        secrets: { edit: null, view: null, owner: null },
      }),
    ).toBe("invalid_argument");
    expect(
      refused({ secrets: { edit: null, view: null, owner: sealed(2) } }),
    ).toBe("invalid_argument");
    expect(
      refused({
        secrets: { edit: new Uint8Array(2048), view: null, owner: null },
      }),
    ).toBe("invalid_argument");
    expect(refused({ status: "paused", statusReason: null })).toBe(
      "invalid_argument",
    );
    expect(refused({ role: "owner" as never })).toBe("invalid_argument");
  });

  test("a view joiner keeps only the view secret", () => {
    const { id } = library.createDoc();
    const row = library.putRemote(
      sharedInput(id, {
        role: "view",
        status: "view_only",
        secrets: { edit: null, view: sealed(3), owner: null },
      }),
    );
    expect(row).toMatchObject({ role: "view", owner: false });
  });

  test("one share belongs to one document; templates and Trash are never shared", () => {
    const a = library.createDoc();
    const b = library.createDoc();
    library.putRemote(sharedInput(a.id));
    expect(codeOf(() => library.putRemote(sharedInput(b.id)))).toBe(
      "invalid_argument",
    );
    library.trashDoc(b.id);
    expect(
      codeOf(() =>
        library.putRemote(
          sharedInput(b.id, {
            shareId: "3b0c5f0e-6a4b-4c1d-9e2f-3a4b5c6d7e8f",
          }),
        ),
      ),
    ).toBe("not_found");
  });

  test("Keep as Local deletes the row and its secrets; a purge cascades", () => {
    const kept = library.createDoc();
    library.putRemote(sharedInput(kept.id));
    expect(library.deleteRemote(kept.id)).toBe(true);
    expect(library.getRemote(kept.id)).toBeNull();
    expect(library.remoteSecrets(kept.id)).toBeNull();
    expect(library.deleteRemote(kept.id)).toBe(false);

    const purged = library.createDoc();
    library.putRemote(sharedInput(purged.id));
    library.saveVersion(purged.id, { kind: "auto" });
    library.trashDoc(purged.id);
    library.purgeDoc(purged.id);
    expect(library.listRemotes()).toEqual([]);
    expect(library.listVersions(purged.id)).toEqual([]);
  });
});

describe("versions", () => {
  test("keep the newest 14 automatic and 20 labelled per document (T8's limits)", () => {
    const { id } = library.createDoc();
    const other = library.createDoc();
    library.load(id, "w");
    const doc = new Y.Doc();
    for (let i = 0; i < 40; i++) {
      type(id, doc, `a${i} `);
      clock.advance(1000);
      library.saveVersion(id, { kind: "auto" });
      if (i < 25) library.saveVersion(id, { kind: "labelled", label: `L${i}` });
    }
    library.saveVersion(other.id, { kind: "auto" });
    const list = library.listVersions(id);
    expect(list.filter((v) => v.kind === "auto")).toHaveLength(
      MAX_AUTO_VERSIONS,
    );
    expect(list.filter((v) => v.kind === "labelled")).toHaveLength(
      MAX_LABELLED_VERSIONS,
    );
    // Newest first, and the oldest of each kind went.
    expect(list[0]?.kind).toBe("auto");
    expect(list.find((v) => v.kind === "labelled")?.label).toBe("L24");
    expect(list.at(-1)?.label).toBe("L5");
    expect(library.listVersions(other.id)).toHaveLength(1);
    const newest = list.find((v) => v.kind === "auto");
    expect(textOf(library.readVersion(id, newest?.id ?? 0))).toContain("a39 ");
  });

  test("labels are cleaned, and empty or long ones refused", () => {
    const { id } = library.createDoc();
    expect(
      library.saveVersion(id, { kind: "labelled", label: "  Draft‮ 2\u0007 " })
        .label,
    ).toBe("Draft 2");
    expect(
      codeOf(() =>
        library.saveVersion(id, { kind: "labelled", label: " \u0000 " }),
      ),
    ).toBe("invalid_argument");
    expect(
      codeOf(() =>
        library.saveVersion(id, { kind: "labelled", label: "x".repeat(101) }),
      ),
    ).toBe("invalid_argument");
    expect(codeOf(() => library.readVersion(id, 9999))).toBe("not_found");
  });

  test("a pre-wipe version is built from the rows before the wipe (T14)", () => {
    const { id } = library.createDoc();
    library.load(id, "w");
    const doc = new Y.Doc();
    type(id, doc, "The whole plan. ");
    type(id, doc, "With details.");
    // A collaborator's batch deletes almost everything.
    let wipe: Uint8Array = new Uint8Array();
    doc.once("update", (u: Uint8Array) => {
      wipe = u;
    });
    doc.getText("t").delete(0, doc.getText("t").length - 1);
    const wipeSeq = library.append(id, "w", { origin: "remote", update: wipe });
    const saved = library.saveVersion(id, {
      kind: "pre_wipe",
      beforeSeq: wipeSeq,
    });
    expect(saved.kind).toBe("pre_wipe");
    expect(saved.uptoSeq).toBe(wipeSeq - 1);
    expect(textOf(library.readVersion(id, saved.id))).toBe(
      "The whole plan. With details.",
    );
    expect(textOf(library.stateOf(id))).toBe(".");

    // Once a compaction folds the wipe in, that state is gone: refused,
    // never a "restore point" holding the wiped text.
    library.compact(id, "w", Y.encodeStateAsUpdate(doc), wipeSeq);
    expect(
      codeOf(() =>
        library.saveVersion(id, { kind: "pre_wipe", beforeSeq: wipeSeq }),
      ),
    ).toBe("not_found");
    expect(
      codeOf(() => library.saveVersion(id, { kind: "pre_wipe", beforeSeq: 0 })),
    ).toBe("invalid_argument");
  });

  test("a version keeps its images through GC until it is pruned", async () => {
    const { id } = library.createDoc();
    holdDoc(library, id);
    const bytes = contractImage(1);
    const { hex } = library.putAsset(TEST_OWNER, {
      docId: id,
      bytes,
      mime: "image/png",
      hex: await sha256Hex(bytes),
      origin: "insert",
    });
    const doc = new Y.Doc();
    let update: Uint8Array = new Uint8Array();
    doc.once("update", (u: Uint8Array) => {
      update = u;
    });
    doc.getText("t").insert(0, formatAssetRef(hex));
    library.append(id, TEST_OWNER, { origin: "local", update });
    library.saveVersion(id, { kind: "labelled", label: "with image" });

    // The image leaves the document and the stored state.
    let removal: Uint8Array = new Uint8Array();
    doc.once("update", (u: Uint8Array) => {
      removal = u;
    });
    doc.getText("t").delete(0, doc.getText("t").length);
    const seq = library.append(id, TEST_OWNER, {
      origin: "local",
      update: removal,
    });
    library.compact(id, TEST_OWNER, Y.encodeStateAsUpdate(doc), seq);
    library.recountAssets(id, TEST_OWNER, []);
    clock.advance(ASSET_GC_GRACE_MS + IDLE_MS);
    library.gcAssets();
    expect(library.hasAssets([hex])).toEqual([hex]);

    // Twenty newer labelled versions push it out; then GC may collect.
    for (let i = 0; i < MAX_LABELLED_VERSIONS; i++) {
      clock.advance(1000);
      library.saveVersion(id, { kind: "labelled", label: `v${i}` });
    }
    clock.advance(ASSET_GC_GRACE_MS + IDLE_MS);
    library.gcAssets();
    expect(library.hasAssets([hex])).toEqual([]);
  });
});

describe("versions after the #276 review", () => {
  test("an identical automatic save returns the newest instead of a copy", () => {
    const { id } = library.createDoc();
    library.load(id, "w");
    const doc = new Y.Doc();
    type(id, doc, "same");
    const first = library.saveVersion(id, { kind: "auto" });
    clock.advance(1000);
    const again = library.saveVersion(id, { kind: "auto" });
    expect(again).toEqual(first);
    // A labelled save is the writer's choice: always kept.
    const named = library.saveVersion(id, { kind: "labelled", label: "Mine" });
    expect(named.id).not.toBe(first.id);
    expect(library.listVersions(id)).toHaveLength(2);
  });

  test("states are garbage-collected: deleted text isn't kept", () => {
    const { id } = library.createDoc();
    library.load(id, "w");
    const doc = new Y.Doc();
    const secret = "deleted-paragraph-".repeat(200);
    type(id, doc, secret);
    let removal: Uint8Array = new Uint8Array();
    doc.once("update", (u: Uint8Array) => {
      removal = u;
    });
    doc.getText("t").delete(0, doc.getText("t").length);
    library.append(id, "w", { origin: "local", update: removal });
    type(id, doc, "kept");
    const saved = library.saveVersion(id, { kind: "auto" });
    const bytes = library.readVersion(id, saved.id);
    expect(textOf(bytes)).toBe("kept");
    expect(new TextDecoder().decode(bytes)).not.toContain("deleted-paragraph");
    expect(saved.sizeBytes).toBeLessThan(secret.length);
  });

  test("a caller may pass the state; newest is by id, not by time", () => {
    const { id } = library.createDoc();
    const other = new Y.Doc();
    other.getText("t").insert(0, "from the caller");
    const saved = library.saveVersion(id, {
      kind: "labelled",
      label: "Before restore",
      state: Y.encodeStateAsUpdate(other),
    });
    expect(saved.uptoSeq).toBe(0);
    expect(textOf(library.readVersion(id, saved.id))).toBe("from the caller");
    // The clock goes back (a clock change): order still follows ids.
    clock.advance(-60_000);
    const later = library.saveVersion(id, { kind: "labelled", label: "Later" });
    expect(library.listVersions(id).map((v) => v.id)).toEqual([
      later.id,
      saved.id,
    ]);
    expect(
      codeOf(() =>
        library.saveVersion(id, {
          kind: "auto",
          state: new Uint8Array([1, 2, 3, 250]),
        }),
      ),
    ).toBe("invalid_argument");
  });

  test("bytes are capped per version and per document", () => {
    const { id } = library.createDoc();
    const big = (bytes: number, seed: string) => {
      const doc = new Y.Doc();
      // Random text: Yjs stores it as is, so the state is about `bytes` long.
      const random = new Uint8Array(bytes / 2);
      crypto.getRandomValues(random);
      doc.getText("t").insert(0, seed + Buffer.from(random).toString("hex"));
      return Y.encodeStateAsUpdate(doc);
    };
    expect(
      codeOf(() =>
        library.saveVersion(id, {
          kind: "auto",
          state: big(MAX_VERSION_BYTES + 1024, "x"),
        }),
      ),
    ).toBe("too_large");
    const tenMiB = 10 * 1024 * 1024;
    const saved: number[] = [];
    for (let i = 0; i < 8; i++)
      saved.push(
        library.saveVersion(id, {
          kind: i < 2 ? "labelled" : "auto",
          ...(i < 2 ? { label: `L${i}` } : {}),
          state: big(tenMiB, `v${i}`),
        } as never).id,
      );
    const kept = library.listVersions(id);
    const total = kept.reduce((sum, v) => sum + v.sizeBytes, 0);
    expect(total).toBeLessThanOrEqual(VERSION_BUDGET_BYTES);
    // The oldest automatic went first; the labelled ones stayed.
    expect(kept.filter((v) => v.kind === "labelled")).toHaveLength(2);
    expect(kept[0]?.id).toBe(saved.at(-1) as number);
    expect(kept.some((v) => v.id === saved[2])).toBe(false);
  });

  test("the Updated marker's column is in format 3 (#274 stamps it)", () => {
    const { id } = library.createDoc();
    const raw = (
      library as unknown as {
        conn: { prepare(sql: string): { get(id: string): unknown } };
      }
    ).conn
      .prepare("SELECT remote_changed_at FROM docs WHERE id = ?")
      .get(id);
    expect(raw).toEqual({ remote_changed_at: null });
  });
});

describe("remote secrets after the #276 review", () => {
  test("a pending share keeps its owner secret before anything uploads", () => {
    const { id } = library.createDoc();
    library.putRemote(sharedInput(id, { status: "pending" }));
    expect(library.getRemote(id)?.status).toBe("pending");
    expect(library.remoteSecrets(id)?.owner).toEqual(sealed(2));
    expect(library.setRemoteStatus(id, "live", null).status).toBe("live");
  });

  test("one secret can be replaced or cleared, within the row's rules", () => {
    const { id } = library.createDoc();
    library.putRemote(sharedInput(id));
    library.setRemoteSecret(id, "owner", sealed(9));
    expect(library.remoteSecrets(id)?.owner).toEqual(sealed(9));
    library.setRemoteSecret(id, "owner", null);
    expect(library.getRemote(id)?.owner).toBe(false);
    expect(codeOf(() => library.setRemoteSecret(id, "edit", null))).toBe(
      "invalid_argument",
    );
    expect(
      codeOf(() => library.setRemoteSecret(id, "sealed" as never, sealed(1))),
    ).toBe("invalid_argument");
    expect(
      codeOf(() =>
        library.setRemoteSecret(crypto.randomUUID(), "edit", sealed(1)),
      ),
    ).toBe("not_found");

    const viewer = library.createDoc();
    library.putRemote(
      sharedInput(viewer.id, {
        shareId: "4b0c5f0e-6a4b-4c1d-9e2f-3a4b5c6d7e8f",
        role: "view",
        status: "view_only",
        secrets: { edit: null, view: sealed(3), owner: null },
      }),
    );
    expect(
      codeOf(() => library.setRemoteSecret(viewer.id, "owner", sealed(1))),
    ).toBe("invalid_argument");
  });
});

describe("the Trash purge never orphans a link (#323 review)", () => {
  test("a document whose share only this device can stop stays in Trash; others go", async () => {
    const shared = library.createDoc();
    const plain = library.createDoc();
    library.putRemote(sharedInput(shared.id));
    library.trashDoc(shared.id);
    library.trashDoc(plain.id);
    clock.advance(TRASH_RETENTION_MS + IDLE_MS + 1000);
    await library.runIdleJobs();
    expect(library.trashList().items.map((item) => item.id)).toEqual([
      shared.id,
    ]);
    expect(library.remoteSecrets(shared.id)?.owner).not.toBeNull();
  });

  test("a folder holding such a document stays too, and sharesInFolder finds it", async () => {
    const folder = library.createFolder({ name: "Plans" });
    const { id } = library.createDoc({ folderId: folder?.id ?? null });
    library.putRemote(sharedInput(id));
    expect(library.sharesInFolder(folder?.id ?? "")).toEqual([
      { docId: id, owner: true, title: "" },
    ]);
    library.trashFolder(folder?.id ?? "");
    clock.advance(TRASH_RETENTION_MS + IDLE_MS + 1000);
    await library.runIdleJobs();
    expect(library.getRemote(id)).not.toBeNull();
    expect(library.sharesInFolder(folder?.id ?? "")).toHaveLength(1);
  });
});

describe("identity in meta", () => {
  test("reads null until written, and caps its size", () => {
    expect(library.readIdentity()).toBeNull();
    library.writeIdentity('{"name":"Quick Otter","color":"#64B5F6"}');
    expect(library.readIdentity()).toBe(
      '{"name":"Quick Otter","color":"#64B5F6"}',
    );
    expect(codeOf(() => library.writeIdentity("x".repeat(4096)))).toBe(
      "invalid_argument",
    );
  });
});
