/**
 * My documents installed (phones and tablets §3.1–§3.3, §9.2, PR M23), on a
 * production build like the rest of the `pwa` project. Standalone is
 * detected from `display-mode: standalone`, which a Home Screen app
 * matches; Playwright can't add to a Home Screen, so the media query is
 * stood in for. Needs a build with `NEXT_PUBLIC_LIBRARY=1` (and, without
 * `LIBRARY_HOST`, `LIBRARY_ALLOW_SHARED_ORIGIN=1`); against a build with
 * the library off it skips.
 */
import { expect, type Page, test } from "@playwright/test";

const IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";

test.use({
  userAgent: IPHONE,
  viewport: { width: 390, height: 844 },
  isMobile: true,
  hasTouch: true,
  // The library's own page; the worker is the sandbox's concern.
  serviceWorkers: "block",
});

async function openLibrary(page: Page): Promise<void> {
  await page.goto("/library");
  const off = page.getByText("My documents is turned off", { exact: false });
  const on = page.locator(".lw-shell, .lw-first-run");
  await expect(off.or(on).first()).toBeVisible({ timeout: 30_000 });
  test.skip(await off.isVisible(), "this build has the library off");
}

test("a Safari tab gets the install-first card, the installed app doesn't", async ({
  page,
}) => {
  await openLibrary(page);
  await expect(page.locator('[data-problem="ios_first_run"]')).toBeVisible();

  await page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (query: string) =>
      query.includes("display-mode: standalone")
        ? ({ ...real(query), matches: true, media: query } as MediaQueryList)
        : real(query);
  });
  await page.reload();
  await expect(
    page.locator('[data-problem="installed_safari_empty"]'),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('[data-problem="ios_first_run"]')).toHaveCount(0);
});

test("My documents installs as its own app, not the sandbox", async ({
  page,
  request,
}) => {
  await openLibrary(page);
  const href = await page
    .locator('link[rel="manifest"]')
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  // One manifest, the library's.
  expect(href).toEqual(["/library.webmanifest"]);
  const response = await request.get("/library.webmanifest");
  expect(response.ok()).toBe(true);
  const manifest = await response.json();
  expect(manifest.name).toBe("My documents");
  expect(manifest.id).toBe("/library");
  expect(manifest.start_url).toBe("/library");
  expect(manifest.scope).toBe("/library");
  expect(manifest.display).toBe("standalone");
  // No orientation lock (phones and tablets §8).
  expect(manifest.orientation).toBeUndefined();
  // The sandbox's install identity stays frozen at "/".
  const sandbox = await (await request.get("/manifest.webmanifest")).json();
  expect(sandbox.id).toBe("/");
  expect(sandbox.name).not.toBe("My documents");
});
