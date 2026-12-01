import type { Database } from "bun:sqlite";
import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  renameSync,
  rmSync,
} from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";

import { logAbuseEvent } from "@/lib/security/abuse-log";
import { RATE_LIMIT_MAX_KEYS } from "@/lib/security/guardrail-config";
import { readJsonBody, withBusyRetry } from "@/lib/security/json-body";
import {
  createSlidingWindowLimiter,
  type RateLimitDecision,
} from "@/lib/security/rate-limit";
import { addressKeys } from "@/lib/sharing/failed-tokens";
import { sniffImage } from "@/lib/sharing/image-sniff";
import {
  isAssetBlocked,
  linkAsset,
  linkedAsset,
  missingForShare,
  quotaRefusal,
} from "@/lib/sharing/share-asset-store";
import {
  SHARE_ASSET_AVAILABLE,
  SHARE_ASSET_DEFAULTS,
  SHARE_ASSET_HEX_LENGTH,
  SHARE_ASSET_TYPES,
  type ShareAssetAvailableMessage,
  type ShareAssetErrorCode,
  type ShareAssetsMode,
  type ShareAssetType,
} from "@/lib/sharing/share-assets-contract";
import {
  authenticateShare,
  SHARE_BUSY,
  SHARE_VIEW_ONLY,
  type ShareAuthContext,
  type ShareAuthResult,
} from "@/lib/sharing/share-auth";
import type { SharesMode } from "@/lib/sharing/share-config";
import { shareDocumentName } from "@/lib/sharing/share-name";
import { SHARE_END_REASONS } from "@/lib/sharing/share-store";
import { readBearerToken } from "@/lib/sharing/share-token";

/**
 * The share asset endpoints (P4.4d-1; image store design §4), behind
 * `HOCUS_SHARES` and `HOCUS_ASSETS` (`lib/sharing/share-assets-contract.ts`
 * is the wire contract):
 *
 * | Route | Token | |
 * |---|---|---|
 * | `POST /api/shares/:id/assets/missing` | edit | hashes not linked to this share |
 * | `PUT /api/shares/:id/assets/:hex` | edit | upload, every §4.2 check, then link |
 * | `GET /api/shares/:id/assets/:hex` | edit or view | the bytes, if linked to this share |
 *
 * No existence oracle (§4.3): bytes are deduplicated on disk only. A wrong
 * token, an unknown share and a hash not linked to the share all answer
 * the same 404; `missing` answers per share; a PUT always streams its full
 * body and the share pays for every byte. Logs carry share ids and 8-hex
 * hash prefixes only, never tokens or full hashes.
 */

export type ShareAssetLimits = {
  maxAssetBytes: number;
  maxShareAssetBytes: number;
  maxShareAssets: number;
  maxAssetStoreBytes: number;
  uploadBytesPerIpHour: number;
  /** Uploads one address may have running at once. */
  uploadsPerIpAtOnce: number;
  getsPerIpMinute: number;
  /** Asset bytes one address may download per hour. */
  downloadBytesPerIpHour: number;
};

export type ShareAssetsOptions = {
  db: Database;
  auth: ShareAuthContext;
  sharesMode: Exclude<SharesMode, "off">;
  mode: ShareAssetsMode;
  /** `dirname(DB_PATH)/assets`: files at `ab/<hex>`, uploads in `tmp/`. */
  dir: string;
  limits: ShareAssetLimits;
  /** Sends a stateless message to every connection on a document. */
  broadcast: (documentName: string, payload: string) => void;
  now?: () => number;
  maxKeys?: number;
  /**
   * Counts for the hourly operator alerts (S-A2): asset bytes uploaded,
   * uploads refused for quota, and uploads of a blocked hash (451).
   */
  onMetric?: (
    metric: "asset_bytes_uploaded" | "quota_refusals" | "blocked_hash_hits",
    amount?: number,
  ) => void;
};

/** What the share API's dispatcher hands an asset route. */
export type AssetReplyKit = {
  json(status: number, body: unknown, extra?: Record<string, string>): Response;
  /** Adds the share API's common and CORS headers to a file response. */
  headers(extra: Record<string, string>): Record<string, string>;
};

export type ShareAssets = {
  missing(
    request: Request,
    ip: string,
    shareId: string,
    kit: AssetReplyKit,
  ): Promise<Response>;
  put(
    request: Request,
    ip: string,
    shareId: string,
    hex: string,
    kit: AssetReplyKit,
  ): Promise<Response>;
  get(
    request: Request,
    ip: string,
    shareId: string,
    hex: string,
    kit: AssetReplyKit,
  ): Promise<Response>;
};

const HEX = new RegExp(`^[0-9a-f]{${SHARE_ASSET_HEX_LENGTH}}$`);
export const isAssetHex = (value: string) => HEX.test(value);

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
/** `missing` bodies: 500 hashes of 64 hex in JSON, with room to spare. */
const MAX_MISSING_BODY_BYTES = 40 * 1024;
/** Logs name an asset by this many hex characters (§4.7). */
export const HASH_PREFIX = 8;
/** A stored asset's file: `<dir>/<ab>/<hex>` (also used by `share-admin`). */
export function assetFilePath(dir: string, hex: string): string {
  return join(dir, hex.slice(0, 2), hex);
}

export const EXTENSIONS: Record<ShareAssetType, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

const END_REASONS = SHARE_END_REASONS as readonly string[];

/**
 * Bytes per address per hour (fixed hour windows), for uploads. Charged
 * the declared length before any byte is read; at most `maxKeys`
 * addresses, the least recently used forgotten first.
 */
function createByteBudget(limit: number, now: () => number, maxKeys: number) {
  const windows = new Map<string, { start: number; bytes: number }>();
  return {
    charge(ip: string, bytes: number): RateLimitDecision {
      const key = addressKeys(ip)[0] as string;
      const at = now();
      let window = windows.get(key);
      if (!window || at - window.start >= HOUR_MS)
        window = { start: at, bytes: 0 };
      windows.delete(key);
      windows.set(key, window);
      if (windows.size > maxKeys) {
        const oldest = windows.keys().next().value;
        if (oldest !== undefined) windows.delete(oldest);
      }
      const retryAfterSeconds = Math.max(
        Math.ceil((window.start + HOUR_MS - at) / 1000),
        1,
      );
      if (window.bytes + bytes > limit)
        return { allowed: false, retryAfterSeconds, remaining: 0 };
      window.bytes += bytes;
      return {
        allowed: true,
        retryAfterSeconds: 0,
        remaining: limit - window.bytes,
      };
    },
  };
}

export function createShareAssets(options: ShareAssetsOptions): ShareAssets {
  const { db, limits } = options;
  const now = options.now ?? Date.now;
  const maxKeys = options.maxKeys ?? RATE_LIMIT_MAX_KEYS;
  const uploads = createByteBudget(limits.uploadBytesPerIpHour, now, maxKeys);
  const downloads = createByteBudget(
    limits.downloadBytesPerIpHour,
    now,
    maxKeys,
  );
  /** Uploads running per address (one process: Hocus is single). */
  const running = new Map<string, number>();
  const gets = createSlidingWindowLimiter({
    limit: limits.getsPerIpMinute,
    windowMs: MINUTE_MS,
    now,
    maxKeys,
  });
  const tmpDir = join(options.dir, "tmp");
  // Nothing uploads before the server starts: anything in tmp/ is left
  // over from a crash or a kill (#335 review).
  rmSync(tmpDir, { recursive: true, force: true });
  const quota = {
    maxShareAssetBytes: limits.maxShareAssetBytes,
    maxShareAssets: limits.maxShareAssets,
    maxAssetStoreBytes: limits.maxAssetStoreBytes,
  };
  const filePath = (hex: string) => assetFilePath(options.dir, hex);
  /** Alert counts never fail a request, committed or not. */
  const metric: NonNullable<ShareAssetsOptions["onMetric"]> = (
    name,
    amount,
  ) => {
    try {
      options.onMetric?.(name, amount);
    } catch {
      // A broken counter costs an alert, never an upload.
    }
  };

  const fail = (
    kit: AssetReplyKit,
    code: ShareAssetErrorCode | string,
    status: number,
  ) => kit.json(status, { error: code });

  function throttled(
    kit: AssetReplyKit,
    decision: RateLimitDecision,
    ip: string,
    event: string,
  ): Response {
    logAbuseEvent(event, { ip, retry_after_s: decision.retryAfterSeconds });
    return kit.json(
      429,
      { error: "rate_limited", retryAfter: decision.retryAfterSeconds },
      { "Retry-After": String(decision.retryAfterSeconds) },
    );
  }

  /** A refused token: ended shares say why (410), everything else is 404. */
  function refused(
    kit: AssetReplyKit,
    result: ShareAuthResult,
  ): Response | null {
    if (result.ok) return null;
    if (result.reason === SHARE_BUSY)
      return kit.json(
        429,
        { error: SHARE_BUSY, retryAfter: 60 },
        { "Retry-After": "60" },
      );
    if (result.reason === SHARE_VIEW_ONLY) return fail(kit, "forbidden", 403);
    if (END_REASONS.includes(result.reason))
      return fail(kit, result.reason, 410);
    return fail(kit, "not_found", 404);
  }

  /** An edit token on a share that takes edits, or the refusal. */
  function editor(
    request: Request,
    ip: string,
    shareId: string,
    kit: AssetReplyKit,
  ) {
    const result = authenticateShare(
      options.auth,
      shareId,
      readBearerToken(request.headers),
      ip,
      "connection",
    );
    const refusal = refused(kit, result);
    if (refusal) return refusal;
    if (!result.ok || result.role !== "edit")
      return fail(kit, "forbidden", 403);
    if (options.mode !== "on" || options.sharesMode !== "on")
      return fail(kit, "assets_disabled", 503);
    return null;
  }

  async function missing(
    request: Request,
    ip: string,
    shareId: string,
    kit: AssetReplyKit,
  ) {
    const denied = editor(request, ip, shareId, kit);
    if (denied) return denied;
    const type = request.headers
      .get("content-type")
      ?.split(";")[0]
      ?.trim()
      .toLowerCase();
    if (type !== "application/json") return fail(kit, "json_required", 415);
    const body = (await readJsonBody(
      request,
      MAX_MISSING_BODY_BYTES,
    )) as unknown;
    const hashes =
      typeof body === "object" &&
      body !== null &&
      !Array.isArray(body) &&
      Object.keys(body).length === 1
        ? (body as { hashes?: unknown }).hashes
        : undefined;
    if (
      !Array.isArray(hashes) ||
      hashes.length === 0 ||
      hashes.length > SHARE_ASSET_DEFAULTS.maxMissingHashes ||
      !hashes.every((hash) => typeof hash === "string" && isAssetHex(hash)) ||
      new Set(hashes).size !== hashes.length
    )
      return fail(kit, "invalid_body", 400);
    return kit.json(200, {
      missing: withBusyRetry(() =>
        missingForShare(db, shareId, hashes as string[]),
      ),
    });
  }

  /**
   * Streams the body to `tmp/` while hashing; null when it ran over `max`.
   * Async writes, so a slow disk never stalls the WebSockets on this thread.
   */
  async function receive(
    body: ReadableStream<Uint8Array>,
    tmp: string,
    max: number,
  ): Promise<{ digest: string; size: number } | null> {
    const hasher = new Bun.CryptoHasher("sha256");
    const file = await open(tmp, "wx", 0o600);
    let size = 0;
    try {
      for await (const chunk of body) {
        size += chunk.byteLength;
        if (size > max) return null;
        hasher.update(chunk);
        let written = 0;
        while (written < chunk.byteLength)
          written += (
            await file.write(chunk, written, chunk.byteLength - written)
          ).bytesWritten;
      }
      await file.sync();
    } finally {
      await file.close();
    }
    return { digest: hasher.digest("hex"), size };
  }

  /**
   * Makes a rename durable: fsyncs the directory that now holds it. Not on
   * Windows, where a directory can't be opened (EISDIR/EPERM, which failed
   * every upload) and NTFS journals the rename (as `node-host.ts`).
   */
  function syncDir(path: string): void {
    if (process.platform === "win32") return;
    const fd = openSync(path, "r");
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
  }

  async function put(
    request: Request,
    ip: string,
    shareId: string,
    hex: string,
    kit: AssetReplyKit,
  ): Promise<Response> {
    // 1–2: the share takes edits and assets are on.
    const denied = editor(request, ip, shareId, kit);
    if (denied) return denied;
    // Already linked to this share: nothing to store, nothing to charge.
    const linked = withBusyRetry(() => linkedAsset(db, shareId, hex));
    if (linked)
      return kit.json(200, { hash: hex, size: linked.size, type: linked.mime });
    const declared = request.headers
      .get("content-type")
      ?.split(";")[0]
      ?.trim()
      .toLowerCase();
    if (!SHARE_ASSET_TYPES.includes(declared as ShareAssetType))
      return fail(kit, "unsupported_type", 415);
    // 3: a declared length within the cap; no chunked bodies.
    const lengthHeader = request.headers.get("content-length");
    const length =
      lengthHeader && /^\d{1,10}$/.test(lengthHeader)
        ? Number(lengthHeader)
        : null;
    if (
      length === null ||
      request.headers.has("transfer-encoding") ||
      !request.body
    )
      return fail(kit, "length_required", 411);
    if (length > limits.maxAssetBytes) return fail(kit, "asset_too_large", 413);
    // At most this many uploads at once per address, checked before the
    // byte budget: a refused upload is never charged.
    const key = addressKeys(ip)[0] as string;
    const inFlight = running.get(key) ?? 0;
    if (inFlight >= limits.uploadsPerIpAtOnce) {
      logAbuseEvent("share_asset_uploads_at_once", { ip });
      return kit.json(
        429,
        { error: "rate_limited", retryAfter: 1 },
        { "Retry-After": "1" },
      );
    }
    // The address's upload budget pays for the declared bytes.
    const budget = uploads.charge(ip, length);
    if (!budget.allowed)
      return throttled(kit, budget, ip, "share_asset_upload_throttled");
    // 4: the quotas (checked again when linking).
    const over = withBusyRetry(() => quotaRefusal(db, shareId, length, quota));
    if (over) {
      metric("quota_refusals");
      logAbuseEvent("share_asset_quota", {
        ip,
        share_id: shareId,
        reason: over,
      });
      return fail(kit, over, 507);
    }
    // 5: the operator's blocklist.
    if (withBusyRetry(() => isAssetBlocked(db, hex))) {
      metric("blocked_hash_hits");
      logAbuseEvent("share_asset_blocked", {
        ip,
        share_id: shareId,
        hash: hex.slice(0, HASH_PREFIX),
      });
      return fail(kit, "asset_blocked", 451);
    }
    const tmp = join(tmpDir, `${hex}.${crypto.randomUUID()}`);
    // Counted inside the try, so any failure (even making tmp/) frees it.
    running.set(key, inFlight + 1);
    try {
      // 6: stream to tmp/ while hashing, never past the cap.
      mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
      const received = await receive(request.body, tmp, limits.maxAssetBytes);
      if (!received) return fail(kit, "asset_too_large", 413);
      if (received.size !== length) return fail(kit, "invalid_body", 400);
      // 7: the bytes are the name.
      if (received.digest !== hex) return fail(kit, "hash_mismatch", 422);
      // 8–10: the real type, its size from the header, no Exif.
      const bytes = await Bun.file(tmp).bytes();
      const image = sniffImage(bytes);
      if (!image || image.type !== declared)
        return fail(kit, "unsupported_type", 415);
      const { width, height } = image;
      if (
        width === null ||
        height === null ||
        width < 1 ||
        height < 1 ||
        width > SHARE_ASSET_DEFAULTS.maxSide ||
        height > SHARE_ASSET_DEFAULTS.maxSide ||
        width * height > SHARE_ASSET_DEFAULTS.maxPixels
      )
        return fail(kit, "too_many_pixels", 422);
      if (image.exif) return fail(kit, "metadata_present", 422);
      // 11: one immediate transaction re-checks the share and the quotas,
      // then puts the file in place (silent dedupe when it is already
      // there; the directory fsynced) and writes the rows. A refused link
      // places nothing (#335 review). A failure after the rename (the
      // rows' insert, the commit) leaves a file with no row, which the
      // asset sweep deletes after its grace (24 h).
      const target = filePath(hex);
      const result = withBusyRetry(() =>
        linkAsset(
          db,
          shareId,
          { hash: hex, mime: image.type, size: received.size, width, height },
          quota,
          now(),
          () => {
            if (existsSync(target)) return;
            const prefixDir = join(options.dir, hex.slice(0, 2));
            mkdirSync(prefixDir, { recursive: true, mode: 0o700 });
            renameSync(tmp, target);
            syncDir(prefixDir);
          },
        ),
      );
      if (result.kind === "ended") return fail(kit, result.reason, 410);
      if (result.kind === "view_only") return fail(kit, "forbidden", 403);
      if (result.kind === "blocked") {
        metric("blocked_hash_hits");
        logAbuseEvent("share_asset_blocked", {
          ip,
          share_id: shareId,
          hash: hex.slice(0, HASH_PREFIX),
        });
        return fail(kit, "asset_blocked", 451);
      }
      if (result.kind === "refused") {
        metric("quota_refusals");
        logAbuseEvent("share_asset_quota", {
          ip,
          share_id: shareId,
          reason: result.reason,
        });
        return fail(kit, result.reason, 507);
      }
      const reply = { hash: hex, size: received.size, type: image.type };
      if (result.kind === "already_linked") return kit.json(200, reply);
      console.info(
        JSON.stringify({
          type: "share",
          event: "share_asset_stored",
          share_id: shareId,
          hash: hex.slice(0, HASH_PREFIX),
          size: received.size,
        }),
      );
      // 12: peers waiting on a 404 retry at once.
      const message: ShareAssetAvailableMessage = {
        t: SHARE_ASSET_AVAILABLE,
        h: hex,
      };
      options.broadcast(shareDocumentName(shareId), JSON.stringify(message));
      // After the broadcast: the upload is committed whatever the hook does.
      metric("asset_bytes_uploaded", received.size);
      return kit.json(201, reply);
    } finally {
      const left = (running.get(key) ?? 1) - 1;
      if (left > 0) running.set(key, left);
      else running.delete(key);
      try {
        rmSync(tmp, { force: true });
      } catch {
        // tmp/ itself is broken; it is cleared at the next start.
      }
    }
  }

  async function get(
    request: Request,
    ip: string,
    shareId: string,
    hex: string,
    kit: AssetReplyKit,
  ): Promise<Response> {
    const decision = gets.check(addressKeys(ip)[0] as string);
    if (!decision.allowed)
      return throttled(kit, decision, ip, "share_asset_get_throttled");
    const result = authenticateShare(
      options.auth,
      shareId,
      readBearerToken(request.headers),
      ip,
      "any",
    );
    const refusal = refused(kit, result);
    if (refusal) return refusal;
    if (options.mode === "off") return fail(kit, "assets_disabled", 503);
    const asset = withBusyRetry(() => linkedAsset(db, shareId, hex));
    if (!asset) return fail(kit, "not_found", 404);
    if (withBusyRetry(() => isAssetBlocked(db, hex)))
      return fail(kit, "removed", 410);
    const etag = `"sha256-${hex}"`;
    const common = kit.headers({
      "Content-Type": asset.mime,
      "Content-Disposition": `attachment; filename="image.${EXTENSIONS[asset.mime]}"`,
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cross-Origin-Resource-Policy": "same-site",
      "Cache-Control": "private, max-age=31536000, immutable",
      "Accept-Ranges": "none",
      ETag: etag,
    });
    if (request.headers.get("if-none-match") === etag)
      return new Response(null, { status: 304, headers: common });
    // A per-address download byte budget, charged before the bytes go.
    const budget = downloads.charge(ip, asset.size);
    if (!budget.allowed)
      return throttled(kit, budget, ip, "share_asset_download_throttled");
    const file = Bun.file(filePath(hex));
    if (!(await file.exists())) {
      logAbuseEvent("share_asset_file_missing", {
        ip,
        share_id: shareId,
        hash: hex.slice(0, HASH_PREFIX),
      });
      return fail(kit, "not_found", 404);
    }
    return new Response(file, { status: 200, headers: common });
  }

  return { missing, put, get };
}
