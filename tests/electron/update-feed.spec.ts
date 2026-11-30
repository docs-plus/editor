/**
 * The app against Q11's local update feed (test strategy §1.9; P3.3): a Bun
 * static server on 127.0.0.1 (`scripts/fixtures/local-update-feed.ts`)
 * named by `TINYDOCY_UPDATE_TEST_FEED`. It checks the real main process,
 * electron-updater and Settings › Updates together:
 *
 * - nothing is requested until a check (the first automatic one waits a
 *   minute), and only the feed's own paths ever are;
 * - N-1 finds N on its platform's channel file (an unpackaged Linux run
 *   is `manual`: it offers Download update);
 * - a halt (`stagingPercentage: 0`) and a lower version offer nothing;
 * - choosing Beta reads the beta channel file at once.
 *
 * Automatic downloads stay off: an unsigned build can't install (macOS
 * refuses it, S3 row 2d), so installing N is the pre-release row on signed
 * builds. The download itself, the halt's withdrawal and the signed Linux
 * manifests run in `tests/unit/desktop/shell/local-update-feed.test.ts`
 * against the same server.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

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

test("N-1 finds N on the local feed; a halt and a lower version offer nothing", async () => {
  dir = mkdtempSync(join(tmpdir(), "tinydocy-update-feed-"));
  const names = writeRelease(dir, { version: "99.0.0", platform: PLATFORM });
  feed = startLocalFeed({ dir });
  const latest = channelFileName("latest", PLATFORM);
  const beta = channelFileName("beta", PLATFORM);
  current = await launch({ env: { TINYDOCY_UPDATE_TEST_FEED: feed.url } });
  const launched = current;
  const doc = await firstPage(launched.app);
  const resolved = (await diagnostics(launched.app)).find(
    (event) => event.event === "update_feed_resolved",
  );
  expect(resolved).toMatchObject({ mode: MODE, reason: "enabled" });

  const settings = await openUpdates(launched, doc);
  // No request before a check: the first automatic one waits a minute.
  expect(feed.requests).toEqual([]);
  const auto = settings.getByRole("switch", {
    name: "Download and install updates automatically",
  });
  if (MODE === "in-app") {
    // An unsigned build can't install: keep downloads off.
    await auto.click();
    await expect(auto).not.toBeChecked();
  } else await expect(auto).toBeDisabled();
  const status = settings.locator(".st-status");

  await settings.getByRole("button", { name: "Check Now" }).click();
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
  expect(feed.requests).toEqual([`/feed/${latest}`]);

  // Halt: the owner sets stagingPercentage 0 on the feed.
  for (const name of names) {
    const path = join(dir, name);
    writeFileSync(path, setStagingPercentage(readFileSync(path, "utf8"), 0));
  }
  // The pane's one button follows the status: Check Now is back only once
  // the check above settled, so ask main directly.
  const check = () =>
    settings.evaluate(() =>
      (window as unknown as { tinydocy: Bridge }).tinydocy.invoke(
        "update.check",
        {},
      ),
    );
  await check();
  await expect(status).toHaveText(/is up to date\. Checked today at /);

  // A lower version is never offered (allowDowngrade stays off).
  writeRelease(dir, { version: "0.0.0", platform: PLATFORM });
  await check();
  await expect(status).toHaveText(/is up to date\./);

  // Choosing Beta stores it and checks the beta channel file at once.
  const before = feed.requests.length;
  await settings.getByRole("radio", { name: "Beta" }).click();
  await expect
    .poll(() => feed?.requests.slice(before))
    .toContain(`/feed/${beta}`);
  await expect(status).toHaveText(/is up to date\./);

  // Only the feed's own paths, ever.
  expect(feed.requests.every((path) => path.startsWith("/feed/"))).toBe(true);
  const events = await diagnostics(launched.app);
  expect(events.some((event) => event.event === "update_request_refused")).toBe(
    false,
  );
});
