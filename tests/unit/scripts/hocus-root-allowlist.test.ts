import { afterEach, describe, expect, it } from "bun:test";

import * as Y from "yjs";

import { type SpawnedHocus, spawnHocus } from "@/tests/helpers/spawn-hocus";

type ProviderModule = typeof import("@hocuspocus/provider");
type HocuspocusProvider = InstanceType<ProviderModule["HocuspocusProvider"]>;

/** The real provider (other files mock it); see hocus-client-gate.test.ts. */
const { HocuspocusProvider }: ProviderModule = await import(
  `${Bun.resolveSync("@hocuspocus/provider", import.meta.dir)}?unmocked`
);

const TIMEOUT_MS = 30_000;
const WAIT_MS = 10_000;

const servers: SpawnedHocus[] = [];
const providers: HocuspocusProvider[] = [];

afterEach(async () => {
  for (const provider of providers.splice(0)) provider.destroy();
  for (const server of servers.splice(0)) await server.stop();
});

async function waitFor(condition: () => boolean, what: string) {
  const deadline = Date.now() + WAIT_MS;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await Bun.sleep(20);
  }
}

async function connect(server: SpawnedHocus, name: string) {
  const document = new Y.Doc();
  const closes: string[] = [];
  const provider = new HocuspocusProvider({
    url: `${server.url}/?schema=2&build=test`,
    name,
    document,
  });
  providers.push(provider);
  provider.on("close", ({ event }: { event: { reason: string } }) =>
    closes.push(event.reason),
  );
  await waitFor(() => provider.isSynced, `${name} synced`);
  return { document, provider, closes };
}

const rootLines = (server: SpawnedHocus) =>
  server
    .stderr()
    .split("\n")
    .filter((line) => line.includes("ws_root_rejected"))
    .map((line) => JSON.parse(line));

describe("hocus-server root allowlist (P4.2f-1)", () => {
  it(
    "HOCUS_ROOT_ALLOWLIST=on refuses a stray root and keeps the text",
    async () => {
      const server = await spawnHocus({ HOCUS_ROOT_ALLOWLIST: "on" });
      servers.push(server);
      const name = crypto.randomUUID();
      const client = await connect(server, name);
      const paragraph = new Y.XmlElement("paragraph");
      client.document.getXmlFragment("default").insert(0, [paragraph]);
      await waitFor(
        () => !client.provider.hasUnsyncedChanges,
        "paragraph stored",
      );
      client.document.getMap("evil").set("payload", "x");
      await waitFor(
        () => client.closes.includes("schema_rejected"),
        "stray root refused",
      );
      expect(rootLines(server)).toEqual([
        expect.objectContaining({
          documentName: name,
          kind: "sandbox",
          roots: ["evil"],
          enforced: true,
        }),
      ]);
      expect(server.stderr()).not.toContain('"payload"');
    },
    TIMEOUT_MS,
  );

  it(
    "the default (log) applies the stray root and logs it",
    async () => {
      const server = await spawnHocus({});
      servers.push(server);
      const name = crypto.randomUUID();
      const client = await connect(server, name);
      client.document.getMap("evil").set("payload", "x");
      await waitFor(
        () => !client.provider.hasUnsyncedChanges,
        "stray root applied",
      );
      await waitFor(() => rootLines(server).length > 0, "logged");
      expect(client.closes).toEqual([]);
      expect(rootLines(server)[0]).toMatchObject({
        documentName: name,
        roots: ["evil"],
        enforced: false,
      });
      const reader = await connect(server, name);
      expect(reader.document.getMap("evil").get("payload")).toBe("x");
    },
    TIMEOUT_MS,
  );
});
