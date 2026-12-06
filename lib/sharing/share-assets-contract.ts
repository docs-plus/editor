/**
 * The share asset wire contract (P4.4d; image store design §4): what the
 * Hocus server (P4.4d-1) and the desktop uploader (P4.4d-2) agree on.
 * Paths, request and response shapes, error codes with their statuses,
 * the default limits, `/api/info`'s asset fields and the
 * `asset_available` stateless message.
 *
 * No imports and no behaviour beyond constants and two path builders, so
 * either side can depend on it without pulling in the other. Changes are
 * made only in a new commit named in the P4.4d-1 PR body.
 *
 * Every endpoint takes the S1 derived token in `Authorization: Bearer`,
 * never in the URL. An unknown share, a wrong token or a hash not linked
 * to this share all answer the same 404 `not_found` (no existence
 * oracle, §4.3); an ended share answers 410 with its end reason.
 */

// ── Paths ──────────────────────────────────────────────────────────────

/** `POST`: which of these hashes this share does not have yet. */
export function shareAssetsMissingPath(shareId: string): string {
  return `/api/shares/${shareId}/assets/missing`;
}

/** `PUT` (upload, edit token) and `GET` (download, either token). */
export function shareAssetPath(shareId: string, hex: string): string {
  return `/api/shares/${shareId}/assets/${hex}`;
}

/** An asset's name: the lowercase hex SHA-256 of its bytes. */
export const SHARE_ASSET_HEX_LENGTH = 64;

// ── Types and limits ───────────────────────────────────────────────────

/** The only types the server stores; checked by magic bytes, not trusted. */
export const SHARE_ASSET_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const;
export type ShareAssetType = (typeof SHARE_ASSET_TYPES)[number];

/** `HOCUS_ASSETS`: `readonly` serves GET only; `off` answers 503. */
export type ShareAssetsMode = "on" | "readonly" | "off";

/** Server defaults (§4.5); the live values come from `/api/info`. */
export const SHARE_ASSET_DEFAULTS = {
  /** One asset (`MAX_ASSET_BYTES`). */
  maxAssetBytes: 2_097_152,
  /** All of one share's assets, deduplicated bytes charged in full. */
  maxShareAssetBytes: 26_214_400,
  /** Assets per share. */
  maxShareAssets: 300,
  /** Hashes in one `missing` request. */
  maxMissingHashes: 500,
  /** Decoded size: width × height, and each side. */
  maxPixels: 40_000_000,
  maxSide: 16_384,
} as const;

/** The asset limits a client reads from `/api/info`. */
export type AssetLimits = {
  mode: ShareAssetsMode;
  maxAssetBytes: number;
  maxShareAssetBytes: number;
  maxShareAssets: number;
};

/** The `/api/info` asset fields, with a pre-P4.4d server read as `off`. */
export function assetLimitsOf(info: Record<string, unknown>): AssetLimits {
  const features = info.features as { assets?: unknown } | undefined;
  const mode = features?.assets;
  const number = (value: unknown, fallback: number) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0
      ? value
      : fallback;
  return {
    mode: mode === "on" || mode === "readonly" ? mode : "off",
    maxAssetBytes: number(
      info.maxAssetBytes,
      SHARE_ASSET_DEFAULTS.maxAssetBytes,
    ),
    maxShareAssetBytes: number(
      info.maxShareAssetBytes,
      SHARE_ASSET_DEFAULTS.maxShareAssetBytes,
    ),
    maxShareAssets: number(
      info.maxShareAssets,
      SHARE_ASSET_DEFAULTS.maxShareAssets,
    ),
  };
}

/** `/api/info` gains these (inside the existing info object). */
export type ShareAssetInfo = {
  features: { assets: ShareAssetsMode };
  maxAssetBytes: number;
  maxShareAssetBytes: number;
  maxShareAssets: number;
  assetTypes: ShareAssetType[];
};

// ── Requests and responses ─────────────────────────────────────────────

/** `POST …/assets/missing`, `Content-Type: application/json`, edit token. */
export type ShareAssetsMissingRequest = {
  /** 1 to `maxMissingHashes` distinct lowercase hex SHA-256 names. */
  hashes: string[];
};

/** 200: the asked hashes not linked to this share, in the asked order. */
export type ShareAssetsMissingResponse = { missing: string[] };

/**
 * `PUT …/assets/:hex`, edit token. The raw bytes as the body, with
 * `Content-Type` one of {@link SHARE_ASSET_TYPES} and `Content-Length`
 * required (no chunked uploads). The full body is sent even if the server
 * may already have the bytes.
 *
 * 201 when it was linked to the share now, 200 when it already was.
 */
export type ShareAssetPutResponse = {
  hash: string;
  size: number;
  type: ShareAssetType;
};

/**
 * `GET …/assets/:hex`, either token: the bytes, with the type sniffed at
 * upload (`Content-Type`), `ETag: "sha256-<hex>"`,
 * `Cache-Control: private, max-age=31536000, immutable`, `nosniff`,
 * `Content-Disposition: attachment`, `Content-Security-Policy:
 * default-src 'none'; sandbox`. No Range requests.
 */
export type ShareAssetGetHeaders = {
  contentType: ShareAssetType;
  etag: `"sha256-${string}"`;
};

// ── Errors ─────────────────────────────────────────────────────────────

/** Every refusal is JSON `{ error: code }` (plus `retryAfter` on 429). */
export type ShareAssetErrorBody = {
  error: ShareAssetErrorCode;
  /** Seconds, with 429 (and the `Retry-After` header). */
  retryAfter?: number;
};

/** Each code and its HTTP status, in the order the server checks (§4.2). */
export const SHARE_ASSET_ERRORS = {
  /** Unknown share, wrong token, or (GET) a hash not linked to it. */
  not_found: 404,
  /** Ended shares: the status is 410 and the code is the end reason. */
  sharing_stopped: 410,
  link_reset: 410,
  expired: 410,
  removed: 410,
  /** A view token on PUT or `missing`. */
  forbidden: 403,
  /** `HOCUS_ASSETS=off`, or `readonly` for PUT and `missing`. */
  assets_disabled: 503,
  /** No `Content-Length`, or a chunked body. */
  length_required: 411,
  /** `Content-Length` or the streamed body over `maxAssetBytes`. */
  asset_too_large: 413,
  /** Per share bytes, per share count, or the server's whole store. */
  share_asset_quota: 507,
  share_asset_count: 507,
  asset_store_full: 507,
  /** The hash is on the operator's blocklist (GET answers 410 `removed`). */
  asset_blocked: 451,
  /** The bytes' SHA-256 isn't the `:hex` in the path. */
  hash_mismatch: 422,
  /** Declared type not allowed, or the magic bytes don't match it. */
  unsupported_type: 415,
  /** Over `maxPixels` or `maxSide`, or no readable dimensions. */
  too_many_pixels: 422,
  /** A JPEG with an Exif APP1 segment (strip metadata before hashing). */
  metadata_present: 422,
  /** A malformed `missing` body, or a PUT body shorter than its length. */
  invalid_body: 400,
  /** `missing` without `Content-Type: application/json`. */
  json_required: 415,
  /**
   * Per address limits: upload bytes per hour, uploads at once, GETs per
   * minute, download bytes per hour. Retry after `retryAfter` seconds.
   */
  rate_limited: 429,
  /** The share database is busy; retry after `retryAfter`. */
  busy: 429,
} as const;
export type ShareAssetErrorCode = keyof typeof SHARE_ASSET_ERRORS;

// ── Broadcast ──────────────────────────────────────────────────────────

/**
 * Sent by the server only, as a Hocuspocus stateless message on the
 * share's document, after an asset is linked. Peers waiting on a 404 for
 * `h` retry at once. Stateless messages from clients are never relayed.
 */
export type ShareAssetAvailableMessage = { t: "asset_available"; h: string };
export const SHARE_ASSET_AVAILABLE = "asset_available";
