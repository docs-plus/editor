import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it, vi } from "bun:test";

import { Hocuspocus } from "@hocuspocus/server";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";

import { createSqlitePersistence, stateLoads } from "@/lib/hocus-persistence";
import {
  encodeGuardCollected,
  isGuardCollected,
  markGuardCollected,
} from "@/lib/security/collected-plants";
import type { GuardrailDecision } from "@/lib/security/ws-guardrails";

const ALLOW: GuardrailDecision = { allowed: true };

let db: Database;

function createServer(
  canStore: (name: string, size: number) => GuardrailDecision = () => ALLOW,
  onStored: (name: string, size: number) => void = () => {},
): Hocuspocus {
  return new Hocuspocus({
    quiet: true,
    debounce: 0,
    extensions: [createSqlitePersistence(db, { canStore, onStored })],
  });
}

/**
 * Disconnects without the direct-connection forced unload, so the document
 * goes through the same debounced store + unload path as a closed WebSocket.
 */
async function writeText(
  server: Hocuspocus,
  name: string,
  text: string,
): Promise<void> {
  const connection = await server.openDirectConnection(name);
  await connection.transact((doc) => doc.getText("body").insert(0, text));
  await connection.disconnect({ unloadImmediately: false });
  await waitForUnload(server);
}

/** Waits (up to 1 s) for the debounced store + unload. */
async function waitForUnload(server: Hocuspocus): Promise<void> {
  const deadline = Date.now() + 1000;
  while (server.getDocumentsCount() > 0) {
    if (Date.now() > deadline) throw new Error("document was not unloaded");
    await Bun.sleep(10);
  }
}

async function readText(server: Hocuspocus, name: string): Promise<string> {
  const connection = await server.openDirectConnection(name);
  const text = connection.document?.getText("body").toString() ?? "";
  await connection.disconnect();
  return text;
}

function storedNames(): string[] {
  return (
    db.prepare('SELECT name FROM "documents"').all() as Array<{
      name: string;
    }>
  ).map((row) => row.name);
}

describe("createSqlitePersistence", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    db?.close();
  });

  it("stores state and loads it in a fresh server", async () => {
    db = new Database(":memory:");
    const onStored = vi.fn();
    await writeText(createServer(undefined, onStored), "doc-a", "hello");

    expect(storedNames()).toEqual(["doc-a"]);
    expect(onStored).toHaveBeenCalledWith("doc-a", expect.any(Number));
    expect(await readText(createServer(), "doc-a")).toBe("hello");
  });

  it("loads rows written by @hocuspocus/extension-sqlite", async () => {
    db = new Database(":memory:");
    db.exec(`CREATE TABLE IF NOT EXISTS "documents" (
      "name" varchar(255) NOT NULL,
      "data" blob NOT NULL,
      UNIQUE(name)
    )`);
    const legacy = new Y.Doc();
    legacy.getText("body").insert(0, "from v3");
    db.prepare(
      `INSERT INTO "documents" ("name", "data") VALUES ($name, $data)
        ON CONFLICT(name) DO UPDATE SET data = $data`,
    ).run({ name: "legacy", data: Buffer.from(Y.encodeStateAsUpdate(legacy)) });

    expect(await readText(createServer(), "legacy")).toBe("from v3");
  });

  it("keeps the clocks the guard collected with the document, and drops them with it (#421)", async () => {
    db = new Database(":memory:");
    const writer = createServer();
    const connection = await writer.openDirectConnection("plants");
    await connection.transact((doc) => {
      markGuardCollected(doc, 3001, 0, 20);
      markGuardCollected(doc, 3002, 5, 6);
      markGuardCollected(doc, 3002, 9, 12);
      doc.getText("body").insert(0, "changed");
    });
    const written = encodeGuardCollected(connection.document as Y.Doc);
    await connection.disconnect({ unloadImmediately: false });
    await waitForUnload(writer);

    // Unloaded, then loaded again (as after a restart): the record is back.
    const reader = await createServer().openDirectConnection("plants");
    const loaded = reader.document as Y.Doc;
    expect(isGuardCollected(loaded, 3002, 10)).toBe(true);
    expect(isGuardCollected(loaded, 3002, 7)).toBe(false);
    expect(encodeGuardCollected(loaded)).toEqual(written);
    await reader.disconnect();

    db.prepare('DELETE FROM "documents" WHERE name = ?').run("plants");
    expect(db.prepare('SELECT name FROM "guard_collected_runs"').all()).toEqual(
      [],
    );
  });

  it("skips denied stores and still unloads the document", async () => {
    db = new Database(":memory:");
    const onStored = vi.fn();
    const server = createServer(
      () => ({ allowed: false, reason: "max_document_size_exceeded" }),
      onStored,
    );
    vi.spyOn(console, "error").mockImplementation(() => {});

    // writeText waits for the unload; a plain error would pin the document.
    await writeText(server, "too-big", "x".repeat(4096));

    expect(storedNames()).toEqual([]);
    expect(onStored).not.toHaveBeenCalled();
  });

  it("drops a poison held pending and keeps the honest edits made after it", async () => {
    db = new Database(":memory:");
    const onStored = vi.fn();
    const server = createServer(undefined, onStored);
    await writeText(server, "doc-b", "good");
    const goodStores = onStored.mock.calls.length;
    expect(goodStores).toBeGreaterThan(0);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});

    // Poison the in-memory document past the guard: a struct pointing at
    // its own client's future clock, held pending and stored with it.
    const connection = await server.openDirectConnection("doc-b");
    const doc = connection.document as Y.Doc;
    const client = doc.store.clients.keys().next().value as number;
    const state = Y.getState(doc.store, client);
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 1);
    encoding.writeVarUint(encoder, 2);
    encoding.writeVarUint(encoder, client);
    encoding.writeVarUint(encoder, state - 1);
    encoding.writeUint8(encoder, 4 | 0x40);
    encoding.writeVarUint(encoder, 4242);
    encoding.writeVarUint(encoder, 0);
    encoding.writeVarString(encoder, "x");
    encoding.writeUint8(encoder, 4 | 0x80);
    encoding.writeVarUint(encoder, client);
    encoding.writeVarUint(encoder, state + 5);
    encoding.writeVarString(encoder, "y");
    encoding.writeVarUint(encoder, 0);
    Y.applyUpdate(doc, encoding.toUint8Array(encoder));
    expect(stateLoads(Y.encodeStateAsUpdate(doc))).toBe(false);
    await connection.transact((document) =>
      document.getText("body").insert(0, "!"),
    );
    await connection.disconnect({ unloadImmediately: false });
    await waitForUnload(server);

    // Stored without the pending poison: the honest edit made after it
    // ("!") survives a reload, and the stored state loads.
    expect(onStored.mock.calls.length).toBeGreaterThan(goodStores);
    expect(
      warn.mock.calls.map((call) => JSON.parse(String(call[0])).event),
    ).toEqual(["document_store_dropped_pending"]);
    expect(await readText(createServer(), "doc-b")).toBe("!good");
    const row = db
      .prepare('SELECT data FROM "documents" WHERE name = ?')
      .get("doc-b") as { data: Uint8Array };
    expect(stateLoads(row.data)).toBe(true);
  });
});
