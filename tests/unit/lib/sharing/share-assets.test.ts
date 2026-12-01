/**
 * P4.4d-1: the share asset endpoints against the real share HTTP handler
 * (`createShareHttp` with `createShareAssets`), a real SQLite database and
 * a temporary assets folder (image store design §4). Every PUT check in
 * order, the quotas (again at commit), no existence oracle across shares,
 * the GET headers, the `asset_available` broadcast, retention with the
 * share, and logs that never carry a token or a full hash.
 */
import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";
import * as fs from "node:fs";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createHocusHttpRoutes } from "@/lib/security/hocus-http-routes";
import { createFailedTokenLimiter } from "@/lib/sharing/failed-tokens";
import { blockAsset } from "@/lib/sharing/share-asset-store";
import {
  createShareAssets,
  type ShareAssetLimits,
} from "@/lib/sharing/share-assets";
import {
  SHARE_ASSET_ERRORS,
  type ShareAssetsMode,
  shareAssetPath,
  shareAssetsMissingPath,
} from "@/lib/sharing/share-assets-contract";
import { createShareHttp, type ServerInfo } from "@/lib/sharing/share-http";
import { mintShareId, shareDocumentName } from "@/lib/sharing/share-name";
import { recordShareStored } from "@/lib/sharing/share-store";
import {
  gifBytes,
  hexOf,
  jpegBytes,
  pngBytes,
  webpBytes,
} from "@/tests/helpers/share-asset-images";
import { createShareDb } from "@/tests/helpers/share-db";
import {
  makeShareSecrets,
  type ShareSecrets,
} from "@/tests/helpers/share-secrets";

const BASE = "http://hocus.test";
const IP = "203.0.113.30";
const ORIGIN = "https://my.tiny.docs.plus";
const DAY_MS = 24 * 60 * 60 * 1000;
/** When a test blocks a hash: any fixed time (no clock is measured here). */
const BLOCKED_AT = Date.UTC(2026, 11, 1);

const INFO: ServerInfo = {
  apiVersion: 1,
  serverVersion: "0.1.0",
  serverSchema: 3,
  minClientSchema: 3,
  minDesktopSchema: 3,
  allowedSchemas: [3],
  maxDocBytes: 2_097_152,
  maxFrameBytes: 2_097_152,
  yjsFormat: 1,
  features: { shares: "on", assets: "on" },
};

const LIMITS: ShareAssetLimits = {
  maxAssetBytes: 4096,
  maxShareAssetBytes: 10_000,
  maxShareAssets: 5,
  maxAssetStoreBytes: 1_000_000,
  uploadBytesPerIpHour: 1_000_000,
  uploadsPerIpAtOnce: 100,
  getsPerIpMinute: 1000,
  downloadBytesPerIpHour: 1_000_000,
};

let db: Database;
let dir: string;
let logs: string[];
let broadcasts: { name: string; payload: string }[];

beforeEach(() => {
  db = createShareDb();
  dir = mkdtempSync(join(tmpdir(), "share-assets-"));
  logs = [];
  broadcasts = [];
  for (const method of ["log", "info", "warn", "error"] as const)
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function http(
  options: {
    mode?: ShareAssetsMode;
    sharesMode?: "on" | "readonly";
    limits?: Partial<ShareAssetLimits>;
  } = {},
) {
  const auth = {
    db,
    mode: options.sharesMode ?? "on",
    expiryMs: 30 * DAY_MS,
    failedTokens: createFailedTokenLimiter({ perShare: 30, perPrefix: 30 }),
  } as const;
  return createShareHttp({
    db,
    mode: options.sharesMode ?? "on",
    allowedOrigins: [ORIGIN],
    info: INFO,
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
      sharesMode: options.sharesMode ?? "on",
      mode: options.mode ?? "on",
      dir,
      limits: { ...LIMITS, ...options.limits },
      broadcast: (name, payload) => broadcasts.push({ name, payload }),
    }),
  });
}

type Http = ReturnType<typeof http>;

async function newShare(api: Http, commit = true) {
  const secrets = makeShareSecrets();
  const response = await api.handle(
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
  if (commit) recordShareStored(db, shareId, 10);
  return { shareId, secrets };
}

const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

function putRequest(
  shareId: string,
  bytes: Uint8Array<ArrayBuffer>,
  token: string,
  options: {
    hex?: string;
    type?: string;
    length?: string | null;
    origin?: string;
  } = {},
) {
  const headers: Record<string, string> = {
    ...bearer(token),
    "content-type": options.type ?? "image/png",
  };
  if (options.length !== null)
    headers["content-length"] = options.length ?? String(bytes.byteLength);
  if (options.origin) headers.origin = options.origin;
  return new Request(
    `${BASE}${shareAssetPath(shareId, options.hex ?? hexOf(bytes))}`,
    { method: "PUT", headers, body: bytes },
  );
}

function put(
  api: Http,
  shareId: string,
  bytes: Uint8Array<ArrayBuffer>,
  token: string,
  options: Parameters<typeof putRequest>[3] = {},
  ip = IP,
) {
  return api.handle(putRequest(shareId, bytes, token, options), ip);
}

function get(
  api: Http,
  shareId: string,
  hex: string,
  token: string,
  extra = {},
) {
  return api.handle(
    new Request(`${BASE}${shareAssetPath(shareId, hex)}`, {
      headers: { ...bearer(token), ...extra },
    }),
    IP,
  );
}

function missing(api: Http, shareId: string, hashes: unknown, token: string) {
  return api.handle(
    new Request(`${BASE}${shareAssetsMissingPath(shareId)}`, {
      method: "POST",
      headers: { ...bearer(token), "content-type": "application/json" },
      body: JSON.stringify({ hashes }),
    }),
    IP,
  );
}

async function errorOf(response: Response) {
  return ((await response.json()) as { error: string }).error;
}

/** Status and code agree with the contract. */
async function expectError(
  response: Response,
  code: keyof typeof SHARE_ASSET_ERRORS,
) {
  expect({ status: response.status, code: await errorOf(response) }).toEqual({
    status: SHARE_ASSET_ERRORS[code],
    code,
  });
}

const files = () =>
  readdirSync(dir, { recursive: true })
    .map(String)
    .filter((path) =>
      /^[0-9a-f]{2}\/[0-9a-f]{64}$/.test(path.replaceAll("\\", "/")),
    );

describe("dark", () => {
  it("every asset path is 404 while shares are off, or assets aren't wired", async () => {
    const shareId = mintShareId();
    const hex = hexOf(pngBytes(1, 1));
    const off = createHocusHttpRoutes({ shares: null, deleteDocument: null });
    const noAssets = createShareHttp({
      db,
      mode: "on",
      allowedOrigins: [],
      info: INFO,
      closeDocument: () => undefined,
      ipHashKey: "k",
      auth: {
        db,
        mode: "on",
        expiryMs: DAY_MS,
        failedTokens: createFailedTokenLimiter({ perShare: 30, perPrefix: 30 }),
      },
      limits: {
        maxTotalShares: 1,
        expiryMs: DAY_MS,
        mutationsPerMinute: 10,
        readsPerMinute: 10,
        creationsPerHourPerIp: 1,
        creationsPerHour: 1,
        minSchema: 3,
        maxSchema: 3,
      },
    });
    for (const [method, path] of [
      ["POST", shareAssetsMissingPath(shareId)],
      ["PUT", shareAssetPath(shareId, hex)],
      ["GET", shareAssetPath(shareId, hex)],
    ] as const) {
      expect(
        (await off(new Request(`${BASE}${path}`, { method }), IP))?.status,
      ).toBe(404);
      expect(
        (await noAssets.handle(new Request(`${BASE}${path}`, { method }), IP))
          .status,
      ).toBe(404);
    }
  });

  it("HOCUS_ASSETS=off refuses with assets_disabled; readonly serves GET only", async () => {
    const offApi = http({ mode: "off" });
    const { shareId, secrets } = await newShare(offApi);
    await expectError(
      await put(offApi, shareId, pngBytes(2, 2), secrets.authEdit),
      "assets_disabled",
    );
    await expectError(
      await missing(offApi, shareId, [hexOf(pngBytes(2, 2))], secrets.authEdit),
      "assets_disabled",
    );

    const on = http();
    const bytes = pngBytes(3, 3);
    expect((await put(on, shareId, bytes, secrets.authEdit)).status).toBe(201);
    const readonly = http({ mode: "readonly" });
    expect(
      (await get(readonly, shareId, hexOf(bytes), secrets.authView)).status,
    ).toBe(200);
    await expectError(
      await put(readonly, shareId, pngBytes(4, 4), secrets.authEdit),
      "assets_disabled",
    );
    await expectError(
      await get(offApi, shareId, hexOf(bytes), secrets.authView),
      "assets_disabled",
    );
  });
});

describe("POST …/assets/missing", () => {
  it("lists the asked hashes this share hasn't got, in order", async () => {
    const api = http();
    const { shareId, secrets } = await newShare(api);
    const a = pngBytes(5, 5);
    const b = gifBytes(6, 6);
    const response = await missing(
      api,
      shareId,
      [hexOf(a), hexOf(b)],
      secrets.authEdit,
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ missing: [hexOf(a), hexOf(b)] });
    await put(api, shareId, b, secrets.authEdit, { type: "image/gif" });
    expect(
      await (
        await missing(api, shareId, [hexOf(a), hexOf(b)], secrets.authEdit)
      ).json(),
    ).toEqual({ missing: [hexOf(a)] });
  });

  it("needs the edit token and a well-formed body", async () => {
    const api = http();
    const { shareId, secrets } = await newShare(api);
    const hex = hexOf(pngBytes(1, 1));
    await expectError(
      await missing(api, shareId, [hex], secrets.authView),
      "forbidden",
    );
    await expectError(
      await missing(api, shareId, [hex], makeShareSecrets().authEdit),
      "not_found",
    );
    await expectError(
      await missing(api, mintShareId(), [hex], secrets.authEdit),
      "not_found",
    );
    for (const hashes of [
      [],
      [hex, hex],
      ["ABC"],
      [hex.toUpperCase()],
      Array.from({ length: 501 }, (_, i) => i.toString(16).padStart(64, "0")),
      "nope",
    ])
      await expectError(
        await missing(api, shareId, hashes, secrets.authEdit),
        "invalid_body",
      );
    const plain = await api.handle(
      new Request(`${BASE}${shareAssetsMissingPath(shareId)}`, {
        method: "POST",
        headers: bearer(secrets.authEdit),
        body: JSON.stringify({ hashes: [hex] }),
      }),
      IP,
    );
    await expectError(plain, "json_required");
  });
});

describe("PUT …/assets/:hex", () => {
  it("stores, links and broadcasts once; a second PUT is 200 and changes nothing", async () => {
    const api = http();
    const { shareId, secrets } = await newShare(api);
    const bytes = pngBytes(64, 48);
    const hex = hexOf(bytes);
    const first = await put(api, shareId, bytes, secrets.authEdit);
    expect(first.status).toBe(201);
    expect(await first.json()).toEqual({
      hash: hex,
      size: bytes.byteLength,
      type: "image/png",
    });
    expect(existsSync(join(dir, hex.slice(0, 2), hex))).toBe(true);
    expect(broadcasts).toEqual([
      {
        name: shareDocumentName(shareId),
        payload: JSON.stringify({ t: "asset_available", h: hex }),
      },
    ]);
    const again = await put(api, shareId, bytes, secrets.authEdit);
    expect(again.status).toBe(200);
    expect(broadcasts).toHaveLength(1);
    // No temp file is left behind.
    expect(
      existsSync(join(dir, "tmp")) ? readdirSync(join(dir, "tmp")) : [],
    ).toEqual([]);
  });

  it("stores on Windows, where a directory can't be opened to fsync it", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    Object.defineProperty(process, "platform", { value: "win32" });
    const real = fs.openSync;
    const open = vi.spyOn(fs, "openSync").mockImplementation(((
      path: fs.PathLike,
      ...rest: unknown[]
    ) => {
      if (fs.statSync(path).isDirectory()) {
        throw Object.assign(new Error("EISDIR: illegal operation"), {
          code: "EISDIR",
        });
      }
      return (real as (...args: unknown[]) => number)(path, ...rest);
    }) as typeof fs.openSync);
    try {
      const api = http();
      const { shareId, secrets } = await newShare(api);
      const bytes = pngBytes(32, 24);
      const response = await put(api, shareId, bytes, secrets.authEdit);
      expect(response.status).toBe(201);
      const hex = hexOf(bytes);
      expect(existsSync(join(dir, hex.slice(0, 2), hex))).toBe(true);
    } finally {
      open.mockRestore();
      if (platform) Object.defineProperty(process, "platform", platform);
    }
  });

  it("accepts each of the four types, and uploads while the share is still pending", async () => {
    const api = http();
    const { shareId, secrets } = await newShare(api, false);
    for (const [bytes, type] of [
      [pngBytes(10, 10), "image/png"],
      [jpegBytes(10, 10), "image/jpeg"],
      [gifBytes(10, 10), "image/gif"],
      [webpBytes(10, 10), "image/webp"],
    ] as const)
      expect(
        (await put(api, shareId, bytes, secrets.authEdit, { type })).status,
      ).toBe(201);
  });

  it("refuses the wrong token like an unknown share, a view token as forbidden", async () => {
    const api = http();
    const { shareId, secrets } = await newShare(api);
    const bytes = pngBytes(2, 2);
    const wrong = await put(api, shareId, bytes, makeShareSecrets().authEdit);
    const unknown = await put(api, mintShareId(), bytes, secrets.authEdit);
    expect(wrong.status).toBe(404);
    expect(await wrong.text()).toBe(await unknown.text());
    await expectError(
      await put(api, shareId, bytes, secrets.authView),
      "forbidden",
    );
    await expectError(await put(api, shareId, bytes, ""), "not_found");
  });

  it("an ended share says why; a view-only share takes no uploads", async () => {
    const api = http();
    const ended = await newShare(api);
    await api.handle(
      new Request(`${BASE}/api/shares/${ended.shareId}`, {
        method: "DELETE",
        headers: bearer(ended.secrets.ownerToken),
      }),
      IP,
    );
    await expectError(
      await put(api, ended.shareId, pngBytes(1, 1), ended.secrets.authEdit),
      "sharing_stopped",
    );
    const viewOnly = await newShare(api);
    await api.handle(
      new Request(`${BASE}/api/shares/${viewOnly.shareId}/view-only`, {
        method: "POST",
        headers: bearer(viewOnly.secrets.ownerToken),
      }),
      IP,
    );
    await expectError(
      await put(
        api,
        viewOnly.shareId,
        pngBytes(1, 1),
        viewOnly.secrets.authEdit,
      ),
      "forbidden",
    );
  });

  it("checks length, size, type, hash, magic bytes, pixels and Exif, keeping nothing", async () => {
    const api = http();
    const { shareId, secrets } = await newShare(api);
    const token = secrets.authEdit;
    const png = pngBytes(8, 8);
    await expectError(
      await put(api, shareId, png, token, { length: null }),
      "length_required",
    );
    await expectError(
      await put(api, shareId, png, token, { length: "5000" }),
      "asset_too_large",
    );
    await expectError(
      await put(api, shareId, pngBytes(8, 8, 5000), token),
      "asset_too_large",
    );
    // A body longer than its declared length is cut off at the cap, never trusted.
    await expectError(
      await put(api, shareId, pngBytes(8, 8, 5000), token, { length: "100" }),
      "asset_too_large",
    );
    await expectError(
      await put(api, shareId, png, token, { type: "image/svg+xml" }),
      "unsupported_type",
    );
    await expectError(
      await put(api, shareId, png, token, { hex: hexOf(pngBytes(9, 9)) }),
      "hash_mismatch",
    );
    // Declared PNG, really a JPEG; and an SVG claiming to be a PNG.
    await expectError(
      await put(api, shareId, jpegBytes(8, 8), token),
      "unsupported_type",
    );
    const svg = new TextEncoder().encode(
      "<svg xmlns='http://www.w3.org/2000/svg'/>",
    );
    await expectError(await put(api, shareId, svg, token), "unsupported_type");
    await expectError(
      await put(api, shareId, pngBytes(16_385, 1), token),
      "too_many_pixels",
    );
    await expectError(
      await put(api, shareId, pngBytes(10_000, 5_000), token),
      "too_many_pixels",
    );
    await expectError(
      await put(api, shareId, pngBytes(0, 10), token),
      "too_many_pixels",
    );
    await expectError(
      await put(api, shareId, jpegBytes(8, 8, { exif: true }), token, {
        type: "image/jpeg",
      }),
      "metadata_present",
    );
    expect(files()).toEqual([]);
    expect(
      existsSync(join(dir, "tmp")) ? readdirSync(join(dir, "tmp")) : [],
    ).toEqual([]);
    expect(broadcasts).toEqual([]);
  });

  it("a blocked hash is refused before its body is read", async () => {
    const api = http();
    const { shareId, secrets } = await newShare(api);
    const bytes = pngBytes(7, 7);
    blockAsset(db, hexOf(bytes), "test", BLOCKED_AT);
    await expectError(
      await put(api, shareId, bytes, secrets.authEdit),
      "asset_blocked",
    );
  });

  it("refuses over the share's count, the share's bytes and the whole store", async () => {
    const count = http({ limits: { maxShareAssets: 2 } });
    const a = await newShare(count);
    for (const n of [1, 2])
      expect(
        (await put(count, a.shareId, pngBytes(n, n), a.secrets.authEdit))
          .status,
      ).toBe(201);
    await expectError(
      await put(count, a.shareId, pngBytes(3, 3), a.secrets.authEdit),
      "share_asset_count",
    );

    const bytes = http({ limits: { maxShareAssetBytes: 100 } });
    const b = await newShare(bytes);
    expect(
      (await put(bytes, b.shareId, pngBytes(1, 2, 40), b.secrets.authEdit))
        .status,
    ).toBe(201);
    await expectError(
      await put(bytes, b.shareId, pngBytes(1, 3, 40), b.secrets.authEdit),
      "share_asset_quota",
    );

    const store = http({ limits: { maxAssetStoreBytes: 150 } });
    const c = await newShare(store);
    await expectError(
      await put(store, c.shareId, pngBytes(9, 9, 120), c.secrets.authEdit),
      "asset_store_full",
    );
  });

  it("20 uploads racing for one slot: one linked, the rest refused, and every file on disk has its row (#335 review)", async () => {
    const api = http({
      limits: { maxShareAssets: 1, maxAssetStoreBytes: 3000 },
    });
    const { shareId, secrets } = await newShare(api);
    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        put(api, shareId, pngBytes(20 + i, 20 + i, 80), secrets.authEdit),
      ),
    );
    const statuses = responses.map((r) => r.status).sort();
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.filter((status) => status === 507)).toHaveLength(19);
    const rows = db.query("SELECT hash, size FROM assets").all() as {
      hash: string;
      size: number;
    }[];
    expect(
      files()
        .map((path) => path.split(/[\\/]/).at(-1))
        .sort(),
    ).toEqual(rows.map((row) => row.hash).sort());
    const onDisk = files().reduce(
      (sum, path) => sum + Bun.file(join(dir, path)).size,
      0,
    );
    expect(onDisk).toBe(rows.reduce((sum, row) => sum + row.size, 0));
  });

  /** A PUT whose body waits until the test says, for mid-upload changes. */
  function heldPut(api: Http, shareId: string, token: string, seed: number) {
    const bytes = pngBytes(seed, seed, 200);
    let release: () => void = () => undefined;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes.subarray(0, 50));
        release = () => {
          controller.enqueue(bytes.subarray(50));
          controller.close();
        };
      },
    });
    const response = api.handle(
      new Request(`${BASE}${shareAssetPath(shareId, hexOf(bytes))}`, {
        method: "PUT",
        headers: {
          ...bearer(token),
          "content-type": "image/png",
          "content-length": String(bytes.byteLength),
        },
        body,
        duplex: "half",
      } as RequestInit),
      IP,
    );
    return { response, release: () => release() };
  }

  const owner = (
    api: Http,
    method: string,
    path: string,
    token: string,
    body?: unknown,
  ) =>
    api.handle(
      new Request(`${BASE}${path}`, {
        method,
        headers: {
          ...bearer(token),
          ...(body ? { "content-type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      }),
      IP,
    );

  it("a share stopped, reset or made view-only during an upload gets no link (#335 review)", async () => {
    const api = http();
    for (const [change, expected] of [
      ["stop", "sharing_stopped"],
      ["reset", "link_reset"],
      ["view-only", "forbidden"],
    ] as const) {
      const { shareId, secrets } = await newShare(api);
      const held = heldPut(api, shareId, secrets.authEdit, 40);
      await Bun.sleep(5);
      const changed =
        change === "stop"
          ? await owner(
              api,
              "DELETE",
              `/api/shares/${shareId}`,
              secrets.ownerToken,
            )
          : change === "reset"
            ? await owner(
                api,
                "POST",
                `/api/shares/${shareId}/reset`,
                secrets.ownerToken,
                {
                  ...makeShareSecrets().hashes,
                  schema: 3,
                },
              )
            : await owner(
                api,
                "POST",
                `/api/shares/${shareId}/view-only`,
                secrets.ownerToken,
              );
      expect(changed.ok).toBe(true);
      held.release();
      await expectError(await held.response, expected);
    }
    expect(db.query("SELECT COUNT(*) AS n FROM share_assets").get()).toEqual({
      n: 0,
    });
    expect(files()).toEqual([]);
    expect(broadcasts).toEqual([]);
  });

  it("an address may run only so many uploads at once", async () => {
    const api = http({ limits: { uploadsPerIpAtOnce: 1 } });
    const { shareId, secrets } = await newShare(api);
    const held = heldPut(api, shareId, secrets.authEdit, 41);
    await Bun.sleep(5);
    await expectError(
      await put(api, shareId, pngBytes(42, 42), secrets.authEdit),
      "rate_limited",
    );
    held.release();
    expect((await held.response).status).toBe(201);
    expect(
      (await put(api, shareId, pngBytes(42, 42), secrets.authEdit)).status,
    ).toBe(201);
  });

  it("a failed upload frees its slot: a broken tmp/ doesn't leak the uploads-at-once count", async () => {
    const api = http({ limits: { uploadsPerIpAtOnce: 1 } });
    const { shareId, secrets } = await newShare(api);
    // tmp/ is a file: making the folder fails inside the upload.
    writeFileSync(join(dir, "tmp"), "not a folder");
    expect(
      (await put(api, shareId, pngBytes(43, 43), secrets.authEdit)).status,
    ).toBe(500);
    rmSync(join(dir, "tmp"), { force: true });
    expect(
      (await put(api, shareId, pngBytes(43, 43), secrets.authEdit)).status,
    ).toBe(201);
  });

  it("a 429 for too many uploads at once charges no upload bytes", async () => {
    // Room for the two uploads that run (326 bytes), not for the refused ones.
    const api = http({
      limits: { uploadsPerIpAtOnce: 1, uploadBytesPerIpHour: 330 },
    });
    const { shareId, secrets } = await newShare(api);
    const held = heldPut(api, shareId, secrets.authEdit, 44);
    await Bun.sleep(5);
    // Refused while the first one runs: 429, and nothing charged.
    for (let i = 0; i < 3; i++)
      await expectError(
        await put(api, shareId, pngBytes(45, 45, 60), secrets.authEdit),
        "rate_limited",
      );
    held.release();
    expect((await held.response).status).toBe(201);
    // The budget still has room for this one.
    expect(
      (await put(api, shareId, pngBytes(45, 45, 60), secrets.authEdit)).status,
    ).toBe(201);
  });

  it("clears tmp/ left over from a crash when it starts", () => {
    const leftover = join(dir, "tmp", "crashed-upload");
    mkdirSync(join(dir, "tmp"), { recursive: true });
    writeFileSync(leftover, "x");
    http();
    expect(existsSync(leftover)).toBe(false);
  });

  it("an address's upload bytes per hour are capped (429 with Retry-After)", async () => {
    const api = http({ limits: { uploadBytesPerIpHour: 100 } });
    const { shareId, secrets } = await newShare(api);
    expect(
      (await put(api, shareId, pngBytes(1, 1, 20), secrets.authEdit)).status,
    ).toBe(201);
    const over = await put(api, shareId, pngBytes(2, 2, 60), secrets.authEdit);
    await expectError(over, "rate_limited");
    expect(Number(over.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("a browser upload needs an allowed Origin", async () => {
    const api = http();
    const { shareId, secrets } = await newShare(api);
    const refused = await put(api, shareId, pngBytes(1, 1), secrets.authEdit, {
      origin: "https://evil.example",
    });
    expect(refused.status).toBe(403);
    const allowed = await put(api, shareId, pngBytes(1, 1), secrets.authEdit, {
      origin: ORIGIN,
    });
    expect(allowed.status).toBe(201);
    expect(allowed.headers.get("access-control-allow-origin")).toBe(ORIGIN);
  });
});

describe("GET …/assets/:hex", () => {
  async function stored() {
    const api = http();
    const share = await newShare(api);
    const bytes = jpegBytes(20, 10);
    await put(api, share.shareId, bytes, share.secrets.authEdit, {
      type: "image/jpeg",
    });
    return { api, ...share, bytes, hex: hexOf(bytes) };
  }

  it("serves the bytes to either token with the safe headers", async () => {
    const { api, shareId, secrets, bytes, hex } = await stored();
    for (const token of [secrets.authEdit, secrets.authView]) {
      const response = await get(api, shareId, hex, token);
      expect(response.status).toBe(200);
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
      expect(Object.fromEntries(response.headers)).toMatchObject({
        "content-type": "image/jpeg",
        "x-content-type-options": "nosniff",
        "content-disposition": 'attachment; filename="image.jpg"',
        "content-security-policy": "default-src 'none'; sandbox",
        "cross-origin-resource-policy": "same-site",
        "cache-control": "private, max-age=31536000, immutable",
        etag: `"sha256-${hex}"`,
        "accept-ranges": "none",
      });
    }
    const cached = await get(api, shareId, hex, secrets.authView, {
      "if-none-match": `"sha256-${hex}"`,
    });
    expect(cached.status).toBe(304);
  });

  it("a blocked image is gone (410 removed) for the share that had it", async () => {
    const { api, shareId, secrets, hex } = await stored();
    blockAsset(db, hex, "test", BLOCKED_AT);
    await expectError(
      await get(api, shareId, hex, secrets.authView),
      "removed",
    );
  });

  it("an address's download bytes per hour are capped", async () => {
    const api = http({ limits: { downloadBytesPerIpHour: 150 } });
    const { shareId, secrets } = await newShare(api);
    const bytes = pngBytes(50, 50, 80);
    await put(api, shareId, bytes, secrets.authEdit);
    expect(
      (await get(api, shareId, hexOf(bytes), secrets.authView)).status,
    ).toBe(200);
    await expectError(
      await get(api, shareId, hexOf(bytes), secrets.authView),
      "rate_limited",
    );
  });

  it("reads are limited per address", async () => {
    const api = http({ limits: { getsPerIpMinute: 2 } });
    const { shareId, secrets } = await newShare(api);
    const hex = hexOf(pngBytes(1, 1));
    await get(api, shareId, hex, secrets.authView);
    await get(api, shareId, hex, secrets.authView);
    await expectError(
      await get(api, shareId, hex, secrets.authView),
      "rate_limited",
    );
  });
});

describe("no existence oracle across shares (§4.3)", () => {
  it("another share can't read, list or learn about bytes it never uploaded", async () => {
    const api = http();
    const owner = await newShare(api);
    const other = await newShare(api);
    const bytes = pngBytes(30, 30);
    const hex = hexOf(bytes);
    await put(api, owner.shareId, bytes, owner.secrets.authEdit);
    // GET answers exactly like a wrong token or an unknown share.
    const notLinked = await get(
      api,
      other.shareId,
      hex,
      other.secrets.authView,
    );
    const wrongToken = await get(
      api,
      owner.shareId,
      hex,
      makeShareSecrets().authView,
    );
    const neverStored = await get(
      api,
      other.shareId,
      hexOf(pngBytes(31, 31)),
      other.secrets.authView,
    );
    expect(notLinked.status).toBe(404);
    const bodies = await Promise.all(
      [notLinked, wrongToken, neverStored].map((r) => r.text()),
    );
    expect(new Set(bodies).size).toBe(1);
    // `missing` says it's missing; the PUT sends every byte and is charged.
    expect(
      await (
        await missing(api, other.shareId, [hex], other.secrets.authEdit)
      ).json(),
    ).toEqual({
      missing: [hex],
    });
    const upload = await put(api, other.shareId, bytes, other.secrets.authEdit);
    expect(upload.status).toBe(201);
    expect(files()).toHaveLength(1);
    expect(broadcasts.map((b) => b.name)).toEqual([
      shareDocumentName(owner.shareId),
      shareDocumentName(other.shareId),
    ]);
  });

  it("logs carry share ids and 8-hex prefixes, never tokens or full hashes", async () => {
    const api = http({ limits: { maxShareAssets: 1 } });
    const { shareId, secrets } = await newShare(api);
    const bytes = pngBytes(3, 3);
    const hex = hexOf(bytes);
    await put(api, shareId, bytes, secrets.authEdit);
    await put(api, shareId, pngBytes(4, 4), secrets.authEdit);
    blockAsset(db, hexOf(pngBytes(5, 5)), "t", BLOCKED_AT);
    await put(api, shareId, pngBytes(5, 5), secrets.authEdit);
    const all = logs.join("\n");
    expect(all).toContain(hex.slice(0, 8));
    expect(all).not.toContain(hex);
    for (const token of [
      secrets.authEdit,
      secrets.authView,
      secrets.ownerToken,
    ] satisfies ShareSecrets[keyof ShareSecrets][])
      expect(all).not.toContain(token as string);
  });
});

describe("retention follows the share (§4.6)", () => {
  it("a reset link keeps the images; the old link's are gone", async () => {
    const api = http();
    const { shareId, secrets } = await newShare(api);
    const bytes = pngBytes(40, 40);
    const hex = hexOf(bytes);
    await put(api, shareId, bytes, secrets.authEdit);
    const next = makeShareSecrets();
    const reset = await api.handle(
      new Request(`${BASE}/api/shares/${shareId}/reset`, {
        method: "POST",
        headers: {
          ...bearer(secrets.ownerToken),
          "content-type": "application/json",
        },
        body: JSON.stringify({ ...next.hashes, schema: 3 }),
      }),
      IP,
    );
    expect(reset.status).toBe(201);
    const { share_id: nextId } = (await reset.json()) as { share_id: string };
    expect((await get(api, nextId, hex, next.authView)).status).toBe(200);
    expect(
      await (await missing(api, nextId, [hex], next.authEdit)).json(),
    ).toEqual({ missing: [] });
    await expectError(
      await get(api, shareId, hex, secrets.authView),
      "link_reset",
    );
    const links = db.query("SELECT share_id FROM share_assets").all() as {
      share_id: string;
    }[];
    expect(links.map((row) => row.share_id)).toEqual([nextId]);
  });
});
