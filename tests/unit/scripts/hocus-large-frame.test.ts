/**
 * A whole document under production's cap travels in one frame (#511, 8 MiB
 * cap): a client's 3 MiB transaction (a large paste, Copy to a new
 * document, a share's first upload) reaches the server, and a fresh
 * client's first sync receives it whole. With the old 2 MiB frame cap the
 * upload closed with 1009 and the client reconnected into the same close.
 */
import { afterAll, describe, expect, it } from "bun:test";

import * as Y from "yjs";

import { type SpawnedHocus, spawnHocus } from "@/tests/helpers/spawn-hocus";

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

/** Production's cap (`tests/unit/ci/doc-size-cap.test.ts` pins it). */
const CAP = 8 * 1024 * 1024;
const PARAGRAPHS = 30_000;
const LINE = "x".repeat(100);

const servers: SpawnedHocus[] = [];
const providers: HocuspocusProvider[] = [];
const sockets: HocuspocusProviderWebsocket[] = [];

afterAll(async () => {
  for (const provider of providers) provider.destroy();
  for (const socket of sockets) socket.destroy();
  await Promise.all(servers.map((server) => server.stop()));
});

async function waitFor(check: () => boolean, label: string) {
  const deadline = Date.now() + 20_000;
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out: ${label}`);
    await Bun.sleep(20);
  }
}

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
  const closes: number[] = [];
  provider.on("close", ({ event }: { event: { code: number } }) =>
    closes.push(event.code),
  );
  provider.attach();
  await waitFor(() => provider.isSynced, `${name} synced`);
  return { document, provider, closes };
}

const paragraphs = (doc: Y.Doc) => doc.getXmlFragment("default").length;

describe("hocus-server frames at production's document cap", () => {
  it("takes a 3 MiB transaction in one frame and sends it whole to a fresh client", async () => {
    const server = await spawnHocus({ MAX_DOC_SIZE_BYTES: String(CAP) });
    servers.push(server);
    const name = crypto.randomUUID();
    const writer = await connect(server, name);

    writer.document.transact(() => {
      const fragment = writer.document.getXmlFragment("default");
      fragment.insert(
        0,
        Array.from({ length: PARAGRAPHS }, (_, i) => {
          const paragraph = new Y.XmlElement("paragraph");
          paragraph.insert(0, [new Y.XmlText(`${i} ${LINE}`)]);
          return paragraph;
        }),
      );
    });
    const bytes = Y.encodeStateAsUpdate(writer.document).byteLength;
    expect(bytes).toBeGreaterThan(3 * 1024 * 1024);
    await waitFor(() => !writer.provider.hasUnsyncedChanges, "upload acked");

    const reader = await connect(server, name);
    expect(paragraphs(reader.document)).toBe(PARAGRAPHS);
    expect(Y.encodeStateAsUpdate(reader.document).byteLength).toBe(bytes);
    expect(writer.closes).toEqual([]);
    expect(reader.closes).toEqual([]);
    expect(server.stderr()).not.toContain("document_too_large");
  }, 60_000);
});
