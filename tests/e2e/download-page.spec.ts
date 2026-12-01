import { mkdirSync } from "node:fs";

import { expect, type Page, test } from "@playwright/test";

import { expectNoSeriousA11yViolations } from "./helpers/a11y";

/**
 * `/download` (OB4 = Q16, brand design §4.2). Behind
 * `NEXT_PUBLIC_PRODUCT_PAGES`: with it off (CI's default) the route is a
 * 404. With it on and `DESKTOP_RELEASE_PATH` at
 * `tests/fixtures/desktop-release.sample.json`, the page is checked in
 * full: the neutral server hero, detection per OS, the downloads table,
 * the copy buttons and axe in both themes. `DOWNLOAD_SCREENSHOTS=<dir>`
 * saves the design shots.
 */

const MAC_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const WINDOWS_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const IPHONE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

const screens = process.env.DOWNLOAD_SCREENSHOTS;
async function shot(page: Page, name: string) {
  if (!screens) return;
  mkdirSync(screens, { recursive: true });
  await page.screenshot({ path: `${screens}/${name}.png`, fullPage: true });
}

/** Whether this server has the product pages on. */
async function productPages(page: Page): Promise<boolean> {
  const response = await page.request.get("/download");
  return response.status() === 200;
}

test.describe("/download", () => {
  test("is a 404 while the product pages are off", async ({ page }) => {
    test.skip(await productPages(page), "product pages are on here");
    const response = await page.goto("/download");
    expect(response?.status()).toBe(404);
  });

  test.describe("with the product pages on", () => {
    test.beforeEach(async ({ page }) => {
      test.skip(
        !(await productPages(page)),
        "NEXT_PUBLIC_PRODUCT_PAGES is off",
      );
    });

    test("without JavaScript: a neutral hero, every build, checksums", async ({
      browser,
    }) => {
      const context = await browser.newContext({ javaScriptEnabled: false });
      const page = await context.newPage();
      await page.goto("/download");
      await expect(
        page.getByRole("heading", {
          level: 1,
          name: "Your documents, on your computer.",
        }),
      ).toBeVisible();
      for (const os of ["Mac", "Windows", "Linux"])
        await expect(
          page
            .getByRole("link", { name: new RegExp(`^Download for ${os},`) })
            .first(),
        ).toBeVisible();
      const table = page.getByRole("table").filter({ hasText: "SHA-256" });
      await expect(table.getByRole("row")).toHaveCount(6);
      await expect(
        table.getByRole("link", {
          name: "Download for Mac, Apple Silicon, DMG, 149 MB",
        }),
      ).toBeVisible();
      await expect(
        page.getByText(
          /Official downloads come only from .+ and releases\.example\.test\./,
        ),
      ).toBeVisible();
      await expect(page.getByText("Beta", { exact: true })).toBeVisible();
      await context.close();
    });

    test("detects macOS (Apple Silicon by default, Intel offered)", async ({
      browser,
    }) => {
      const context = await browser.newContext({ userAgent: MAC_UA });
      // Safari: no userAgentData, so no architecture either.
      await context.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, "userAgentData", {
          get: () => undefined,
        });
      });
      const page = await context.newPage();
      await page.goto("/download");
      const hero = page.locator('.dl-hero-actions[data-detected="mac"]');
      await expect(hero).toBeVisible();
      await expect(
        hero.getByRole("link", {
          name: "Download for Mac, Apple Silicon, DMG, 149 MB",
        }),
      ).toHaveText("Download for Mac");
      await expect(
        hero.getByText("Intel Mac? Download for Intel"),
      ).toBeVisible();
      await expect(
        hero.getByText("Other platforms and versions"),
      ).toBeVisible();
      await shot(page, "download-mac-light");
      await context.close();
    });

    test("Chromium's architecture picks the Intel build on an Intel Mac", async ({
      browser,
    }) => {
      const context = await browser.newContext({ userAgent: MAC_UA });
      await context.addInitScript(() => {
        Object.defineProperty(Navigator.prototype, "userAgentData", {
          get: () => ({
            platform: "macOS",
            getHighEntropyValues: async () => ({ architecture: "x86" }),
          }),
        });
      });
      const page = await context.newPage();
      await page.goto("/download");
      await expect(
        page
          .locator('.dl-hero-actions[data-detected="mac"]')
          .getByRole("link", { name: "Download for Mac, Intel, DMG, 153 MB" }),
      ).toHaveText("Download for Mac");
      await context.close();
    });

    test("detects Windows, and sends phones to My documents", async ({
      browser,
    }) => {
      const windows = await browser.newContext({ userAgent: WINDOWS_UA });
      const page = await windows.newPage();
      await page.goto("/download");
      await expect(
        page
          .locator('.dl-hero-actions[data-detected="windows"]')
          .getByRole("link", {
            name: /^Download for Windows, x64, EXE/,
          }),
      ).toBeVisible();
      await windows.close();

      const phone = await browser.newContext({
        userAgent: IPHONE_UA,
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
      });
      const mobile = await phone.newPage();
      await mobile.goto("/download");
      await expect(
        mobile.getByText(
          "TinyDocy runs on Mac, Windows and Linux. On this device, use",
        ),
      ).toBeVisible();
      await phone.close();
    });

    test("Copy puts the checksum on the clipboard and says Copied", async ({
      page,
    }) => {
      // The site's Permissions-Policy blocks clipboard reads: record writes.
      await page.addInitScript(() => {
        const written: string[] = [];
        (window as unknown as { __written: string[] }).__written = written;
        Object.defineProperty(navigator, "clipboard", {
          value: {
            writeText: async (text: string) => {
              written.push(text);
            },
          },
        });
      });
      await page.goto("/download");
      await page
        .getByRole("button", {
          name: "Copy SHA-256 for TinyDocy-0.4.0-beta.2-arm64.dmg",
        })
        .click();
      await expect(
        page.getByRole("status").filter({ hasText: "Copied" }),
      ).toHaveCount(1);
      expect(
        await page.evaluate(
          () => (window as unknown as { __written: string[] }).__written,
        ),
      ).toEqual([
        "3b7d4bdfa2f2ef94d6b4c0c3e1e8a9f2b5c0d7e6a1f4c3b2a9d8e7f6c5b4a392",
      ]);
    });

    test("axe in both themes, at 1280 and 390 px", async ({ page }) => {
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto("/download");
      await expectNoSeriousA11yViolations(page, [".site-page"]);
      await shot(page, "download-light-1280");
      await page.emulateMedia({ colorScheme: "dark" });
      await page.evaluate(() => document.documentElement.classList.add("dark"));
      await expectNoSeriousA11yViolations(page, [".site-page"]);
      await shot(page, "download-dark-1280");
      await page.setViewportSize({ width: 390, height: 844 });
      await shot(page, "download-dark-390");
      await page.emulateMedia({ colorScheme: "light" });
      await page.evaluate(() =>
        document.documentElement.classList.remove("dark"),
      );
      await expectNoSeriousA11yViolations(page, [".site-page"]);
      await shot(page, "download-light-390");
    });
  });
});
