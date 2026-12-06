/**
 * Hocus fills a stored ragged table whose fill is past the editor's share
 * (`TABLE_FILL_CLIENT_MAX_BYTES`) once, when the document loads, under its
 * own client id, before any client syncs (#423), leaves a smaller one to
 * the editor, and skips a fill past its share of the room under the size
 * cap, with a log line. With Redis on (more than one Hocus may write a
 * document) it fills nothing.
 */
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
import path from "node:path";

import type { JSONContent } from "@tiptap/core";
import { prosemirrorJSONToYDoc } from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { getHeadlessSchema } from "@/lib/headless/headless-schema";
import { DOCUMENTS_SCHEMA } from "@/lib/hocus-persistence";
import {
  createTempDbPath,
  type SpawnedHocus,
  spawnHocus,
} from "@/tests/helpers/spawn-hocus";

type ProviderModule = typeof import("@hocuspocus/provider");
type HocuspocusProvider = InstanceType<ProviderModule["HocuspocusProvider"]>;
type HocuspocusProviderWebsocket = InstanceType<
  ProviderModule["HocuspocusProviderWebsocket"]
>;

/** The real provider (other files mock it); see hocus-client-gate.test.ts. */
const { HocuspocusProvider, HocuspocusProviderWebsocket }: ProviderModule =
  await import(
    `${Bun.resolveSync("@hocuspocus/provider", import.meta.dir)}?unmocked`
  );

const TIMEOUT_MS = 30_000;
const WAIT_MS = 10_000;
/** Room for 700 short rows' fill (67 KB), not for 2,000's. */
const MAX_DOC_SIZE_BYTES = 400_000;

const servers: SpawnedHocus[] = [];
const sockets: HocuspocusProviderWebsocket[] = [];
const providers: HocuspocusProvider[] = [];

/** Closes this test's clients and stops its servers. */
async function stopAll() {
  for (const provider of providers.splice(0)) provider.destroy();
  for (const socket of sockets.splice(0)) socket.destroy();
  for (const server of servers.splice(0)) {
    await server.stop();
    rmSync(path.dirname(server.dbPath), { recursive: true, force: true });
  }
}

afterEach(stopAll);

async function waitFor(condition: () => boolean, what: string) {
  const deadline = Date.now() + WAIT_MS;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(20);
  }
}

const text = (value: string): JSONContent => ({ type: "text", text: value });
const cell = (value: string): JSONContent => ({
  type: "tableCell",
  content: [{ type: "paragraph", content: [text(value)] }],
});

/** Two cells above `rows` one-cell rows. */
const raggedDoc = (rows: number): JSONContent => ({
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: [text("Title")] },
    {
      type: "table",
      content: [
        { type: "tableRow", content: [cell("a"), cell("b")] },
        ...Array.from({ length: rows }, (_, i) => ({
          type: "tableRow",
          content: [cell(`secret-${i}`)],
        })),
      ],
    },
  ],
});

/** A database holding each `[name, document]` as stored state. */
function seed(docs: [string, JSONContent][]): string {
  const dbPath = createTempDbPath();
  const db = new Database(dbPath);
  db.exec(DOCUMENTS_SCHEMA);
  for (const [name, json] of docs)
    db.prepare('INSERT INTO "documents" ("name", "data") VALUES (?, ?)').run(
      name,
      Y.encodeStateAsUpdate(
        prosemirrorJSONToYDoc(getHeadlessSchema(), json, "default"),
      ),
    );
  db.close();
  return dbPath;
}

/** A synced raw client on its own socket, and the reasons it was closed. */
async function connect(server: SpawnedHocus, name: string) {
  const socket = new HocuspocusProviderWebsocket({
    url: `${server.url}/?schema=2&build=test`,
    maxAttempts: 1,
  });
  sockets.push(socket);
  const document = new Y.Doc();
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    name,
    document,
  });
  providers.push(provider);
  const closes: string[] = [];
  provider.on("close", ({ event }: { event: { reason: string } }) =>
    closes.push(event.reason),
  );
  provider.attach();
  await waitFor(() => provider.isSynced, `${name} synced`);
  return { document, provider, closes };
}

const tableOf = (doc: Y.Doc) =>
  doc.getXmlFragment("default").get(1) as Y.XmlElement;

/** Each row's cell count. */
const rowWidths = (doc: Y.Doc) =>
  tableOf(doc)
    .toArray()
    .map((row) => (row as Y.XmlElement).length);

/** The text of `doc`'s cell `index` in row `row`. */
const cellText = (doc: Y.Doc, row: number, index: number) => {
  const rowXml = tableOf(doc).get(row) as Y.XmlElement;
  const paragraph = (rowXml.get(index) as Y.XmlElement).get(0) as Y.XmlElement;
  let textXml = paragraph.get(0) as Y.XmlText | undefined;
  if (!textXml) {
    textXml = new Y.XmlText();
    paragraph.insert(0, [textXml]);
  }
  return textXml;
};

function readStored(dbPath: string, name: string): Y.Doc {
  const db = new Database(dbPath, { readonly: true });
  try {
    const row = db
      .prepare<{ data: Uint8Array }, [string]>(
        'SELECT data FROM "documents" WHERE name = ?',
      )
      .get(name);
    const doc = new Y.Doc();
    if (row) Y.applyUpdate(doc, row.data);
    return doc;
  } finally {
    db.close();
  }
}

describe("hocus-server table fill on load (#423)", () => {
  it(
    "fills a stored ragged table once, under its own id, before two clients sync together",
    async () => {
      const name = crypto.randomUUID();
      const dbPath = seed([[name, raggedDoc(700)]]);
      const server = await spawnHocus({
        DB_PATH: dbPath,
        MAX_DOC_SIZE_BYTES: String(MAX_DOC_SIZE_BYTES),
      });
      servers.push(server);

      const [one, two] = await Promise.all([
        connect(server, name),
        connect(server, name),
      ]);
      for (const client of [one, two])
        expect(rowWidths(client.document).every((n) => n === 2)).toBe(true);
      // Every filled cell is one writer's: neither client's.
      const writers = new Set(
        tableOf(one.document)
          .toArray()
          .slice(1)
          .map(
            (row) =>
              ((row as Y.XmlElement).get(1) as Y.XmlElement)._item?.id.client,
          ),
      );
      expect(writers.size).toBe(1);
      const [serverId] = [...writers];
      expect(serverId).not.toBe(one.document.clientID);
      expect(serverId).not.toBe(two.document.clientID);

      // Both type into filled cells at once; nothing is added twice.
      cellText(one.document, 3, 1).insert(0, "one");
      cellText(two.document, 3, 1).insert(0, "two");
      await waitFor(
        () =>
          !one.provider.hasUnsyncedChanges &&
          !two.provider.hasUnsyncedChanges &&
          tableOf(one.document).toString() === tableOf(two.document).toString(),
        "clients converge",
      );
      expect(rowWidths(one.document).every((n) => n === 2)).toBe(true);
      expect(tableOf(one.document).toString()).toContain("one");
      expect(tableOf(one.document).toString()).toContain("two");
      expect(one.closes).toEqual([]);
      expect(two.closes).toEqual([]);

      await server.stop();
      expect(server.logs()).toContain(
        `[hocus] filled 700 cell(s) in 1 ragged table(s) in "${name}"`,
      );
      expect(server.stderr()).not.toContain("table_fill_skipped");
      expect(rowWidths(readStored(dbPath, name)).every((n) => n === 2)).toBe(
        true,
      );
    },
    TIMEOUT_MS,
  );

  it(
    "leaves a table the editor fills (40 short rows) as stored",
    async () => {
      const name = crypto.randomUUID();
      const dbPath = seed([[name, raggedDoc(40)]]);
      const server = await spawnHocus({
        DB_PATH: dbPath,
        MAX_DOC_SIZE_BYTES: String(MAX_DOC_SIZE_BYTES),
      });
      servers.push(server);
      const client = await connect(server, name);
      expect(rowWidths(client.document).slice(1)).toEqual(
        Array.from({ length: 40 }, () => 1),
      );
      await server.stop();
      expect(server.logs()).not.toContain("[hocus] filled");
      expect(server.stderr()).not.toContain("table_fill_skipped");
    },
    TIMEOUT_MS,
  );

  /** A Redis of this test's own, on a free port, or null without one. */
  async function startRedis(): Promise<{ port: number; stop(): void } | null> {
    const bin = Bun.which("redis-server");
    if (!bin) return null;
    const probe = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { data() {} },
    });
    const { port } = probe;
    probe.stop(true);
    const proc = Bun.spawn(
      [bin, "--port", String(port), "--save", "", "--appendonly", "no"],
      { stdout: "ignore", stderr: "ignore" },
    );
    const deadline = Date.now() + WAIT_MS;
    for (;;) {
      try {
        const socket = await Bun.connect({
          hostname: "127.0.0.1",
          port,
          socket: { data() {} },
        });
        socket.end();
        break;
      } catch {
        if (Date.now() > deadline) {
          proc.kill();
          throw new Error("timed out: redis up");
        }
        await Bun.sleep(20);
      }
    }
    return { port, stop: () => proc.kill() };
  }

  it.skipIf(!Bun.which("redis-server"))(
    "fills nothing on load with Redis on (more than one writer may hold a document) unless told to, and says so",
    async () => {
      const redis = await startRedis();
      if (!redis) return;
      try {
        const name = crypto.randomUUID();
        const dbPath = seed([[name, raggedDoc(700)]]);
        const server = await spawnHocus({
          DB_PATH: dbPath,
          MAX_DOC_SIZE_BYTES: String(MAX_DOC_SIZE_BYTES),
          HOCUS_REDIS: "1",
          HOCUS_REDIS_HOST: "127.0.0.1",
          HOCUS_REDIS_PORT: String(redis.port),
        });
        servers.push(server);
        expect(server.logs()).toContain(
          "[hocus] ragged table fill on load is off",
        );
        const client = await connect(server, name);
        expect(rowWidths(client.document).slice(1)).toEqual(
          Array.from({ length: 700 }, () => 1),
        );
        await server.stop();
        expect(server.logs()).not.toContain("[hocus] filled");

        // Production runs Redis with one instance and turns it on.
        const single = crypto.randomUUID();
        const onDb = seed([[single, raggedDoc(700)]]);
        const on = await spawnHocus({
          DB_PATH: onDb,
          MAX_DOC_SIZE_BYTES: String(MAX_DOC_SIZE_BYTES),
          HOCUS_REDIS: "1",
          HOCUS_REDIS_HOST: "127.0.0.1",
          HOCUS_REDIS_PORT: String(redis.port),
          HOCUS_TABLE_FILL_ON_LOAD: "1",
        });
        servers.push(on);
        expect(on.logs()).not.toContain("table fill on load is off");
        const filled = await connect(on, single);
        expect(rowWidths(filled.document).every((n) => n === 2)).toBe(true);
      } finally {
        // Hocus first: one whose Redis is gone hangs on its way out.
        await stopAll();
        redis.stop();
      }
    },
    TIMEOUT_MS,
  );

  it(
    "skips a fill past its share of the room under the cap, logs it without content, and stays writable",
    async () => {
      const name = crypto.randomUUID();
      const dbPath = seed([[name, raggedDoc(2000)]]);
      const server = await spawnHocus({
        DB_PATH: dbPath,
        MAX_DOC_SIZE_BYTES: String(MAX_DOC_SIZE_BYTES),
      });
      servers.push(server);

      const client = await connect(server, name);
      expect(rowWidths(client.document).slice(1)).toEqual(
        Array.from({ length: 2000 }, () => 1),
      );
      await waitFor(
        () => server.stderr().includes("table_fill_skipped"),
        "skip logged",
      );
      const line = server
        .stderr()
        .split("\n")
        .find((l) => l.includes("table_fill_skipped"));
      const event = JSON.parse(line ?? "{}");
      expect(event).toMatchObject({
        type: "abuse",
        event: "table_fill_skipped",
        documentName: name,
        maxDocBytes: MAX_DOC_SIZE_BYTES,
        tables: 1,
        cells: 2000,
        filledTables: 0,
      });
      expect(event.estimatedBytes).toBeGreaterThan(event.limitBytes);
      expect(event.docBytes).toBeGreaterThan(0);
      expect(line).not.toContain("secret");

      // An edit still lands.
      const title = (
        client.document.getXmlFragment("default").get(0) as Y.XmlElement
      ).get(0) as Y.XmlText;
      title.insert(0, "My ");
      await waitFor(
        () => !client.provider.hasUnsyncedChanges,
        "edit acknowledged",
      );
      expect(client.closes).toEqual([]);
    },
    TIMEOUT_MS,
  );
});
