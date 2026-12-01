/**
 * S-A2 review items on T8's upload path: a `block-asset` that lands while
 * an upload is streaming is honoured when the upload links (451, no file
 * put back), and a throwing alert hook never fails a committed upload or
 * skips its broadcast.
 */
import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createFailedTokenLimiter } from "@/lib/sharing/failed-tokens";
import { blockAssetEverywhere } from "@/lib/sharing/share-admin-assets";
import {
  assetFilePath,
  createShareAssets,
  type ShareAssetsOptions,
} from "@/lib/sharing/share-assets";
import { shareAssetPath } from "@/lib/sharing/share-assets-contract";
import { createShareHttp, type ServerInfo } from "@/lib/sharing/share-http";
import { recordShareStored } from "@/lib/sharing/share-store";
import { hexOf, pngBytes } from "@/tests/helpers/share-asset-images";
import { createShareDb } from "@/tests/helpers/share-db";
import { makeShareSecrets } from "@/tests/helpers/share-secrets";

const BASE = "http://hocus.test";
const IP = "203.0.113.50";
const DAY_MS = 24 * 60 * 60 * 1000;

let db: Database;
let dir: string;
let broadcasts: string[];

beforeEach(() => {
  db = createShareDb();
  dir = mkdtempSync(join(tmpdir(), "share-asset-race-"));
  broadcasts = [];
  for (const method of ["info", "warn"] as const)
    vi.spyOn(console, method).mockImplementation(() => {});
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function api(onMetric?: ShareAssetsOptions["onMetric"]) {
  const auth = {
    db,
    mode: "on",
    expiryMs: 30 * DAY_MS,
    failedTokens: createFailedTokenLimiter({ perShare: 30, perPrefix: 30 }),
  } as const;
  return createShareHttp({
    db,
    mode: "on",
    allowedOrigins: [],
    info: { apiVersion: 1 } as ServerInfo,
    closeDocument: () => undefined,
    ipHashKey: "k",
    auth,
    limits: {
      maxTotalShares: 100,
      expiryMs: 30 * DAY_MS,
      mutationsPerMinute: 1000,
      readsPerMinute: 1000,
      creationsPerHourPerIp: 100,
      creationsPerHour: 1000,
      minSchema: 3,
      maxSchema: 3,
    },
    assets: createShareAssets({
      db,
      auth,
      sharesMode: "on",
      mode: "on",
      dir: join(dir, "assets"),
      limits: {
        maxAssetBytes: 1_000_000,
        maxShareAssetBytes: 10_000_000,
        maxShareAssets: 50,
        maxAssetStoreBytes: 100_000_000,
        uploadBytesPerIpHour: 100_000_000,
        uploadsPerIpAtOnce: 10,
        getsPerIpMinute: 1000,
        downloadBytesPerIpHour: 100_000_000,
      },
      broadcast: (_name, payload) => broadcasts.push(payload),
      onMetric,
    }),
  });
}

async function newShare(http: ReturnType<typeof api>) {
  const secrets = makeShareSecrets();
  const response = await http.handle(
    new Request(`${BASE}/api/shares`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        lineage: crypto.randomUUID(),
        ...secrets.hashes,
        schema: 3,
      }),
    }),
    IP,
  );
  const { share_id: shareId } = (await response.json()) as { share_id: string };
  recordShareStored(db, shareId, 10);
  return { shareId, secrets };
}

describe("upload path (S-A2 review)", () => {
  it("refuses an upload whose hash was blocked mid-stream, and never puts the file back", async () => {
    const http = api();
    const { shareId, secrets } = await newShare(http);
    const bytes = pngBytes(12, 12, 400, 41);
    const hex = hexOf(bytes);
    let release: () => void = () => undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 40));
        release = () => {
          controller.enqueue(bytes.subarray(40));
          controller.close();
        };
      },
    });
    const pending = http.handle(
      new Request(`${BASE}${shareAssetPath(shareId, hex)}`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${secrets.authEdit}`,
          "content-type": "image/png",
          "content-length": String(bytes.byteLength),
        },
        body,
        duplex: "half",
      } as RequestInit),
      IP,
    );
    // The upload passed the blocklist check and is streaming: block now.
    await Bun.sleep(20);
    const block = blockAssetEverywhere(
      db,
      hex,
      "report 1",
      { assetsDir: join(dir, "assets"), quarantineRoot: join(dir, "q") },
      Date.now(),
    );
    expect(block).toMatchObject({ kind: "blocked", fileDeleted: false });
    release();
    const response = await pending;
    expect(response.status).toBe(451);
    expect(await response.json()).toEqual({ error: "asset_blocked" });
    expect(existsSync(assetFilePath(join(dir, "assets"), hex))).toBe(false);
    expect(
      db.prepare("SELECT 1 FROM share_assets WHERE hash = ?").get(hex),
    ).toBeNull();
    expect(broadcasts).toEqual([]);
  });

  it("a throwing alert hook neither fails a committed upload nor skips its broadcast", async () => {
    const seen: string[] = [];
    const http = api((metric) => {
      seen.push(metric);
      throw new Error("counter broke");
    });
    const { shareId, secrets } = await newShare(http);
    const bytes = pngBytes(10, 10, 16, 42);
    const response = await http.handle(
      new Request(`${BASE}${shareAssetPath(shareId, hexOf(bytes))}`, {
        method: "PUT",
        headers: {
          authorization: `Bearer ${secrets.authEdit}`,
          "content-type": "image/png",
          "content-length": String(bytes.byteLength),
        },
        body: bytes,
      }),
      IP,
    );
    expect(response.status).toBe(201);
    expect(broadcasts).toHaveLength(1);
    expect(seen).toEqual(["asset_bytes_uploaded"]);
  });
});
