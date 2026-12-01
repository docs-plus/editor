/**
 * `share-admin delete-comment` against a real Hocus (comments design §7.6):
 * the deletion goes through the server's document, so every open client
 * receives it and the stored state loses it; the operator socket is a
 * Unix socket, owner-only, token-checked and logged.
 */
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import * as Y from "yjs";

import { shareDocumentName } from "@/lib/sharing/share-name";
import { makeShareSecrets } from "@/tests/helpers/share-secrets";
import {
  createTempDbPath,
  type SpawnedHocus,
  spawnHocus,
} from "@/tests/helpers/spawn-hocus";

type ProviderModule = typeof import("@hocuspocus/provider");
type HocuspocusProvider = InstanceType<ProviderModule["HocuspocusProvider"]>;

/** The real provider (see hocus-client-gate.test.ts for why the suffix). */
const { HocuspocusProvider }: ProviderModule = await import(
  `${Bun.resolveSync("@hocuspocus/provider", import.meta.dir)}?unmocked`
);

const TIMEOUT_MS = 40_000;
const WAIT_MS = 10_000;
const TOKEN = crypto.randomUUID() + crypto.randomUUID();
const KEEP = "K".repeat(22);
const GONE = "G".repeat(22);
const ALICE = { id: "A".repeat(22), n: "Alice", k: "#64B5F6" };
const ROOT = path.resolve(import.meta.dir, "../../..");

const servers: SpawnedHocus[] = [];
const providers: HocuspocusProvider[] = [];
const dirs: string[] = [];

afterEach(async () => {
  for (const provider of providers.splice(0)) provider.destroy();
  for (const server of servers.splice(0)) {
    await server.stop();
    rmSync(path.dirname(server.dbPath), { recursive: true, force: true });
  }
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

async function waitFor(condition: () => boolean, what: string) {
  const deadline = Date.now() + WAIT_MS;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(20);
  }
}

/** The operator token in a 0600 file, in its own private directory. */
function tokenFile(token = TOKEN): string {
  const dir = mkdtempSync(path.join(tmpdir(), "htok-"));
  dirs.push(dir);
  const file = path.join(dir, "token");
  writeFileSync(file, token, { mode: 0o600 });
  return file;
}

/** A short socket path: macOS caps Unix socket paths near 104 bytes. */
function socketPath(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "hadm-"));
  dirs.push(dir);
  return path.join(dir, "admin.sock");
}

async function start(env: Record<string, string>) {
  const server = await spawnHocus({
    DB_PATH: createTempDbPath(),
    HOCUS_SHARES: "on",
    HOCUS_COMMENTS: "on",
    ...env,
  });
  servers.push(server);
  return server;
}

async function createShare(server: SpawnedHocus) {
  const http = server.url.replace("ws://", "http://");
  const secrets = makeShareSecrets();
  const response = await fetch(`${http}/api/shares`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      lineage: crypto.randomUUID(),
      ...secrets.hashes,
      schema: 3,
    }),
  });
  const { share_id } = (await response.json()) as { share_id: string };
  return { shareId: share_id, name: shareDocumentName(share_id), secrets };
}

async function attach(server: SpawnedHocus, name: string, token: string) {
  const document = new Y.Doc();
  const provider = new HocuspocusProvider({
    url: `${server.url}/?schema=3&build=test`,
    name,
    document,
    token,
  });
  providers.push(provider);
  await waitFor(() => provider.isSynced, "synced");
  return { document, provider };
}

function writeThreads(document: Y.Doc) {
  const paragraph = new Y.XmlElement("paragraph");
  const text = new Y.XmlText("quoted words here");
  paragraph.insert(0, [text]);
  document.getXmlFragment("default").push([paragraph]);
  const at = (index: number) =>
    Y.encodeRelativePosition(
      Y.createRelativePositionFromTypeIndex(text, index),
    );
  const map = document.getMap("comments");
  const now = Date.now();
  for (const tid of [KEEP, GONE]) {
    map.set(`t:${tid}`, { v: 1, q: "quoted", c: now, au: ALICE });
    map.set(`a:${tid}`, { s: at(0), e: at(6) });
    map.set(`m:${tid}:${tid}`, { au: ALICE, b: "A message", c: now });
  }
  map.set(`s:${GONE}`, { r: false, at: now, by: ALICE });
}

const threadKeys = (document: Y.Doc, tid: string) =>
  [...document.getMap("comments").keys()].filter((key) => key.includes(tid));

function storedKeys(dbPath: string, name: string): string[] {
  const db = new Database(dbPath, { readonly: true });
  try {
    const row = db
      .prepare('SELECT data FROM "documents" WHERE name = ?')
      .get(name) as { data: Uint8Array } | null;
    const doc = new Y.Doc();
    if (row) Y.applyUpdate(doc, row.data);
    return [...doc.getMap("comments").keys()];
  } finally {
    db.close();
  }
}

async function shareAdmin(args: string[], env: Record<string, string>) {
  const run = Bun.spawn(["bun", "scripts/share-admin.ts", ...args], {
    cwd: ROOT,
    env: {
      ...process.env,
      HOCUS_ADMIN_SOCKET: "",
      HOCUS_ADMIN_TOKEN_FILE: "",
      ...env,
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [code, out, err] = await Promise.all([
    run.exited,
    new Response(run.stdout).text(),
    new Response(run.stderr).text(),
  ]);
  return { code, out, err };
}

const adminLines = (server: SpawnedHocus) =>
  server
    .stderr()
    .split("\n")
    .filter((line) => line.includes("hocus_admin_request"))
    .map((line) => JSON.parse(line));

describe("share-admin delete-comment through Hocus", () => {
  it(
    "deletes a thread for every open client and from the stored state",
    async () => {
      const socket = socketPath();
      const server = await start({
        HOCUS_ADMIN_SOCKET: socket,
        HOCUS_ADMIN_TOKEN_FILE: tokenFile(),
      });
      await waitFor(() => existsSync(socket), "admin socket");
      expect(statSync(socket).mode & 0o777).toBe(0o600);
      const { shareId, name, secrets } = await createShare(server);
      const writer = await attach(server, name, secrets.authEdit);
      writer.document.transact(() => writeThreads(writer.document));
      await waitFor(() => !writer.provider.hasUnsyncedChanges, "threads sent");
      const reader = await attach(server, name, secrets.authView);
      expect(threadKeys(reader.document, GONE)).toHaveLength(4);

      // A wrong token is refused and logged; nothing changes.
      const wrong = await shareAdmin(["delete-comment", shareId, GONE], {
        HOCUS_ADMIN_SOCKET: socket,
        HOCUS_ADMIN_TOKEN_FILE: tokenFile(`${TOKEN}x`),
      });
      expect(wrong.code).toBe(1);
      expect(wrong.err).toContain("401");
      expect(threadKeys(writer.document, GONE)).toHaveLength(4);

      const done = await shareAdmin(["delete-comment", shareId, GONE], {
        HOCUS_ADMIN_SOCKET: socket,
        HOCUS_ADMIN_TOKEN_FILE: tokenFile(),
      });
      expect(done.err).toBe("");
      expect(done.code).toBe(0);
      expect(done.out).toContain("4 key(s)");
      await waitFor(
        () =>
          threadKeys(writer.document, GONE).length === 0 &&
          threadKeys(reader.document, GONE).length === 0,
        "open clients received the deletion",
      );
      expect(threadKeys(writer.document, KEEP)).toHaveLength(3);
      // Stored at once, while clients are still connected.
      const stored = storedKeys(server.dbPath, name);
      expect(stored.filter((key) => key.includes(GONE))).toEqual([]);
      expect(stored.filter((key) => key.includes(KEEP))).toHaveLength(3);

      const again = await shareAdmin(["delete-comment", shareId, GONE], {
        HOCUS_ADMIN_SOCKET: socket,
        HOCUS_ADMIN_TOKEN_FILE: tokenFile(),
      });
      expect(again.code).toBe(1);
      expect(again.err).toContain("missing-thread");

      expect(adminLines(server).map((line) => line.status)).toEqual([
        401, 200, 404,
      ]);
      expect(adminLines(server)[1]).toMatchObject({
        share_id: shareId,
        thread_id: GONE,
        result: "deleted",
      });
      expect(server.stderr()).not.toContain(TOKEN);
    },
    TIMEOUT_MS,
  );

  it(
    "loads, deletes and stores a share nobody has open",
    async () => {
      const socket = socketPath();
      const server = await start({
        HOCUS_ADMIN_SOCKET: socket,
        HOCUS_ADMIN_TOKEN_FILE: tokenFile(),
      });
      await waitFor(() => existsSync(socket), "admin socket");
      const { shareId, name, secrets } = await createShare(server);
      const writer = await attach(server, name, secrets.authEdit);
      writer.document.transact(() => writeThreads(writer.document));
      await waitFor(() => !writer.provider.hasUnsyncedChanges, "threads sent");
      writer.provider.destroy();
      await waitFor(
        () => storedKeys(server.dbPath, name).length === 7,
        "stored before unload",
      );
      const done = await shareAdmin(["delete-comment", shareId, GONE], {
        HOCUS_ADMIN_SOCKET: socket,
        HOCUS_ADMIN_TOKEN_FILE: tokenFile(),
      });
      expect(done.code).toBe(0);
      expect(storedKeys(server.dbPath, name).sort()).toEqual(
        [`a:${KEEP}`, `m:${KEEP}:${KEEP}`, `t:${KEEP}`].sort(),
      );
    },
    TIMEOUT_MS,
  );

  it(
    "never opens the socket without a token, and the public port has no admin route",
    async () => {
      const socket = socketPath();
      const server = await start({ HOCUS_ADMIN_SOCKET: socket });
      await waitFor(
        () => server.stderr().includes("admin socket refused"),
        "refusal logged",
      );
      expect(existsSync(socket)).toBe(false);
      const { shareId } = await createShare(server);
      const http = server.url.replace("ws://", "http://");
      const response = await fetch(
        `${http}/shares/${shareId}/comments/${GONE}`,
        { method: "DELETE", headers: { Authorization: `Bearer ${TOKEN}` } },
      );
      expect(await response.text()).toBe("ok");
      const cli = await shareAdmin(["delete-comment", shareId, GONE], {});
      expect(cli.code).toBe(2);
      expect(cli.err).toContain("HOCUS_ADMIN_SOCKET and HOCUS_ADMIN_TOKEN");
    },
    TIMEOUT_MS,
  );

  it(
    "keeps serving when the socket can't be set up, and creates a missing run/ 0700",
    async () => {
      const root = socketPath().replace(/admin\.sock$/, "");
      const tokenFile = path.join(root, "token");
      writeFileSync(tokenFile, TOKEN, { mode: 0o600 });
      // A directory whose parent is missing: refused, Hocus serves on.
      const broken = await start({
        HOCUS_ADMIN_SOCKET: path.join(root, "no", "such", "admin.sock"),
        HOCUS_ADMIN_TOKEN_FILE: tokenFile,
      });
      await waitFor(
        () => broken.stderr().includes("admin socket refused: cannot create"),
        "refusal logged",
      );
      const http = broken.url.replace("ws://", "http://");
      expect(await (await fetch(http)).text()).toBe("ok");
      const { name, secrets } = await createShare(broken);
      await attach(broken, name, secrets.authEdit);

      // The Deploy note's layout: run/ missing, token from a 0600 file.
      const socket = path.join(root, "run", "admin.sock");
      const server = await start({
        HOCUS_ADMIN_SOCKET: socket,
        HOCUS_ADMIN_TOKEN_FILE: tokenFile,
      });
      await waitFor(() => existsSync(socket), "admin socket");
      expect(statSync(path.join(root, "run")).mode & 0o777).toBe(0o700);
      const ping = await shareAdmin(["ping"], {
        HOCUS_ADMIN_SOCKET: socket,
        HOCUS_ADMIN_TOKEN_FILE: tokenFile,
      });
      expect(ping).toMatchObject({ code: 0, err: "" });
      expect(ping.out).toContain("Hocus answered");
      expect(adminLines(server).at(-1)).toMatchObject({
        method: "GET",
        path: "/ping",
        status: 200,
      });
    },
    TIMEOUT_MS,
  );

  it(
    "the CLI refuses extra arguments and a socket in a loose directory before sending the token",
    async () => {
      const socket = socketPath();
      const server = await start({
        HOCUS_ADMIN_SOCKET: socket,
        HOCUS_ADMIN_TOKEN_FILE: tokenFile(),
      });
      await waitFor(() => existsSync(socket), "admin socket");
      const { shareId } = await createShare(server);
      const env = {
        HOCUS_ADMIN_SOCKET: socket,
        HOCUS_ADMIN_TOKEN_FILE: tokenFile(),
      };
      const extra = await shareAdmin(
        ["delete-comment", shareId, GONE, "--force"],
        env,
      );
      expect(extra.code).toBe(2);
      expect(extra.err).toContain("takes exactly a share id and a thread id");
      chmodSync(path.dirname(socket), 0o777);
      const loose = await shareAdmin(["delete-comment", shareId, GONE], env);
      chmodSync(path.dirname(socket), 0o700);
      expect(loose.code).toBe(1);
      expect(loose.err).toContain("writable by group or others");
      // Nothing reached the socket.
      expect(adminLines(server)).toEqual([]);
    },
    TIMEOUT_MS,
  );

  it(
    "says once that the socket is off while sharing is off",
    async () => {
      const socket = socketPath();
      const server = await spawnHocus({
        DB_PATH: createTempDbPath(),
        HOCUS_ADMIN_SOCKET: socket,
        HOCUS_ADMIN_TOKEN_FILE: tokenFile(),
      });
      servers.push(server);
      await waitFor(
        () => server.logs().includes("admin socket off: sharing is off"),
        "logged",
      );
      expect(existsSync(socket)).toBe(false);
    },
    TIMEOUT_MS,
  );

  it.skipIf(!Bun.which("redis-server"))(
    "deletes for every client with the Redis extension on (HOCUS_REDIS=1)",
    async () => {
      const probe = Bun.listen({
        hostname: "127.0.0.1",
        port: 0,
        socket: { data() {} },
      });
      const port = probe.port;
      probe.stop(true);
      const redis = Bun.spawn(
        [
          "redis-server",
          "--port",
          String(port),
          "--bind",
          "127.0.0.1",
          "--save",
          "",
          "--appendonly",
          "no",
        ],
        { stdout: "ignore", stderr: "ignore" },
      );
      try {
        await waitFor(() => {
          try {
            return (
              Bun.spawnSync(["redis-cli", "-p", String(port), "ping"])
                .stdout.toString()
                .trim() === "PONG"
            );
          } catch {
            return false;
          }
        }, "redis up");
        const socket = socketPath();
        const server = await start({
          HOCUS_ADMIN_SOCKET: socket,
          HOCUS_ADMIN_TOKEN_FILE: tokenFile(),
          HOCUS_REDIS: "1",
          HOCUS_REDIS_PORT: String(port),
        });
        await waitFor(() => existsSync(socket), "admin socket");
        const { shareId, name, secrets } = await createShare(server);
        const writer = await attach(server, name, secrets.authEdit);
        writer.document.transact(() => writeThreads(writer.document));
        await waitFor(() => !writer.provider.hasUnsyncedChanges, "sent");
        const reader = await attach(server, name, secrets.authView);
        const done = await shareAdmin(["delete-comment", shareId, GONE], {
          HOCUS_ADMIN_SOCKET: socket,
          HOCUS_ADMIN_TOKEN_FILE: tokenFile(),
        });
        expect(done.code).toBe(0);
        await waitFor(
          () =>
            threadKeys(writer.document, GONE).length === 0 &&
            threadKeys(reader.document, GONE).length === 0,
          "deletion received",
        );
        expect(
          storedKeys(server.dbPath, name).filter((key) => key.includes(GONE)),
        ).toEqual([]);
      } finally {
        redis.kill();
        await redis.exited;
      }
    },
    TIMEOUT_MS,
  );
});
