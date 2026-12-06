/**
 * The share HTTP API in-process, as the web library meets it (W10): CORS
 * allows the library's origin only, and every request carries the page's
 * `Origin`, as a browser's does.
 */
import type { Database } from "bun:sqlite";

import { createFailedTokenLimiter } from "@/lib/sharing/failed-tokens";
import { createShareHttp, type ServerInfo } from "@/lib/sharing/share-http";

export const SHARE_SERVER = "wss://ws.share.test";
export const LIBRARY_ORIGIN = "https://tiny.docs.plus";
export const SHARE_IP = "203.0.113.9";
const DAY_MS = 24 * 60 * 60 * 1000;

export const SHARE_INFO: ServerInfo = {
  apiVersion: 1,
  serverVersion: "test",
  serverSchema: 3,
  minClientSchema: 3,
  minDesktopSchema: 3,
  allowedSchemas: [3],
  maxDocBytes: 2_097_152,
  maxFrameBytes: 2_097_152,
  yjsFormat: 1,
  features: { shares: "on" },
};

/** The share HTTP API over `db`, allowing the library's origin only. */
export function libraryShareHttp(db: Database, info: ServerInfo = SHARE_INFO) {
  return createShareHttp({
    db,
    mode: "on",
    allowedOrigins: [LIBRARY_ORIGIN],
    limits: {
      maxTotalShares: 100,
      expiryMs: 30 * DAY_MS,
      mutationsPerMinute: 1000,
      readsPerMinute: 1000,
      creationsPerHourPerIp: 100,
      creationsPerHour: 1000,
      minSchema: 3,
      maxSchema: 3,
      reportsPerHourPerIp: 100,
      reportsPerHour: 1000,
      reportsPerShare: 100,
    },
    info,
    closeDocument: () => undefined,
    ipHashKey: "k",
    auth: {
      db,
      mode: "on",
      expiryMs: 30 * DAY_MS,
      failedTokens: createFailedTokenLimiter({ perShare: 30, perPrefix: 30 }),
    },
  });
}

/**
 * A browser's `fetch` against it from `origin`. `sent` collects each
 * request's URL, bearer and body, to check nothing secret left the page.
 */
export function browserFetch(
  db: Database,
  origin: string = LIBRARY_ORIGIN,
  sent: string[] = [],
  info?: ServerInfo,
) {
  const http = libraryShareHttp(db, info);
  return async (url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    headers.set("origin", origin);
    sent.push(
      `${url} ${headers.get("authorization") ?? ""} ${init.body ?? ""}`,
    );
    return http.handle(new Request(url, { ...init, headers }), SHARE_IP);
  };
}
