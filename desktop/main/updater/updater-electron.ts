/**
 * electron-updater, set up for TinyDocy's feed (P3.3). Main calls
 * {@link createUpdates} once, after `ready`; everything that decides
 * anything lives in the Electron-free modules beside this one.
 *
 * - The feed comes from `feed-config.ts`: `off` constructs no updater at
 *   all, so a dev run or a test without a test feed never reaches the
 *   network.
 * - electron-updater reads its download-cache folder name from an
 *   `app-update.yml`; main writes its own into `userData` and points the
 *   updater at it, so the feed URL lives in one place (the build) and an
 *   unpackaged test run works the same way.
 * - The updater's network session may reach the feed's origin only:
 *   anything else, a redirect included, is cancelled (K8).
 */
import type { KeyObject } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { app, type Session, session } from "electron";
import { type AppUpdater, autoUpdater } from "electron-updater";

import type { UpdatePrefs } from "../../shared/prefs-contract";
import {
  type ArchNote,
  defaultChannel,
  type UpdateChannel,
  type UpdateStatus,
} from "../../shared/update-contract";
import { diagnostics } from "../diagnostics";
import { testHooks } from "../test-hooks";
import { linuxFormat, resolveFeed } from "./feed-config";
import {
  FeedProvider,
  type FeedProviderOptions,
  type IssuedAtStore,
} from "./feed-provider";
import { publicKeyFromBase64 } from "./manifest-signature";
import {
  UPDATER_CHANNEL,
  UpdateController,
  type UpdaterPort,
} from "./update-controller";

/** Set by `desktop/build/build.ts` (`define`); empty in a dev run. */
const BUILD_FEED = process.env.TINYDOCY_UPDATE_FEED_URL;
const BUILD_KEY = process.env.TINYDOCY_UPDATE_PUBLIC_KEY;

/** electron-updater's own session partition (`electronHttpExecutor.ts`). */
const UPDATER_PARTITION = "electron-updater";
const CONFIG_FILE = "update-config.yml";
const STATE_FILE = "update-feed.json";

function readPackageType(): string | null {
  try {
    return readFileSync(join(process.resourcesPath, "package-type"), "utf8");
  } catch {
    return null;
  }
}

function archNote(): ArchNote {
  if (!app.runningUnderARM64Translation) return null;
  if (process.platform === "darwin") return "rosetta";
  if (process.platform === "win32") return "windows-arm";
  return null;
}

/** The newest manifest issue time per channel file, in `userData`. */
function issuedAtStore(path: string): IssuedAtStore {
  let state: Record<string, number> = {};
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof raw === "object" && raw !== null && !Array.isArray(raw))
      for (const [file, value] of Object.entries(raw))
        if (typeof value === "number" && Number.isFinite(value))
          state[file] = value;
  } catch {
    state = {};
  }
  return {
    get: (file) => state[file] ?? null,
    set: (file, issuedAt) => {
      if ((state[file] ?? 0) >= issuedAt) return;
      state = { ...state, [file]: issuedAt };
      try {
        writeFileSync(path, JSON.stringify(state));
      } catch {
        diagnostics.log("update_state_write_failed");
      }
    },
  };
}

/** Cancels every request of the updater's session that leaves the feed. */
function confineSession(updaterSession: Session, origin: string): void {
  updaterSession.webRequest.onBeforeRequest((details, callback) => {
    let allowed = false;
    try {
      allowed = new URL(details.url).origin === origin;
    } catch {
      allowed = false;
    }
    if (!allowed) diagnostics.log("update_request_refused");
    callback({ cancel: !allowed });
  });
}

function port(updater: AppUpdater): UpdaterPort {
  return {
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
    downloadUpdate: () => updater.downloadUpdate(),
    quitAndInstall: (isSilent, isForceRunAfter) =>
      updater.quitAndInstall(isSilent, isForceRunAfter),
    onProgress: (listener) => {
      updater.on("download-progress", (progress) => listener(progress.percent));
    },
  };
}

/** electron-updater, pointed at the feed through {@link FeedProvider}. */
function setUp(
  url: URL,
  options: {
    testBuild: boolean;
    version: string;
    chosen: UpdateChannel | null;
    publicKey: KeyObject | null;
  },
): AppUpdater {
  const updater = autoUpdater;
  updater.logger = null;
  updater.autoDownload = false;
  const userData = app.getPath("userData");
  const configPath = join(userData, CONFIG_FILE);
  // electron-updater reads its cache folder's name from here; the URL is
  // the provider's below.
  writeFileSync(
    configPath,
    [
      "provider: generic",
      `url: ${url.href}`,
      `updaterCacheDirName: ${options.testBuild ? "tinydocy-updater-test" : "tinydocy-updater"}`,
      "",
    ].join("\n"),
  );
  updater.updateConfigPath = configPath;
  // An unpackaged test run (a test feed) must still check.
  if (!app.isPackaged) updater.forceDevUpdateConfig = true;
  // The same options electron-updater opens its partition with.
  confineSession(
    session.fromPartition(UPDATER_PARTITION, { cache: false }),
    url.origin,
  );
  const providerOptions: FeedProviderOptions = {
    provider: "custom",
    updateProvider: FeedProvider,
    url: url.href,
    // The computed default: a `-beta.N` build reads `beta*.yml` without
    // the channel setter (which would turn allowDowngrade on).
    channel:
      options.chosen === null
        ? UPDATER_CHANNEL[defaultChannel(options.version)]
        : null,
    publicKey: options.publicKey,
    issuedAt: issuedAtStore(join(userData, STATE_FILE)),
    now: () => Date.now(),
    onRefused: (reason) =>
      diagnostics.log("update_manifest_refused", { reason }),
  };
  updater.setFeedURL(
    providerOptions as unknown as Parameters<AppUpdater["setFeedURL"]>[0],
  );
  return updater;
}

export function createUpdates(options: {
  prefs: () => UpdatePrefs;
  broadcast: (status: UpdateStatus) => void;
  onReady: (version: string) => void;
  quit: () => void;
}): UpdateController {
  const version = app.getVersion();
  const testBuild = testHooks !== null && testHooks !== undefined;
  const publicKey = publicKeyFromBase64(
    testBuild ? testHooks?.updateTestKey : BUILD_KEY,
  );
  const feed = resolveFeed({
    platform: process.platform,
    packaged: app.isPackaged,
    testBuild,
    buildFeed: BUILD_FEED,
    testFeed: testHooks?.updateTestFeed,
    hasManifestKey: publicKey !== null,
    linuxFormat: linuxFormat(readPackageType(), process.env.APPIMAGE),
  });
  diagnostics.log("update_feed_resolved", {
    mode: feed.mode,
    reason: feed.reason,
  });

  let updater: AppUpdater | null = null;
  let mode = feed.mode;
  if (feed.url) {
    try {
      updater = setUp(feed.url, {
        testBuild,
        version,
        chosen: options.prefs().channel,
        publicKey: process.platform === "linux" ? publicKey : null,
      });
    } catch {
      // A userData folder it can't write: no updates this run, never a
      // failed start.
      diagnostics.log("update_setup_failed");
      updater = null;
      mode = "off";
    }
  }

  return new UpdateController({
    mode,
    updater: updater ? port(updater) : null,
    version,
    platform: process.platform,
    archNote: archNote(),
    prefs: options.prefs,
    now: () => Date.now(),
    setTimer: (ms, run) => {
      const timer = setTimeout(run, ms);
      timer.unref?.();
      return { cancel: () => clearTimeout(timer) };
    },
    broadcast: options.broadcast,
    onReady: options.onReady,
    quit: options.quit,
    log: (event, fields) => diagnostics.log(event, fields),
  });
}
