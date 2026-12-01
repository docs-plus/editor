/**
 * P4.4d: main's image uploader and downloader for live documents, against
 * a server built from the wire contract and a real library in-process.
 * Uploads ask only about images `share_blobs` hasn't confirmed, PUT two at
 * a time with progress, stop at the first refusal and tell quotas from a
 * server not taking images; downloads verify and store, and a 404, a
 * removed image or an ended share each come back as their own outcome.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import {
  assetLimitsOf,
  createShareAssets,
  MAX_RETRY_WAIT_MS,
  refusalOf,
  UPLOADS_AT_ONCE,
} from "@/desktop/main/share-assets";
import type { ShareConnection } from "@/desktop/main/share-service";
import { precheckRefusal } from "@/desktop/shared/share-precheck";
import type { Library } from "@/desktop/storage/engine/library";
import { dispatch } from "@/desktop/storage/protocol";
import { sha256Hex } from "@/lib/assets/hash";
import { SHARE_ASSET_DEFAULTS } from "@/lib/sharing/share-assets-contract";
import { contractImage } from "@/tests/helpers/blob-store-contract";
import { holdDoc, TEST_OWNER } from "@/tests/helpers/engine-blob-store";
import {
  createFakeAssetServer,
  type FakeAssetServer,
} from "@/tests/helpers/fake-share-assets-server";
import {
  createClock,
  createTempDir,
  createTestHost,
  openTestLibrary,
} from "@/tests/helpers/storage-library";

const SERVER = "wss://ws.share.test";
const SHARE = "0b0c5f0e-6a4b-4c1d-9e2f-3a4b5c6d7e8f";
const EDIT = "edit-token";
const VIEW = "view-token";
const SHARE_B = "1c1d6f1f-7b5c-4d2e-8f30-4b5c6d7e8f90";
const EDIT_B = "edit-token-b";

let temp: ReturnType<typeof createTempDir>;
let library: Library;
let server: FakeAssetServer;
let docId: string;
let progress: [number, number][];
let inFlight: number;
let peak: number;

beforeEach(() => {
  temp = createTempDir();
  library = openTestLibrary(temp.dir, createTestHost(createClock()));
  server = createFakeAssetServer(
    new Map([
      [EDIT, { shareId: SHARE, role: "edit" as const }],
      [VIEW, { shareId: SHARE, role: "view" as const }],
      [EDIT_B, { shareId: SHARE_B, role: "edit" as const }],
    ]),
  );
  docId = library.createDoc().id;
  holdDoc(library, docId);
  progress = [];
  inFlight = 0;
  peak = 0;
  sleeps = [];
});
afterEach(() => {
  library.shutdown();
  temp.cleanUp();
});

let nextId = 1;
const call = (async (op: string, args: unknown) => {
  const result = dispatch(library, { id: nextId++, op, args } as never);
  if (!result.ok)
    throw Object.assign(new Error(result.error.message), {
      code: result.error.code,
    });
  return result.value;
}) as never;

function share(status: "pending" | "live" | "view_only" | "ended" = "live") {
  library.putRemote({
    docId,
    server: SERVER,
    shareId: SHARE,
    role: "edit",
    status,
    statusReason: status === "ended" ? "stopped" : null,
    secrets: {
      edit: new Uint8Array(8),
      view: null,
      owner: new Uint8Array(8),
    },
  });
}

let sleeps: number[] = [];

function assets(
  role: "edit" | "view" = "edit",
  offline = false,
  shares: Record<string, { shareId: string; token: string }> = {},
) {
  return createShareAssets({
    fetch: async (url, init) => {
      if (offline) throw new TypeError("net::ERR_INTERNET_DISCONNECTED");
      const put = init.method === "PUT";
      if (put) {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
      }
      try {
        await new Promise((resolve) => setTimeout(resolve, 2));
        return await server.handle(new Request(url, init));
      } finally {
        if (put) inFlight -= 1;
      }
    },
    call,
    connection: async (doc) => ({
      ok: true as const,
      value: {
        server: SERVER,
        documentName: `share:${shares[doc]?.shareId ?? SHARE}`,
        role,
        token: shares[doc]?.token ?? (role === "edit" ? EDIT : VIEW),
      } satisfies ShareConnection,
    }),
    onProgress: (_doc, done, total) => progress.push([done, total]),
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
}

async function storeImage(n: number, doc = docId): Promise<string> {
  const bytes = contractImage(n);
  return library.putAsset(TEST_OWNER, {
    docId: doc,
    bytes,
    mime: "image/png",
    hex: await sha256Hex(bytes),
    origin: "insert",
  }).hex;
}

describe("upload", () => {
  test("uploads what the share lacks, two at a time, with progress", async () => {
    share("pending");
    const hexes = await Promise.all([1, 2, 3, 4, 5].map((n) => storeImage(n)));
    // Someone else already linked one.
    server.seed(SHARE, hexes[0] as string, contractImage(1));
    const report = await assets().upload(docId, hexes);
    expect(report).toEqual({
      total: 4,
      uploaded: 4,
      missingLocal: 0,
      refused: null,
    });
    expect(server.linked(SHARE).sort()).toEqual([...hexes].sort());
    expect(peak).toBeLessThanOrEqual(UPLOADS_AT_ONCE);
    expect(progress[0]).toEqual([0, 4]);
    expect(progress.at(-1)).toEqual([4, 4]);
    // Everything is confirmed now: a reconcile asks the server nothing.
    expect(library.confirmedShareBlobs(SHARE, hexes)).toEqual(hexes);
    server.log.length = 0;
    expect((await assets().upload(docId, hexes)).total).toBe(0);
    expect(server.log).toEqual([]);
  });

  test("counts images not on this computer and uploads the rest", async () => {
    share();
    const here = await storeImage(1);
    const gone = "f".repeat(64);
    const report = await assets().upload(docId, [here, gone]);
    expect(report).toMatchObject({ uploaded: 1, missingLocal: 1 });
    expect(server.linked(SHARE)).toEqual([here]);
  });

  test("a full share stops at the quota and says which", async () => {
    share("pending");
    const hexes = await Promise.all([1, 2, 3].map((n) => storeImage(n)));
    server.maxShareAssets = 1;
    const report = await assets().upload(docId, hexes);
    expect(report.refused).toBe("asset_quota");
    expect(report.uploaded).toBeLessThan(3);
    server.maxShareAssets = 300;
    server.mode = "readonly";
    expect((await assets().upload(docId, hexes)).refused).toBe(
      "assets_disabled",
    );
  });

  test("offline, a view token, a view-only or an ended share upload nothing", async () => {
    const hexes = [await storeImage(1)];
    share();
    expect((await assets("edit", true).upload(docId, hexes)).refused).toBe(
      "offline",
    );
    expect((await assets("view").upload(docId, hexes)).refused).toBe(
      "forbidden",
    );
    share("view_only");
    expect((await assets().upload(docId, hexes)).refused).toBe("forbidden");
    share("live");
    server.ended.set(SHARE, "sharing_stopped");
    expect((await assets().upload(docId, hexes)).refused).toBe(
      "sharing_stopped",
    );
    expect(server.linked(SHARE)).toEqual([]);
  });

  test("runs one upload per document at a time", async () => {
    share();
    const hexes = await Promise.all([1, 2].map((n) => storeImage(n)));
    const shares = assets();
    const [a, b] = await Promise.all([
      shares.upload(docId, hexes),
      shares.upload(docId, hexes),
    ]);
    expect(a.uploaded + b.uploaded).toBe(2);
    expect(server.log.filter((line) => line.startsWith("PUT"))).toHaveLength(2);
  });
});

describe("review fixes (#343)", () => {
  test("a recheck uploads again an image the server dropped; an edit's reconcile trusts share_blobs", async () => {
    share();
    const hex = await storeImage(11);
    expect((await assets().upload(docId, [hex])).uploaded).toBe(1);
    // The server's sweep drops it; undo brought the image back.
    server.forget(SHARE, hex);
    expect((await assets().upload(docId, [hex])).total).toBe(0);
    expect(server.linked(SHARE)).toEqual([]);
    expect(
      await assets().upload(docId, [hex], { recheck: true }),
    ).toMatchObject({ total: 1, uploaded: 1, refused: null });
    expect(server.linked(SHARE)).toEqual([hex]);
  });

  test("uploads share two slots across every document", async () => {
    share();
    const other = library.createDoc().id;
    holdDoc(library, other);
    library.putRemote({
      docId: other,
      server: SERVER,
      shareId: SHARE_B,
      role: "edit",
      status: "live",
      statusReason: null,
      secrets: {
        edit: new Uint8Array(8),
        view: null,
        owner: new Uint8Array(8),
      },
    });
    const mine = await Promise.all([1, 2, 3, 4].map((n) => storeImage(n)));
    const theirs = await Promise.all(
      [5, 6, 7, 8].map((n) => storeImage(n, other)),
    );
    const shared = assets("edit", false, {
      [other]: { shareId: SHARE_B, token: EDIT_B },
    });
    const [a, b] = await Promise.all([
      shared.upload(docId, mine),
      shared.upload(other, theirs),
    ]);
    expect(a.uploaded + b.uploaded).toBe(8);
    expect(peak).toBe(UPLOADS_AT_ONCE);
  });

  test("a 429 waits for retryAfter and tries again, three times in all", async () => {
    share("pending");
    const hex = await storeImage(12);
    server.throttleNext = 2;
    expect(await assets().upload(docId, [hex])).toMatchObject({
      uploaded: 1,
      refused: null,
    });
    expect(sleeps).toEqual([1_000, 1_000]);
    const next = await storeImage(13);
    server.throttleNext = 10;
    expect((await assets().upload(docId, [next])).refused).toBe("rate_limited");
  });

  test("a long retryAfter is capped at 30 s", async () => {
    share("pending");
    const hex = await storeImage(15);
    const handle = server.handle.bind(server);
    let first = true;
    server.handle = async (request) => {
      if (first && request.method === "PUT") {
        first = false;
        return new Response(
          JSON.stringify({ error: "rate_limited", retryAfter: 120 }),
          { status: 429, headers: { "content-type": "application/json" } },
        );
      }
      return handle(request);
    };
    expect((await assets().upload(docId, [hex])).uploaded).toBe(1);
    expect(sleeps).toEqual([MAX_RETRY_WAIT_MS]);
  });

  test("queued uploads stop once the share is gone (Cancel)", async () => {
    share("pending");
    const hexes = await Promise.all(
      [21, 22, 23, 24, 25].map((n) => storeImage(n)),
    );
    const handle = server.handle.bind(server);
    let puts = 0;
    server.handle = async (request) => {
      if (request.method === "PUT") {
        puts += 1;
        // Cancel lands while the first uploads are in flight.
        if (puts === 1) library.deleteRemote(docId);
      }
      return handle(request);
    };
    const report = await assets().upload(docId, hexes);
    expect(report.refused).toBe("sharing_stopped");
    expect(puts).toBeLessThanOrEqual(UPLOADS_AT_ONCE);
  });

  test("only the document's own images are uploaded", async () => {
    share();
    const elsewhere = library.createDoc().id;
    holdDoc(library, elsewhere);
    const theirs = await storeImage(14, elsewhere);
    const report = await assets().upload(docId, [theirs]);
    expect(report).toMatchObject({ total: 0, missingLocal: 1 });
    expect(server.linked(SHARE)).toEqual([]);
  });
});

describe("download", () => {
  test("fetches, verifies and stores what a joiner lacks", async () => {
    share();
    const bytes = contractImage(7);
    const hex = await sha256Hex(bytes);
    server.seed(SHARE, hex, bytes);
    const here = await storeImage(1);
    const result = await assets("view").download(docId, [hex, here]);
    expect(result).toEqual([
      { hex, outcome: "stored" },
      { hex: here, outcome: "stored" },
    ]);
    expect(library.hasAssets([hex])).toEqual([hex]);
    expect(library.confirmedShareBlobs(SHARE, [hex])).toEqual([hex]);
    // Present now: no second request.
    server.log.length = 0;
    await assets("view").download(docId, [hex]);
    expect(server.log).toEqual([]);
  });

  test("not uploaded, removed, ended, invalid and offline are told apart", async () => {
    share();
    const missing = "1".repeat(64);
    const blocked = "2".repeat(64);
    server.seed(SHARE, blocked, contractImage(2));
    server.blocked.add(blocked);
    // Bytes that aren't the image their name says.
    const liar = "3".repeat(64);
    server.seed(SHARE, liar, contractImage(3));
    const result = await assets("view").download(docId, [
      missing,
      blocked,
      liar,
    ]);
    expect(Object.fromEntries(result.map((r) => [r.hex, r.outcome]))).toEqual({
      [missing]: "not_uploaded",
      [blocked]: "removed",
      [liar]: "invalid",
    });
    expect(library.hasAssets([liar])).toEqual([]);
    expect(
      (await assets("view", true).download(docId, [missing]))[0]?.outcome,
    ).toBe("offline");
    server.ended.set(SHARE, "link_reset");
    expect((await assets("view").download(docId, [missing]))[0]?.outcome).toBe(
      "ended",
    );
  });

  test("a 404 forgets the row, so the uploader sends it again", async () => {
    share();
    // This device thinks the server has it; the server says otherwise.
    const other = "4".repeat(64);
    library.confirmShareBlobs(SHARE, [other]);
    await assets().download(docId, [other]);
    expect(library.confirmedShareBlobs(SHARE, [other])).toEqual([]);
  });

  test("a Local document fetches nothing", async () => {
    const result = await assets().download(docId, ["5".repeat(64)]);
    expect(result).toEqual([{ hex: "5".repeat(64), outcome: "unshared" }]);
    expect(server.log).toEqual([]);
  });
});

describe("limits and the pre-check", () => {
  test("a server from before images reads as off, with the default caps", () => {
    expect(assetLimitsOf({ features: { shares: "on" } })).toEqual({
      mode: "off",
      maxAssetBytes: SHARE_ASSET_DEFAULTS.maxAssetBytes,
      maxShareAssetBytes: SHARE_ASSET_DEFAULTS.maxShareAssetBytes,
      maxShareAssets: SHARE_ASSET_DEFAULTS.maxShareAssets,
    });
    expect(
      assetLimitsOf({
        features: { assets: "on" },
        maxAssetBytes: 10,
        maxShareAssetBytes: 20,
        maxShareAssets: 2,
      }),
    ).toEqual({
      mode: "on",
      maxAssetBytes: 10,
      maxShareAssetBytes: 20,
      maxShareAssets: 2,
    });
  });

  test("sizes the referenced images and counts the missing and oversized", async () => {
    const a = await storeImage(1);
    const b = await storeImage(2);
    const limits = {
      mode: "on" as const,
      maxAssetBytes: 1_000_000,
      maxShareAssetBytes: 25_000_000,
      maxShareAssets: 300,
    };
    const check = await assets().precheck([a, b, a, "9".repeat(64)], limits);
    expect(check).toMatchObject({ count: 3, missing: 1, overLimit: 0 });
    expect(check.bytes).toBe(
      contractImage(1).byteLength + contractImage(2).byteLength,
    );
    expect(precheckRefusal(check)).toBeNull();
    expect(precheckRefusal({ ...check, maxShareAssetBytes: 10 })).toBe(
      "over_bytes",
    );
    expect(precheckRefusal({ ...check, maxShareAssets: 1 })).toBe("over_count");
    expect(precheckRefusal({ ...check, overLimit: 1 })).toBe("over_image");
    expect(precheckRefusal({ ...check, mode: "readonly" })).toBe("assets_off");
    // Nothing to upload: images missing here never stop a share.
    expect(precheckRefusal({ ...check, missing: 3, mode: "off" })).toBeNull();
  });

  test("maps the contract's refusals", () => {
    expect(refusalOf(507, "share_asset_count")).toBe("asset_quota");
    expect(refusalOf(507, "asset_store_full")).toBe("assets_disabled");
    expect(refusalOf(503, "assets_disabled")).toBe("assets_disabled");
    expect(refusalOf(451, "asset_blocked")).toBe("asset_refused");
    expect(refusalOf(422, "metadata_present")).toBe("asset_refused");
    expect(refusalOf(410, "link_reset")).toBe("sharing_stopped");
    expect(refusalOf(429, "busy")).toBe("rate_limited");
    expect(refusalOf(403, "forbidden")).toBe("forbidden");
    expect(refusalOf(500, null)).toBe("server_error");
  });
});
