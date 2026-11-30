/**
 * The image store's `asset.*` channels (P2.6b; image store spec §3.2):
 * the guards cap the size, allow only the four stored types and SHA-256
 * hex digests; main refuses a window that doesn't hold the document; the
 * renderer's channel map, asset URL and mirrored limits equal main's; and
 * the whole path (handler → worker op → engine) stores, finds and
 * recounts an image.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ASSET_ROUTE_PREFIX } from "@/desktop/main/asset-route";
import {
  createDocHandlers,
  type StorageCall,
} from "@/desktop/main/doc-handlers";
import { OpenDocRegistry } from "@/desktop/main/registry";
import { APP_ORIGIN } from "@/desktop/shared/app-identity";
import { CALL_CHANNELS, calls } from "@/desktop/shared/ipc-contract";
import {
  MAX_ASSET_BYTES as SHARED_MAX,
  ASSET_MIME_TYPES as SHARED_MIMES,
} from "@/desktop/shared/limits";
import type { Library } from "@/desktop/storage/engine/library";
import { createNodeHost } from "@/desktop/storage/node-host";
import { dispatch, type StorageRequest } from "@/desktop/storage/protocol";
import { sha256Hex } from "@/lib/assets/hash";
import { ASSET_MIME_TYPES, MAX_ASSET_BYTES } from "@/lib/assets/limits";
import {
  ASSET_URL_PREFIX,
  IPC_BLOB_STORE_CHANNELS,
} from "@/lib/platform/desktop/ipc-blob-store";
import { contractImage } from "@/tests/helpers/blob-store-contract";
import {
  createTempDir,
  openTestLibrary,
} from "@/tests/helpers/storage-library";

const A = 1;
const B = 2;
const DOC = "0f8fad5b-d9cb-469f-a165-70867728950e";
const HEX = "a".repeat(64);
const REFUSED = {
  ok: false,
  error: { code: "invalid_argument", retryable: false },
} as const;
const FORBIDDEN = {
  ok: false,
  error: { code: "forbidden", retryable: false },
} as const;

describe("asset channels: contract", () => {
  test("the renderer's channel map names declared channels", () => {
    for (const channel of Object.values(IPC_BLOB_STORE_CHANNELS))
      expect(CALL_CHANNELS).toContain(channel);
  });

  test("the renderer's asset URL is the app origin's /_asset/ route", () => {
    expect(ASSET_URL_PREFIX).toBe(`${APP_ORIGIN}${ASSET_ROUTE_PREFIX}`);
  });

  test("desktop/shared mirrors lib/assets/limits", () => {
    expect(SHARED_MAX).toBe(MAX_ASSET_BYTES);
    expect([...SHARED_MIMES]).toEqual([...ASSET_MIME_TYPES]);
  });

  test("asset.put's guard: size, the four types, a hex digest, a renderer origin", () => {
    const guard = calls["asset.put"].req;
    const ok = {
      docId: DOC,
      bytes: new Uint8Array(8),
      mime: "image/png",
      hex: HEX,
      origin: "insert",
    };
    expect(guard(ok)).toBe(true);
    expect(guard({ ...ok, origin: "migration" })).toBe(true);
    expect(guard({ ...ok, bytes: new Uint8Array(MAX_ASSET_BYTES + 1) })).toBe(
      false,
    );
    expect(guard({ ...ok, mime: "image/svg+xml" })).toBe(false);
    expect(guard({ ...ok, mime: "text/html" })).toBe(false);
    expect(guard({ ...ok, hex: HEX.toUpperCase() })).toBe(false);
    expect(guard({ ...ok, hex: `${HEX}0` })).toBe(false);
    expect(guard({ ...ok, hex: `${"../".repeat(21)}a` })).toBe(false);
    expect(guard({ ...ok, origin: "import" })).toBe(false);
    expect(guard({ ...ok, origin: "fetched" })).toBe(false);
    expect(guard({ ...ok, docId: "not-a-uuid" })).toBe(false);
    expect(guard({ ...ok, bytes: [1, 2, 3] })).toBe(false);
    expect(guard({ ...ok, extra: 1 })).toBe(false);
  });

  test("asset.has and asset.recount take hex digests only", () => {
    expect(calls["asset.has"].req({ hexes: [HEX] })).toBe(true);
    expect(calls["asset.has"].req({ hexes: ["xyz"] })).toBe(false);
    expect(
      calls["asset.recount"].req({ docId: DOC, hexes: [HEX, "b".repeat(64)] }),
    ).toBe(true);
    expect(
      calls["asset.recount"].req({
        docId: DOC,
        hexes: [`asset:sha256-${HEX}`],
      }),
    ).toBe(false);
  });
});

describe("asset channels: main", () => {
  let temp: ReturnType<typeof createTempDir>;
  let library: Library;
  let registry: OpenDocRegistry;

  const handlers = () => {
    let id = 0;
    const call = (async (op: string, args: unknown) => {
      const result = dispatch(library, {
        id: ++id,
        op,
        args,
      } as StorageRequest);
      if (!result.ok) throw result.error;
      return result.value;
    }) as StorageCall;
    return createDocHandlers({
      registry,
      call,
      focusWindow: () => undefined,
      windowDoc: () => null,
      build: "test-build",
    }).handlers;
  };

  beforeEach(() => {
    temp = createTempDir("tinydocy-asset-ipc-");
    library = openTestLibrary(temp.dir, createNodeHost());
    library.createDoc({ id: DOC });
    registry = new OpenDocRegistry();
  });
  afterEach(() => {
    library.shutdown();
    temp.cleanUp();
  });

  test("put, has and recount through the handlers, for the holding window", async () => {
    const h = handlers();
    expect((await h["doc.open"](A, { docId: DOC })).ok).toBe(true);
    const bytes = contractImage(7);
    const hex = await sha256Hex(bytes);
    const put = await h["asset.put"](A, {
      docId: DOC,
      bytes,
      mime: "image/png",
      hex,
      origin: "insert",
    });
    expect(put).toEqual({ ok: true, value: { hex } });
    expect(await h["asset.has"](B, { hexes: [HEX, hex] })).toEqual({
      ok: true,
      value: [hex],
    });
    expect(await h["asset.recount"](A, { docId: DOC, hexes: [hex] })).toEqual({
      ok: true,
      value: null,
    });
  });

  test("a window that doesn't hold the document can't store or recount for it", async () => {
    const h = handlers();
    expect((await h["doc.open"](A, { docId: DOC })).ok).toBe(true);
    const bytes = contractImage(7);
    const args = {
      docId: DOC,
      bytes,
      mime: "image/png",
      hex: await sha256Hex(bytes),
      origin: "insert",
    };
    expect(await h["asset.put"](B, args)).toEqual(FORBIDDEN);
    expect(await h["asset.recount"](B, { docId: DOC, hexes: [] })).toEqual(
      FORBIDDEN,
    );
    expect(library.hasAssets([args.hex])).toEqual([]);
  });

  test("the guard refuses before storage sees it; the worker refuses a lying hash or type", async () => {
    const h = handlers();
    await h["doc.open"](A, { docId: DOC });
    expect(
      await h["asset.put"](A, {
        docId: DOC,
        bytes: contractImage(1),
        mime: "image/svg+xml",
        hex: HEX,
        origin: "insert",
      }),
    ).toEqual(REFUSED);
    const invalid = {
      ok: false,
      error: { code: "invalid_image", retryable: false },
    } as const;
    expect(
      await h["asset.put"](A, {
        docId: DOC,
        bytes: contractImage(1),
        mime: "image/png",
        hex: HEX,
        origin: "insert",
      }),
    ).toEqual(invalid);
    const png = contractImage(1);
    expect(
      await h["asset.put"](A, {
        docId: DOC,
        bytes: png,
        mime: "image/jpeg",
        hex: await sha256Hex(png),
        origin: "insert",
      }),
    ).toEqual(invalid);
  });
});
