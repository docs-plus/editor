import { existsSync } from "node:fs";
import { dirname } from "node:path";

import { expect, type Page, type TestInfo, test } from "@playwright/test";

import { PAGE_STYLE_IDS, PAGE_WIDTHS } from "@/lib/prefs/schema";

import type { Look } from "./helpers/look";
import {
  freezePage,
  type PixelTheme,
  preparePixelPage,
} from "./helpers/page-fixture";

/**
 * Stored visual baselines (test strategy §1.8, Q9): Linux Chromium only,
 * because rendering differs by OS, fonts and hardware, so baselines are
 * made where they are compared. 20 images (the cap is 40):
 *
 * - **classic**: the previous look's page (a browser that kept it), light
 *   and dark, desktop and phone (the document card), pixel-identical
 *   (`maxDiffPixels: 0`).
 * - **page matrix**: every page style at every width, light, desktop
 *   (`threshold: 0.2`, `maxDiffPixels: 50`).
 *
 * Baselines come from the `update-snapshots` workflow (Actions → Update
 * visual baselines → Run workflow): it runs this spec on ubuntu-24.04
 * with `--update-snapshots=all` and uploads the PNGs as an artifact, which
 * the author commits into `visual-baselines.spec.ts-snapshots/` and names
 * in the PR. Only a checkout without that folder skips; with it, a missing
 * image fails. A Playwright bump needs a baseline refresh. See
 * tests/TESTING.md.
 */

const UPDATING = () =>
  ["all", "changed", "missing"].includes(test.info().config.updateSnapshots);

/**
 * `VISUAL_BASELINES_ANY_OS=1` runs it on another OS to check the spec's
 * mechanics (it writes `-chromium-darwin` images there: never commit them).
 */
const ANY_OS = process.env.VISUAL_BASELINES_ANY_OS === "1";

/**
 * Skips (with the reason) off Chromium, when not on Linux or when the
 * baseline isn't committed.
 */
function baselineOrSkip(testInfo: TestInfo, name: string) {
  // The firefox project runs the chromium suite; its pixels are Gecko's.
  test.skip(
    // A project spreading `devices[...]` sets only `defaultBrowserType`.
    (testInfo.project.use.browserName ??
      testInfo.project.use.defaultBrowserType) !== "chromium",
    "Linux Chromium baselines: compared in Chromium only",
  );
  test.skip(
    process.platform !== "linux" && !ANY_OS,
    "Linux Chromium baselines: compared on Linux only",
  );
  // Only a missing snapshot folder skips (a checkout without baselines);
  // with the folder present, a missing image fails, so a baseline can't
  // quietly stop protecting anything.
  const folder = dirname(testInfo.snapshotPath(name, { kind: "screenshot" }));
  test.skip(
    !existsSync(folder) && !UPDATING(),
    `no baselines folder: run the update-snapshots workflow (${name})`,
  );
}

/**
 * The part of the document card a reader sees. On a phone the tab strip's
 * title and the floating bottom bars settle a few frames late, so phone
 * shots compare the document itself (as page-classic-pixel.spec.ts does).
 */
function visibleContent(page: Page) {
  return page.evaluate(() => {
    const content = document.querySelector(".document-editor-content");
    const wrapper = document.querySelector(".document-editor-wrapper");
    if (!content || !wrapper) throw new Error("no editor card on the page");
    const a = content.getBoundingClientRect();
    const b = wrapper.getBoundingClientRect();
    const x = Math.floor(Math.max(a.left, b.left, 0));
    const y = Math.floor(Math.max(a.top, b.top, 0));
    const right = Math.min(a.right, b.right, window.innerWidth);
    const bottom = Math.min(a.bottom, b.bottom, window.innerHeight);
    return { x, y, width: Math.ceil(right) - x, height: Math.ceil(bottom) - y };
  });
}

async function openFixture(
  page: Page,
  theme: PixelTheme,
  viewport: { width: number; height: number },
  look: Look = "classic",
) {
  await page.setViewportSize(viewport);
  await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
  await preparePixelPage(page, test.info().project.use.baseURL as string, {
    theme,
    look,
  });
}

test.describe("visual baselines: classic page", () => {
  for (const theme of ["light", "dark"] as const) {
    for (const [label, viewport] of [
      ["desktop", { width: 1280, height: 900 }],
      ["phone", { width: 375, height: 812 }],
    ] as const) {
      const name = `classic-${theme}-${label}.png`;
      test(`${theme}, ${label}`, async ({ page }, testInfo) => {
        baselineOrSkip(testInfo, name);
        await openFixture(page, theme, viewport);
        // The phone bar mounts a moment after the page; the status strip
        // floats over the card above it. Shoot once it's there, as the
        // baseline was (a shot before it differs by ~2,500 pixels).
        if (label === "phone")
          await expect(page.locator("[data-mobile-bar]")).toBeVisible();
        await expect(page).toHaveScreenshot(name, {
          animations: "disabled",
          caret: "hide",
          maxDiffPixels: 0,
          ...(label === "phone" ? { clip: await visibleContent(page) } : {}),
        });
      });
    }
  }
});

test.describe("visual baselines: page style and width matrix", () => {
  for (const style of PAGE_STYLE_IDS) {
    for (const width of PAGE_WIDTHS) {
      const name = `page-${style}-${width}.png`;
      test(`${style}, ${width}`, async ({ page }, testInfo) => {
        baselineOrSkip(testInfo, name);
        // The new look (not `classic`), with the style and width chosen.
        await page.addInitScript(
          ({ style, width }) => {
            localStorage.setItem(
              "tinydocy-ui",
              JSON.stringify({
                v: 1,
                slots: {
                  page: { last: { style, width }, recent: [] },
                },
              }),
            );
          },
          { style, width },
        );
        await openFixture(page, "light", { width: 1280, height: 900 }, "new");
        // The prefs runtime has applied the stored page (the width shows
        // as an attribute only where it differs from the style's own).
        await page.waitForFunction(
          (style) =>
            window.__tinydocyPrefs !== undefined &&
            document.documentElement.dataset.pageStyle === style,
          style,
        );
        await freezePage(page);
        await expect(page).toHaveScreenshot(name, {
          animations: "disabled",
          caret: "hide",
          threshold: 0.2,
          maxDiffPixels: 50,
        });
      });
    }
  }
});
