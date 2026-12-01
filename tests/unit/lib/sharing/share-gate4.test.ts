/**
 * Gate 4 follow-ups from the P4.2 security review: the soft per-IP share
 * connection cap, one abuse line per refusal episode, and the disk watch.
 * (The share Throttle allowance runs against a spawned server in
 * `tests/unit/scripts/hocus-shares.test.ts`.)
 */
import type { Database } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "bun:test";

import type { onAuthenticatePayload } from "@hocuspocus/server";

import { createAbuseLogLimiter } from "@/lib/security/abuse-log-limiter";
import { createDiskWatch, readDiskUsage } from "@/lib/sharing/disk-watch";
import { createFailedTokenLimiter } from "@/lib/sharing/failed-tokens";
import { createShareConnectionSlots } from "@/lib/sharing/share-connection-slots";
import {
  createShareHttp,
  type ServerInfo,
  type ShareHttpLimits,
} from "@/lib/sharing/share-http";
import { shareDocumentName } from "@/lib/sharing/share-name";
import {
  createShareServer,
  type ShareServer,
} from "@/lib/sharing/share-server";
import { createShareDb, seedShare } from "@/tests/helpers/share-db";

const IP = "203.0.113.40";
const DAY_MS = 24 * 60 * 60 * 1000;

describe("share connection slots", () => {
  it("counts pending attempts against the cap until they connect, are refused or expire", () => {
    let now = 0;
    const slots = createShareConnectionSlots({
      limit: 3,
      pendingMs: 1000,
      now: () => now,
    });
    expect([slots.reserve(IP), slots.reserve(IP), slots.reserve(IP)]).toEqual([
      true,
      true,
      true,
    ]);
    expect(slots.reserve(IP)).toBe(false);
    slots.release(IP);
    expect(slots.reserve(IP)).toBe(true);
    slots.promote(IP);
    slots.promote(IP);
    expect(slots.held(IP)).toBe(3);
    // The last pending attempt died somewhere the server never saw.
    now = 1001;
    expect(slots.held(IP)).toBe(2);
    expect(slots.reserve(IP)).toBe(true);
    expect(slots.reserve(IP)).toBe(false);
    slots.disconnect(IP);
    expect(slots.reserve(IP)).toBe(true);
    // Other addresses have their own slots.
    expect(slots.reserve("198.51.100.1")).toBe(true);
  });

  it("forgets addresses whose pending slots all expired", () => {
    let now = 0;
    const slots = createShareConnectionSlots({
      limit: 3,
      pendingMs: 1000,
      now: () => now,
    });
    for (let i = 0; i < 100; i += 1) slots.reserve(`198.51.100.${i}`);
    expect(slots.size()).toBe(100);
    now = 5000;
    slots.reserve(IP);
    expect(slots.size()).toBe(1);
  });
});

describe("share server soft cap (onConnect before connected)", () => {
  let db: Database;
  let server: ShareServer;
  let now: number;

  beforeEach(() => {
    db = createShareDb();
    now = Date.UTC(2026, 11, 1);
    server = createShareServer({
      db,
      mode: "on",
      minClientSchema: 2,
      serverSchema: 3,
      serverVersion: "0.0.0",
      maxDocBytes: 1024,
      maxFrameBytes: 1024,
      mutationsPerMinute: 100,
      closeDocument: () => {},
      sendAlert: () => {},
      now: () => now,
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    server.stop();
    db.close();
  });

  const headers = new Headers({ "x-real-ip": IP });
  const params = new URLSearchParams({ schema: "3" });

  it("refuses the 11th concurrent attach from one address as busy, and frees slots on refusal and expiry", () => {
    const { shareId } = seedShare(db, now);
    const name = shareDocumentName(shareId);
    // Ten attaches all pass the check before any is connected.
    for (let i = 0; i < 10; i += 1) {
      server.checkConnect(name, headers, params);
    }
    expect(() => server.checkConnect(name, headers, params)).toThrow();
    // A wrong token is refused in onAuthenticate, which frees its slot.
    expect(() =>
      server.authenticate({
        documentName: name,
        token: "wrong",
        requestHeaders: headers,
        connectionConfig: { readOnly: false, isAuthenticated: false },
      } as unknown as onAuthenticatePayload),
    ).toThrow();
    server.checkConnect(name, headers, params);
    expect(() => server.checkConnect(name, headers, params)).toThrow();
    // Attempts that never finish give their slots back.
    now += 16_000;
    server.checkConnect(name, headers, params);
  });
});

describe("abuse log limiter", () => {
  it("writes one line per key and event per window, then counts what it left out", () => {
    let now = 0;
    const lines: [string, Record<string, unknown>][] = [];
    const limiter = createAbuseLogLimiter({
      windowMs: 60_000,
      now: () => now,
      write: (event, payload) => lines.push([event, payload]),
    });
    for (let i = 0; i < 50; i += 1) limiter.log("x_throttled", IP, { ip: IP });
    limiter.log("x_throttled", "198.51.100.1", {});
    limiter.log("y_rejected", IP, {});
    expect(lines).toHaveLength(3);
    now = 60_000;
    limiter.log("x_throttled", IP, {});
    expect(lines.at(-1)).toEqual(["x_throttled", { suppressed: 49 }]);
  });

  it("folds keys past maxKeys into one overflow key", () => {
    const lines: string[] = [];
    const limiter = createAbuseLogLimiter({
      windowMs: 60_000,
      maxKeys: 5,
      write: (event) => lines.push(event),
    });
    for (let i = 0; i < 1000; i += 1) limiter.log("e", `10.0.${i}.1`, {});
    expect(lines).toHaveLength(6);
    expect(limiter.size()).toBeLessThanOrEqual(6);
  });
});

describe("share HTTP refusals and the disk watch", () => {
  const LIMITS: ShareHttpLimits = {
    maxTotalShares: 100,
    expiryMs: 30 * DAY_MS,
    mutationsPerMinute: 2,
    readsPerMinute: 2,
    creationsPerHourPerIp: 100,
    creationsPerHour: 1000,
    minSchema: 3,
    maxSchema: 3,
    reportsPerHourPerIp: 5,
    reportsPerHour: 100,
    reportsPerShare: 3,
  };
  let db: Database;
  let lines: string[];
  let diskLow: boolean;

  beforeEach(() => {
    db = createShareDb();
    lines = [];
    diskLow = false;
    vi.spyOn(console, "warn").mockImplementation((line: string) => {
      lines.push(line);
    });
    vi.spyOn(console, "info").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
    db.close();
  });

  function http(limits: Partial<ShareHttpLimits> = {}) {
    return createShareHttp({
      db,
      mode: "on",
      allowedOrigins: [],
      limits: { ...LIMITS, ...limits },
      info: { apiVersion: 1 } as ServerInfo,
      closeDocument: () => {},
      ipHashKey: "k",
      isDiskLow: () => diskLow,
      auth: {
        db,
        mode: "on",
        expiryMs: LIMITS.expiryMs,
        failedTokens: createFailedTokenLimiter({ perShare: 30, perPrefix: 30 }),
      },
    });
  }

  it("a flood of 429s writes one abuse line", async () => {
    const api = http();
    const statuses: number[] = [];
    for (let i = 0; i < 40; i += 1) {
      const response = await api.handle(
        new Request("http://hocus.test/api/info"),
        IP,
      );
      statuses.push(response.status);
    }
    expect(statuses.filter((status) => status === 429)).toHaveLength(38);
    const throttled = lines.filter((line) =>
      line.includes("share_http_throttled"),
    );
    expect(throttled).toHaveLength(1);
  });

  it("refuses new shares while the disk is low, but lets an owner reset", async () => {
    const { shareId, secrets } = seedShare(db);
    const api = http({ mutationsPerMinute: 100 });
    diskLow = true;
    const create = await api.handle(
      new Request("http://hocus.test/api/shares", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          lineage: crypto.randomUUID(),
          edit_hash: Buffer.alloc(32, 1).toString("base64url"),
          view_hash: Buffer.alloc(32, 2).toString("base64url"),
          owner_hash: Buffer.alloc(32, 3).toString("base64url"),
          schema: 3,
        }),
      }),
      IP,
    );
    expect(create.status).toBe(503);
    expect(await create.json()).toEqual({ error: "shares_full" });
    const reset = await api.handle(
      new Request(`http://hocus.test/api/shares/${shareId}/reset`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${secrets.ownerToken}`,
        },
        body: JSON.stringify({
          edit_hash: Buffer.alloc(32, 4).toString("base64url"),
          view_hash: Buffer.alloc(32, 5).toString("base64url"),
          owner_hash: Buffer.alloc(32, 6).toString("base64url"),
          schema: 3,
        }),
      }),
      IP,
    );
    expect(reset.status).toBe(201);
  });

  it("the disk watch flips at the thresholds, alerts while low and logs each change once", () => {
    let usage = { freeBytes: 50, totalBytes: 100 };
    let warnings = 0;
    const watch = createDiskWatch({
      dir: "/",
      minFreeBytes: 10,
      warnFreePercent: 20,
      intervalMs: 1000,
      onWarn: () => {
        warnings += 1;
      },
      stat: () => usage,
    });
    watch.check();
    expect(watch.isLow()).toBe(false);
    usage = { freeBytes: 15, totalBytes: 100 };
    watch.check();
    watch.check();
    expect(watch.isLow()).toBe(false);
    expect(warnings).toBe(2);
    usage = { freeBytes: 5, totalBytes: 100 };
    watch.check();
    expect(watch.isLow()).toBe(true);
    usage = { freeBytes: 80, totalBytes: 100 };
    watch.check();
    expect(watch.isLow()).toBe(false);
    const changes = lines.filter((line) => line.includes("share_disk_"));
    expect(changes.map((line) => JSON.parse(line).event)).toEqual([
      "share_disk_low",
      "share_disk_low",
      "share_disk_ok",
    ]);
  });

  it("keeps its last state when a check fails, and reads a real volume", () => {
    let fail = false;
    const watch = createDiskWatch({
      dir: "/",
      minFreeBytes: 10,
      warnFreePercent: 0,
      intervalMs: 1000,
      stat: () => {
        if (fail) throw new Error("EIO");
        return { freeBytes: 1, totalBytes: 100 };
      },
    });
    watch.check();
    fail = true;
    expect(watch.check()).toBeNull();
    expect(watch.isLow()).toBe(true);
    const real = readDiskUsage(process.cwd());
    expect(real.totalBytes).toBeGreaterThan(0);
    expect(real.freeBytes).toBeGreaterThanOrEqual(0);
  });
});
