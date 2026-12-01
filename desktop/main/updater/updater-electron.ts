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
import {
  linuxFormat,
  parseMacTeamId,
  parsePublisherName,
  resolveFeed,
  updateConfigYaml,
} from "./feed-config";
import {
  type AcceptedStore,
  FeedProvider,
  type FeedProviderOptions,
} from "./feed-provider";
import { type Accepted, publicKeyFromBase64 } from "./manifest-signature";
import {
  UPDATER_CHANNEL,
  UpdateController,
  type UpdaterPort,
} from "./update-controller";

/** Set by `desktop/build/build.ts` (`define`); empty in a dev run. */
const BUILD_FEED = process.env.TINYDOCY_UPDATE_FEED_URL;
const BUILD_KEY = process.env.TINYDOCY_UPDATE_PUBLIC_KEY;
/** The signing certificate's subject: set only on a build that is signed. */
const BUILD_PUBLISHER = process.env.TINYDOCY_UPDATE_PUBLISHER_NAME;
const BUILD_MAC_TEAM_ID = process.env.TINYDOCY_UPDATE_MAC_TEAM_ID;
const BUILD_TIME = process.env.TINYDOCY_BUILD_TIME;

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

/** The newest manifest accepted per channel file, in `userData`. */
function acceptedStore(path: string): AcceptedStore {
  let state: Record<string, Accepted> = {};
  try {
    const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
    if (typeof raw === "object" && raw !== null && !Array.isArray(raw))
      for (const [file, value] of Object.entries(raw)) {
        const entry = value as Partial<Accepted> | null;
        if (
          typeof entry?.issuedAt === "number" &&
          Number.isFinite(entry.issuedAt) &&
          typeof entry.sha512 === "string"
        )
          state[file] = { issuedAt: entry.issuedAt, sha512: entry.sha512 };
      }
  } catch {
    state = {};
  }
  return {
    get: (file) => state[file] ?? null,
    set: (file, accepted) => {
      const current = state[file];
      if (
        current &&
        current.issuedAt === accepted.issuedAt &&
        current.sha512 === accepted.sha512
      )
        return;
      state = { ...state, [file]: accepted };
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
    /** Check-only: Linux without a verified install path. */
    manual: boolean;
    version: string;
    chosen: UpdateChannel | null;
    publicKey: KeyObject | null;
    publisherName: string | null;
    onRefused: (reason: string) => void;
  },
): AppUpdater {
  const updater = autoUpdater;
  updater.logger = null;
  updater.autoDownload = false;
  const userData = app.getPath("userData");
  const configPath = join(userData, CONFIG_FILE);
  // Its cache folder's name, and the Windows publisher (feed-config.ts).
  writeFileSync(
    configPath,
    updateConfigYaml({
      url,
      testBuild: options.testBuild,
      publisherName: options.publisherName,
    }),
  );
  updater.updateConfigPath = configPath;
  // electron-updater's Linux updater checks nothing without `APPIMAGE`
  // (an unpacked folder, CI's linux-unpacked test build). Force it on for
  // an unpackaged run, a test build (its feed is a test's own) and the
  // check-only `manual` mode, which never downloads.
  if (!app.isPackaged || options.testBuild || options.manual)
    updater.forceDevUpdateConfig = true;
  // The same options electron-updater opens its partition with.
  const updaterSession = session.fromPartition(UPDATER_PARTITION, {
    cache: false,
  });
  confineSession(updaterSession, url.origin);
  const builtAt = Date.parse(BUILD_TIME ?? "");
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
    accepted: acceptedStore(join(userData, STATE_FILE)),
    notBefore: Number.isFinite(builtAt) ? builtAt : null,
    now: () => Date.now(),
    // The updater's own session: confined to the feed's origin above.
    fetch: (target) => updaterSession.fetch(target.href, { cache: "no-store" }),
    onRefused: (reason) => {
      diagnostics.log("update_manifest_refused", { reason });
      options.onRefused(reason);
    },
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
  const publisherName = parsePublisherName(
    testBuild ? testHooks?.updateTestPublisher : BUILD_PUBLISHER,
  );
  const feed = resolveFeed({
    platform: process.platform,
    packaged: app.isPackaged,
    testBuild,
    buildFeed: BUILD_FEED,
    testFeed: testHooks?.updateTestFeed,
    hasManifestKey: publicKey !== null,
    publisherName,
    macTeamId: parseMacTeamId(
      testBuild ? testHooks?.updateTestMacTeamId : BUILD_MAC_TEAM_ID,
    ),
    linuxFormat: linuxFormat(readPackageType(), process.env.APPIMAGE),
  });
  diagnostics.log("update_feed_resolved", {
    mode: feed.mode,
    reason: feed.reason,
  });

  let updater: AppUpdater | null = null;
  let mode = feed.mode;
  // Set below; the provider reports refusals to it during a check.
  let controller: UpdateController | null = null;
  if (feed.url) {
    try {
      updater = setUp(feed.url, {
        testBuild,
        manual: feed.mode === "manual",
        version,
        chosen: options.prefs().channel,
        publicKey: process.platform === "linux" ? publicKey : null,
        publisherName,
        onRefused: (reason) => controller?.noteRefusal(reason),
      });
    } catch {
      // A userData folder it can't write: no updates this run, never a
      // failed start.
      diagnostics.log("update_setup_failed");
      updater = null;
      mode = "off";
    }
  }

  controller = new UpdateController({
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
  return controller;
}
