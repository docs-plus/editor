/**
 * Q11 (test strategy §1.9, §5.5; P3.3): electron-updater 6.8.11 itself,
 * with TinyDocy's `FeedProvider`, against the local generic feed (a Bun
 * server on 127.0.0.1, `scripts/fixtures/local-update-feed.ts`) over real
 * HTTP. What the unit tests fake, this runs: the channel files a build
 * asks for, staging (`stagingPercentage`), `allowDowngrade` after the
 * channel setter, and the signed Linux envelope, replays included.
 *
 * The updater runs without Electron: a test app adapter (electron-updater's
 * own seam) stands in for `app` and the provider reads with `fetch`, and the
 * `electron` package is never loaded. Downloads are stubbed (an AppImage
 * download needs `APPIMAGE`), so the halt's withdrawal is the controller's
 * over a real check; downloading and installing are the pre-release rows'.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { generateKeyPairSync, type KeyObject } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { AppUpdater } from "electron-updater";

import {
  type Accepted,
  publicKeyFromBase64,
  rawPublicKeyBase64,
} from "@/desktop/main/updater/manifest-signature";
import {
  UpdateController,
  type UpdaterPort,
} from "@/desktop/main/updater/update-controller";
import type { UpdatePrefs } from "@/desktop/shared/prefs-contract";
import {
  type LocalFeed,
  startLocalFeed,
  writeRelease,
} from "@/scripts/fixtures/local-update-feed";
import { setStagingPercentage, signFile } from "@/scripts/update-feed";

const ARCH = process.env.TEST_UPDATER_ARCH;
beforeAll(() => {
  // Linux channel files carry the arch unless it is x64.
  process.env.TEST_UPDATER_ARCH = "x64";
});
afterAll(() => {
  if (ARCH === undefined) delete process.env.TEST_UPDATER_ARCH;
  else process.env.TEST_UPDATER_ARCH = ARCH;
});

let dir = "";
let userData = "";
let feed: LocalFeed;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "tinydocy-feed-"));
  userData = mkdtempSync(join(tmpdir(), "tinydocy-feed-user-"));
  feed = startLocalFeed({ dir });
});
afterEach(() => {
  feed.stop();
  rmSync(dir, { recursive: true, force: true });
  rmSync(userData, { recursive: true, force: true });
});

type Made = { updater: AppUpdater; refused: string[] };

/** A real electron-updater on "Linux", pointed at the local feed. */
async function makeUpdater(
  version: string,
  options: {
    computedChannel?: string | null;
    publicKey?: KeyObject | null;
    /** The newest accepted manifest, shared across "launches". */
    issued?: Map<string, Accepted>;
    /** The build's time (no older manifest is accepted). */
    notBefore?: number;
    staging?: string;
  } = {},
): Promise<Made> {
  // The class's own module: the package entry pulls in the electron npm
  // package, whose entry downloads the binary when it's missing.
  const { AppImageUpdater } = await import(
    "electron-updater/out/AppImageUpdater"
  );
  const { FeedProvider } = await import("@/desktop/main/updater/feed-provider");
  const refused: string[] = [];
  const app = {
    version,
    name: "TinyDocy",
    isPackaged: true,
    appUpdateConfigPath: join(userData, "app-update.yml"),
    userDataPath: userData,
    baseCachePath: userData,
    whenReady: () => Promise.resolve(),
    relaunch: () => undefined,
    quit: () => undefined,
    onQuit: () => undefined,
  };
  if (options.staging)
    // electron-updater's per-install staging id (a UUID in userData).
    writeFileSync(join(userData, ".updaterId"), options.staging);
  const updater = new AppImageUpdater(undefined, app as never);
  // Channel files come through the provider's `fetch`; only downloads
  // (stubbed here) would use electron-updater's executor.
  (updater as unknown as { _testOnlyOptions: unknown })._testOnlyOptions = {
    platform: "linux",
  };
  // No APPIMAGE here: a check still runs (downloads are the Electron rows').
  updater.forceDevUpdateConfig = true;
  updater.autoDownload = false;
  updater.logger = null;
  const issued = options.issued ?? new Map<string, Accepted>();
  updater.setFeedURL({
    provider: "custom",
    updateProvider: FeedProvider,
    url: feed.url,
    channel: options.computedChannel ?? null,
    publicKey: options.publicKey ?? null,
    accepted: {
      get: (file: string) => issued.get(file) ?? null,
      set: (file: string, value: Accepted) => issued.set(file, value),
    },
    notBefore: options.notBefore ?? null,
    now: () => Date.now(),
    fetch: (url: URL) => fetch(url),
    onRefused: (reason: string) => refused.push(reason),
  } as never);
  return { updater, refused };
}

/** The controller over the real updater (downloads stubbed: no AppImage). */
function controllerOver(updater: AppUpdater, prefs: UpdatePrefs) {
  const port: UpdaterPort = {
    get channel() {
      return updater.channel;
    },
    set channel(value) {
      updater.channel = value;
    },
    get allowDowngrade() {
      return updater.allowDowngrade;
    },
    set allowDowngrade(value) {
      updater.allowDowngrade = value;
    },
    get allowPrerelease() {
      return updater.allowPrerelease;
    },
    set allowPrerelease(value) {
      updater.allowPrerelease = value;
    },
    get autoDownload() {
      return updater.autoDownload;
    },
    set autoDownload(value) {
      updater.autoDownload = value;
    },
    get autoInstallOnAppQuit() {
      return updater.autoInstallOnAppQuit;
    },
    set autoInstallOnAppQuit(value) {
      updater.autoInstallOnAppQuit = value;
    },
    checkForUpdates: () => updater.checkForUpdates(),
    downloadUpdate: async () => [],
    quitAndInstall: () => undefined,
    onProgress: () => undefined,
  };
  return new UpdateController({
    mode: "in-app",
    updater: port,
    version: updater.currentVersion.version,
    platform: "linux",
    archNote: null,
    prefs: () => prefs,
    now: () => Date.now(),
    setTimer: () => ({ cancel: () => undefined }),
    broadcast: () => undefined,
    onReady: () => undefined,
    quit: () => undefined,
    log: () => undefined,
  });
}

describe("local feed (Q11)", () => {
  test("serves the folder on loopback only, and nothing outside it", async () => {
    writeRelease(dir, { version: "1.4.0", platform: "linux", arch: "x64" });
    expect(feed.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/feed\/$/);
    const ok = await fetch(`${feed.url}latest-linux.yml`);
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("no-cache");
    expect(await ok.text()).toContain("version: 1.4.0");
    for (const path of ["../etc/passwd", "%2e%2e/x", "%E0%A4%A", "missing.yml"])
      expect((await fetch(`${feed.url}${path}`)).status).toBe(404);
    expect((await fetch(feed.url.replace("/feed/", "/x"))).status).toBe(404);
  });
});

describe("N-1 → N check against the local feed (P3.3)", () => {
  test("stable: finds N on latest-linux.yml, from the feed only, with no staging id", async () => {
    writeRelease(dir, { version: "1.4.0", platform: "linux", arch: "x64" });
    const { updater } = await makeUpdater("1.3.2");
    const result = await updater.checkForUpdates();
    expect(result?.isUpdateAvailable).toBe(true);
    expect(result?.updateInfo.version).toBe("1.4.0");
    expect(feed.requests).toEqual(["/feed/latest-linux.yml"]);
    expect(feed.headers[0].get("x-user-staging-id")).toBeNull();
  });

  test("a beta build reads beta-linux.yml and is offered a stable release", async () => {
    // Stable 1.4.1 also writes beta*.yml (generateUpdatesFilesForAllChannels).
    writeRelease(dir, { version: "1.4.1", platform: "linux", arch: "x64" });
    const { updater } = await makeUpdater("1.4.0-beta.2", {
      computedChannel: "beta",
    });
    const controller = controllerOver(updater, { auto: false, channel: null });
    await controller.check();
    expect(controller.status()).toMatchObject({
      channel: "beta",
      channelChosen: false,
      phase: "available",
      available: "1.4.1",
    });
    expect(feed.requests).toEqual(["/feed/beta-linux.yml"]);
  });

  test("Beta → Stable never downgrades; the negative control does", async () => {
    writeRelease(dir, { version: "0.0.0", platform: "linux", arch: "x64" });
    const { updater } = await makeUpdater("0.0.3-beta.1", {
      computedChannel: "beta",
    });
    const controller = controllerOver(updater, {
      auto: false,
      channel: "stable",
    });
    await controller.check();
    expect(controller.status().phase).toBe("up-to-date");
    expect(updater.channel).toBe("latest");
    expect(updater.allowDowngrade).toBe(false);
    expect(feed.requests).toEqual(["/feed/latest-linux.yml"]);
    // Negative control (S3 row 6d): the setter alone leaves allowDowngrade
    // on, and 0.0.0 is offered. The test above can fail.
    const control = await makeUpdater("0.0.3-beta.1");
    control.updater.channel = "latest";
    const offered = await control.updater.checkForUpdates();
    expect(offered?.isUpdateAvailable).toBe(true);
    expect(offered?.updateInfo.version).toBe("0.0.0");
  });

  test("halt: stagingPercentage 0 offers it to nobody, a manual check included", async () => {
    const names = writeRelease(dir, {
      version: "1.4.0",
      platform: "linux",
      arch: "x64",
      stagingPercentage: 100,
    });
    // An install at the very top of the range (the last one 99 % reaches).
    const staging = "ffffffff-ffff-4fff-bfff-fffffffffffe";
    const { updater } = await makeUpdater("1.3.2", { staging });
    const controller = controllerOver(updater, { auto: true, channel: null });
    await controller.check();
    expect(controller.ready()).toBe(true);
    // The owner halts: stage 0 on the feed.
    for (const name of names) {
      const path = join(dir, name);
      writeFileSync(path, setStagingPercentage(readFileSync(path, "utf8"), 0));
    }
    await controller.check();
    expect(controller.status()).toMatchObject({
      phase: "up-to-date",
      available: null,
    });
    // The download is withdrawn: not installed at quit.
    expect(controller.ready()).toBe(false);
    expect(updater.autoInstallOnAppQuit).toBe(false);
    // Even the install with the lowest number (a 1 % rollout's) sees nothing.
    const first = await makeUpdater("1.3.2", {
      staging: "00000000-0000-4000-8000-000000000001",
    });
    expect((await first.updater.checkForUpdates())?.isUpdateAvailable).toBe(
      false,
    );
  });
});

describe("signed Linux manifests against the local feed (plan §7)", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  const key = publicKeyFromBase64(rawPublicKeyBase64(publicKey));

  test("valid, tampered, re-signed halt, then a replay of the old one", async () => {
    writeRelease(dir, {
      version: "1.4.0",
      platform: "linux",
      arch: "x64",
      channels: ["latest"],
      stagingPercentage: 100,
    });
    const manifest = join(dir, "latest-linux.yml");
    signFile(manifest, pem, feed.url, new Date(Date.now() - 60_000));
    const oldManifest = readFileSync(manifest);
    const oldSig = readFileSync(`${manifest}.sig`);
    const issued = new Map<string, Accepted>();

    const valid = await makeUpdater("1.3.2", { publicKey: key, issued });
    expect((await valid.updater.checkForUpdates())?.updateInfo.version).toBe(
      "1.4.0",
    );
    expect(feed.requests).toEqual([
      "/feed/latest-linux.yml",
      "/feed/latest-linux.yml.sig",
    ]);

    // Edited on the feed without a new signature: refused before any download.
    writeFileSync(
      manifest,
      setStagingPercentage(readFileSync(manifest, "utf8"), 0),
    );
    const tampered = await makeUpdater("1.3.2", { publicKey: key, issued });
    await expect(tampered.updater.checkForUpdates()).rejects.toThrow(
      "digest_mismatch",
    );
    expect(tampered.refused).toEqual(["digest_mismatch"]);

    // The halt, signed again (`update-feed.ts stage 0`): nothing is offered.
    signFile(manifest, pem, feed.url);
    const halted = await makeUpdater("1.3.2", { publicKey: key, issued });
    expect((await halted.updater.checkForUpdates())?.isUpdateAvailable).toBe(
      false,
    );

    // Someone serves the older, validly signed 100 % manifest again.
    writeFileSync(manifest, oldManifest);
    writeFileSync(`${manifest}.sig`, oldSig);
    const replayed = await makeUpdater("1.3.2", { publicKey: key, issued });
    await expect(replayed.updater.checkForUpdates()).rejects.toThrow(
      "replayed",
    );
    // Only feed paths were requested, ever.
    expect(feed.requests.every((path) => path.startsWith("/feed/"))).toBe(true);
  });

  test("an expired signature, or one older than the build, is refused (#240 review)", async () => {
    writeRelease(dir, {
      version: "1.4.0",
      platform: "linux",
      arch: "x64",
      channels: ["latest"],
    });
    const manifest = join(dir, "latest-linux.yml");
    // Signed 40 days ago for 30 days: expired.
    signFile(
      manifest,
      pem,
      feed.url,
      new Date(Date.now() - 40 * 24 * 60 * 60 * 1000),
      30,
    );
    const expired = await makeUpdater("1.3.2", { publicKey: key });
    await expect(expired.updater.checkForUpdates()).rejects.toThrow("expired");
    // Valid now, but signed before this build was made: a fresh install
    // can't be fed an old manifest.
    signFile(manifest, pem, feed.url, new Date(Date.now() - 60_000));
    const fresh = await makeUpdater("1.3.2", {
      publicKey: key,
      notBefore: Date.now(),
    });
    await expect(fresh.updater.checkForUpdates()).rejects.toThrow(
      "before_build",
    );
    const built = await makeUpdater("1.3.2", {
      publicKey: key,
      notBefore: Date.now() - 120_000,
    });
    expect((await built.updater.checkForUpdates())?.updateInfo.version).toBe(
      "1.4.0",
    );
  });

  test("a manifest signed for another feed or channel is refused", async () => {
    writeRelease(dir, {
      version: "1.4.0",
      platform: "linux",
      arch: "x64",
      channels: ["latest", "beta"],
    });
    signFile(join(dir, "beta-linux.yml"), pem, feed.url);
    // beta's signature served as latest's: wrong file.
    writeFileSync(
      join(dir, "latest-linux.yml.sig"),
      readFileSync(join(dir, "beta-linux.yml.sig")),
    );
    const wrongFile = await makeUpdater("1.3.2", { publicKey: key });
    await expect(wrongFile.updater.checkForUpdates()).rejects.toThrow(
      "wrong_file",
    );
    signFile(
      join(dir, "latest-linux.yml"),
      pem,
      "https://updates.example.com/desktop/",
    );
    const wrongFeed = await makeUpdater("1.3.2", { publicKey: key });
    await expect(wrongFeed.updater.checkForUpdates()).rejects.toThrow(
      "wrong_feed",
    );
  });
});

test("never loads the electron package (it downloads its binary)", () => {
  const ran = Object.entries(require.cache).some(
    ([path, entry]) =>
      /node_modules[\\/]electron[\\/]index\.js$/.test(path) &&
      typeof entry?.exports === "string",
  );
  expect(ran).toBe(false);
});
