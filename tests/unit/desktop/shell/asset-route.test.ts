/**
 * The `/_asset/<hex>` protocol route (P2.6b; image store spec §3.2, §8
 * "the protocol route fuzz"): only `^/_asset/[0-9a-f]{64}$` reaches the
 * file system, never through a link or out of the folder, and the type
 * comes from the magic bytes. Real files under a temp folder, through the
 * same `safeFileCheck` main uses.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  ASSET_CACHE_CONTROL,
  assetFilesIn,
  assetHeaders,
  assetHexOf,
  isAssetPath,
  readAssetResponse,
} from "@/desktop/main/asset-route";
import { contractImage } from "@/tests/helpers/blob-store-contract";
import { ascii } from "@/tests/helpers/image-bytes";
import { createTempDir } from "@/tests/helpers/storage-library";

const HEX = "3f".repeat(32);

/** mulberry32, so a failing probe replays. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("asset route", () => {
  let temp: ReturnType<typeof createTempDir>;
  let root: string;
  let outside: string;
  const files = () => assetFilesIn(root);

  beforeEach(() => {
    temp = createTempDir("tinydocy-asset-route-");
    root = join(temp.dir, "assets");
    outside = join(temp.dir, "secret");
    mkdirSync(join(root, HEX.slice(0, 2)), { recursive: true });
    writeFileSync(join(root, HEX.slice(0, 2), HEX), contractImage(1));
    writeFileSync(outside, "library secrets");
  });
  afterEach(() => temp.cleanUp());

  test("serves a stored image with its sniffed type", async () => {
    const found = await readAssetResponse(`/_asset/${HEX}`, files());
    expect(found?.contentType).toBe("image/png");
    expect(found?.body).toEqual(contractImage(1));
    expect(assetHeaders("image/png")).toMatchObject({
      "x-content-type-options": "nosniff",
      "cache-control": ASSET_CACHE_CONTROL,
    });
  });

  test("refuses bytes that aren't one of the four types", async () => {
    const svg = "5a".repeat(32);
    mkdirSync(join(root, "5a"));
    writeFileSync(join(root, "5a", svg), ascii("<svg onload=alert(1)/>"));
    expect(await readAssetResponse(`/_asset/${svg}`, files())).toBeNull();
  });

  test("refuses a file over the asset cap", async () => {
    const big = "7c".repeat(32);
    mkdirSync(join(root, "7c"));
    const bytes = new Uint8Array(2 * 1024 * 1024 + 1);
    bytes.set(contractImage(1));
    writeFileSync(join(root, "7c", big), bytes);
    expect(await readAssetResponse(`/_asset/${big}`, files())).toBeNull();
  });

  test("never follows a symlink", async () => {
    const linked = "6b".repeat(32);
    mkdirSync(join(root, "6b"));
    symlinkSync(outside, join(root, "6b", linked));
    expect(await readAssetResponse(`/_asset/${linked}`, files())).toBeNull();
  });

  const PROBES = [
    "/_asset",
    "/_asset/",
    `/_asset/${HEX}/`,
    `/_asset/${HEX.toUpperCase()}`,
    `/_asset/${HEX.slice(1)}`,
    `/_asset/${HEX}0`,
    `/_asset/${HEX.slice(0, 2)}/${HEX}`,
    "/_asset/../secret",
    "/_asset/..%2fsecret",
    "/_asset/%2e%2e/secret",
    "/_asset/%2e%2e%2fsecret",
    `/_asset/${HEX}%00`,
    `/_asset/${HEX}?x=1`,
    `/_asset//${HEX}`,
    `/_asset\\${HEX}`,
    `/_asset/${"g".repeat(64)}`,
    `//_asset/${HEX}`,
  ];

  test("a malformed or traversing path never matches", async () => {
    for (const probe of PROBES) {
      expect(assetHexOf(probe)).toBeNull();
      expect(await readAssetResponse(probe, files())).toBeNull();
    }
    // As the protocol handler sees them, after URL parsing.
    for (const probe of PROBES) {
      const { pathname } = new URL(`app://tinydocy${probe}`);
      if (pathname === `/_asset/${HEX}`) continue; // `?x=1`: the query is dropped
      expect(await readAssetResponse(pathname, files())).toBeNull();
    }
  });

  test("random paths under /_asset only ever resolve to a 64-hex file name", async () => {
    const random = prng(2026);
    const alphabet = "0123456789abcdefABCDEF./%\\-_:~ \u0000é";
    for (let i = 0; i < 2000; i++) {
      let tail = "";
      const length = Math.floor(random() * 80);
      for (let j = 0; j < length; j++)
        tail += alphabet[Math.floor(random() * alphabet.length)];
      const path = `/_asset/${tail}`;
      expect(isAssetPath(path)).toBe(true);
      const hex = assetHexOf(path);
      if (hex !== null) expect(hex).toMatch(/^[0-9a-f]{64}$/);
      const found = await readAssetResponse(path, files());
      if (found) expect(path).toBe(`/_asset/${HEX}`);
    }
  });

  test("only /_asset paths are routed here; the export keeps the rest", () => {
    expect(isAssetPath("/_assets/x")).toBe(false);
    expect(isAssetPath("/index.html")).toBe(false);
    expect(isAssetPath("/_asset")).toBe(true);
  });
});
