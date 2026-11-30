/**
 * Settings › Updates and the update menu items (P3.3; UX §5.7, preferences
 * rows 22–23). A test build without `TINYDOCY_UPDATE_TEST_FEED` never
 * checks for updates (plan P3.3: no check in dev or tests), so here the
 * updater is off; the other states are drawn by sending the window
 * `update.changed`, as main does, for the design-review screenshots
 * (`DESIGN_SHOTS=<dir>`). The local-feed flow is `update-feed.spec.ts`.
 */
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import type { UpdateStatus } from "../../desktop/shared/update-contract";
import { diagnostics, firstPage, type Launched, launch, ROOT } from "./helpers";

const RESULTS = join(ROOT, "test-results-electron");

let current: Launched | null = null;
test.afterEach(async () => {
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  await launched.app.close().catch(() => undefined);
});

async function shot(page: Page, name: string): Promise<void> {
  const path = join(RESULTS, `${name}.png`);
  mkdirSync(RESULTS, { recursive: true });
  await page.screenshot({ path });
  const design = process.env.DESIGN_SHOTS;
  if (design) {
    mkdirSync(design, { recursive: true });
    copyFileSync(path, join(design, `${name}.png`));
  }
}

/** Check for Updates… from the menu, as a person would. */
async function checkForUpdates(launched: Launched): Promise<Page> {
  const opened = launched.app.waitForEvent("window", {
    predicate: (page) => page.url().includes("/settings"),
  });
  await launched.app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById("update.check")?.click();
  });
  const page = await opened;
  await page.getByRole("tablist", { name: "Settings" }).waitFor();
  return page;
}

/** Sends the Settings window a status, as main's updater does. */
async function showStatus(launched: Launched, status: UpdateStatus) {
  await launched.app.evaluate(({ BrowserWindow }, next) => {
    for (const window of BrowserWindow.getAllWindows())
      if (window.webContents.getURL().includes("/settings"))
        window.webContents.send("update.changed", next);
  }, status);
}

test("a test build never checks; Check for Updates… opens Settings › Updates", async () => {
  current = await launch();
  const launched = current;
  await firstPage(launched.app);
  const settings = await checkForUpdates(launched);
  await expect(settings).toHaveTitle("Updates");
  await expect(settings.getByRole("tab", { name: "Updates" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  await expect(settings.locator(".st-status")).toHaveText(
    /^TinyDocy \S+\. This copy doesn't check for updates\.$/,
  );
  await expect(
    settings.getByRole("switch", {
      name: "Download and install updates automatically",
    }),
  ).toBeChecked();
  const events = await diagnostics(launched.app);
  expect(
    events.find((event) => event.event === "update_feed_resolved"),
  ).toMatchObject({ mode: "off", reason: "test_without_feed" });
  expect(events.some((event) => event.event.startsWith("update_check"))).toBe(
    false,
  );
  // The channel is computed until chosen; choosing stores it.
  await settings.getByRole("radio", { name: "Beta" }).click();
  await expect
    .poll(() =>
      settings.evaluate(async () => {
        const result = await (
          window as unknown as {
            tinydocy: {
              invoke(
                c: string,
                a: unknown,
              ): Promise<{ ok: boolean; value: { updates: unknown } }>;
            };
          }
        ).tinydocy.invoke("prefs.get", {});
        return result.value.updates;
      }),
    )
    .toEqual({ auto: true, channel: "beta" });
});

test("Updates pane states, light and dark (design review)", async () => {
  current = await launch();
  const launched = current;
  await firstPage(launched.app);
  const settings = await checkForUpdates(launched);
  const base: UpdateStatus = {
    mode: "in-app",
    phase: "up-to-date",
    version: "1.3.2",
    available: null,
    percent: null,
    checkedAt: Date.now(),
    channel: "stable",
    channelChosen: false,
    failed: null,
    refusal: null,
    archNote: null,
  };
  const states: Array<[string, UpdateStatus]> = [
    ["up-to-date", base],
    [
      "downloading",
      { ...base, phase: "downloading", available: "1.4.0", percent: 45 },
    ],
    ["ready", { ...base, phase: "downloaded", available: "1.4.0" }],
    [
      "manual",
      { ...base, mode: "manual", phase: "available", available: "1.4.0" },
    ],
    ["rosetta", { ...base, archNote: "rosetta" }],
    [
      "error-clock",
      { ...base, phase: "error", failed: "check", refusal: "clock" },
    ],
  ];
  for (const theme of ["light", "dark"] as const) {
    await settings.evaluate(
      (appearance) =>
        (
          window as unknown as {
            tinydocy: { invoke(c: string, a: unknown): Promise<unknown> };
          }
        ).tinydocy.invoke("prefs.set", { appearance }),
      theme,
    );
    for (const [name, status] of states) {
      await showStatus(launched, status);
      await expect(settings.locator(".st-status")).not.toHaveText("…");
      await shot(settings, `updates-${name}-${theme}`);
    }
  }
  await showStatus(launched, states[2][1]);
  await expect(
    settings.getByRole("button", { name: "Restart Now" }),
  ).toBeVisible();
  await showStatus(launched, states[3][1]);
  await expect(
    settings.getByRole("button", { name: "Download" }),
  ).toBeVisible();
  await expect(
    settings.getByRole("switch", {
      name: "Download and install updates automatically",
    }),
  ).toBeDisabled();
  // A check that keeps failing has a way out, and the clock hint.
  await showStatus(launched, states[5][1]);
  await expect(
    settings.getByRole("button", { name: "Download from Website" }),
  ).toBeVisible();
  await expect(
    settings.getByText("check that your computer's date and time are right"),
  ).toBeVisible();
});
