import type { Database } from "bun:sqlite";
import { createHmac, randomBytes } from "node:crypto";

import type { CommentsMode } from "@/lib/comments/validate";
import { createAbuseLogLimiter } from "@/lib/security/abuse-log-limiter";
import { readJsonBody, withBusyRetry } from "@/lib/security/json-body";
import {
  createSlidingWindowLimiter,
  type RateLimitDecision,
} from "@/lib/security/rate-limit";
import { addressKeys } from "@/lib/sharing/failed-tokens";
import type { ShareAlertMetric } from "@/lib/sharing/share-alerts";
import {
  type AssetReplyKit,
  isAssetHex,
  type ShareAssets,
} from "@/lib/sharing/share-assets";
import type { ShareAssetInfo } from "@/lib/sharing/share-assets-contract";
import {
  authenticateShare,
  SHARE_BUSY,
  type ShareAuthContext,
  type ShareAuthResult,
} from "@/lib/sharing/share-auth";
import type { SharesMode } from "@/lib/sharing/share-config";
import {
  isShareId,
  mintShareId,
  shareDocumentName,
} from "@/lib/sharing/share-name";
import {
  isShareReportReason,
  parseReportContact,
  parseReportThreadId,
} from "@/lib/sharing/share-report-reasons";
import {
  countOpenReports,
  insertShareReport,
} from "@/lib/sharing/share-reports";
import {
  countActiveShares,
  createShareRow,
  endShare,
  getShare,
  isHashInUseError,
  resetShare,
  SHARE_END_REASONS,
  type ShareEndReason,
  setShareViewOnly,
} from "@/lib/sharing/share-store";
import { parseShareHash, readBearerToken } from "@/lib/sharing/share-token";

/**
 * The share HTTP API in the Hocus process (plan §6, P4.2a, c, d):
 *
 * | Route | Auth | |
 * |---|---|---|
 * | `GET /api/info` | none | server limits, schemas and the kill switch |
 * | `POST /api/shares` | none (rate-limited) | create from three client hashes |
 * | `GET /api/shares/:id/status` | any share token | pending, committed or ended |
 * | `DELETE /api/shares/:id` | owner | stop sharing |
 * | `POST /api/shares/:id/reset` | owner | new share id from three new hashes |
 * | `POST /api/shares/:id/view-only` | owner | turn editing off for everyone |
 * | `… /api/shares/:id/assets/…` | edit or view | share assets (`share-assets.ts`) |
 * | `POST /api/shares/:id/report` | none (rate-limited) | abuse report (P4.2e) |
 *
 * Bodies are JSON only (`application/json`, small caps, unknown keys
 * refused). Tokens travel only in `Authorization: Bearer`. Browsers may
 * call from `allowedOrigins` alone (CORS); a mutation from any other
 * `Origin` is refused, which with bearer-only auth and the JSON-only rule
 * (always preflighted) is the CSRF protection. No cookies are read.
 */

const SHARES_PATH = "/api/shares";
const INFO_PATH = "/api/info";
const MAX_CREATE_BODY_BYTES = 1024;
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const PREFLIGHT_MAX_AGE_S = 600;
/** A refused `Origin` is attacker-chosen: only its start is logged. */
const MAX_LOGGED_ORIGIN_CHARS = 200;
const ALLOWED_METHODS = ["GET", "POST", "PUT", "DELETE"];
const ALLOWED_HEADERS = "authorization, content-type";

/**
 * A document lineage: a dashed UUID (what the desktop library mints today,
 * `crypto.randomUUID()`) or 32 hex digits (`randomHex32`, as the format 2
 * revision describes). Stored lowercased and never converted between the
 * two forms, so it matches the library's own value.
 */
const LINEAGE_REGEX =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{32})$/i;

/** `GET /api/info` (plan §6; seam S3: `apiVersion`, `serverVersion`). */
export type ServerInfo = {
  apiVersion: 1;
  serverVersion: string;
  serverSchema: number;
  minClientSchema: number;
  minDesktopSchema: number;
  allowedSchemas: number[];
  maxDocBytes: number;
  maxFrameBytes: number;
  yjsFormat: 1;
  features: { shares: SharesMode; comments?: CommentsMode } & Partial<
    ShareAssetInfo["features"]
  >;
} & Partial<Omit<ShareAssetInfo, "features">>;

export type ShareHttpLimits = {
  maxTotalShares: number;
  expiryMs: number;
  mutationsPerMinute: number;
  readsPerMinute: number;
  creationsPerHourPerIp: number;
  creationsPerHour: number;
  /** Lowest and highest client schema a share may be created with. */
  minSchema: number;
  maxSchema: number;
  /**
   * Abuse reports per address per hour, per hour overall, and open per
   * share; `SHARE_REPORT_DEFAULTS` when absent.
   */
  reportsPerHourPerIp?: number;
  reportsPerHour?: number;
  reportsPerShare?: number;
};

/** The report limits' defaults (`SHARE_REPORT_*` in `share-config`). */
export const SHARE_REPORT_DEFAULTS = {
  reportsPerHourPerIp: 5,
  reportsPerHour: 100,
  reportsPerShare: 20,
} as const;

export type ShareHttpOptions = {
  auth: ShareAuthContext;
  db: Database;
  mode: Exclude<SharesMode, "off">;
  allowedOrigins: readonly string[];
  limits: ShareHttpLimits;
  info: ServerInfo;
  /** Closes every live connection to a Hocuspocus document. */
  closeDocument: (documentName: string) => void;
  /** HMAC key for `created_ip_hash`; empty means a random key per process. */
  ipHashKey: string;
  now?: () => number;
  /** Keys each HTTP limiter tracks; `RATE_LIMIT_MAX_KEYS` by default. */
  maxKeys?: number;
  /** The asset endpoints (P4.4d-1); absent, their paths answer 404. */
  assets?: ShareAssets | null;
  /** Counts events for the hourly operator alerts (`share-alerts`). */
  onMetric?: (metric: ShareAlertMetric) => void;
  /** True while the disk watch says the volume is low: new shares are refused. */
  isDiskLow?: () => boolean;
  /** Refused requests log one line per address and event per window (60 s). */
  abuseLogWindowMs?: number;
};

export type ShareHttp = {
  handle(request: Request, ip: string): Promise<Response>;
};

/** Paths the share API owns; with `HOCUS_SHARES=off` they answer 404. */
export function isShareHttpPath(pathname: string): boolean {
  return (
    pathname === INFO_PATH ||
    pathname === SHARES_PATH ||
    pathname.startsWith(`${SHARES_PATH}/`)
  );
}

type Route =
  | { kind: "info" }
  | { kind: "create" }
  | { kind: "status"; shareId: string }
  | { kind: "stop"; shareId: string }
  | { kind: "reset"; shareId: string }
  | { kind: "view-only"; shareId: string }
  | { kind: "assets-missing"; shareId: string }
  | { kind: "asset-put"; shareId: string; hex: string }
  | { kind: "asset-get"; shareId: string; hex: string }
  | { kind: "report"; shareId: string }
  | { kind: "not-found" }
  | { kind: "method"; allow: string };

function matchRoute(method: string, pathname: string): Route {
  if (pathname === INFO_PATH) {
    return method === "GET"
      ? { kind: "info" }
      : { kind: "method", allow: "GET" };
  }
  if (pathname === SHARES_PATH) {
    return method === "POST"
      ? { kind: "create" }
      : { kind: "method", allow: "POST" };
  }
  const [shareId, action, ...rest] = pathname
    .slice(SHARES_PATH.length + 1)
    .split("/");
  if (!shareId || !isShareId(shareId)) return { kind: "not-found" };
  if (action === "assets" && rest.length === 1) {
    const [name] = rest as [string];
    if (name === "missing") {
      return method === "POST"
        ? { kind: "assets-missing", shareId }
        : { kind: "method", allow: "POST" };
    }
    if (!isAssetHex(name)) return { kind: "not-found" };
    if (method === "PUT") return { kind: "asset-put", shareId, hex: name };
    if (method === "GET") return { kind: "asset-get", shareId, hex: name };
    return { kind: "method", allow: "GET, PUT" };
  }
  if (rest.length > 0) return { kind: "not-found" };
  if (action === undefined) {
    return method === "DELETE"
      ? { kind: "stop", shareId }
      : { kind: "method", allow: "DELETE" };
  }
  const post = (kind: "reset" | "view-only" | "report"): Route =>
    method === "POST" ? { kind, shareId } : { kind: "method", allow: "POST" };
  if (action === "status") {
    return method === "GET"
      ? { kind: "status", shareId }
      : { kind: "method", allow: "GET" };
  }
  if (action === "reset") return post("reset");
  if (action === "view-only") return post("view-only");
  if (action === "report") return post("report");
  return { kind: "not-found" };
}

type NewShareHashes = {
  editHash: Buffer;
  viewHash: Buffer;
  ownerHash: Buffer;
  schema: number;
};

const CREATE_KEYS = [
  "lineage",
  "edit_hash",
  "view_hash",
  "owner_hash",
  "schema",
];
const RESET_KEYS = ["edit_hash", "view_hash", "owner_hash", "schema"];
const REPORT_KEYS = ["reason", "contact", "thread_id"];
const MAX_REPORT_BODY_BYTES = 1024;

/** Every key is one of `keys` (a report's optional fields may be absent). */
function hasOnlyKeys(body: Record<string, unknown>, keys: string[]): boolean {
  return Object.keys(body).every((key) => keys.includes(key));
}

function hasExactKeys(body: Record<string, unknown>, keys: string[]): boolean {
  const present = Object.keys(body);
  return (
    present.length === keys.length && present.every((key) => keys.includes(key))
  );
}

/**
 * Three distinct 32-byte hashes and a schema in range, or null. The server
 * never accepts a raw secret: anything that is not exactly these keys is
 * refused rather than ignored.
 */
function parseHashes(
  body: Record<string, unknown>,
  limits: ShareHttpLimits,
): NewShareHashes | null {
  const editHash = parseShareHash(body.edit_hash);
  const viewHash = parseShareHash(body.view_hash);
  const ownerHash = parseShareHash(body.owner_hash);
  const schema = body.schema;
  if (!editHash || !viewHash || !ownerHash) return null;
  if (
    editHash.equals(viewHash) ||
    editHash.equals(ownerHash) ||
    viewHash.equals(ownerHash)
  ) {
    return null;
  }
  if (
    typeof schema !== "number" ||
    !Number.isInteger(schema) ||
    schema < limits.minSchema ||
    schema > limits.maxSchema
  ) {
    return null;
  }
  return { editHash, viewHash, ownerHash, schema };
}

function asObject(body: unknown): Record<string, unknown> | null {
  return typeof body === "object" && body !== null && !Array.isArray(body)
    ? (body as Record<string, unknown>)
    : null;
}

function isJsonRequest(request: Request): boolean {
  return (
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() ===
    "application/json"
  );
}

function isEndReason(reason: string): reason is ShareEndReason {
  return (SHARE_END_REASONS as readonly string[]).includes(reason);
}

/** An IPv6 /48 may spend this many times one address's HTTP budget. */
export const PREFIX_48_BUDGET_FACTOR = 8;

type AddressLimiter = {
  /**
   * Checks the IPv4 address or /64, and (unless `prefix48` is false) the
   * /48's shared budget. The address's own budget is looked at first, so
   * a /64 over it spends none of its neighbours' /48 budget.
   */
  check(ip: string, options?: { prefix48?: boolean }): RateLimitDecision;
};

function createAddressLimiter(
  limit: number,
  windowMs: number,
  now: () => number,
  maxKeys?: number,
): AddressLimiter {
  const own = createSlidingWindowLimiter({ limit, windowMs, now, maxKeys });
  const prefix = createSlidingWindowLimiter({
    limit: limit * PREFIX_48_BUDGET_FACTOR,
    windowMs,
    now,
    maxKeys,
  });
  return {
    check(ip, { prefix48 = true } = {}) {
      const [ownKey, prefixKey] = addressKeys(ip);
      if (own.peek(ownKey) >= limit) return own.check(ownKey);
      if (prefix48 && prefixKey) {
        const decision = prefix.check(prefixKey);
        if (!decision.allowed) return decision;
      }
      return own.check(ownKey);
    },
  };
}

const HASH_IN_USE = "hash_in_use";

/**
 * Runs a share insert, or returns `HASH_IN_USE` when one of its hashes
 * already belongs to a share. A refused insert changes nothing: a reset
 * ends the old share in the same transaction, which rolls back.
 */
function insertOrConflict<T>(run: () => T): T | typeof HASH_IN_USE {
  try {
    return withBusyRetry(run);
  } catch (err) {
    if (isHashInUseError(err)) return HASH_IN_USE;
    throw err;
  }
}

export function createShareHttp(options: ShareHttpOptions): ShareHttp {
  const now = options.now ?? Date.now;
  const { db, limits } = options;
  const allowedOrigins = new Set(options.allowedOrigins);
  const ipHashKey = options.ipHashKey || randomBytes(32).toString("hex");
  const addressLimiter = (limit: number, windowMs: number) =>
    createAddressLimiter(limit, windowMs, now, options.maxKeys);
  const mutations = addressLimiter(limits.mutationsPerMinute, MINUTE_MS);
  const reads = addressLimiter(limits.readsPerMinute, MINUTE_MS);
  const creationsPerIp = addressLimiter(limits.creationsPerHourPerIp, HOUR_MS);
  const creations = createSlidingWindowLimiter({
    limit: limits.creationsPerHour,
    windowMs: HOUR_MS,
    now,
  });
  const reportLimits = {
    perIp:
      limits.reportsPerHourPerIp ?? SHARE_REPORT_DEFAULTS.reportsPerHourPerIp,
    perHour: limits.reportsPerHour ?? SHARE_REPORT_DEFAULTS.reportsPerHour,
    perShare: limits.reportsPerShare ?? SHARE_REPORT_DEFAULTS.reportsPerShare,
  };
  const reportsPerIp = addressLimiter(reportLimits.perIp, HOUR_MS);
  const reportsGlobal = createSlidingWindowLimiter({
    limit: reportLimits.perHour,
    windowMs: HOUR_MS,
    now,
  });
  const metric = (name: ShareAlertMetric) => options.onMetric?.(name);
  const abuseLog = createAbuseLogLimiter({
    windowMs: options.abuseLogWindowMs ?? MINUTE_MS,
    maxKeys: options.maxKeys,
    now,
  });
  /**
   * One line per address (IPv4 or /64) and event per window; a server-wide
   * limit (`global`) gets one line per window whoever hits it.
   */
  const logRefusal = (
    event: string,
    ip: string,
    payload: Record<string, unknown>,
    { global = false } = {},
  ) =>
    abuseLog.log(
      event,
      global ? "global" : addressKeys(ip)[0],
      { ip, ...payload },
      { shared: global },
    );

  function respond(
    request: Request,
    status: number,
    body: unknown,
    extra: Record<string, string> = {},
  ): Response {
    const headers: Record<string, string> = {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      "X-Robots-Tag": "noindex, nofollow",
      Vary: "Origin",
      ...extra,
    };
    const origin = request.headers.get("origin");
    if (origin && allowedOrigins.has(origin)) {
      headers["Access-Control-Allow-Origin"] = origin;
    }
    if (status === 204) return new Response(null, { status, headers });
    return Response.json(body, { status, headers });
  }

  const error = (request: Request, status: number, code: string) =>
    respond(request, status, { error: code });

  function preflight(request: Request): Response {
    const origin = request.headers.get("origin");
    const method = request.headers.get("access-control-request-method") ?? "";
    if (
      !origin ||
      !allowedOrigins.has(origin) ||
      !ALLOWED_METHODS.includes(method)
    ) {
      return error(request, 403, "origin_not_allowed");
    }
    return respond(request, 204, null, {
      "Access-Control-Allow-Methods": ALLOWED_METHODS.join(", "),
      "Access-Control-Allow-Headers": ALLOWED_HEADERS,
      "Access-Control-Max-Age": String(PREFLIGHT_MAX_AGE_S),
    });
  }

  function throttled(
    request: Request,
    decision: { retryAfterSeconds: number },
    ip: string,
    event: string,
    { global = false } = {},
  ): Response {
    logRefusal(
      event,
      ip,
      { retry_after_s: decision.retryAfterSeconds },
      { global },
    );
    return respond(
      request,
      429,
      { error: "rate_limited", retryAfter: decision.retryAfterSeconds },
      { "Retry-After": String(decision.retryAfterSeconds) },
    );
  }

  /** The caller's address is over a limit: retry in a minute. */
  function busy(request: Request): Response {
    return respond(
      request,
      429,
      { error: SHARE_BUSY, retryAfter: 60 },
      { "Retry-After": "60" },
    );
  }

  /** Maps a refused share auth to a response; null when auth passed. */
  function refusal(request: Request, result: ShareAuthResult): Response | null {
    if (result.ok) return null;
    if (result.reason === SHARE_BUSY) return busy(request);
    if (isEndReason(result.reason)) return error(request, 410, result.reason);
    return error(request, 404, "not_found");
  }

  function hashIp(ip: string): string {
    return createHmac("sha256", ipHashKey).update(ip).digest("base64url");
  }

  /** Global cap, then per-address (IPv4, IPv6 /64 and /48) and global hourly creation limits. */
  function creationRefused(
    request: Request,
    ip: string,
    { ownerCall = false } = {},
  ): Response | null {
    const at = now();
    // A reset replaces its share (and deletes its document), so it takes
    // no new space: only creates wait for the disk.
    if (!ownerCall && options.isDiskLow?.()) {
      logRefusal("share_create_refused", ip, { reason: "disk_low" });
      return error(request, 503, "shares_full");
    }
    if (countActiveShares(db, at, limits.expiryMs) >= limits.maxTotalShares) {
      logRefusal("share_create_refused", ip, { reason: "shares_full" });
      return error(request, 503, "shares_full");
    }
    const perIp = creationsPerIp.check(ip, { prefix48: !ownerCall });
    if (!perIp.allowed) {
      return throttled(request, perIp, ip, "share_create_throttled");
    }
    const global = creations.check("global");
    if (!global.allowed) {
      return throttled(request, global, ip, "share_create_global_throttled", {
        global: true,
      });
    }
    return null;
  }

  async function readBody(
    request: Request,
    keys: string[],
  ): Promise<Record<string, unknown> | Response> {
    if (!isJsonRequest(request)) {
      return error(request, 415, "json_required");
    }
    const body = asObject(await readJsonBody(request, MAX_CREATE_BODY_BYTES));
    if (!body || !hasExactKeys(body, keys)) {
      return error(request, 400, "invalid_body");
    }
    return body;
  }

  async function create(request: Request, ip: string): Promise<Response> {
    if (options.mode === "readonly")
      return error(request, 503, "shares_readonly");
    const body = await readBody(request, CREATE_KEYS);
    if (body instanceof Response) return body;
    const hashes = parseHashes(body, limits);
    const lineage = body.lineage;
    if (
      !hashes ||
      typeof lineage !== "string" ||
      !LINEAGE_REGEX.test(lineage)
    ) {
      return error(request, 400, "invalid_body");
    }
    const refused = creationRefused(request, ip);
    if (refused) return refused;
    const shareId = mintShareId();
    const at = now();
    const created = insertOrConflict(() => {
      createShareRow(
        db,
        {
          shareId,
          lineage: lineage.toLowerCase(),
          ...hashes,
          createdIpHash: hashIp(ip),
        },
        at,
      );
      return true;
    });
    if (created === HASH_IN_USE) return error(request, 409, HASH_IN_USE);
    metric("shares_created");
    console.info(
      JSON.stringify({
        type: "share",
        event: "share_created",
        share_id: shareId,
      }),
    );
    return respond(request, 201, { share_id: shareId });
  }

  function status(request: Request, ip: string, shareId: string): Response {
    const result = authenticateShare(
      options.auth,
      shareId,
      readBearerToken(request.headers),
      ip,
      "any",
    );
    if (!result.ok) {
      return isEndReason(result.reason)
        ? respond(request, 200, { status: "ended", reason: result.reason })
        : (refusal(request, result) as Response);
    }
    return respond(request, 200, {
      status: result.share.status,
      view_only: result.share.view_only === 1,
    });
  }

  function ownerAuth(
    request: Request,
    ip: string,
    shareId: string,
  ): Response | null {
    return refusal(
      request,
      authenticateShare(
        options.auth,
        shareId,
        readBearerToken(request.headers),
        ip,
        "owner",
      ),
    );
  }

  function closeShare(shareId: string): void {
    options.closeDocument(shareDocumentName(shareId));
  }

  function stop(request: Request, ip: string, shareId: string): Response {
    const refused = ownerAuth(request, ip, shareId);
    if (refused) return refused;
    withBusyRetry(() => endShare(db, shareId, "sharing_stopped", now()));
    closeShare(shareId);
    console.info(
      JSON.stringify({
        type: "share",
        event: "share_stopped",
        share_id: shareId,
      }),
    );
    return respond(request, 200, { ended: true });
  }

  function viewOnly(request: Request, ip: string, shareId: string): Response {
    const refused = ownerAuth(request, ip, shareId);
    if (refused) return refused;
    withBusyRetry(() => setShareViewOnly(db, shareId));
    // Edit connections reconnect and are told `view_only`.
    closeShare(shareId);
    return respond(request, 200, { view_only: true });
  }

  async function reset(
    request: Request,
    ip: string,
    shareId: string,
  ): Promise<Response> {
    if (options.mode === "readonly")
      return error(request, 503, "shares_readonly");
    const refused = ownerAuth(request, ip, shareId);
    if (refused) return refused;
    const body = await readBody(request, RESET_KEYS);
    if (body instanceof Response) return body;
    const hashes = parseHashes(body, limits);
    if (!hashes) return error(request, 400, "invalid_body");
    const limited = creationRefused(request, ip, { ownerCall: true });
    if (limited) return limited;
    const nextId = mintShareId();
    const reset = insertOrConflict(() =>
      resetShare(
        db,
        shareId,
        { shareId: nextId, ...hashes, createdIpHash: hashIp(ip) },
        now(),
      ),
    );
    if (reset === HASH_IN_USE) return error(request, 409, HASH_IN_USE);
    if (!reset) return error(request, 410, "sharing_stopped");
    closeShare(shareId);
    console.info(
      JSON.stringify({
        type: "share",
        event: "share_reset",
        share_id: shareId,
        next_share_id: nextId,
      }),
    );
    return respond(request, 201, { share_id: nextId });
  }

  /** Headers every share response carries, for an asset's file body. */
  function assetKit(request: Request): AssetReplyKit {
    return {
      json: (status, body, extra) => respond(request, status, body, extra),
      headers(extra) {
        const headers: Record<string, string> = {
          "X-Content-Type-Options": "nosniff",
          "X-Robots-Tag": "noindex, nofollow",
          Vary: "Origin",
          ...extra,
        };
        const origin = request.headers.get("origin");
        if (origin && allowedOrigins.has(origin))
          headers["Access-Control-Allow-Origin"] = origin;
        return headers;
      },
    };
  }

  /**
   * Asset routes have their own limits (`share-assets.ts`: upload bytes
   * per hour, GETs per minute); `missing` counts as a mutation. Uploads
   * and `missing` from a browser need an allowed `Origin`, like every
   * other mutation.
   */
  async function assetRoute(
    request: Request,
    ip: string,
    route: Extract<
      Route,
      { kind: "assets-missing" | "asset-put" | "asset-get" }
    >,
    assets: ShareAssets,
  ): Promise<Response> {
    if (route.kind !== "asset-get") {
      if (route.kind === "assets-missing") {
        const decision = mutations.check(ip);
        if (!decision.allowed)
          return throttled(request, decision, ip, "share_http_throttled");
      }
      const origin = request.headers.get("origin");
      if (origin && !allowedOrigins.has(origin)) {
        logRefusal("share_origin_rejected", ip, {
          origin: origin.slice(0, MAX_LOGGED_ORIGIN_CHARS),
        });
        return error(request, 403, "origin_not_allowed");
      }
    }
    const kit = assetKit(request);
    try {
      switch (route.kind) {
        case "assets-missing":
          return await assets.missing(request, ip, route.shareId, kit);
        case "asset-put":
          return await assets.put(request, ip, route.shareId, route.hex, kit);
        case "asset-get":
          return await assets.get(request, ip, route.shareId, route.hex, kit);
      }
    } catch (err) {
      logRefusal("share_http_failed", ip, {
        route: route.kind,
        error: err instanceof Error ? err.message : "unknown_error",
      });
      return error(request, 500, "internal_error");
    }
  }

  /**
   * An abuse report (plan §6 "Abuse reporting"). Needs no token: the share
   * id is in the `/s/` path, and a reader whose link lost its fragment must
   * still be able to report. Every well-formed report answers the same
   * `202`, whether the share exists, ended or is over its per-share cap,
   * so the endpoint is no existence oracle; only reports on a live share
   * are stored.
   */
  async function report(
    request: Request,
    ip: string,
    shareId: string,
  ): Promise<Response> {
    if (!isJsonRequest(request)) return error(request, 415, "json_required");
    const body = asObject(await readJsonBody(request, MAX_REPORT_BODY_BYTES));
    if (!body || !hasOnlyKeys(body, REPORT_KEYS)) {
      return error(request, 400, "invalid_body");
    }
    const reason = body.reason;
    const contact = parseReportContact(body.contact);
    const threadId = parseReportThreadId(body.thread_id);
    if (
      !isShareReportReason(reason) ||
      contact === undefined ||
      threadId === undefined
    ) {
      return error(request, 400, "invalid_body");
    }
    const perIp = reportsPerIp.check(ip);
    if (!perIp.allowed) {
      return throttled(request, perIp, ip, "share_report_throttled");
    }
    const global = reportsGlobal.check("global");
    if (!global.allowed) {
      return throttled(request, global, ip, "share_report_global_throttled", {
        global: true,
      });
    }
    const stored = withBusyRetry(() => {
      const share = getShare(db, shareId);
      if (!share || share.status === "ended") return "not_live" as const;
      if (countOpenReports(db, shareId) >= reportLimits.perShare) {
        return "over_cap" as const;
      }
      insertShareReport(db, { shareId, reason, threadId, contact }, now());
      return "stored" as const;
    });
    if (stored !== "not_live") metric("reports");
    // Share id and reason only: the contact never reaches a log line.
    console.info(
      JSON.stringify({
        type: "share",
        event: "share_report",
        share_id: shareId,
        reason,
        outcome: stored,
      }),
    );
    return respond(request, 202, { received: true });
  }

  return {
    async handle(request, ip) {
      if (request.method === "OPTIONS") return preflight(request);
      const route = matchRoute(request.method, new URL(request.url).pathname);
      if (route.kind === "not-found") return error(request, 404, "not_found");
      if (route.kind === "method") {
        return respond(
          request,
          405,
          { error: "method_not_allowed" },
          { Allow: route.allow },
        );
      }

      if (
        route.kind === "asset-put" ||
        route.kind === "asset-get" ||
        route.kind === "assets-missing"
      ) {
        if (!options.assets) return error(request, 404, "not_found");
        return await assetRoute(request, ip, route, options.assets);
      }

      const isRead = route.kind === "info" || route.kind === "status";
      // Owner calls skip the /48 budget, so neighbours cannot lock an owner
      // out. An address whose wrong secrets are over the failed-token limit
      // (per /64 and /48) is refused first, so one /48 cannot rotate
      // through its /64s to fill the per-address key table.
      const ownerCall =
        route.kind === "stop" ||
        route.kind === "reset" ||
        route.kind === "view-only";
      if (ownerCall && options.auth.failedTokens.isAddressBlocked(ip)) {
        return busy(request);
      }
      // Before the origin check, so refused origins cannot flood the log.
      const decision = (isRead ? reads : mutations).check(ip, {
        prefix48: !ownerCall,
      });
      if (!decision.allowed) {
        return throttled(request, decision, ip, "share_http_throttled");
      }
      if (!isRead) {
        const origin = request.headers.get("origin");
        if (origin && !allowedOrigins.has(origin)) {
          logRefusal("share_origin_rejected", ip, {
            origin: origin.slice(0, MAX_LOGGED_ORIGIN_CHARS),
          });
          return error(request, 403, "origin_not_allowed");
        }
      }

      try {
        switch (route.kind) {
          case "info":
            return respond(request, 200, options.info);
          case "create":
            return await create(request, ip);
          case "status":
            return status(request, ip, route.shareId);
          case "stop":
            return stop(request, ip, route.shareId);
          case "view-only":
            return viewOnly(request, ip, route.shareId);
          case "reset":
            return await reset(request, ip, route.shareId);
          case "report":
            return await report(request, ip, route.shareId);
        }
      } catch (err) {
        logRefusal("share_http_failed", ip, {
          route: route.kind,
          error: err instanceof Error ? err.message : "unknown_error",
        });
        return error(request, 500, "internal_error");
      }
    },
  };
}
