/**
 * Where updates come from, and whether this run may ask at all (P3.3;
 * plan §7 "Updates", §8.3, risk K8). Electron-free, so a unit test drives
 * every row.
 *
 * - The feed is a **generic** electron-updater feed on the owner's host,
 *   set at build time (`TINYDOCY_UPDATE_FEED_URL`, `desktop/build/build.ts`).
 *   It is never GitHub: electron-updater's GitHub provider would read this
 *   repo's web `v*` releases, so a GitHub host is refused outright.
 * - **No check in dev or tests**: an unpackaged run, and every test-flavor
 *   build, stays `off` unless a test names its own feed
 *   (`TINYDOCY_UPDATE_TEST_FEED`, test flavor only), which may be
 *   `http://127.0.0.1`.
 * - **Windows and macOS** install in-app only from a **signed** build:
 *   one built with `TINYDOCY_UPDATE_PUBLISHER_NAME`, the signing
 *   certificate's subject. Windows then checks each downloaded installer's
 *   Authenticode signature against that name (electron-updater's
 *   `publisherName`; without it nothing is checked), and Squirrel.Mac
 *   refuses an update to an unsigned app anyway (spike S3 row 2d). An
 *   unsigned build (every Gate 2 build) checks only and offers **Download
 *   update** (#240 review).
 * - **Linux** installs in-app only from an AppImage whose manifest is
 *   signed (the build carries the public key). A `.deb` (pending the
 *   owner's polkit check), any other Linux build, or a build without the
 *   key checks only and offers **Download update** (UX §5.7).
 */
import { MAX_UPDATE_FEED_URL_LENGTH } from "../../shared/limits";
import type { UpdateMode } from "../../shared/update-contract";

/** Hosts that must never serve updates (K8: GitHub Releases hold web tags). */
const FORBIDDEN_HOSTS = [
  "github.com",
  "githubusercontent.com",
  "github.io",
  "githubassets.com",
];

export function isForbiddenFeedHost(host: string): boolean {
  const name = host.toLowerCase().replace(/\.$/, "");
  return FORBIDDEN_HOSTS.some(
    (forbidden) => name === forbidden || name.endsWith(`.${forbidden}`),
  );
}

const LOOPBACK = new Set(["127.0.0.1", "[::1]", "localhost"]);

/**
 * The feed URL, normalised to end in "/", or null when it can't be used:
 * `https:` only (a test feed may be `http:` on loopback), no credentials,
 * no query or fragment, never a GitHub host.
 */
export function parseFeedUrl(
  raw: string | undefined,
  options: { allowLoopbackHttp: boolean },
): URL | null {
  const value = raw?.trim();
  if (!value || value.length > MAX_UPDATE_FEED_URL_LENGTH) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  const loopbackHttp =
    options.allowLoopbackHttp &&
    url.protocol === "http:" &&
    LOOPBACK.has(url.hostname);
  if (url.protocol !== "https:" && !loopbackHttp) return null;
  if (url.username || url.password || url.search || url.hash) return null;
  if (isForbiddenFeedHost(url.hostname)) return null;
  if (!url.pathname.endsWith("/")) url.pathname += "/";
  return url;
}

export type LinuxFormat = "appimage" | "deb" | "other";

export type FeedInputs = {
  platform: NodeJS.Platform;
  /** `app.isPackaged`. */
  packaged: boolean;
  /** The test flavor (`testHooks !== null`). */
  testBuild: boolean;
  /** The build's feed (`TINYDOCY_UPDATE_FEED_URL`). */
  buildFeed: string | undefined;
  /** A test's own feed (`TINYDOCY_UPDATE_TEST_FEED`, test flavor only). */
  testFeed: string | undefined;
  /** The Ed25519 key Linux manifests are checked with, if the build has one. */
  hasManifestKey: boolean;
  /**
   * The signing certificate's subject (`TINYDOCY_UPDATE_PUBLISHER_NAME`):
   * a signed Windows or macOS build. Null for an unsigned one.
   */
  publisherName: string | null;
  linuxFormat: LinuxFormat;
};

export type FeedConfig = {
  mode: UpdateMode;
  /** Null exactly when `mode` is `off`. */
  url: URL | null;
  /** Why it is off, for diagnostics. */
  reason:
    | "dev"
    | "test_without_feed"
    | "no_feed"
    | "bad_feed"
    | "enabled"
    | "unsigned"
    | "linux_unverified";
};

export function resolveFeed(inputs: FeedInputs): FeedConfig {
  let url: URL | null;
  if (inputs.testBuild) {
    // A test build never asks the real feed (installer smokes included).
    if (!inputs.testFeed?.trim())
      return { mode: "off", url: null, reason: "test_without_feed" };
    url = parseFeedUrl(inputs.testFeed, { allowLoopbackHttp: true });
  } else {
    if (!inputs.packaged) return { mode: "off", url: null, reason: "dev" };
    if (!inputs.buildFeed?.trim())
      return { mode: "off", url: null, reason: "no_feed" };
    url = parseFeedUrl(inputs.buildFeed, { allowLoopbackHttp: false });
  }
  if (!url) return { mode: "off", url: null, reason: "bad_feed" };
  if (inputs.platform !== "linux")
    return inputs.publisherName
      ? { mode: "in-app", url, reason: "enabled" }
      : { mode: "manual", url, reason: "unsigned" };
  if (inputs.linuxFormat === "appimage" && inputs.hasManifestKey)
    return { mode: "in-app", url, reason: "enabled" };
  return { mode: "manual", url, reason: "linux_unverified" };
}

/**
 * A publisher name the build may carry: the certificate subject's common
 * name or organisation, printable, at most 200 characters.
 */
export function parsePublisherName(raw: string | undefined): string | null {
  const value = raw?.trim() ?? "";
  return /^[\x20-\x7e]{1,200}$/.test(value) ? value : null;
}

/**
 * Electron-builder writes `resources/package-type` for a `.deb`; an
 * AppImage sets `APPIMAGE`. Anything else (an unpacked folder) is "other".
 */
export function linuxFormat(
  packageType: string | null,
  appImage: string | undefined,
): LinuxFormat {
  if (packageType?.trim() === "deb") return "deb";
  if (appImage) return "appimage";
  return "other";
}

/**
 * The `app-update.yml` main writes for electron-updater: its cache
 * folder's name and, on a signed build, the publisher every downloaded
 * Windows installer's Authenticode signature must name (NsisUpdater checks
 * nothing without it). JSON strings are valid YAML scalars.
 */
export function updateConfigYaml(options: {
  url: URL;
  testBuild: boolean;
  publisherName: string | null;
}): string {
  return [
    "provider: generic",
    `url: ${JSON.stringify(options.url.href)}`,
    `updaterCacheDirName: ${options.testBuild ? "tinydocy-updater-test" : "tinydocy-updater"}`,
    ...(options.publisherName
      ? ["publisherName:", `  - ${JSON.stringify(options.publisherName)}`]
      : []),
    "",
  ].join("\n");
}
