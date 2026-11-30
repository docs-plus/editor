/**
 * The desktop update feed (P3.3): where it comes from and when the app may
 * ask (K8: never GitHub; never in dev or tests without a test feed), the
 * channel rule with `allowDowngrade` reset last (spike S3 rows 5–6), the
 * signed Linux manifest envelope (plan §7), halting a rollout, install at
 * quit, and the preferences and IPC shapes (preferences rows 22–23).
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { updateFeedDefines } from "@/desktop/build/update-feed";
import { SETTINGS_LIMITS } from "@/desktop/main/settings-limits";
import {
  type FeedInputs,
  isForbiddenFeedHost,
  linuxFormat,
  parseFeedUrl,
  parseMacTeamId,
  parsePublisherName,
  resolveFeed,
  updateConfigYaml,
} from "@/desktop/main/updater/feed-config";
import {
  type Accepted,
  MAX_CLOCK_SKEW_MS,
  MAX_VALIDITY_MS,
  manifestSha512,
  parseIsoUtc,
  publicKeyFromBase64,
  rawPublicKeyBase64,
  signManifest,
  verifyManifest,
} from "@/desktop/main/updater/manifest-signature";
import {
  CHECK_INTERVAL_MS,
  FIRST_CHECK_DELAY_MS,
  UpdateController,
  type UpdateControllerDeps,
  type UpdaterPort,
} from "@/desktop/main/updater/update-controller";
import { DEFAULT_UPDATE_FEED_URL } from "@/desktop/shared/app-identity";
import { calls, events } from "@/desktop/shared/ipc-contract";
import {
  DEFAULT_PREFS,
  mergePrefs,
  parsePrefs,
  type UpdatePrefs,
} from "@/desktop/shared/prefs-contract";
import {
  defaultChannel,
  isPrereleaseVersion,
  refusalKind,
  type UpdateStatus,
} from "@/desktop/shared/update-contract";
import { isLinuxManifest, setStagingPercentage } from "@/scripts/update-feed";

const ROOT = join(import.meta.dir, "../../../..");
const FEED = "https://updates.example.com/desktop/";

describe("channel default (preferences row 23)", () => {
  test("a prerelease build is Beta, a plain version Stable", () => {
    expect(isPrereleaseVersion("1.2.0-beta.3")).toBe(true);
    expect(isPrereleaseVersion("0.0.3-beta.1+build.7")).toBe(true);
    expect(isPrereleaseVersion("1.2.0")).toBe(false);
    expect(isPrereleaseVersion("1.2.0+build.7")).toBe(false);
    expect(defaultChannel("1.2.0-rc.1")).toBe("beta");
    expect(defaultChannel("1.2.0")).toBe("stable");
  });

  test("the channel is never stored until chosen; auto defaults on", () => {
    expect(DEFAULT_PREFS.updates).toEqual({ auto: true, channel: null });
    expect(JSON.parse(mergePrefs(null, { zoom: 110 })).updates).toBeUndefined();
    expect(parsePrefs(null).updates).toEqual({ auto: true, channel: null });
    expect(
      parsePrefs('{"updates":{"auto":"no","channel":"nightly"}}').updates,
    ).toEqual({ auto: true, channel: null });
  });

  test("a patch merges one level deep inside updates", () => {
    const chosen = mergePrefs(null, { updates: { channel: "beta" } });
    const off = mergePrefs(chosen, { updates: { auto: false } });
    expect(parsePrefs(off).updates).toEqual({ auto: false, channel: "beta" });
    // A newer build's keys inside `updates` survive.
    const newer = mergePrefs('{"updates":{"x":1}}', {
      updates: { auto: true },
    });
    expect(JSON.parse(newer).updates).toEqual({ x: 1, auto: true });
  });

  test("IPC: prefs.set takes only valid update fields; events carry them", () => {
    const guard = calls["prefs.set"].req;
    expect(guard({ updates: { auto: false } })).toBe(true);
    expect(guard({ updates: { channel: "beta" } })).toBe(true);
    expect(guard({ updates: { channel: null } })).toBe(false);
    expect(guard({ updates: { channel: "nightly" } })).toBe(false);
    expect(guard({ updates: { url: FEED } })).toBe(false);
    expect(events["prefs.changed"](DEFAULT_PREFS)).toBe(true);
    for (const channel of [
      "update.status",
      "update.check",
      "update.download",
      "update.restart",
      "update.openDownloadPage",
    ] as const) {
      expect(calls[channel].req({})).toBe(true);
      // No call takes a URL, a version or a path.
      expect(calls[channel].req({ url: FEED })).toBe(false);
      expect(SETTINGS_LIMITS[channel]).toBeDefined();
    }
  });
});

describe("feed URL (K8, plan §8.3)", () => {
  test("https only, no credentials, query or hash, never GitHub", () => {
    const parse = (raw: string, allowLoopbackHttp = false) =>
      parseFeedUrl(raw, { allowLoopbackHttp })?.href ?? null;
    expect(parse("https://updates.example.com/desktop")).toBe(FEED);
    expect(parse("http://updates.example.com/")).toBeNull();
    expect(parse("https://user:pw@updates.example.com/")).toBeNull();
    expect(parse("https://updates.example.com/?a=1")).toBeNull();
    expect(parse("https://updates.example.com/#x")).toBeNull();
    expect(parse("https://github.com/docs-plus/editor/releases/")).toBeNull();
    expect(parse("https://objects.githubusercontent.com/x/")).toBeNull();
    expect(parse("https://docs-plus.github.io/feed/")).toBeNull();
    expect(parse("http://127.0.0.1:8787/feed/")).toBeNull();
    expect(parse("http://127.0.0.1:8787/feed/", true)).toBe(
      "http://127.0.0.1:8787/feed/",
    );
    expect(parse("http://example.com/feed/", true)).toBeNull();
    expect(isForbiddenFeedHost("API.GitHub.com.")).toBe(true);
    expect(isForbiddenFeedHost("notgithub.com")).toBe(false);
  });

  const inputs = (patch: Partial<FeedInputs>): FeedInputs => ({
    platform: "darwin",
    packaged: true,
    testBuild: false,
    buildFeed: FEED,
    testFeed: undefined,
    hasManifestKey: false,
    publisherName: "CN=docs.plus, O=docs.plus, C=US",
    macTeamId: "ABCDE12345",
    linuxFormat: "other",
    ...patch,
  });

  test("no check in dev, or in a test build without a test feed", () => {
    expect(resolveFeed(inputs({ packaged: false })).mode).toBe("off");
    expect(resolveFeed(inputs({ testBuild: true }))).toMatchObject({
      mode: "off",
      reason: "test_without_feed",
    });
    // A packaged test build (installer smokes) never reads the real feed.
    expect(resolveFeed(inputs({ testBuild: true, packaged: true })).mode).toBe(
      "off",
    );
    expect(
      resolveFeed(
        inputs({ testBuild: true, testFeed: "http://127.0.0.1:9/feed/" }),
      ),
    ).toMatchObject({ mode: "in-app", reason: "enabled" });
    expect(resolveFeed(inputs({ buildFeed: "" })).reason).toBe("no_feed");
    expect(
      resolveFeed(inputs({ buildFeed: "https://github.com/x/" })).reason,
    ).toBe("bad_feed");
  });

  test("Linux installs in-app only from a signed AppImage", () => {
    const linux = (patch: Partial<FeedInputs>) =>
      resolveFeed(inputs({ platform: "linux", ...patch })).mode;
    expect(linux({ linuxFormat: "appimage", hasManifestKey: true })).toBe(
      "in-app",
    );
    expect(linux({ linuxFormat: "appimage", hasManifestKey: false })).toBe(
      "manual",
    );
    expect(linux({ linuxFormat: "deb", hasManifestKey: true })).toBe("manual");
    expect(linux({ linuxFormat: "other", hasManifestKey: true })).toBe(
      "manual",
    );
    expect(linuxFormat("deb\n", "/tmp/a.AppImage")).toBe("deb");
    expect(linuxFormat(null, "/tmp/a.AppImage")).toBe("appimage");
    expect(linuxFormat(null, undefined)).toBe("other");
  });

  test("Windows and macOS install in-app only from a signed build (#240 review)", () => {
    // Each OS by its own signing value: Windows the publisher DN, macOS
    // the Apple Team ID (#240 re-review: never the Windows name on macOS).
    const unsigned = {
      win32: { publisherName: null },
      darwin: { macTeamId: null },
    };
    for (const platform of ["win32", "darwin"] as const) {
      expect(resolveFeed(inputs({ platform }))).toMatchObject({
        mode: "in-app",
        reason: "enabled",
      });
      // Unsigned (every Gate 2 build): no Authenticode check on Windows,
      // and Squirrel.Mac refuses the bundle, so Download update.
      expect(
        resolveFeed(inputs({ platform, ...unsigned[platform] })),
      ).toMatchObject({
        mode: "manual",
        reason: "unsigned",
      });
      expect(
        resolveFeed(
          inputs({
            platform,
            ...unsigned[platform],
            testBuild: true,
            testFeed: "http://127.0.0.1:9/feed/",
          }),
        ).mode,
      ).toBe("manual");
    }
    expect(
      resolveFeed(inputs({ platform: "darwin", publisherName: null })).mode,
    ).toBe("in-app");
    expect(
      resolveFeed(inputs({ platform: "win32", macTeamId: null })).mode,
    ).toBe("in-app");
    expect(parseMacTeamId("ABCDE12345")).toBe("ABCDE12345");
    expect(parseMacTeamId("abcde12345")).toBeNull();
    expect(parseMacTeamId("ABCDE1234")).toBeNull();
    // Linux doesn't depend on it: the manifest key decides.
    expect(
      resolveFeed(
        inputs({
          platform: "linux",
          publisherName: null,
          linuxFormat: "appimage",
          hasManifestKey: true,
        }),
      ).mode,
    ).toBe("in-app");
    // A signed build tells NsisUpdater whose Authenticode signature to
    // require; an unsigned one writes none (and installs nothing).
    const yaml = (publisherName: string | null) =>
      Bun.YAML.parse(
        updateConfigYaml({
          url: new URL(FEED),
          testBuild: false,
          publisherName,
        }),
      ) as Record<string, unknown>;
    expect(yaml('docs.plus, "Inc."')).toEqual({
      provider: "generic",
      url: FEED,
      updaterCacheDirName: "tinydocy-updater",
      publisherName: ['docs.plus, "Inc."'],
    });
    expect(yaml(null).publisherName).toBeUndefined();
    expect(parsePublisherName("docs.plus, Inc.")).toBe("docs.plus, Inc.");
    expect(parsePublisherName("")).toBeNull();
    expect(parsePublisherName("a\nb")).toBeNull();
    expect(parsePublisherName("x".repeat(401))).toBeNull();
  });

  test("build defines: release validates, test builds carry nothing", () => {
    const { publicKey } = generateKeyPairSync("ed25519");
    const key = rawPublicKeyBase64(publicKey);
    const now = new Date("2026-11-30T12:00:00.000Z");
    expect(updateFeedDefines("release", {}, now)).toEqual({
      "process.env.TINYDOCY_UPDATE_FEED_URL": JSON.stringify(
        DEFAULT_UPDATE_FEED_URL,
      ),
      "process.env.TINYDOCY_UPDATE_PUBLIC_KEY": '""',
      "process.env.TINYDOCY_UPDATE_PUBLISHER_NAME": '""',
      "process.env.TINYDOCY_UPDATE_MAC_TEAM_ID": '""',
      "process.env.TINYDOCY_BUILD_TIME": JSON.stringify(now.toISOString()),
    });
    expect(
      updateFeedDefines("release", {
        TINYDOCY_UPDATE_PUBLISHER_NAME: "docs.plus",
      })["process.env.TINYDOCY_UPDATE_PUBLISHER_NAME"],
    ).toBe('"docs.plus"');
    expect(() =>
      updateFeedDefines("release", {
        TINYDOCY_UPDATE_PUBLISHER_NAME: "bad\u0007name",
      }),
    ).toThrow();
    expect(
      updateFeedDefines("release", {
        TINYDOCY_UPDATE_MAC_TEAM_ID: "ABCDE12345",
      })["process.env.TINYDOCY_UPDATE_MAC_TEAM_ID"],
    ).toBe('"ABCDE12345"');
    expect(() =>
      updateFeedDefines("release", { TINYDOCY_UPDATE_MAC_TEAM_ID: "nope" }),
    ).toThrow();
    expect(
      updateFeedDefines("release", {
        TINYDOCY_UPDATE_FEED_URL: FEED,
        TINYDOCY_UPDATE_PUBLIC_KEY: key,
      })["process.env.TINYDOCY_UPDATE_PUBLIC_KEY"],
    ).toBe(JSON.stringify(key));
    expect(() =>
      updateFeedDefines("release", {
        TINYDOCY_UPDATE_FEED_URL: "https://github.com/a/b/releases/",
      }),
    ).toThrow();
    expect(() =>
      updateFeedDefines("release", { TINYDOCY_UPDATE_PUBLIC_KEY: "nope" }),
    ).toThrow();
    expect(
      updateFeedDefines(
        "test",
        {
          TINYDOCY_UPDATE_FEED_URL: FEED,
          TINYDOCY_UPDATE_PUBLISHER_NAME: "docs.plus",
        },
        now,
      ),
    ).toEqual({
      "process.env.TINYDOCY_UPDATE_FEED_URL": '""',
      "process.env.TINYDOCY_UPDATE_PUBLIC_KEY": '""',
      "process.env.TINYDOCY_UPDATE_PUBLISHER_NAME": '""',
      "process.env.TINYDOCY_UPDATE_MAC_TEAM_ID": '""',
      "process.env.TINYDOCY_BUILD_TIME": JSON.stringify(now.toISOString()),
    });
  });

  test("electron-builder names the same generic feed and writes every channel", () => {
    const yml = Bun.YAML.parse(
      readFileSync(join(ROOT, "desktop/build/electron-builder.yml"), "utf8"),
    ) as {
      publish: { provider: string; url: string };
      generateUpdatesFilesForAllChannels: boolean;
      mac: { target: string[] };
    };
    expect(yml.publish).toEqual({
      provider: "generic",
      url: DEFAULT_UPDATE_FEED_URL,
    });
    expect(yml.generateUpdatesFilesForAllChannels).toBe(true);
    expect(yml.mac.target).toContain("zip");
    expect(
      parseFeedUrl(DEFAULT_UPDATE_FEED_URL, { allowLoopbackHttp: false }),
    ).not.toBeNull();
  });
});

describe("signed Linux manifests (plan §7, S3 row 4)", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key = publicKeyFromBase64(rawPublicKeyBase64(publicKey));
  const manifest = Buffer.from(
    "version: 1.4.0\nfiles:\n  - url: tinydocy-1.4.0-x86_64.AppImage\n    sha512: abc\n    size: 1\npath: tinydocy-1.4.0-x86_64.AppImage\nsha512: abc\nreleaseDate: '2026-11-30T00:00:00.000Z'\n",
  );
  const now = Date.parse("2026-11-30T12:00:00Z");
  const issuedAt = new Date("2026-11-30T11:00:00Z");
  const expiresAt = new Date("2026-12-30T11:00:00Z");
  const digest = manifestSha512(manifest);
  const signed = signManifest({
    manifest,
    file: "latest-linux.yml",
    feed: FEED,
    version: "1.4.0",
    issuedAt,
    expiresAt,
    privateKey,
  });
  const versionOf = (bytes: Uint8Array) =>
    /version: (\S+)/.exec(Buffer.from(bytes).toString())?.[1] ?? null;
  const check = (patch: Partial<Parameters<typeof verifyManifest>[0]> = {}) => {
    if (!key) throw new Error("no key");
    return verifyManifest({
      manifest,
      signatureText: signed,
      publicKey: key,
      file: "latest-linux.yml",
      feed: FEED,
      versionOf,
      now,
      newest: null,
      notBefore: null,
      ...patch,
    });
  };

  test("a valid envelope passes and reports its issue time and digest", () => {
    expect(check()).toEqual({
      ok: true,
      issuedAt: issuedAt.getTime(),
      sha512: digest,
    });
    // The same manifest again (every check fetches it) is fine.
    expect(
      check({ newest: { issuedAt: issuedAt.getTime(), sha512: digest } }).ok,
    ).toBe(true);
  });

  test("freeze and first-run replay: expiry, build floor, same-time swaps (#240 review)", () => {
    expect(check({ now: expiresAt.getTime() + 1 })).toEqual({
      ok: false,
      reason: "expired",
    });
    expect(check({ now: expiresAt.getTime() }).ok).toBe(true);
    // A new install starts from its build time: an older manifest is out.
    expect(check({ notBefore: issuedAt.getTime() + 1 })).toEqual({
      ok: false,
      reason: "before_build",
    });
    expect(check({ notBefore: issuedAt.getTime() }).ok).toBe(true);
    // Another manifest signed at the same instant is not the one accepted.
    expect(
      check({ newest: { issuedAt: issuedAt.getTime(), sha512: "other" } }),
    ).toEqual({ ok: false, reason: "replayed" });
    const resign = (patch: Record<string, string>) =>
      JSON.stringify({ ...JSON.parse(signed), ...patch });
    // Impossible or non-finite dates are malformed, never NaN comparisons.
    for (const bad of [
      "2026-13-45T00:00:00Z",
      "2026-02-30T00:00:00Z",
      "2026-11-30T25:00:00Z",
    ]) {
      expect(check({ signatureText: resign({ issuedAt: bad }) })).toEqual({
        ok: false,
        reason: "malformed",
      });
      expect(check({ signatureText: resign({ expiresAt: bad }) })).toEqual({
        ok: false,
        reason: "malformed",
      });
    }
    expect(parseIsoUtc("2026-11-30T11:00:00.000Z")).toBe(issuedAt.getTime());
    expect(parseIsoUtc("2026-02-29T00:00:00Z")).toBeNull();
    // Expiry before issue, or more than 90 days on, is malformed.
    expect(
      check({
        signatureText: resign({ expiresAt: "2026-11-30T10:00:00.000Z" }),
      }),
    ).toEqual({ ok: false, reason: "malformed" });
    expect(() =>
      signManifest({
        manifest,
        file: "latest-linux.yml",
        feed: FEED,
        version: "1.4.0",
        issuedAt,
        expiresAt: new Date(issuedAt.getTime() + MAX_VALIDITY_MS + 1),
        privateKey,
      }),
    ).toThrow();
  });

  test("tampered, misplaced, replayed and forged manifests are refused", () => {
    const tampered = Buffer.from(manifest.toString().replace("1.4.0", "9.9.9"));
    expect(check({ manifest: tampered })).toEqual({
      ok: false,
      reason: "digest_mismatch",
    });
    expect(check({ file: "beta-linux.yml" })).toEqual({
      ok: false,
      reason: "wrong_file",
    });
    expect(check({ feed: "https://other.example.com/" })).toEqual({
      ok: false,
      reason: "wrong_feed",
    });
    expect(check({ versionOf: () => "1.5.0" })).toEqual({
      ok: false,
      reason: "wrong_version",
    });
    expect(
      check({ newest: { issuedAt: issuedAt.getTime() + 1, sha512: digest } }),
    ).toEqual({ ok: false, reason: "replayed" });
    expect(check({ now: issuedAt.getTime() - MAX_CLOCK_SKEW_MS - 1 })).toEqual({
      ok: false,
      reason: "from_the_future",
    });
    const other = generateKeyPairSync("ed25519").privateKey;
    const forged = signManifest({
      manifest,
      file: "latest-linux.yml",
      feed: FEED,
      version: "1.4.0",
      issuedAt,
      expiresAt,
      privateKey: other,
    });
    expect(check({ signatureText: forged })).toEqual({
      ok: false,
      reason: "bad_signature",
    });
    // A field can't smuggle a newline into the signed envelope.
    const injected = JSON.stringify({
      ...JSON.parse(signed),
      file: "latest-linux.yml\nhttps://x/",
    });
    expect(check({ signatureText: injected }).ok).toBe(false);
    expect(check({ signatureText: "not json" })).toEqual({
      ok: false,
      reason: "malformed",
    });
  });

  test("only a raw 32-byte Ed25519 key is accepted", () => {
    expect(publicKeyFromBase64(undefined)).toBeNull();
    expect(publicKeyFromBase64("")).toBeNull();
    expect(publicKeyFromBase64("AAAA")).toBeNull();
    expect(publicKeyFromBase64(rawPublicKeyBase64(publicKey))).not.toBeNull();
  });

  test("the operator tool: stagingPercentage and which files are signed", () => {
    expect(setStagingPercentage("version: 1.4.0\n", 0)).toBe(
      "version: 1.4.0\nstagingPercentage: 0\n",
    );
    expect(
      setStagingPercentage("version: 1.4.0\nstagingPercentage: 60\n", 0),
    ).toBe("version: 1.4.0\nstagingPercentage: 0\n");
    expect(() => setStagingPercentage("", 101)).toThrow();
    expect(isLinuxManifest("/feed/latest-linux.yml")).toBe(true);
    expect(isLinuxManifest("beta-linux-arm64.yml")).toBe(true);
    expect(isLinuxManifest("latest-mac.yml")).toBe(false);
    expect(isLinuxManifest("latest.yml")).toBe(false);
  });
});

/** A fake electron-updater that records every assignment, in order. */
function fakeUpdater(feed: {
  version: string | null;
  fail?: "check" | "download";
}) {
  const log: string[] = [];
  const state = {
    channel: null as string | null,
    allowDowngrade: false,
    allowPrerelease: false,
    autoDownload: true,
    autoInstallOnAppQuit: true,
  };
  let progress: ((percent: number) => void) | null = null;
  const port: UpdaterPort = {
    get channel() {
      return state.channel;
    },
    set channel(value) {
      log.push(`channel=${value}`);
      state.channel = value;
      // electron-updater 6.8.11's setter does this (AppUpdater.js).
      state.allowDowngrade = true;
      log.push("allowDowngrade=true");
    },
    get allowDowngrade() {
      return state.allowDowngrade;
    },
    set allowDowngrade(value) {
      log.push(`allowDowngrade=${value}`);
      state.allowDowngrade = value;
    },
    get allowPrerelease() {
      return state.allowPrerelease;
    },
    set allowPrerelease(value) {
      log.push(`allowPrerelease=${value}`);
      state.allowPrerelease = value;
    },
    get autoDownload() {
      return state.autoDownload;
    },
    set autoDownload(value) {
      state.autoDownload = value;
    },
    get autoInstallOnAppQuit() {
      return state.autoInstallOnAppQuit;
    },
    set autoInstallOnAppQuit(value) {
      log.push(`autoInstallOnAppQuit=${value}`);
      state.autoInstallOnAppQuit = value;
    },
    checkForUpdates: async () => {
      log.push(`check(allowDowngrade=${state.allowDowngrade})`);
      if (feed.fail === "check") throw new Error("offline");
      return feed.version === null
        ? { isUpdateAvailable: false, updateInfo: { version: "0.0.0" } }
        : { isUpdateAvailable: true, updateInfo: { version: feed.version } };
    },
    downloadUpdate: async () => {
      log.push("download");
      progress?.(42.4);
      if (feed.fail === "download") throw new Error("broken");
      return [];
    },
    quitAndInstall: (...args: unknown[]) => {
      log.push(`quitAndInstall(${args.join(",")})`);
    },
    onProgress: (listener) => {
      progress = listener;
    },
  };
  return { port, log, state };
}

function controller(
  patch: Partial<UpdateControllerDeps> & { prefs?: () => UpdatePrefs } = {},
) {
  const statuses: UpdateStatus[] = [];
  const ready: string[] = [];
  const timers: Array<{ ms: number; run: () => void }> = [];
  let quits = 0;
  const deps: UpdateControllerDeps = {
    mode: "in-app",
    updater: null,
    version: "1.3.2",
    platform: "win32",
    archNote: null,
    prefs: () => ({ auto: true, channel: null }),
    now: () => 1_000,
    setTimer: (ms, run) => {
      const timer = { ms, run };
      timers.push(timer);
      return { cancel: () => timers.splice(timers.indexOf(timer), 1) };
    },
    broadcast: (status) => statuses.push(status),
    onReady: (version) => ready.push(version),
    quit: () => {
      quits += 1;
    },
    log: () => undefined,
    ...patch,
  };
  return {
    updates: new UpdateController(deps),
    statuses,
    ready,
    timers,
    quits: () => quits,
  };
}

describe("update controller (S3 channel table, test strategy §5.5)", () => {
  test("no choice: the setter is never called; allowDowngrade false before the check", async () => {
    const fake = fakeUpdater({ version: null });
    const { updates } = controller({ updater: fake.port });
    await updates.check();
    expect(fake.log).toEqual([
      "allowDowngrade=false",
      "check(allowDowngrade=false)",
    ]);
    expect(updates.status()).toMatchObject({
      phase: "up-to-date",
      channel: "stable",
      channelChosen: false,
      checkedAt: 1_000,
    });
  });

  test("Beta → Stable: the setter, then allowDowngrade false last", async () => {
    const fake = fakeUpdater({ version: null });
    const { updates } = controller({
      updater: fake.port,
      version: "0.0.3-beta.1",
      prefs: () => ({ auto: true, channel: "stable" }),
    });
    await updates.check();
    expect(fake.log).toEqual([
      "channel=latest",
      "allowDowngrade=true",
      "allowPrerelease=false",
      "allowDowngrade=false",
      "check(allowDowngrade=false)",
    ]);
    // Every check repeats it.
    await updates.check();
    expect(fake.log.at(-2)).toBe("allowDowngrade=false");
  });

  test("a beta build defaults to Beta, computed", () => {
    const { updates } = controller({ version: "1.4.0-beta.2" });
    expect(updates.status()).toMatchObject({
      channel: "beta",
      channelChosen: false,
    });
    const chosen = controller({
      version: "1.4.0-beta.2",
      prefs: () => ({ auto: true, channel: "stable" }),
    }).updates;
    expect(chosen.status()).toMatchObject({
      channel: "stable",
      channelChosen: true,
    });
  });

  test("auto on: found, downloaded, the pill once, installed at quit", async () => {
    const fake = fakeUpdater({ version: "1.4.0" });
    const { updates, ready, statuses } = controller({ updater: fake.port });
    await updates.check();
    expect(statuses.map((status) => status.phase)).toEqual([
      "checking",
      "downloading",
      "downloading",
      "downloaded",
    ]);
    expect(statuses[2].percent).toBe(42);
    expect(ready).toEqual(["1.4.0"]);
    expect(updates.ready()).toBe(true);
    await updates.check();
    expect(ready).toEqual(["1.4.0"]);
    updates.beforeExit();
    expect(fake.log.at(-1)).toBe("quitAndInstall(true,false)");
  });

  test("auto off: available only; Download and Install checks again first", async () => {
    let auto = false;
    const fake = fakeUpdater({ version: "1.4.0" });
    const { updates } = controller({
      updater: fake.port,
      prefs: () => ({ auto, channel: null }),
    });
    await updates.check();
    expect(updates.status().phase).toBe("available");
    expect(fake.log).not.toContain("download");
    await updates.download();
    expect(fake.log.slice(-3)).toEqual([
      "check(allowDowngrade=false)",
      "autoInstallOnAppQuit=false",
      "download",
    ]);
    // Not installed at quit with auto off …
    updates.beforeExit();
    expect(fake.log.at(-1)).toBe("download");
    // … but Restart Now installs and relaunches.
    auto = false;
    expect(updates.restart()).toBe(true);
    updates.beforeExit();
    expect(fake.log.at(-1)).toBe("quitAndInstall(true,true)");
  });

  test("a halted rollout downloads nothing, and withdraws a download", async () => {
    const feed: { version: string | null } = { version: "1.4.0" };
    const fake = fakeUpdater(feed);
    const { updates } = controller({ updater: fake.port });
    await updates.check();
    expect(updates.ready()).toBe(true);
    // stagingPercentage: 0 → electron-updater reports nothing available.
    feed.version = null;
    await updates.check();
    expect(updates.ready()).toBe(false);
    expect(updates.status().phase).toBe("up-to-date");
    expect(fake.log).toContain("autoInstallOnAppQuit=false");
    updates.beforeExit();
    expect(fake.log.some((line) => line.startsWith("quitAndInstall"))).toBe(
      false,
    );
    expect(updates.restart()).toBe(false);
  });

  test("manual mode (Linux without a verified manifest) never downloads", async () => {
    const fake = fakeUpdater({ version: "1.4.0" });
    const { updates } = controller({ updater: fake.port, mode: "manual" });
    await updates.check();
    await updates.download();
    expect(updates.status()).toMatchObject({
      mode: "manual",
      phase: "available",
      available: "1.4.0",
    });
    expect(fake.log).not.toContain("download");
  });

  test("failures say which step failed and keep a ready download", async () => {
    const offline = fakeUpdater({ version: null, fail: "check" });
    const a = controller({ updater: offline.port }).updates;
    await a.check();
    expect(a.status()).toMatchObject({ phase: "error", failed: "check" });
    const broken = fakeUpdater({ version: "1.4.0", fail: "download" });
    const b = controller({ updater: broken.port }).updates;
    await b.check();
    expect(b.status()).toMatchObject({ phase: "error", failed: "download" });
    const feed: { version: string | null; fail?: "check" } = {
      version: "1.4.0",
    };
    const flaky = fakeUpdater(feed);
    const c = controller({ updater: flaky.port }).updates;
    await c.check();
    feed.fail = "check";
    await c.check();
    expect(c.status()).toMatchObject({ phase: "downloaded", failed: "check" });
  });

  test("macOS: Squirrel installs at quit; Restart Now relaunches", async () => {
    const fake = fakeUpdater({ version: "1.4.0" });
    const { updates, quits } = controller({
      updater: fake.port,
      platform: "darwin",
    });
    await updates.check();
    updates.beforeExit();
    expect(fake.log.some((line) => line.startsWith("quitAndInstall"))).toBe(
      false,
    );
    updates.restart();
    expect(quits()).toBe(1);
    updates.beforeExit();
    expect(fake.log.at(-1)).toBe("quitAndInstall()");
  });

  test("off: no updater, no timer, no network", async () => {
    const { updates, timers } = controller({ mode: "off" });
    updates.start();
    await updates.check();
    expect(timers).toHaveLength(0);
    expect(updates.status()).toMatchObject({ mode: "off", phase: "idle" });
    expect(updates.restart()).toBe(false);
  });

  test("checks run a minute after launch, then every 4 hours", async () => {
    const fake = fakeUpdater({ version: null });
    const { updates, timers } = controller({ updater: fake.port });
    updates.start();
    expect(timers.map((timer) => timer.ms)).toEqual([FIRST_CHECK_DELAY_MS]);
    timers.shift()?.run();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(timers.map((timer) => timer.ms)).toEqual([CHECK_INTERVAL_MS]);
    updates.stop();
    expect(timers).toHaveLength(0);
  });

  test("turning auto on downloads what was found; a new channel checks now", async () => {
    let prefs: UpdatePrefs = { auto: false, channel: null };
    const fake = fakeUpdater({ version: "1.4.0" });
    const { updates } = controller({ updater: fake.port, prefs: () => prefs });
    await updates.check();
    const before = prefs;
    prefs = { auto: true, channel: null };
    updates.prefsChanged(before, prefs);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(updates.status().phase).toBe("downloaded");
    const checks = fake.log.filter((line) => line.startsWith("check")).length;
    const previous = prefs;
    prefs = { auto: true, channel: "beta" };
    updates.prefsChanged(previous, prefs);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fake.log.filter((line) => line.startsWith("check")).length).toBe(
      checks + 1,
    );
    expect(fake.log).toContain("channel=beta");
  });
});

describe("feed provider (one origin, signed manifests, no staging id)", () => {
  // electron-updater names Linux channel files by arch (`-arm64`).
  const arch = process.env.TEST_UPDATER_ARCH;
  beforeAll(() => {
    process.env.TEST_UPDATER_ARCH = "x64";
  });
  afterAll(() => {
    if (arch === undefined) delete process.env.TEST_UPDATER_ARCH;
    else process.env.TEST_UPDATER_ARCH = arch;
  });
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const key = publicKeyFromBase64(rawPublicKeyBase64(publicKey));
  const manifest = (file = "tinydocy-1.4.0-x86_64.AppImage") =>
    `version: 1.4.0\nfiles:\n  - url: ${file}\n    sha512: abc\n    size: 1\npath: ${file}\nsha512: abc\nreleaseDate: '2026-11-30T00:00:00.000Z'\n`;

  async function provider(
    files: Record<string, string>,
    options: {
      channel?: string | null;
      updaterChannel?: string | null;
      signed?: boolean;
    } = {},
  ) {
    const { FeedProvider } = await import(
      "@/desktop/main/updater/feed-provider"
    );
    const requests: string[] = [];
    const refused: string[] = [];
    let newest: Accepted | null = null;
    const fetchFeed = async (url: URL) => {
      requests.push(url.pathname);
      const name = url.pathname.replace("/desktop/", "");
      const body = files[name];
      return body === undefined
        ? new Response("not found", { status: 404 })
        : new Response(body);
    };
    const instance = new FeedProvider(
      {
        provider: "custom",
        updateProvider: FeedProvider,
        url: FEED,
        channel: options.channel ?? null,
        publicKey: options.signed ? key : null,
        accepted: {
          get: () => newest,
          set: (_file: string, value: Accepted) => {
            newest = value;
          },
        },
        notBefore: null,
        now: () => Date.parse("2026-11-30T12:00:00Z"),
        fetch: fetchFeed,
        onRefused: (reason) => refused.push(reason),
      },
      { channel: options.updaterChannel ?? null } as never,
      {
        platform: "linux",
        executor: null,
        isUseMultipleRangeRequest: false,
      } as never,
    );
    return { instance, requests, refused };
  }

  const sign = (text: string, file: string, at = "2026-11-30T11:00:00Z") =>
    signManifest({
      manifest: Buffer.from(text),
      file,
      feed: FEED,
      version: "1.4.0",
      issuedAt: new Date(at),
      expiresAt: new Date(Date.parse(at) + 30 * 24 * 60 * 60 * 1000),
      privateKey,
    });

  test("reads the channel file the channel names", async () => {
    const files = {
      "latest-linux.yml": manifest(),
      "beta-linux.yml": manifest(),
    };
    const stable = await provider(files);
    expect(stable.instance.channelFile).toBe("latest-linux.yml");
    expect((await stable.instance.getLatestVersion()).version).toBe("1.4.0");
    // The computed Beta default, and a chosen channel, both read beta*.yml.
    expect(
      (await provider(files, { channel: "beta" })).instance.channelFile,
    ).toBe("beta-linux.yml");
    expect(
      (await provider(files, { updaterChannel: "beta" })).instance.channelFile,
    ).toBe("beta-linux.yml");
  });

  test("loads without the electron package, which downloads its binary", async () => {
    await import("@/desktop/main/updater/feed-provider");
    // The real entry exports the binary's path; another file's mock of
    // `electron` (an object) may share the cache slot.
    const ran = Object.entries(require.cache).some(
      ([path, entry]) =>
        /node_modules[\\/]electron[\\/]index\.js$/.test(path) &&
        typeof entry?.exports === "string",
    );
    expect(ran).toBe(false);
  });

  test("drops the staging id header", async () => {
    const { instance } = await provider({});
    instance.setRequestHeaders({ "x-user-staging-id": "abc", Accept: "*/*" });
    expect(
      (instance as unknown as { requestHeaders: unknown }).requestHeaders,
    ).toEqual({ Accept: "*/*" });
    instance.setRequestHeaders({ "X-User-Staging-Id": "abc" });
    expect(
      (instance as unknown as { requestHeaders: unknown }).requestHeaders,
    ).toBeNull();
  });

  test("caps a manifest while streaming, with or without Content-Length", async () => {
    const { readCapped, FeedRefusedError } = await import(
      "@/desktop/main/updater/feed-provider"
    );
    expect(await readCapped(new Response("abc"), 3)).toEqual(
      new TextEncoder().encode("abc"),
    );
    await expect(readCapped(new Response("abcd"), 3)).rejects.toBeInstanceOf(
      FeedRefusedError,
    );
    // No Content-Length: an endless body stops at the cap.
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(new Uint8Array(1024));
      },
    });
    await expect(
      readCapped(new Response(endless), 4096),
    ).rejects.toBeInstanceOf(FeedRefusedError);
    expect(pulled).toBeLessThan(10);
    await expect(
      readCapped(new Response("x", { status: 404 }), 3),
    ).rejects.toThrow("HTTP 404");
    // Through the provider: refused as too_large, nothing parsed.
    const big = await provider({
      "latest-linux.yml": `${manifest()}#${"x".repeat(300 * 1024)}`,
    });
    await expect(big.instance.getLatestVersion()).rejects.toThrow("too_large");
    expect(big.refused).toEqual(["too_large"]);
  });

  test("refuses a manifest whose files leave the feed's origin", async () => {
    const { instance, refused } = await provider({
      "latest-linux.yml": manifest(
        "https://github.com/docs-plus/editor/releases/download/v1/x.AppImage",
      ),
    });
    await expect(instance.getLatestVersion()).rejects.toThrow("foreign_file");
    expect(refused).toEqual(["foreign_file"]);
  });

  test("Linux with a key: a valid .sig passes, a tampered or replayed one is refused", async () => {
    const text = manifest();
    const good = await provider(
      {
        "latest-linux.yml": text,
        "latest-linux.yml.sig": sign(text, "latest-linux.yml"),
      },
      { signed: true },
    );
    expect((await good.instance.getLatestVersion()).version).toBe("1.4.0");
    expect(good.requests).toEqual([
      "/desktop/latest-linux.yml",
      "/desktop/latest-linux.yml.sig",
    ]);
    const tampered = await provider(
      {
        "latest-linux.yml": text.replace("size: 1", "size: 2"),
        "latest-linux.yml.sig": sign(text, "latest-linux.yml"),
      },
      { signed: true },
    );
    await expect(tampered.instance.getLatestVersion()).rejects.toThrow(
      "digest_mismatch",
    );
    const missing = await provider(
      { "latest-linux.yml": text },
      { signed: true },
    );
    await expect(missing.instance.getLatestVersion()).rejects.toThrow();
    const wrongChannel = await provider(
      {
        "latest-linux.yml": text,
        "latest-linux.yml.sig": sign(text, "beta-linux.yml"),
      },
      { signed: true },
    );
    await expect(wrongChannel.instance.getLatestVersion()).rejects.toThrow(
      "wrong_file",
    );
  });
});

describe("Windows installers are checked against the publisher (#240 re-review)", () => {
  test("a real NsisUpdater refuses an installer signed by someone else", async () => {
    // electron-updater's own module: its package entry would load electron.
    const { NsisUpdater } = await import("electron-updater/out/NsisUpdater");
    const dir = mkdtempSync(join(tmpdir(), "tinydocy-nsis-"));
    const app = {
      version: "1.3.2",
      name: "TinyDocy",
      isPackaged: true,
      appUpdateConfigPath: join(dir, "app-update.yml"),
      userDataPath: dir,
      baseCachePath: dir,
      whenReady: async () => undefined,
      relaunch: () => undefined,
      quit: () => undefined,
      onQuit: () => undefined,
    };
    const updater = new NsisUpdater(undefined, app as never);
    updater.logger = null;
    const asked: string[][] = [];
    updater.verifyUpdateCodeSignature = async (names) => {
      asked.push(names);
      return "signed by CN=Someone Else";
    };
    const internals = updater as unknown as {
      httpExecutor: unknown;
      executeDownload: (options: {
        task: (...args: unknown[]) => Promise<unknown>;
      }) => Promise<unknown>;
      doDownloadUpdate: (options: unknown) => Promise<unknown>;
    };
    internals.httpExecutor = { download: async () => undefined };
    internals.executeDownload = (options) =>
      options.task(join(dir, "setup.exe"), {}, null, async () => undefined);
    const download = () =>
      internals.doDownloadUpdate({
        updateInfoAndProvider: {
          info: { version: "1.4.0", files: [] },
          provider: {
            resolveFiles: () => [
              {
                url: new URL(`${FEED}tinydocy-1.4.0-setup.exe`),
                info: { url: "tinydocy-1.4.0-setup.exe", sha512: "x" },
              },
            ],
          },
        },
        disableDifferentialDownload: true,
        disableWebInstaller: true,
      });
    const dn = "CN=docs.plus, O=docs.plus, L=Berlin, C=DE";
    writeFileSync(
      app.appUpdateConfigPath,
      updateConfigYaml({
        url: new URL(FEED),
        testBuild: false,
        publisherName: dn,
      }),
    );
    updater.updateConfigPath = app.appUpdateConfigPath;
    await expect(download()).rejects.toMatchObject({
      code: "ERR_UPDATER_INVALID_SIGNATURE",
    });
    expect(asked).toEqual([[dn]]);
    // Without a publisher (an unsigned build) nothing is checked, which is
    // why such a build never installs in-app.
    writeFileSync(
      app.appUpdateConfigPath,
      updateConfigYaml({
        url: new URL(FEED),
        testBuild: false,
        publisherName: null,
      }),
    );
    updater.updateConfigPath = app.appUpdateConfigPath;
    await download();
    expect(asked).toHaveLength(1);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe("refusals reach the status (#240 re-review)", () => {
  test("a clock refusal and any other kind; a new check clears it", async () => {
    expect(refusalKind("expired")).toBe("clock");
    expect(refusalKind("from_the_future")).toBe("clock");
    expect(refusalKind("before_build")).toBe("clock");
    expect(refusalKind("bad_signature")).toBe("manifest");
    expect(refusalKind("foreign_file")).toBe("manifest");
    let refuse = true;
    const fake = fakeUpdater({ version: null });
    const { updates } = controller({
      updater: {
        ...fake.port,
        checkForUpdates: async () => {
          if (refuse) {
            updates.noteRefusal("expired");
            throw new Error("refused");
          }
          return { isUpdateAvailable: false, updateInfo: { version: "0.0.0" } };
        },
      },
    });
    await updates.check();
    expect(updates.status()).toMatchObject({
      phase: "error",
      failed: "check",
      refusal: "clock",
    });
    refuse = false;
    await updates.check();
    expect(updates.status()).toMatchObject({
      phase: "up-to-date",
      failed: null,
      refusal: null,
    });
  });
});
