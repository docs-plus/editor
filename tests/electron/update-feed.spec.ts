/**
 * The app against Q11's local update feed (test strategy §1.9; P3.3): a Bun
 * static server on 127.0.0.1 (`scripts/fixtures/local-update-feed.ts`)
 * named by `TINYDOCY_UPDATE_TEST_FEED`. It checks the real main process,
 * electron-updater and Settings › Updates together:
 *
 * - nothing is requested until a check (`TINYDOCY_UPDATE_MANUAL_ONLY=1`
 *   turns the automatic ones off), and only the feed's own paths ever are;
 * - N-1 finds N on its platform's channel file (an unpackaged Linux run
 *   is `manual`: it offers Download update);
 * - a halt (`stagingPercentage: 0`) and a lower version offer nothing;
 * - an unsigned Windows or macOS build offers Download update;
 * - what leaves the feed is refused: a redirect to another origin (the
 *   updater session cancels it), a manifest naming another origin, and on
 *   Linux a manifest whose signature fails;
 * - choosing Beta, which goes through electron-updater's channel setter
 *   (it turns `allowDowngrade` on), reads the beta channel file at once
 *   and still isn't offered the lower version: the reset held.
 *
 * Each check is waited out on main's status (a new request, then a new
 * `checkedAt`), never on text a previous check left on screen.
 *
 * Automatic downloads stay off: an unsigned build can't install (macOS
 * refuses it, S3 row 2d), so downloading and installing N are the
 * pre-release rows on signed builds. The signed Linux manifests, and the
 * halt's withdrawal of a download (with the download itself stubbed), run
 * in `tests/unit/desktop/shell/local-update-feed.test.ts` against the same
 * server.
 */
import { generateKeyPairSync } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { rawPublicKeyBase64 } from "../../desktop/main/updater/manifest-signature";
import type { UpdateStatus } from "../../desktop/shared/update-contract";
import {
  channelFileName,
  type FeedPlatform,
  type LocalFeed,
  startLocalFeed,
  writeRelease,
} from "../../scripts/fixtures/local-update-feed";
import { setStagingPercentage, signFile } from "../../scripts/update-feed";
import { diagnostics, firstPage, type Launched, launch } from "./helpers";

const PLATFORM = process.platform as FeedPlatform;
/**
 * Windows and macOS run as a signed build (`TINYDOCY_UPDATE_TEST_PUBLISHER`
 * and `TINYDOCY_UPDATE_TEST_MAC_TEAM_ID`, the test stand-ins for
 * `TINYDOCY_UPDATE_PUBLISHER_NAME` and `TINYDOCY_UPDATE_MAC_TEAM_ID`); an unpackaged
 * Linux run is neither an AppImage nor a .deb.
 */
const MODE = PLATFORM === "linux" ? "manual" : "in-app";
const SIGNED = {
  TINYDOCY_UPDATE_TEST_PUBLISHER: "CN=TinyDocy Test, O=TinyDocy Test",
  TINYDOCY_UPDATE_TEST_MAC_TEAM_ID: "ABCDE12345",
};
/** What `resolveFeed` reports for that mode. */
const REASON = PLATFORM === "linux" ? "linux_unverified" : "enabled";

let current: Launched | null = null;
let feed: LocalFeed | null = null;
let dir = "";
test.afterEach(async () => {
  const launched = current;
  current = null;
  if (launched && !launched.hasExited())
    await launched.app.close().catch(() => undefined);
  feed?.stop();
  feed = null;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

type Bridge = {
  invoke(
    c: string,
    a: unknown,
  ): Promise<{ ok: boolean; value?: unknown; error?: { code: string } }>;
};

async function openUpdates(launched: Launched, doc: Page): Promise<Page> {
  const opened = launched.app.waitForEvent("window", {
    predicate: (page) => page.url().includes("/settings"),
  });
  await doc.evaluate(() =>
    (window as unknown as { tinydocy: Bridge }).tinydocy.invoke(
      "settings.open",
      { pane: "updates" },
    ),
  );
  const page = await opened;
  await page.getByRole("tablist", { name: "Settings" }).waitFor();
  return page;
}

/**
 * Main's update status, as the Settings window reads it. `update.status`
 * allows 10 calls a second per window (`SETTINGS_LIMITS`), and a few quick
 * checks polled back to back can pass that, so a `rate_limited` answer waits
 * and asks again; any other refusal fails the test.
 */
async function statusOf(settings: Page): Promise<UpdateStatus> {
  for (;;) {
    const result = await settings.evaluate(() =>
      (window as unknown as { tinydocy: Bridge }).tinydocy.invoke(
        "update.status",
        {},
      ),
    );
    if (result.ok) return result.value as UpdateStatus;
    expect(result.error?.code).toBe("rate_limited");
    await settings.waitForTimeout(250);
  }
}

/**
 * Runs `start` (which begins a check) and waits until that check reached
 * the feed and finished: a new request, then a `checkedAt` that moved.
 */
async function checked(
  settings: Page,
  feed: LocalFeed,
  start: () => Promise<unknown>,
): Promise<UpdateStatus> {
  const requests = feed.requests.length;
  const before = (await statusOf(settings)).checkedAt;
  await start();
  await expect.poll(() => feed.requests.length).toBeGreaterThan(requests);
  let last: UpdateStatus | null = null;
  await expect
    .poll(async () => {
      last = await statusOf(settings);
      return last.phase !== "checking" && last.checkedAt !== before;
    })
    .toBe(true);
  return last as unknown as UpdateStatus;
}

test("N-1 finds N on the local feed; a halt and a lower version offer nothing", async () => {
  dir = mkdtempSync(join(tmpdir(), "tinydocy-update-feed-"));
  const names = writeRelease(dir, { version: "99.0.0", platform: PLATFORM });
  const served = startLocalFeed({ dir });
  feed = served;
  const latest = channelFileName("latest", PLATFORM);
  const beta = channelFileName("beta", PLATFORM);
  current = await launch({
    env: {
      TINYDOCY_UPDATE_TEST_FEED: served.url,
      TINYDOCY_UPDATE_MANUAL_ONLY: "1",
      ...SIGNED,
    },
  });
  const launched = current;
  const doc = await firstPage(launched.app);
  const resolved = (await diagnostics(launched.app)).find(
    (event) => event.event === "update_feed_resolved",
  );
  expect(resolved).toMatchObject({ mode: MODE, reason: REASON });

  const settings = await openUpdates(launched, doc);
  // No request before a check.
  expect(served.requests).toEqual([]);
  const auto = settings.getByRole("switch", {
    name: "Download and install updates automatically",
  });
  if (MODE === "in-app") {
    // An unsigned build can't install: keep downloads off.
    await auto.click();
    await expect(auto).not.toBeChecked();
  } else await expect(auto).toBeDisabled();
  const status = settings.locator(".st-status");

  const found = await checked(settings, served, () =>
    settings.getByRole("button", { name: "Check Now" }).click(),
  );
  expect(found).toMatchObject({ phase: "available", available: "99.0.0" });
  await expect(status).toHaveText(
    MODE === "in-app"
      ? "TinyDocy 99.0.0 is available."
      : "TinyDocy 99.0.0 is available. Download it from the website to update.",
  );
  await expect(
    settings.getByRole("button", {
      name: MODE === "in-app" ? "Download and Install" : "Download",
      exact: true,
    }),
  ).toBeVisible();
  expect(served.requests).toEqual([`/feed/${latest}`]);

  const check = () =>
    settings.evaluate(() =>
      (window as unknown as { tinydocy: Bridge }).tinydocy.invoke(
        "update.check",
        {},
      ),
    );

  // Halt: the owner sets stagingPercentage 0 on the feed.
  for (const name of names) {
    const path = join(dir, name);
    writeFileSync(path, setStagingPercentage(readFileSync(path, "utf8"), 0));
  }
  expect(await checked(settings, served, check)).toMatchObject({
    phase: "up-to-date",
    available: null,
  });
  await expect(status).toHaveText(/is up to date\. Checked today at /);

  // A lower version is never offered.
  writeRelease(dir, { version: "0.0.0", platform: PLATFORM });
  expect(await checked(settings, served, check)).toMatchObject({
    phase: "up-to-date",
    available: null,
  });
  expect(served.requests.at(-1)).toBe(`/feed/${latest}`);

  // Choosing Beta goes through the channel setter, which turns
  // allowDowngrade on; it checks beta*.yml (0.0.0 too) at once, and the
  // reset before the check keeps 0.0.0 from being offered.
  const beforeBeta = served.requests.length;
  const afterBeta = await checked(settings, served, () =>
    settings.getByRole("radio", { name: "Beta" }).click(),
  );
  expect(afterBeta).toMatchObject({
    phase: "up-to-date",
    available: null,
    channel: "beta",
    channelChosen: true,
  });
  expect(served.requests.slice(beforeBeta)).toEqual([`/feed/${beta}`]);

  // Only the feed's own paths, ever.
  expect(served.requests.every((path) => path.startsWith("/feed/"))).toBe(true);
  const events = await diagnostics(launched.app);
  expect(events.some((event) => event.event === "update_request_refused")).toBe(
    false,
  );
});

/** One check through main, settled; returns its status. */
async function checkOnce(settings: Page, served: LocalFeed) {
  return checked(settings, served, () =>
    settings.evaluate(() =>
      (window as unknown as { tinydocy: Bridge }).tinydocy.invoke(
        "update.check",
        {},
      ),
    ),
  );
}

test("an unsigned Windows or macOS build checks only (#240 review)", async () => {
  test.skip(PLATFORM === "linux", "Linux depends on the manifest key");
  dir = mkdtempSync(join(tmpdir(), "tinydocy-update-feed-"));
  writeRelease(dir, { version: "99.0.0", platform: PLATFORM });
  const served = startLocalFeed({ dir });
  feed = served;
  current = await launch({
    env: {
      TINYDOCY_UPDATE_TEST_FEED: served.url,
      TINYDOCY_UPDATE_MANUAL_ONLY: "1",
    },
  });
  const launched = current;
  const doc = await firstPage(launched.app);
  expect(
    (await diagnostics(launched.app)).find(
      (event) => event.event === "update_feed_resolved",
    ),
  ).toMatchObject({ mode: "manual", reason: "unsigned" });
  const settings = await openUpdates(launched, doc);
  expect(await checkOnce(settings, served)).toMatchObject({
    mode: "manual",
    phase: "available",
    available: "99.0.0",
  });
  await expect(settings.locator(".st-status")).toHaveText(
    "TinyDocy 99.0.0 is available. Download it from the website to update.",
  );
});

test("what leaves the feed is refused: a redirect, a foreign file, a bad signature", async () => {
  dir = mkdtempSync(join(tmpdir(), "tinydocy-update-feed-"));
  const elsewhereDir = mkdtempSync(join(tmpdir(), "tinydocy-elsewhere-"));
  const names = writeRelease(dir, { version: "99.0.0", platform: PLATFORM });
  writeRelease(elsewhereDir, { version: "99.0.0", platform: PLATFORM });
  const served = startLocalFeed({ dir });
  // Another origin (another port): nothing may ever reach it.
  const elsewhere = startLocalFeed({ dir: elsewhereDir });
  feed = served;
  const latest = channelFileName("latest", PLATFORM);
  // Linux checks every manifest's signature against the test key.
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const pem = privateKey.export({ format: "pem", type: "pkcs8" }).toString();
  current = await launch({
    env: {
      TINYDOCY_UPDATE_TEST_FEED: served.url,
      TINYDOCY_UPDATE_MANUAL_ONLY: "1",
      TINYDOCY_UPDATE_TEST_KEY: rawPublicKeyBase64(publicKey),
      ...SIGNED,
    },
  });
  const launched = current;
  try {
    const doc = await firstPage(launched.app);
    const settings = await openUpdates(launched, doc);
    const refusals = async () =>
      (await diagnostics(launched.app))
        .filter((event) => event.event === "update_manifest_refused")
        .map((event) => event.reason);

    // An unsigned build can't install: keep downloads off.
    await settings.evaluate(() =>
      (window as unknown as { tinydocy: Bridge }).tinydocy.invoke("prefs.set", {
        updates: { auto: false },
      }),
    );

    // The real path first: a signed manifest on the feed is found.
    if (PLATFORM === "linux")
      for (const name of names) signFile(join(dir, name), pem, served.url);
    expect(await checkOnce(settings, served)).toMatchObject({
      phase: "available",
      available: "99.0.0",
    });

    // A redirect off the feed's origin: the updater session cancels it.
    served.redirects.set(latest, `${elsewhere.url}${latest}`);
    expect(await checkOnce(settings, served)).toMatchObject({
      phase: "error",
      failed: "check",
    });
    expect(
      (await diagnostics(launched.app)).some(
        (event) => event.event === "update_request_refused",
      ),
    ).toBe(true);
    served.redirects.clear();

    // A manifest naming a file on another origin.
    const path = join(dir, latest);
    const original = readFileSync(path, "utf8");
    writeFileSync(
      path,
      original.replaceAll(/(url|path): (\S+)/g, `$1: ${elsewhere.url}$2`),
    );
    if (PLATFORM === "linux") signFile(path, pem, served.url);
    expect(await checkOnce(settings, served)).toMatchObject({
      phase: "error",
      failed: "check",
    });
    expect(await refusals()).toContain("foreign_file");

    // Linux: a manifest whose signature isn't the build's key.
    if (PLATFORM === "linux") {
      writeFileSync(path, original);
      const other = generateKeyPairSync("ed25519").privateKey;
      signFile(
        path,
        other.export({ format: "pem", type: "pkcs8" }).toString(),
        served.url,
      );
      expect(await checkOnce(settings, served)).toMatchObject({
        phase: "error",
        failed: "check",
      });
      expect(await refusals()).toContain("bad_signature");
    }

    expect(elsewhere.requests).toEqual([]);
  } finally {
    elsewhere.stop();
    rmSync(elsewhereDir, { recursive: true, force: true });
  }
});
