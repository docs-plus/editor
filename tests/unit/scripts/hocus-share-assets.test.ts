/**
 * P4.4d-1 end to end in a real Hocus process: with `HOCUS_SHARES=on` and
 * `HOCUS_ASSETS=on`, an upload lands in `dirname(DB_PATH)/assets`, a
 * viewer's provider hears `asset_available`, and a client's own stateless
 * message with that shape is never relayed. With `HOCUS_ASSETS` unset the
 * asset paths answer 404 and `/api/info` has no asset fields.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, rmSync } from "node:fs";
import path from "node:path";

import * as Y from "yjs";

import {
  shareAssetPath,
  shareAssetsMissingPath,
} from "@/lib/sharing/share-assets-contract";
import { shareDocumentName } from "@/lib/sharing/share-name";
import { hexOf, pngBytes } from "@/tests/helpers/share-asset-images";
import { makeShareSecrets } from "@/tests/helpers/share-secrets";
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

/** The real provider (see hocus-client-gate.test.ts for why the suffix). */
const { HocuspocusProvider, HocuspocusProviderWebsocket }: ProviderModule =
  await import(
    `${Bun.resolveSync("@hocuspocus/provider", import.meta.dir)}?unmocked`
  );

const TIMEOUT_MS = 40_000;
const WAIT_MS = 10_000;

const servers: SpawnedHocus[] = [];
const sockets: HocuspocusProviderWebsocket[] = [];
const providers: HocuspocusProvider[] = [];

afterEach(async () => {
  for (const provider of providers.splice(0)) provider.destroy();
  for (const socket of sockets.splice(0)) socket.destroy();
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

async function start(env: Record<string, string>) {
  const server = await spawnHocus({ DB_PATH: createTempDbPath(), ...env });
  servers.push(server);
  return server;
}

const httpUrl = (server: SpawnedHocus, pathname: string) =>
  `${server.url.replace("ws://", "http://")}${pathname}`;

async function createShare(server: SpawnedHocus) {
  const secrets = makeShareSecrets();
  const response = await fetch(httpUrl(server, "/api/shares"), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      lineage: crypto.randomUUID(),
      ...secrets.hashes,
      schema: 3,
    }),
  });
  expect(response.status).toBe(201);
  const { share_id: shareId } = (await response.json()) as { share_id: string };
  return { shareId, secrets };
}

/** A synced provider on the share's document, recording stateless payloads. */
async function attach(server: SpawnedHocus, shareId: string, token: string) {
  const socket = new HocuspocusProviderWebsocket({
    url: `${server.url}/?schema=3&build=test`,
    maxAttempts: 1,
  });
  sockets.push(socket);
  const provider = new HocuspocusProvider({
    websocketProvider: socket,
    name: shareDocumentName(shareId),
    document: new Y.Doc(),
    token,
  });
  providers.push(provider);
  const heard: string[] = [];
  provider.on("stateless", ({ payload }: { payload: string }) =>
    heard.push(payload),
  );
  let synced = false;
  provider.on("synced", () => {
    synced = true;
  });
  provider.attach();
  await waitFor(() => synced, "provider synced");
  return { provider, heard };
}

describe("hocus-server share assets", () => {
  it(
    "stores an upload under DB_PATH, tells connected readers, and never relays a client's own",
    async () => {
      const server = await start({ HOCUS_SHARES: "on", HOCUS_ASSETS: "on" });
      const info = (await (
        await fetch(httpUrl(server, "/api/info"))
      ).json()) as {
        features: Record<string, string>;
        maxAssetBytes: number;
      };
      expect(info.features.assets).toBe("on");
      expect(info.maxAssetBytes).toBe(2_097_152);

      const { shareId, secrets } = await createShare(server);
      const viewer = await attach(server, shareId, secrets.authView);
      const editor = await attach(server, shareId, secrets.authEdit);

      // A client's own `asset_available` is never relayed to others.
      editor.provider.sendStateless(
        JSON.stringify({ t: "asset_available", h: "f".repeat(64) }),
      );

      const bytes = pngBytes(32, 32);
      const hex = hexOf(bytes);
      const auth = { authorization: `Bearer ${secrets.authEdit}` };
      const missing = await fetch(
        httpUrl(server, shareAssetsMissingPath(shareId)),
        {
          method: "POST",
          headers: { ...auth, "content-type": "application/json" },
          body: JSON.stringify({ hashes: [hex] }),
        },
      );
      expect(await missing.json()).toEqual({ missing: [hex] });
      const put = await fetch(httpUrl(server, shareAssetPath(shareId, hex)), {
        method: "PUT",
        headers: { ...auth, "content-type": "image/png" },
        body: bytes,
      });
      expect(put.status).toBe(201);
      await waitFor(() => viewer.heard.length > 0, "asset_available");
      expect(viewer.heard).toEqual([
        JSON.stringify({ t: "asset_available", h: hex }),
      ]);
      expect(
        existsSync(
          path.join(
            path.dirname(server.dbPath),
            "assets",
            hex.slice(0, 2),
            hex,
          ),
        ),
      ).toBe(true);

      const got = await fetch(httpUrl(server, shareAssetPath(shareId, hex)), {
        headers: { authorization: `Bearer ${secrets.authView}` },
      });
      expect(got.status).toBe(200);
      expect(new Uint8Array(await got.arrayBuffer())).toEqual(bytes);
      expect(server.logs()).not.toContain(secrets.authEdit);
    },
    TIMEOUT_MS,
  );

  it(
    "with HOCUS_ASSETS unset, asset paths are 404 and /api/info has no asset fields",
    async () => {
      const server = await start({ HOCUS_SHARES: "on" });
      const info = (await (
        await fetch(httpUrl(server, "/api/info"))
      ).json()) as {
        features: Record<string, string>;
      };
      expect(info.features).toEqual({ shares: "on", comments: "off" });
      const { shareId, secrets } = await createShare(server);
      const hex = hexOf(pngBytes(1, 1));
      const put = await fetch(httpUrl(server, shareAssetPath(shareId, hex)), {
        method: "PUT",
        headers: {
          authorization: `Bearer ${secrets.authEdit}`,
          "content-type": "image/png",
        },
        body: pngBytes(1, 1),
      });
      expect(put.status).toBe(404);
    },
    TIMEOUT_MS,
  );
});
