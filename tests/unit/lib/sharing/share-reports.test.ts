/**
 * P4.2e: the abuse report endpoint (`POST /api/shares/:id/report`) and its
 * table. Every well-formed report answers the same 202 (no existence
 * oracle); only reports on a live share are stored; nothing beyond the
 * reason, an optional thread id and an optional contact is kept.
 */
import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";

import { createFailedTokenLimiter } from "@/lib/sharing/failed-tokens";
import type { ShareAlertMetric } from "@/lib/sharing/share-alerts";
import {
  createShareHttp,
  type ServerInfo,
  type ShareHttpLimits,
} from "@/lib/sharing/share-http";
import { mintShareId } from "@/lib/sharing/share-name";
import {
  parseReportContact,
  parseReportThreadId,
  SHARE_REPORT_REASON_CODES,
} from "@/lib/sharing/share-report-reasons";
import {
  clearOldReportContacts,
  listShareReports,
  reportsForShare,
} from "@/lib/sharing/share-reports";
import { endShare } from "@/lib/sharing/share-store";
import { createShareDb, seedShare } from "@/tests/helpers/share-db";

const BASE = "http://hocus.test";
const IP = "203.0.113.30";
const SITE = "https://tiny.docs.plus";
const DAY_MS = 24 * 60 * 60 * 1000;

const INFO = { apiVersion: 1, features: { shares: "on" } } as ServerInfo;

const LIMITS: ShareHttpLimits = {
  maxTotalShares: 100,
  expiryMs: 30 * DAY_MS,
  mutationsPerMinute: 1000,
  readsPerMinute: 1000,
  creationsPerHourPerIp: 100,
  creationsPerHour: 1000,
  minSchema: 3,
  maxSchema: 3,
  reportsPerHourPerIp: 5,
  reportsPerHour: 100,
  reportsPerShare: 3,
};

let db: Database;
let metrics: ShareAlertMetric[];
let logs: string[];

function createHttp(limits: Partial<ShareHttpLimits> = {}) {
  return createShareHttp({
    db,
    mode: "on",
    allowedOrigins: [SITE],
    limits: { ...LIMITS, ...limits },
    info: INFO,
    closeDocument: () => {},
    ipHashKey: "test-key",
    onMetric: (metric) => metrics.push(metric),
    auth: {
      db,
      mode: "on",
      expiryMs: LIMITS.expiryMs,
      failedTokens: createFailedTokenLimiter({ perShare: 30, perPrefix: 30 }),
    },
  });
}

function report(
  shareId: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  return new Request(`${BASE}/api/shares/${shareId}/report`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

beforeEach(() => {
  db = createShareDb();
  metrics = [];
  logs = [];
  vi.spyOn(console, "info").mockImplementation((line: string) => {
    logs.push(line);
  });
  vi.spyOn(console, "warn").mockImplementation((line: string) => {
    logs.push(line);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  db.close();
});

describe("report fields", () => {
  it("accepts one plain address and refuses anything else", () => {
    expect(parseReportContact(undefined)).toBeNull();
    expect(parseReportContact("  ")).toBeNull();
    expect(parseReportContact(" a@b.example ")).toBe("a@b.example");
    for (const bad of [
      "not an email",
      "a@b",
      "<a@b.example>",
      "a@b.example\nX-Forged: 1",
      `${"a".repeat(250)}@b.example`,
      42,
      ["a@b.example"],
    ]) {
      expect(parseReportContact(bad)).toBeUndefined();
    }
  });

  it("accepts a comment thread id only in its own shape", () => {
    expect(parseReportThreadId(undefined)).toBeNull();
    expect(parseReportThreadId("AbCdEfGhIjKlMnOpQrSt_-")).toBe(
      "AbCdEfGhIjKlMnOpQrSt_-",
    );
    expect(parseReportThreadId("short")).toBeUndefined();
    expect(parseReportThreadId("../../etc/passwd/xxxxxx")).toBeUndefined();
  });
});

describe("POST /api/shares/:id/report", () => {
  it("stores a report on a live share with its reason and contact only", async () => {
    const { shareId } = seedShare(db);
    const http = createHttp();
    const response = await http.handle(
      report(
        shareId,
        {
          reason: "image",
          contact: "reader@example.test",
          thread_id: "AbCdEfGhIjKlMnOpQrSt_-",
        },
        { origin: SITE },
      ),
      IP,
    );
    expect(response.status).toBe(202);
    expect(await response.json()).toEqual({ received: true });
    expect(response.headers.get("access-control-allow-origin")).toBe(SITE);
    const [row] = reportsForShare(db, shareId);
    expect(row).toMatchObject({
      share_id: shareId,
      reason: "image",
      contact: "reader@example.test",
      thread_id: "AbCdEfGhIjKlMnOpQrSt_-",
      status: "open",
    });
    expect(Object.keys(row).sort()).toEqual(
      [
        "contact",
        "created_at",
        "id",
        "reason",
        "resolved_at",
        "share_id",
        "status",
        "thread_id",
      ].sort(),
    );
    expect(metrics).toEqual(["reports"]);
    // The contact and the address never reach a log line.
    const joined = logs.join("\n");
    expect(joined).toContain(shareId);
    expect(joined).not.toContain("reader@example.test");
    expect(joined).not.toContain(IP);
  });

  it("answers the same for an unknown, an ended and a live share, storing only the live one", async () => {
    const http = createHttp();
    const live = seedShare(db).shareId;
    const ended = seedShare(db).shareId;
    endShare(db, ended, "sharing_stopped");
    const answers = [];
    for (const shareId of [mintShareId(), ended, live]) {
      const response = await http.handle(
        report(shareId, { reason: "spam" }),
        IP,
      );
      answers.push([response.status, await response.text()]);
    }
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(
      1,
    );
    expect(listShareReports(db, { all: true }).map((r) => r.share_id)).toEqual([
      live,
    ]);
    expect(metrics).toEqual(["reports"]);
  });

  it("keeps at most reportsPerShare open reports per share, answering the same past it", async () => {
    const { shareId } = seedShare(db);
    const http = createHttp({ reportsPerHourPerIp: 100 });
    for (let i = 0; i < 5; i += 1) {
      const response = await http.handle(
        report(shareId, { reason: "other" }),
        `198.51.100.${i}`,
      );
      expect(response.status).toBe(202);
    }
    expect(reportsForShare(db, shareId)).toHaveLength(LIMITS.reportsPerShare);
    expect(metrics).toHaveLength(5);
  });

  it("refuses bad bodies without storing anything", async () => {
    const { shareId } = seedShare(db);
    const http = createHttp();
    const bodies: unknown[] = [
      {},
      { reason: "nonsense" },
      { reason: "spam", details: "free text is not allowed" },
      { reason: "spam", contact: "not-an-email" },
      { reason: "spam", thread_id: 7 },
      ["spam"],
      "{not json",
      { reason: "spam", contact: `${"x".repeat(2000)}@a.example` },
    ];
    for (const body of bodies) {
      const response = await http.handle(report(shareId, body), IP);
      expect(response.status).toBe(400);
    }
    const plain = new Request(`${BASE}/api/shares/${shareId}/report`, {
      method: "POST",
      headers: { "content-type": "text/plain" },
      body: JSON.stringify({ reason: "spam" }),
    });
    expect((await http.handle(plain, IP)).status).toBe(415);
    expect(
      (
        await http.handle(
          new Request(`${BASE}/api/shares/${shareId}/report`),
          IP,
        )
      ).status,
    ).toBe(405);
    expect(
      (await http.handle(report("not-a-share", { reason: "spam" }), IP)).status,
    ).toBe(404);
    expect(reportsForShare(db, shareId)).toEqual([]);
  });

  it("refuses a browser on another origin", async () => {
    const { shareId } = seedShare(db);
    const response = await createHttp().handle(
      report(shareId, { reason: "spam" }, { origin: "https://evil.example" }),
      IP,
    );
    expect(response.status).toBe(403);
    expect(reportsForShare(db, shareId)).toEqual([]);
  });

  it("limits reports per address and across the server", async () => {
    const { shareId } = seedShare(db);
    const http = createHttp({ reportsPerHourPerIp: 2, reportsPerHour: 3 });
    const send = (ip: string) =>
      http.handle(report(shareId, { reason: "spam" }), ip);
    expect((await send(IP)).status).toBe(202);
    expect((await send(IP)).status).toBe(202);
    const limited = await send(IP);
    expect(limited.status).toBe(429);
    expect(limited.headers.get("retry-after")).toBeTruthy();
    expect((await send("198.51.100.7")).status).toBe(202);
    expect((await send("198.51.100.8")).status).toBe(429);
  });

  it("still takes reports while sharing is read-only", async () => {
    const { shareId } = seedShare(db);
    const http = createShareHttp({
      db,
      mode: "readonly",
      allowedOrigins: [],
      limits: LIMITS,
      info: INFO,
      closeDocument: () => {},
      ipHashKey: "k",
      auth: {
        db,
        mode: "readonly",
        expiryMs: LIMITS.expiryMs,
        failedTokens: createFailedTokenLimiter({ perShare: 30, perPrefix: 30 }),
      },
    });
    expect(
      (await http.handle(report(shareId, { reason: "illegal" }), IP)).status,
    ).toBe(202);
  });
});

describe("report retention", () => {
  it("clears contacts older than the cutoff and keeps the rest of the row", async () => {
    const { shareId } = seedShare(db);
    const http = createHttp();
    await http.handle(
      report(shareId, { reason: "spam", contact: "a@b.example" }),
      IP,
    );
    expect(clearOldReportContacts(db, Date.now() - DAY_MS)).toBe(0);
    expect(clearOldReportContacts(db, Date.now() + 1)).toBe(1);
    const [row] = reportsForShare(db, shareId);
    expect(row.contact).toBeNull();
    expect(row.reason).toBe("spam");
  });

  it("knows every reason the form offers", () => {
    expect(SHARE_REPORT_REASON_CODES).toEqual([
      "illegal",
      "spam",
      "image",
      "other",
    ]);
  });
});
