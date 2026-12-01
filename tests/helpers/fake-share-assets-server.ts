/**
 * A share asset server built from the wire contract alone
 * (`lib/sharing/share-assets-contract.ts`, P4.4d): `missing`, PUT and GET
 * with bearer tokens, per-share links, quotas, the `HOCUS_ASSETS` modes, a
 * blocklist and ended shares, answering the contract's statuses and codes.
 * The client tests run against it, so they hold the client to the
 * contract rather than to one server build.
 */
import { createHash } from "node:crypto";

import {
  SHARE_ASSET_DEFAULTS,
  SHARE_ASSET_ERRORS,
  type ShareAssetErrorCode,
  type ShareAssetsMode,
} from "@/lib/sharing/share-assets-contract";

export type FakeAssetServer = {
  handle(request: Request): Promise<Response>;
  /** Hashes linked to `shareId`. */
  linked(shareId: string): string[];
  /** Links `hex` to `shareId` with `bytes` (someone else uploaded it). */
  seed(shareId: string, hex: string, bytes: Uint8Array): void;
  /** Requests seen: method and path, never a token. */
  readonly log: string[];
  mode: ShareAssetsMode;
  maxShareAssetBytes: number;
  maxShareAssets: number;
  maxAssetBytes: number;
  /** Ended shares and their reason (410). */
  ended: Map<string, ShareAssetErrorCode>;
  blocked: Set<string>;
  /** Unlinks `hex` from `shareId`, as the server's sweep does. */
  forget(shareId: string, hex: string): void;
  /** The next this many requests answer 429 `rate_limited`, `retryAfter: 1`. */
  throttleNext: number;
};

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

const PATH = /^\/api\/shares\/([0-9a-f-]{36})\/assets\/(missing|[0-9a-f]{64})$/;

function sniff(bytes: Uint8Array): string | null {
  if (bytes[0] === 0x89 && bytes[1] === 0x50) return "image/png";
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return "image/jpeg";
  if (bytes[0] === 0x47 && bytes[1] === 0x49) return "image/gif";
  if (bytes[8] === 0x57 && bytes[9] === 0x45) return "image/webp";
  return null;
}

/** `tokens` maps each bearer token to its share and role. */
export function createFakeAssetServer(
  tokens: Map<string, { shareId: string; role: "edit" | "view" }>,
): FakeAssetServer {
  const files = new Map<string, Uint8Array>();
  const links = new Map<string, Set<string>>();
  const log: string[] = [];
  const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  const refuse = (code: ShareAssetErrorCode) =>
    json(SHARE_ASSET_ERRORS[code], { error: code });
  const linksOf = (shareId: string) => {
    let set = links.get(shareId);
    if (!set) {
      set = new Set();
      links.set(shareId, set);
    }
    return set;
  };

  const server: FakeAssetServer = {
    log,
    mode: "on",
    maxShareAssetBytes: SHARE_ASSET_DEFAULTS.maxShareAssetBytes,
    maxShareAssets: SHARE_ASSET_DEFAULTS.maxShareAssets,
    maxAssetBytes: SHARE_ASSET_DEFAULTS.maxAssetBytes,
    ended: new Map(),
    blocked: new Set(),
    linked: (shareId) => [...linksOf(shareId)],
    forget(shareId, hex) {
      linksOf(shareId).delete(hex);
    },
    throttleNext: 0,
    seed(shareId, hex, bytes) {
      files.set(hex, bytes);
      linksOf(shareId).add(hex);
    },
    async handle(request) {
      const url = new URL(request.url);
      const match = PATH.exec(url.pathname);
      log.push(`${request.method} ${url.pathname}`);
      if (!match) return refuse("not_found");
      if (server.throttleNext > 0) {
        server.throttleNext -= 1;
        return json(429, { error: "rate_limited", retryAfter: 1 });
      }
      const [, shareId = "", tail = ""] = match;
      const auth = request.headers.get("authorization") ?? "";
      const grant = tokens.get(auth.replace(/^Bearer /, ""));
      if (!grant || grant.shareId !== shareId) return refuse("not_found");
      const end = server.ended.get(shareId);
      if (end) return refuse(end);
      const shared = linksOf(shareId);

      if (request.method === "GET" && tail !== "missing") {
        if (server.mode === "off") return refuse("assets_disabled");
        if (server.blocked.has(tail)) return refuse("removed");
        const bytes = files.get(tail);
        if (!bytes || !shared.has(tail)) return refuse("not_found");
        return new Response(bytes as Uint8Array<ArrayBuffer>, {
          status: 200,
          headers: {
            "content-type": sniff(bytes) ?? "application/octet-stream",
            etag: `"sha256-${tail}"`,
          },
        });
      }
      if (grant.role !== "edit") return refuse("forbidden");
      if (server.mode !== "on") return refuse("assets_disabled");

      if (request.method === "POST" && tail === "missing") {
        if (
          !(request.headers.get("content-type") ?? "").startsWith(
            "application/json",
          )
        )
          return refuse("json_required");
        const body = (await request.json()) as { hashes?: unknown };
        if (
          !Array.isArray(body.hashes) ||
          body.hashes.length === 0 ||
          body.hashes.length > SHARE_ASSET_DEFAULTS.maxMissingHashes
        )
          return refuse("invalid_body");
        return json(200, {
          missing: (body.hashes as string[]).filter((h) => !shared.has(h)),
        });
      }

      if (request.method === "PUT") {
        const type = request.headers.get("content-type") ?? "";
        const bytes = new Uint8Array(await request.arrayBuffer());
        if (bytes.byteLength > server.maxAssetBytes)
          return refuse("asset_too_large");
        if (shared.has(tail))
          return json(200, { hash: tail, size: bytes.byteLength, type });
        let total = 0;
        for (const hex of shared) total += files.get(hex)?.byteLength ?? 0;
        if (total + bytes.byteLength > server.maxShareAssetBytes)
          return refuse("share_asset_quota");
        if (shared.size + 1 > server.maxShareAssets)
          return refuse("share_asset_count");
        if (server.blocked.has(tail)) return refuse("asset_blocked");
        if (sha256(bytes) !== tail) return refuse("hash_mismatch");
        if (sniff(bytes) !== type) return refuse("unsupported_type");
        files.set(tail, bytes);
        shared.add(tail);
        return json(201, { hash: tail, size: bytes.byteLength, type });
      }
      return refuse("not_found");
    },
  };
  return server;
}
