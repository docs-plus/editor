import { afterEach, describe, expect, it } from "bun:test";
import { rmSync } from "node:fs";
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
const TID = "T".repeat(22);
const ALICE = { id: "A".repeat(22), n: "Alice", k: "#64B5F6" };

const servers: SpawnedHocus[] = [];
const providers: HocuspocusProvider[] = [];

afterEach(async () => {
  for (const provider of providers.splice(0)) provider.destroy();
  for (const server of servers.splice(0)) {
    await server.stop();
    rmSync(path.dirname(server.dbPath), { recursive: true, force: true });
  }
});

async function waitFor(condition: () => boolean, what: string) {
  const deadline = Date.now() + WAIT_MS;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(20);
  }
}

async function startShare(env: Record<string, string>) {
  const server = await spawnHocus({
    DB_PATH: createTempDbPath(),
    HOCUS_SHARES: "on",
    ...env,
  });
  servers.push(server);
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
  expect(response.status).toBe(201);
  const { share_id } = (await response.json()) as { share_id: string };
  const info = (await (await fetch(`${http}/api/info`)).json()) as {
    features: Record<string, string>;
  };
  return { server, name: shareDocumentName(share_id), secrets, info };
}

async function attach(server: SpawnedHocus, name: string, token: string) {
  const document = new Y.Doc();
  const closes: string[] = [];
  const provider = new HocuspocusProvider({
    url: `${server.url}/?schema=3&build=test`,
    name,
    document,
    token,
  });
  providers.push(provider);
  provider.on("close", ({ event }: { event: { reason: string } }) =>
    closes.push(event.reason),
  );
  await waitFor(() => provider.isSynced, "synced");
  return { document, provider, closes };
}

/** A valid thread on the document's first paragraph. */
function writeThread(document: Y.Doc) {
  const paragraph = new Y.XmlElement("paragraph");
  const text = new Y.XmlText("quoted words");
  paragraph.insert(0, [text]);
  document.getXmlFragment("default").push([paragraph]);
  const at = (index: number) =>
    Y.encodeRelativePosition(
      Y.createRelativePositionFromTypeIndex(text, index),
    );
  const map = document.getMap("comments");
  const now = Date.now();
  map.set(`t:${TID}`, { v: 1, q: "quoted", c: now, au: ALICE });
  map.set(`a:${TID}`, { s: at(0), e: at(6) });
  map.set(`m:${TID}:${TID}`, { au: ALICE, b: "Looks good", c: now });
}

describe("hocus-server comments (P4.2f-2)", () => {
  it(
    "HOCUS_COMMENTS=on relays valid threads and refuses a head overwrite",
    async () => {
      const { server, name, secrets, info } = await startShare({
        HOCUS_COMMENTS: "on",
      });
      expect(info.features).toMatchObject({ shares: "on", comments: "on" });
      const writer = await attach(server, name, secrets.authEdit);
      writer.document.transact(() => writeThread(writer.document));
      await waitFor(
        () => !writer.provider.hasUnsyncedChanges,
        "thread accepted",
      );
      const reader = await attach(server, name, secrets.authEdit);
      expect(reader.document.getMap("comments").size).toBe(3);

      reader.document
        .getMap("comments")
        .set(`t:${TID}`, { v: 1, q: "forged", c: Date.now(), au: ALICE });
      await waitFor(
        () => reader.closes.includes("schema_rejected"),
        "overwrite refused",
      );
      expect(
        (writer.document.getMap("comments").get(`t:${TID}`) as { q: string }).q,
      ).toBe("quoted");
      const rejected = server
        .stderr()
        .split("\n")
        .filter((line) => line.includes("ws_comment_rejected"));
      expect(rejected).toHaveLength(1);
      expect(JSON.parse(rejected[0])).toMatchObject({
        reason: "head_overwrite",
      });
      expect(rejected[0]).not.toContain("forged");
    },
    TIMEOUT_MS,
  );

  it(
    "is off by default: reports it and refuses comment writes",
    async () => {
      const { server, name, secrets, info } = await startShare({});
      expect(info.features).toMatchObject({ comments: "off" });
      const writer = await attach(server, name, secrets.authEdit);
      writer.document.transact(() => writeThread(writer.document));
      await waitFor(
        () => writer.closes.includes("schema_rejected"),
        "comment refused",
      );
    },
    TIMEOUT_MS,
  );
});
