/**
 * Image store P4.3+: the `/s/` view fetches `asset:` bytes with the share's
 * token, draws only bytes whose SHA-256 is the ref's hash, and keeps them
 * in IndexedDB so a reload doesn't fetch again.
 */
import { describe, expect, it } from "bun:test";

import { IDBFactory as FakeIDBFactory } from "fake-indexeddb";

import { sha256Hex } from "@/lib/assets/hash";
import { MAX_ASSET_BYTES } from "@/lib/assets/limits";
import {
  createShareBlobStore,
  MAX_CONCURRENT_FETCHES,
} from "@/lib/platform/web/share-blob-store";
import {
  deleteShareAssetCache,
  SHARE_ASSET_MAX_AGE_DAYS,
} from "@/lib/sharing/share-asset-db";

const ID = "7f3a2c1e-9b4d-4e8f-a1b2-c3d4e5f6a7b8";
// A 1×1 PNG.
const PNG = Uint8Array.from(
  atob(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  ),
  (c) => c.charCodeAt(0),
);

type Call = { url: string; auth: string | null; init: RequestInit };

function server(handler: (url: string) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchFn = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      auth: new Headers(init.headers).get("authorization"),
      init,
    });
    return handler(url);
  }) as unknown as typeof fetch;
  return { calls, fetchFn };
}

function store(
  fetchFn: typeof fetch,
  factory: IDBFactory = new FakeIDBFactory(),
) {
  return createShareBlobStore({
    origin: "https://ws.example",
    shareId: ID,
    token: () => "TOKEN",
    fetchFn,
    indexedDB: factory,
  });
}

describe("createShareBlobStore (P4.3+)", () => {
  it("fetches with the token in a header, verifies, and caches", async () => {
    const hex = await sha256Hex(PNG);
    const { calls, fetchFn } = server(() => new Response(PNG));
    const factory = new FakeIDBFactory();
    const first = store(fetchFn, factory);
    const blob = await first.get(hex);
    expect(blob?.type).toBe("image/png");
    expect(new Uint8Array(await (blob as Blob).arrayBuffer())).toEqual(PNG);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe(
      `https://ws.example/api/shares/${ID}/assets/${hex}`,
    );
    expect(calls[0].auth).toBe("Bearer TOKEN");
    expect(calls[0].url).not.toContain("TOKEN");
    expect(calls[0].init).toMatchObject({
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    // A reload (a new store on the same browser) reads the cache.
    const again = store(fetchFn, factory);
    expect((await again.get(hex))?.type).toBe("image/png");
    expect(await again.has([hex, "0".repeat(64)])).toEqual([hex]);
    expect(calls).toHaveLength(1);
  });

  it("never draws bytes that aren't the ref's content", async () => {
    const hex = "a".repeat(64);
    const { fetchFn } = server(() => new Response(PNG));
    const share = store(fetchFn);
    expect(await share.get(hex)).toBeNull();
    expect(share.missReason(hex)).toBe("invalid");
    expect(await share.has([hex])).toEqual([]);
  });

  it("refuses bytes that aren't an image, even with the right hash", async () => {
    const text = new TextEncoder().encode("<svg></svg>");
    const hex = await sha256Hex(text);
    const share = store(server(() => new Response(text)).fetchFn);
    expect(await share.get(hex)).toBeNull();
    expect(share.missReason(hex)).toBe("invalid");
  });

  it("tells not-shared (404), removed (410) and offline apart", async () => {
    const hex = "b".repeat(64);
    for (const [status, reason] of [
      [404, "not_shared"],
      [410, "removed"],
      [503, "offline"],
    ] as const) {
      const share = store(server(() => new Response(null, { status })).fetchFn);
      expect(await share.get(hex)).toBeNull();
      expect(share.missReason(hex)).toBe(reason);
    }
    const down = store((async () => {
      throw new TypeError("network");
    }) as unknown as typeof fetch);
    expect(await down.get(hex)).toBeNull();
    expect(down.missReason(hex)).toBe("offline");
  });

  it("tells a blocked image, an ended share and a 429 apart (P4.4d-3)", async () => {
    const hex = "c".repeat(64);
    const json = (status: number, error: string) =>
      new Response(JSON.stringify({ error }), {
        status,
        headers: { "content-type": "application/json" },
      });
    for (const [response, reason] of [
      [() => json(410, "removed"), "removed"],
      [() => json(410, "sharing_stopped"), "ended"],
      [() => json(410, "link_reset"), "ended"],
      [() => json(429, "rate_limited"), "rate_limited"],
    ] as const) {
      const share = store(server(response).fetchFn);
      expect(await share.get(hex)).toBeNull();
      expect(share.missReason(hex)).toBe(reason);
    }
  });

  it("runs at most two requests at once and fetches each hash once", async () => {
    let active = 0;
    let peak = 0;
    const { calls, fetchFn } = server(async () => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return new Response(null, { status: 404 });
    });
    const share = store(fetchFn);
    const hexes = ["1", "2", "3", "4", "5"].map((d) => d.repeat(64));
    await Promise.all([...hexes, hexes[0]].map((hex) => share.get(hex)));
    expect(peak).toBe(MAX_CONCURRENT_FETCHES);
    expect(calls).toHaveLength(5);
  });

  it("never uploads", async () => {
    const share = store(server(() => new Response(PNG)).fetchFn);
    await expect(share.put("doc", PNG, "image/png")).rejects.toThrow(
      "Images can't be added",
    );
  });

  it("works without IndexedDB (a blocked profile)", async () => {
    const hex = await sha256Hex(PNG);
    const share = createShareBlobStore({
      origin: "https://ws.example",
      shareId: ID,
      token: () => "TOKEN",
      fetchFn: server(() => new Response(PNG)).fetchFn,
    });
    expect((await share.get(hex))?.type).toBe("image/png");
  });
});

describe("the image cache is bounded and can be deleted", () => {
  const DAY = 24 * 60 * 60 * 1000;
  /** Distinct valid PNGs: trailing bytes after IEND change only the hash. */
  const png = (n: number) => new Uint8Array([...PNG, n]);

  /** A server that answers any hash with the matching variant. */
  async function variants(count: number) {
    const byHex = new Map<string, Uint8Array>();
    for (let n = 0; n < count; n++) {
      const bytes = png(n);
      byHex.set(await sha256Hex(bytes), bytes);
    }
    const s = server((url) => {
      const bytes = byHex.get(url.slice(-64));
      return bytes
        ? new Response(Buffer.from(bytes))
        : new Response(null, { status: 404 });
    });
    return { hexes: [...byHex.keys()], ...s };
  }

  it("drops an image unused for the max age and fetches it again", async () => {
    const { hexes, calls, fetchFn } = await variants(1);
    const factory = new FakeIDBFactory();
    let now = 0;
    const open = () =>
      createShareBlobStore({
        origin: "https://ws.example",
        shareId: ID,
        token: () => "TOKEN",
        fetchFn,
        indexedDB: factory,
        now: () => now,
      });
    await open().get(hexes[0]);
    now = (SHARE_ASSET_MAX_AGE_DAYS - 1) * DAY;
    await open().get(hexes[0]);
    expect(calls).toHaveLength(1);
    // Reading it refreshed its last use: another max age from here.
    now += (SHARE_ASSET_MAX_AGE_DAYS + 1) * DAY;
    expect(await open().has([hexes[0]])).toEqual([]);
    await open().get(hexes[0]);
    expect(calls).toHaveLength(2);
  });

  it("evicts the least recently used past the entry cap", async () => {
    const { hexes, fetchFn } = await variants(3);
    let now = 0;
    const share = createShareBlobStore({
      origin: "https://ws.example",
      shareId: ID,
      token: () => "TOKEN",
      fetchFn,
      indexedDB: new FakeIDBFactory(),
      now: () => ++now,
      maxEntries: 2,
    });
    await share.get(hexes[0]);
    await share.get(hexes[1]);
    await share.get(hexes[0]); // used again: now the newest
    await share.get(hexes[2]);
    expect(await share.has(hexes)).toEqual([hexes[0], hexes[2]]);
  });

  it("evicts by bytes too", async () => {
    const { hexes, fetchFn } = await variants(3);
    const share = createShareBlobStore({
      origin: "https://ws.example",
      shareId: ID,
      token: () => "TOKEN",
      fetchFn,
      indexedDB: new FakeIDBFactory(),
      maxBytes: PNG.byteLength * 2 + 2,
    });
    for (const hex of hexes) await share.get(hex);
    expect(await share.has(hexes)).toHaveLength(2);
  });

  it("stores nothing with the cache off (NEXT_PUBLIC_OFFLINE_CACHE=0)", async () => {
    const { hexes, calls, fetchFn } = await variants(1);
    const factory = new FakeIDBFactory();
    const off = () =>
      createShareBlobStore({
        origin: "https://ws.example",
        shareId: ID,
        token: () => "TOKEN",
        fetchFn,
        indexedDB: factory,
        cache: false,
      });
    expect((await off().get(hexes[0]))?.type).toBe("image/png");
    await off().get(hexes[0]);
    expect(calls).toHaveLength(2);
    expect(await factory.databases()).toEqual([]);
  });

  it("caps a body with no Content-Length while reading it", async () => {
    const big = new Uint8Array(MAX_ASSET_BYTES * 2);
    big.set(PNG);
    const hex = await sha256Hex(big);
    let pulled = 0;
    const share = store(
      server(
        () =>
          new Response(
            new ReadableStream({
              pull(controller) {
                const chunk = big.subarray(pulled, pulled + 256 * 1024);
                pulled += chunk.byteLength;
                if (chunk.byteLength) controller.enqueue(chunk);
                else controller.close();
              },
            }),
          ),
      ).fetchFn,
    );
    expect(await share.get(hex)).toBeNull();
    expect(share.missReason(hex)).toBe("invalid");
    expect(pulled).toBeLessThan(big.byteLength);
  });

  it("is deleted whole by Delete offline copies", async () => {
    const { hexes, fetchFn } = await variants(1);
    const factory = new FakeIDBFactory();
    const share = createShareBlobStore({
      origin: "https://ws.example",
      shareId: ID,
      token: () => "TOKEN",
      fetchFn,
      indexedDB: factory,
    });
    await share.get(hexes[0]);
    expect((await factory.databases()).map((d) => d.name)).toEqual([
      "tinydocy-share-assets",
    ]);
    // From another tab (the privacy page), with no view holding it open.
    const other = new FakeIDBFactory();
    await new Promise<void>((resolve) => {
      const open = other.open("tinydocy-share-assets", 1);
      open.onsuccess = () => {
        open.result.close();
        resolve();
      };
    });
    expect(await other.databases()).toHaveLength(1);
    await deleteShareAssetCache(other);
    expect(await other.databases()).toEqual([]);
    // Without IndexedDB it does nothing and never throws.
    await deleteShareAssetCache(undefined);
  });
});
