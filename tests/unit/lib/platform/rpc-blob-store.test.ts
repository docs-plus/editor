/**
 * The renderer's RPC `BlobStore` (P2.6b): what the contract can't see.
 * `ensure` batches a burst into one `has`, `url` is synchronous only for
 * known blobs, `put` sends the bytes' own digest and maps refusals to
 * `BlobStoreError`, and the resolver uses `ensure` instead of making an
 * object URL (the desktop CSP has no `blob:`).
 */
import { describe, expect, it } from "bun:test";

import { createAssetResolver } from "@/lib/assets/asset-resolver";
import { sha256Hex } from "@/lib/assets/hash";
import { BlobStoreError } from "@/lib/platform/blob-store";
import {
  type BlobStoreCall,
  createRpcBlobStore,
  toBlobStoreError,
} from "@/lib/platform/desktop/rpc-blob-store";
import { contractImage } from "@/tests/helpers/blob-store-contract";

const A = "a".repeat(64);
const B = "b".repeat(64);
const urlOf = (hex: string) => `app://tinydocy/_asset/${hex}`;

function fakeCall(present: Set<string>) {
  const calls: Array<{ op: string; args: unknown }> = [];
  const call = (async (op: string, args: never) => {
    calls.push({ op, args });
    if (op === "has")
      return (args as { hexes: string[] }).hexes.filter((h) => present.has(h));
    if (op === "put") return { hex: (args as { hex: string }).hex };
    return null;
  }) as BlobStoreCall;
  return { call, calls };
}

describe("createRpcBlobStore", () => {
  it("answers a burst of ensure calls with one has", async () => {
    const { call, calls } = fakeCall(new Set([A]));
    const store = createRpcBlobStore({ call, urlOf, read: async () => null });
    const results = await Promise.all([
      store.ensure(A),
      store.ensure(B),
      store.ensure(A),
    ]);
    expect(results).toEqual([urlOf(A), null, urlOf(A)]);
    expect(calls).toEqual([{ op: "has", args: { hexes: [A, B] } }]);
    // Now known: synchronous, no call.
    expect(store.url(A)).toBe(urlOf(A));
    expect(store.url(B)).toBeNull();
    expect(await store.ensure(A)).toBe(urlOf(A));
    expect(calls.length).toBe(1);
  });

  it("puts a snapshot with its own digest, then knows it", async () => {
    const { call, calls } = fakeCall(new Set());
    const store = createRpcBlobStore({ call, urlOf, read: async () => null });
    const bytes = contractImage(3);
    const expected = await sha256Hex(bytes);
    const pending = store.put("doc", bytes, "image/png");
    bytes.fill(0);
    expect(await pending).toEqual({ hex: expected });
    const sent = calls[0].args as { bytes: Uint8Array; hex: string };
    expect(sent.hex).toBe(expected);
    expect(sent.bytes).toEqual(contractImage(3));
    expect(store.url(expected)).toBe(urlOf(expected));
  });

  it("refuses oversize, unknown types and main's origins before calling", async () => {
    const { call, calls } = fakeCall(new Set());
    const store = createRpcBlobStore({ call, urlOf, read: async () => null });
    await expect(
      store.put("doc", new Uint8Array(2 * 1024 * 1024 + 1), "image/png"),
    ).rejects.toMatchObject({ code: "too_large" });
    await expect(
      store.put("doc", contractImage(1), "image/svg+xml" as never),
    ).rejects.toMatchObject({ code: "invalid_image" });
    await expect(
      store.put("doc", contractImage(1), "image/png", "fetched"),
    ).rejects.toBeInstanceOf(BlobStoreError);
    expect(calls).toEqual([]);
  });

  it("maps refusals to BlobStoreError codes", () => {
    expect(toBlobStoreError({ code: "disk_full" }).code).toBe("disk_full");
    expect(toBlobStoreError({ code: "invalid_image" }).code).toBe(
      "invalid_image",
    );
    expect(toBlobStoreError({ code: "forbidden" }).code).toBe("io_error");
    expect(toBlobStoreError(new Error("gone")).code).toBe("io_error");
  });

  it("a failed has shows the images as missing, not stuck", async () => {
    const call = (async () => {
      throw new Error("worker_restarting");
    }) as BlobStoreCall;
    const store = createRpcBlobStore({ call, urlOf, read: async () => null });
    expect(await store.ensure(A)).toBeNull();
  });

  it("get reads only present blobs", async () => {
    const { call } = fakeCall(new Set([A]));
    const reads: string[] = [];
    const store = createRpcBlobStore({
      call,
      urlOf,
      read: async (hex) => {
        reads.push(hex);
        return new Blob(["x"], { type: "image/png" });
      },
    });
    expect(await store.get(B)).toBeNull();
    expect(await store.get(A)).not.toBeNull();
    expect(reads).toEqual([A]);
  });

  it("the resolver loads through ensure and never makes an object URL", async () => {
    const { call } = fakeCall(new Set([A]));
    const store = createRpcBlobStore({ call, urlOf, read: async () => null });
    let created = 0;
    const resolver = createAssetResolver({
      peek: () => null,
      acquire: async () => {
        created += 1;
        return "blob:x";
      },
      attach: () => () => undefined,
    } as never);
    const scope = { store, docId: "doc" };
    const signal = new AbortController().signal;
    expect(resolver.peek(scope, A, signal)).toBeNull();
    expect(await resolver.load(scope, A, signal)).toBe(urlOf(A));
    expect(await resolver.load(scope, B, signal)).toBeNull();
    expect(resolver.peek(scope, A, signal)).toBe(urlOf(A));
    expect(created).toBe(0);
  });
});
