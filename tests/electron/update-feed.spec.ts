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
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import type { UpdateStatus } from "../../desktop/shared/update-contract";
import {
  channelFileName,
  type FeedPlatform,
  type LocalFeed,
  startLocalFeed,
  writeRelease,
} from "../../scripts/fixtures/local-update-feed";
import { setStagingPercentage } from "../../scripts/update-feed";
import { diagnostics, firstPage, type Launched, launch } from "./helpers";

const PLATFORM = process.platform as FeedPlatform;
/** An unpackaged Linux run is neither an AppImage nor a .deb. */
const MODE = PLATFORM === "linux" ? "manual" : "in-app";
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
  invoke(c: string, a: unknown): Promise<{ ok: boolean; value?: unknown }>;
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

/** Main's update status, as the Settings window reads it. */
const statusOf = (settings: Page) =>
  settings.evaluate(async () => {
    const result = await (
      window as unknown as { tinydocy: Bridge }
    ).tinydocy.invoke("update.status", {});
    return result.value as UpdateStatus;
  });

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
