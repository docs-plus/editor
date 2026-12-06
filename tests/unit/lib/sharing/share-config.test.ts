import { afterEach, describe, expect, it } from "bun:test";

import { importFresh, resetModules } from "@/tests/helpers/import-fresh";

type ConfigModule = typeof import("@/lib/sharing/share-config");

const ENV_KEYS = [
  "HOCUS_SHARES",
  "HOCUS_DELETE_ROUTE",
  "MAX_TOTAL_SHARES",
  "HOCUS_SHARE_ORIGINS",
  "SHARE_WS_CONNECTIONS_PER_IP",
  "HOCUS_ASSETS",
  "MAX_ASSET_BYTES",
] as const;

function loadConfig(): Promise<ConfigModule> {
  return importFresh("@/lib/sharing/share-config");
}

afterEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
  resetModules();
});

describe("share server flags", () => {
  it("ships dark: HOCUS_SHARES defaults to off", async () => {
    delete process.env.HOCUS_SHARES;
    const config = await loadConfig();
    expect(config.HOCUS_SHARES).toBe("off");
  });

  it("ships dark: the Hocus delete route defaults to off", async () => {
    delete process.env.HOCUS_DELETE_ROUTE;
    const config = await loadConfig();
    expect(config.HOCUS_DELETE_ROUTE).toBe(false);
  });

  it("reads on, readonly and off, and treats anything else as off", async () => {
    const { parseSharesMode } = await loadConfig();
    expect(parseSharesMode("on")).toBe("on");
    expect(parseSharesMode(" READONLY ")).toBe("readonly");
    expect(parseSharesMode("off")).toBe("off");
    expect(parseSharesMode("1")).toBe("off");
    expect(parseSharesMode("true")).toBe("off");
    expect(parseSharesMode(undefined)).toBe("off");
  });

  it("ships assets dark: HOCUS_ASSETS defaults to off; on and readonly only when set (P4.4d-1)", async () => {
    delete process.env.HOCUS_ASSETS;
    const config = await loadConfig();
    expect(config.HOCUS_ASSETS).toBe("off");
    expect(config.MAX_ASSET_BYTES).toBe(2_097_152);
    expect(config.parseAssetsMode(" On ")).toBe("on");
    expect(config.parseAssetsMode("readonly")).toBe("readonly");
    expect(config.parseAssetsMode("yes")).toBe("off");
    process.env.HOCUS_ASSETS = "on";
    process.env.MAX_ASSET_BYTES = "1048576";
    resetModules();
    const set = await loadConfig();
    expect(set.HOCUS_ASSETS).toBe("on");
    expect(set.MAX_ASSET_BYTES).toBe(1_048_576);
  });

  it("turns the delete route on only for on", async () => {
    process.env.HOCUS_DELETE_ROUTE = "on";
    expect((await loadConfig()).HOCUS_DELETE_ROUTE).toBe(true);
    process.env.HOCUS_DELETE_ROUTE = "1";
    expect((await loadConfig()).HOCUS_DELETE_ROUTE).toBe(false);
  });

  it("caps live shares at 2,000 and share sockets at 10 per IP by default", async () => {
    const config = await loadConfig();
    expect(config.MAX_TOTAL_SHARES).toBe(2000);
    expect(config.SHARE_WS_CONNECTIONS_PER_IP).toBe(10);
    expect(config.SHARE_EXPIRY_DAYS).toBe(30);
    expect(config.SHARE_SCHEMA_FLOOR).toBe(3);
  });

  it("lets a test shorten the failed-token window, never production", async () => {
    const { failedTokensWindowMs } = await loadConfig();
    expect(failedTokensWindowMs(undefined, "production")).toBe(60_000);
    expect(failedTokensWindowMs("8000", "test")).toBe(8_000);
    expect(failedTokensWindowMs("8000", "production")).toBe(60_000);
    expect(failedTokensWindowMs("120000", "production")).toBe(120_000);
    // Below the floor: the default, as every other limit here.
    expect(failedTokensWindowMs("10", undefined)).toBe(60_000);
  });

  it("normalises the CORS origins", async () => {
    process.env.HOCUS_SHARE_ORIGINS =
      " https://my.tiny.docs.plus/ , app://tinydocy ,, ";
    const config = await loadConfig();
    expect(config.HOCUS_SHARE_ORIGINS).toEqual([
      "https://my.tiny.docs.plus",
      "app://tinydocy",
    ]);
  });
});
