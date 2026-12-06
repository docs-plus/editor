import { parseEnvInt } from "@/lib/security/guardrail-config";
import {
  SHARE_ASSET_DEFAULTS,
  type ShareAssetsMode,
} from "@/lib/sharing/share-assets-contract";
import { SHARE_REPORT_DEFAULTS } from "@/lib/sharing/share-http";

/**
 * Share server settings (plan §6, P4.2a–d). Everything here is read by the
 * Hocus process only. The feature ships dark: `HOCUS_SHARES` defaults to
 * `off`, and off means no `shares` table, no share endpoints (404) and
 * `share:*` names refused exactly as before.
 */
export type SharesMode = "on" | "readonly" | "off";

/** `on`, `readonly` or `off`; anything else (including unset) is `off`. */
export function parseSharesMode(raw: string | undefined): SharesMode {
  const value = raw?.trim().toLowerCase();
  return value === "on" || value === "readonly" ? value : "off";
}

/**
 * Kill switch reported in `/api/info.features.shares`. `readonly` keeps
 * existing shares readable (every connection read-only) and refuses new
 * shares and resets; owners can still stop sharing or make a share view-only.
 */
export const HOCUS_SHARES: SharesMode = parseSharesMode(
  process.env.HOCUS_SHARES,
);

/**
 * `on` serves `DELETE /api/documents/:id` from the Hocus process (P4.1).
 * Off by default: the Next.js route keeps serving it until the operator
 * moves the Traefik route (CHANGELOG Deploy note).
 */
export const HOCUS_DELETE_ROUTE =
  process.env.HOCUS_DELETE_ROUTE?.trim().toLowerCase() === "on";

/**
 * Lowest client schema a share connection or create may use (defined in
 * `share-schema`, shared with the `/s/` view).
 */
export { SHARE_SCHEMA_FLOOR } from "@/lib/sharing/share-schema";

/** Live shares across the server, separate from `MAX_TOTAL_DOCUMENTS`. */
export const MAX_TOTAL_SHARES = parseEnvInt(
  process.env.MAX_TOTAL_SHARES,
  2000,
  1,
);

/** A share ends this many days after its last stored edit. */
export const SHARE_EXPIRY_DAYS = parseEnvInt(
  process.env.SHARE_EXPIRY_DAYS,
  30,
  1,
);

/** Days `created_ip_hash` is kept before it is cleared. */
export const SHARE_IP_HASH_RETENTION_DAYS = 30;

/** Shares (creates and resets) one IP may make per hour. */
export const SHARE_CREATION_RATE_LIMIT_PER_HOUR = parseEnvInt(
  process.env.SHARE_CREATION_RATE_LIMIT,
  10,
  1,
);

/** Shares the whole server may make per hour. */
export const SHARE_GLOBAL_CREATION_LIMIT_PER_HOUR = parseEnvInt(
  process.env.SHARE_GLOBAL_CREATION_LIMIT,
  200,
  1,
);

/** Failed tokens per share per minute before that share pauses as `busy`. */
export const SHARE_FAILED_TOKENS_PER_SHARE = parseEnvInt(
  process.env.SHARE_FAILED_TOKENS_PER_SHARE,
  30,
  1,
);

/** The failed-token window's default, and its floor in production. */
export const FAILED_TOKENS_WINDOW_DEFAULT_MS = 60_000;

/**
 * The window both failed-token limits count over, in ms (a minute by
 * default). Tests shorten it to see a refused share come back; in
 * production it can only grow (a shorter value reads as the default), so
 * it never makes guessing cheaper.
 */
export function failedTokensWindowMs(
  raw: string | undefined,
  nodeEnv: string | undefined,
): number {
  const floor =
    nodeEnv === "production" ? FAILED_TOKENS_WINDOW_DEFAULT_MS : 1_000;
  return parseEnvInt(raw, FAILED_TOKENS_WINDOW_DEFAULT_MS, floor);
}

export const SHARE_FAILED_TOKENS_WINDOW_MS = failedTokensWindowMs(
  process.env.SHARE_FAILED_TOKENS_WINDOW_MS,
  process.env.NODE_ENV,
);

/** Failed tokens per client address (IPv4, IPv6 /64 and /48) per minute. */
export const SHARE_FAILED_TOKENS_PER_PREFIX = parseEnvInt(
  process.env.SHARE_FAILED_TOKENS_PER_PREFIX,
  10,
  1,
);

/**
 * Open share connections per IP; the next one is refused as `busy` (the
 * client pauses and retries), never banned. Counted apart from the
 * sandbox's `WS_CONNECTION_LIMIT`, so the two caps are independent.
 */
export const SHARE_WS_CONNECTIONS_PER_IP = parseEnvInt(
  process.env.SHARE_WS_CONNECTIONS_PER_IP,
  10,
  1,
);

/** Status and info reads per IP per minute. */
export const SHARE_READ_RATE_LIMIT_PER_MINUTE = parseEnvInt(
  process.env.SHARE_READ_RATE_LIMIT,
  120,
  1,
);

/**
 * Comma-separated origins allowed to call the share endpoints from a
 * browser (CORS): the desktop renderer and the web library. Requests
 * without an `Origin` header (desktop main's `net.fetch`) are allowed.
 */
export const HOCUS_SHARE_ORIGINS = (process.env.HOCUS_SHARE_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim().replace(/\/+$/, ""))
  .filter(Boolean);

/**
 * Key for `created_ip_hash` (HMAC-SHA-256). Unset, a random key per process
 * is used, so hashes then only match within one run.
 */
export const SHARE_IP_HASH_KEY = process.env.SHARE_IP_HASH_KEY?.trim() ?? "";

/**
 * Share assets (P4.4d-1; image store design §4.5): `on`, `readonly` (GET
 * only) or `off`. Lands dark: `off` unless set, and only with
 * `HOCUS_SHARES` on. Reported in `/api/info.features.assets`.
 */
export function parseAssetsMode(raw: string | undefined): ShareAssetsMode {
  const value = raw?.trim().toLowerCase();
  return value === "on" || value === "readonly" ? value : "off";
}

export const HOCUS_ASSETS: ShareAssetsMode = parseAssetsMode(
  process.env.HOCUS_ASSETS,
);

/** One asset's bytes. */
export const MAX_ASSET_BYTES = parseEnvInt(
  process.env.MAX_ASSET_BYTES,
  SHARE_ASSET_DEFAULTS.maxAssetBytes,
  1,
);

/** All of one share's assets (deduplicated bytes are charged in full). */
export const MAX_SHARE_ASSET_BYTES = parseEnvInt(
  process.env.MAX_SHARE_ASSET_BYTES,
  SHARE_ASSET_DEFAULTS.maxShareAssetBytes,
  1,
);

/** Assets linked to one share. */
export const MAX_SHARE_ASSETS = parseEnvInt(
  process.env.MAX_SHARE_ASSETS,
  SHARE_ASSET_DEFAULTS.maxShareAssets,
  1,
);

/** Distinct asset bytes on disk; new uploads past it are `asset_store_full`. */
export const MAX_ASSET_STORE_BYTES = parseEnvInt(
  process.env.MAX_ASSET_STORE_BYTES,
  10 * 1024 ** 3,
  1,
);

/** Asset bytes one address (IPv4, IPv6 /64) may upload per hour. */
export const ASSET_UPLOAD_BYTES_PER_IP_HOUR = parseEnvInt(
  process.env.ASSET_UPLOAD_BYTES_PER_IP_HOUR,
  200 * 1024 ** 2,
  1,
);

/** Uploads one address may have running at once (the desktop sends 2). */
export const ASSET_UPLOADS_PER_IP_AT_ONCE = parseEnvInt(
  process.env.ASSET_UPLOADS_PER_IP_AT_ONCE,
  4,
  1,
);

/** Asset bytes one address (IPv4, IPv6 /64) may download per hour. */
export const ASSET_DOWNLOAD_BYTES_PER_IP_HOUR = parseEnvInt(
  process.env.ASSET_DOWNLOAD_BYTES_PER_IP_HOUR,
  1024 ** 3,
  1,
);

/**
 * Asset GETs per address per minute, apart from the share API's read limit
 * and never feeding Hocuspocus Throttle bans (K4).
 */
export const ASSET_GETS_PER_IP_MINUTE = parseEnvInt(
  process.env.ASSET_GETS_PER_IP_MINUTE,
  600,
  1,
);

/**
 * Abuse reports (P4.2e). Reports one address (IPv4, IPv6 /64; a /48
 * shares eight times this) may send per hour; more answer 429.
 */
export const SHARE_REPORT_RATE_LIMIT_PER_HOUR = parseEnvInt(
  process.env.SHARE_REPORT_RATE_LIMIT,
  SHARE_REPORT_DEFAULTS.reportsPerHourPerIp,
  1,
);

/** Reports the whole server stores per hour; more answer 429. */
export const SHARE_REPORT_GLOBAL_LIMIT_PER_HOUR = parseEnvInt(
  process.env.SHARE_REPORT_GLOBAL_LIMIT,
  SHARE_REPORT_DEFAULTS.reportsPerHour,
  1,
);

/**
 * Open reports stored per share. Past it, reports on that share are still
 * accepted (the answer is the same) and counted in alerts, but not stored.
 */
export const SHARE_REPORTS_PER_SHARE = parseEnvInt(
  process.env.SHARE_REPORTS_PER_SHARE,
  SHARE_REPORT_DEFAULTS.reportsPerShare,
  1,
);

/** Days a report's optional contact address is kept before it is cleared. */
export const SHARE_REPORT_CONTACT_DAYS = parseEnvInt(
  process.env.SHARE_REPORT_CONTACT_DAYS,
  90,
  1,
);

/**
 * Hours an asset link may go unreferenced by its share's stored document,
 * and an unlinked file may sit on disk, before the daily sweep removes it
 * (image store design §4.6). 23, not 24: the sweep runs once a day, so the
 * next run comes about 24 h after the one that started the grace, and a
 * full day's grace could be a few seconds short then and wait a day more
 * (the privacy page's "images within three days").
 */
export const ASSET_UNREFERENCED_GRACE_HOURS = parseEnvInt(
  process.env.ASSET_UNREFERENCED_GRACE_HOURS,
  23,
  1,
);

/**
 * Hourly alert thresholds (plan §6 "Alerts"). An alert is sent when a
 * count reaches its threshold within the hour; 0 turns that alert off.
 */
export const SHARE_ALERT_THRESHOLDS = {
  shares_created: parseEnvInt(process.env.SHARE_ALERT_SHARES_CREATED, 100, 0),
  failed_tokens: parseEnvInt(process.env.SHARE_ALERT_FAILED_TOKENS, 300, 0),
  bans: parseEnvInt(process.env.SHARE_ALERT_BANS, 10, 0),
  reports: parseEnvInt(process.env.SHARE_ALERT_REPORTS, 1, 0),
  disk_low: parseEnvInt(process.env.SHARE_ALERT_DISK_LOW, 1, 0),
  disk_check_failed: parseEnvInt(
    process.env.SHARE_ALERT_DISK_CHECK_FAILED,
    1,
    0,
  ),
  asset_bytes_uploaded: parseEnvInt(
    process.env.SHARE_ALERT_ASSET_BYTES,
    1024 ** 3,
    0,
  ),
  quota_refusals: parseEnvInt(process.env.SHARE_ALERT_QUOTA_REFUSALS, 50, 0),
  blocked_hash_hits: parseEnvInt(process.env.SHARE_ALERT_BLOCKED_HITS, 1, 0),
};

/**
 * Where alerts are POSTed as JSON besides the log (https, or a relay on
 * localhost). Unset, alerts are log lines only.
 */
export const SHARE_ALERT_WEBHOOK_URL =
  process.env.SHARE_ALERT_WEBHOOK_URL?.trim() ?? "";

/**
 * How often the Hocus process looks for loaded shares that `share-admin`
 * ended from another process, and closes their connections.
 */
export const SHARE_ENDED_POLL_SECONDS = parseEnvInt(
  process.env.SHARE_ENDED_POLL_SECONDS,
  10,
  1,
);

/**
 * Gate 4 hardening. A share connection holds a slot of
 * `SHARE_WS_CONNECTIONS_PER_IP` from its first check until it is counted
 * as connected or refused; a slot whose attempt never finishes is freed
 * after this many seconds (soft cap).
 */
export const SHARE_WS_PENDING_SECONDS = parseEnvInt(
  process.env.SHARE_WS_PENDING_SECONDS,
  15,
  1,
);

/**
 * Refused share HTTP requests (429, refused origins) write one abuse line
 * per address and event per this many seconds; the next line counts the
 * ones left out.
 */
export const SHARE_ABUSE_LOG_WINDOW_SECONDS = parseEnvInt(
  process.env.SHARE_ABUSE_LOG_WINDOW_SECONDS,
  60,
  1,
);

/**
 * Throttle for share documents, apart from the sandbox's
 * `HOCUS_THROTTLE_*`: connection attempts per IP per window before a ban.
 * Twenty readers behind one address reconnecting after a restart (plus
 * the busy ones retrying) must stay under it.
 */
export const SHARE_THROTTLE_MAX_ATTEMPTS = parseEnvInt(
  process.env.SHARE_THROTTLE_MAX_ATTEMPTS,
  120,
  1,
);

export const SHARE_THROTTLE_WINDOW_SECONDS = parseEnvInt(
  process.env.SHARE_THROTTLE_WINDOW_SECONDS,
  60,
  1,
);

export const SHARE_THROTTLE_BAN_MINUTES = parseEnvInt(
  process.env.SHARE_THROTTLE_BAN_MINUTES,
  5,
  1,
);

/**
 * Disk watch on the database's volume. Below `SHARE_DISK_MIN_FREE_BYTES`
 * free, new shares are refused (`503 shares_full`; existing shares keep
 * working); below `SHARE_DISK_WARN_FREE_PERCENT` the hourly alert fires.
 */
export const SHARE_DISK_MIN_FREE_BYTES = parseEnvInt(
  process.env.SHARE_DISK_MIN_FREE_BYTES,
  1024 * 1024 * 1024,
  0,
);

export const SHARE_DISK_WARN_FREE_PERCENT = parseEnvInt(
  process.env.SHARE_DISK_WARN_FREE_PERCENT,
  10,
  0,
);

export const SHARE_DISK_CHECK_SECONDS = parseEnvInt(
  process.env.SHARE_DISK_CHECK_SECONDS,
  60,
  1,
);
