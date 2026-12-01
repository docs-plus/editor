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
import { parseEnvInt } from "@/lib/security/guardrail-config";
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
  slotKey,
} from "@/lib/sharing/share-server";
import { createShareDb, seedShare } from "@/tests/helpers/share-db";

const IP = "203.0.113.40";
const DAY_MS = 24 * 60 * 60 * 1000;

describe("parseEnvInt", () => {
  it("refuses a suffix instead of cutting it off", () => {
    const warnings: string[] = [];
    const spy = vi.spyOn(console, "warn").mockImplementation((line: string) => {
      warnings.push(line);
    });
    process.env.TEST_GATE4_DISK = "1G";
    expect(parseEnvInt(process.env.TEST_GATE4_DISK, 1024, 0)).toBe(1024);
    expect(JSON.parse(warnings[0])).toMatchObject({
      event: "env_int_invalid",
      names: ["TEST_GATE4_DISK"],
      value: "1G",
      using: 1024,
    });
    delete process.env.TEST_GATE4_DISK;
    expect(parseEnvInt(" 42 ", 7, 0)).toBe(42);
    expect(parseEnvInt("1e3", 7, 0)).toBe(7);
    expect(parseEnvInt("12.5", 7, 0)).toBe(7);
    expect(parseEnvInt("-1", 7, 0)).toBe(7);
    // Too large to hold exactly: refused and logged, never rounded.
    warnings.length = 0;
    expect(parseEnvInt("99999999999999999999", 7, 0)).toBe(7);
    expect(JSON.parse(warnings[0])).toMatchObject({ event: "env_int_invalid" });
    expect(parseEnvInt(undefined, 7, 0)).toBe(7);
    spy.mockRestore();
  });
});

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

  it("counts every address of one IPv6 /64 as one, raw or pinned", () => {
    const { shareId } = seedShare(db, now);
    const name = shareDocumentName(shareId);
    const from = (ip: string) => new Headers({ "x-real-ip": ip });
    for (let i = 1; i <= 9; i += 1) {
      server.checkConnect(
        name,
        from(`2001:db8:7:9::${i.toString(16)}`),
        params,
      );
    }
    // The pinned form of the same /64 shares those slots.
    server.checkConnect(name, from("2001:db8:7:9::/64"), params);
    expect(() =>
      server.checkConnect(name, from("2001:db8:7:9:ffff::42"), params),
    ).toThrow();
    // Another /64, and an IPv4 address, have slots of their own.
    server.checkConnect(name, from("2001:db8:7:a::1"), params);
    server.checkConnect(name, from("198.51.100.9"), params);
    expect(slotKey("2001:DB8:7:9:0:0:0:1")).toBe("2001:db8:7:9::/64");
    expect(slotKey("198.51.100.9")).toBe("198.51.100.9");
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
    // Still refused mid-window, so not quiet: the next line counts the rest.
    now = 30_000;
    limiter.log("x_throttled", IP, {});
    now = 60_000;
    limiter.log("x_throttled", IP, {});
    expect(lines.at(-1)).toEqual(["x_throttled", { suppressed: 50 }]);
  });

  it("forgets keys quiet for a whole window, with a summary, so the table never fills for good", () => {
    let now = 0;
    const lines: [string, Record<string, unknown>][] = [];
    const limiter = createAbuseLogLimiter({
      windowMs: 60_000,
      maxKeys: 100,
      now: () => now,
      write: (event, payload) => lines.push([event, payload]),
    });
    // 100 addresses refused twice each, then quiet.
    for (let i = 0; i < 100; i += 1) {
      limiter.log("x", `10.0.0.${i}`, { ip: `10.0.0.${i}` });
      limiter.log("x", `10.0.0.${i}`, { ip: `10.0.0.${i}` });
    }
    expect(limiter.size()).toBe(100);
    now = 61_000;
    lines.length = 0;
    limiter.log("x", "10.0.1.1", { ip: "10.0.1.1" });
    // Each quiet key reported its left-out refusal once, then went.
    const summaries = lines.filter(([, payload]) => payload.summary);
    expect(summaries).toHaveLength(100);
    expect(summaries[0][1]).toEqual({
      ip: "10.0.0.0",
      suppressed: 1,
      summary: true,
    });
    // The new address got its own line, not `overflow`.
    expect(lines.at(-1)).toEqual(["x", { ip: "10.0.1.1" }]);
    expect(limiter.size()).toBe(1);
  });

  it("never puts one caller's address on a shared key's summary", () => {
    let now = 0;
    const lines: [string, Record<string, unknown>][] = [];
    const limiter = createAbuseLogLimiter({
      windowMs: 60_000,
      maxKeys: 1,
      now: () => now,
      write: (event, payload) => lines.push([event, payload]),
    });
    limiter.log(
      "g",
      "global",
      { ip: "10.0.0.1", origin: "a" },
      { shared: true },
    );
    limiter.log("g", "global", { ip: "10.0.0.2" }, { shared: true });
    // The table is full: these two share `overflow`.
    limiter.log("o", "10.0.0.3", { ip: "10.0.0.3" });
    limiter.log("o", "10.0.0.4", { ip: "10.0.0.4" });
    now = 61_000;
    lines.length = 0;
    limiter.log("z", "10.0.0.9", { ip: "10.0.0.9" });
    const summaries = lines.filter(([, payload]) => payload.summary);
    expect(summaries).toEqual([
      ["g", { key: "global", suppressed: 1, summary: true }],
      ["o", { key: "overflow", suppressed: 1, summary: true }],
    ]);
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

  it("keeps its last state when a check fails", () => {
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
  });

  it("counts every failed check, and logs a failing check once per window", () => {
    let failures = 0;
    const watch = createDiskWatch({
      dir: "/",
      minFreeBytes: 10,
      warnFreePercent: 0,
      intervalMs: 1000,
      logWindowMs: 60_000,
      onCheckFailed: () => {
        failures += 1;
      },
      stat: () => {
        throw new Error("EIO");
      },
    });
    for (let i = 0; i < 5; i += 1) watch.check();
    expect(failures).toBe(5);
    expect(
      lines.filter((line) => line.includes("share_disk_check_failed")),
    ).toHaveLength(1);
  });

  it("reads a real volume", () => {
    const real = readDiskUsage(process.cwd());
    expect(real.totalBytes).toBeGreaterThan(0);
    expect(real.freeBytes).toBeGreaterThanOrEqual(0);
  });
});
