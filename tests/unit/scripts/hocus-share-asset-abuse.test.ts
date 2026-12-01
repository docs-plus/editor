/**
 * S-A2 against a real Hocus process (`HOCUS_SHARES=on`, `HOCUS_ASSETS=on`)
 * and `share-admin` on the same `DB_PATH`, as the takedown runbook runs
 * them: `assets` lists a share's images, `block-asset` makes every share
 * that had an image answer 410 and refuses its bytes on upload (451),
 * `end --preserve` moves a removed share's images out of the serving path
 * (keeping bytes another share still links), and `restore` brings back
 * what isn't blocked.
 */
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, readdirSync, rmSync, statSync } from "node:fs";
import path from "node:path";

import { shareAssetPath } from "@/lib/sharing/share-assets-contract";
import { runShareAdmin } from "@/scripts/share-admin";
import { hexOf, pngBytes } from "@/tests/helpers/share-asset-images";
import { makeShareSecrets } from "@/tests/helpers/share-secrets";
import {
  createTempDbPath,
  type SpawnedHocus,
  spawnHocus,
} from "@/tests/helpers/spawn-hocus";

const TIMEOUT_MS = 40_000;
const servers: SpawnedHocus[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) {
    await server.stop();
    rmSync(path.dirname(server.dbPath), { recursive: true, force: true });
  }
});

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

type Share = Awaited<ReturnType<typeof createShare>>;

function put(server: SpawnedHocus, share: Share, bytes: Uint8Array) {
  return fetch(httpUrl(server, shareAssetPath(share.shareId, hexOf(bytes))), {
    method: "PUT",
    headers: {
      authorization: `Bearer ${share.secrets.authEdit}`,
      "content-type": "image/png",
    },
    body: Buffer.from(bytes),
  });
}

async function get(server: SpawnedHocus, share: Share, hex: string) {
  const response = await fetch(
    httpUrl(server, shareAssetPath(share.shareId, hex)),
    { headers: { authorization: `Bearer ${share.secrets.authView}` } },
  );
  return { status: response.status, body: await response.text() };
}

function admin(server: SpawnedHocus, ...argv: string[]) {
  const db = new Database(server.dbPath);
  const out: string[] = [];
  try {
    const code = runShareAdmin(db, argv, path.dirname(server.dbPath), {
      out: (line) => out.push(line),
      err: (line) => out.push(line),
    });
    return { code, out: out.join("\n") };
  } finally {
    db.close();
  }
}

describe("share-admin with share images (S-A2)", () => {
  it(
    "lists, blocks everywhere, takes down with a preserved copy and restores the blocked image as removed",
    async () => {
      const server = await spawnHocus({
        DB_PATH: createTempDbPath(),
        HOCUS_SHARES: "on",
        HOCUS_ASSETS: "on",
      });
      servers.push(server);
      const assetsDir = path.join(path.dirname(server.dbPath), "assets");
      const fileOf = (hex: string) =>
        path.join(assetsDir, hex.slice(0, 2), hex);

      const reported = await createShare(server);
      const other = await createShare(server);
      const shared = pngBytes(8, 8, 16, 11);
      const own = pngBytes(9, 9, 16, 12);
      const blocked = pngBytes(10, 10, 16, 13);
      const [sharedHex, ownHex, blockedHex] = [shared, own, blocked].map(hexOf);
      for (const bytes of [shared, own, blocked]) {
        expect((await put(server, reported, bytes)).status).toBe(201);
      }
      // The same bytes in another share: deduplicated on disk.
      expect((await put(server, other, shared)).status).toBe(201);

      // assets: every image of the share, with the full hash.
      const listed = admin(server, "assets", reported.shareId);
      expect(listed.code).toBe(0);
      for (const hex of [sharedHex, ownHex, blockedHex]) {
        expect(listed.out).toContain(hex);
      }
      expect(listed.out).toContain("image/png");

      // block-asset: needs a reason, refuses a bad hash.
      expect(admin(server, "block-asset", blockedHex).code).toBe(2);
      expect(
        admin(server, "block-asset", "../../etc", "--reason", "x").code,
      ).toBe(2);
      const block = admin(
        server,
        "block-asset",
        blockedHex,
        "--reason",
        "report 12",
      );
      expect(block.code).toBe(0);
      expect(block.out).toContain("1 share(s)");
      expect(existsSync(fileOf(blockedHex))).toBe(false);
      // Its evidence copy stays in quarantine/blocked/, outside assets/.
      expect(
        existsSync(
          path.join(
            path.dirname(server.dbPath),
            "quarantine",
            "blocked",
            `${blockedHex}.png`,
          ),
        ),
      ).toBe(true);
      expect(await get(server, reported, blockedHex)).toEqual({
        status: 410,
        body: JSON.stringify({ error: "removed" }),
      });
      // The same bytes can't come back in any share.
      const again = await createShare(server);
      const refused = await put(server, again, blocked);
      expect(refused.status).toBe(451);
      // Logs name the image by its first 8 hex characters only.
      expect(server.logs()).not.toContain(blockedHex);

      // end --preserve: evidence first, then bytes no other share links go.
      const end = admin(
        server,
        "end",
        reported.shareId,
        "--reason",
        "removed",
        "--preserve",
      );
      expect(end.code).toBe(0);
      const kept = path.join(
        path.dirname(server.dbPath),
        "quarantine",
        reported.shareId,
      );
      const keptFiles = readdirSync(path.join(kept, "assets")).sort();
      expect(keptFiles).toEqual([`${ownHex}.png`, `${sharedHex}.png`].sort());
      expect(statSync(path.join(kept, "assets")).mode & 0o777).toBe(0o700);
      expect(existsSync(fileOf(ownHex))).toBe(false);
      expect(existsSync(fileOf(sharedHex))).toBe(true);
      expect((await get(server, other, sharedHex)).status).toBe(200);
      expect((await get(server, reported, ownHex)).status).toBe(410);

      // restore: back with its images, except the blocked one.
      const restore = admin(server, "restore", reported.shareId);
      expect(restore.code).toBe(0);
      expect(restore.out).toContain("2 image(s)");
      expect((await get(server, reported, ownHex)).status).toBe(200);
      expect((await get(server, reported, sharedHex)).status).toBe(200);
      // A blocked image comes back as removed, as it was before (§4.7).
      expect(restore.out).toContain(
        "1 blocked image(s) still shown as removed",
      );
      expect(await get(server, reported, blockedHex)).toEqual({
        status: 410,
        body: JSON.stringify({ error: "removed" }),
      });
    },
    TIMEOUT_MS,
  );
});
