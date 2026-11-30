/**
 * The phone target-size audit (phones and tablets design §5.3, §9.2, PR
 * M28): every visible control on a phone is at least 44 × 44 CSS px. Runs
 * in the `mobile` project (Pixel 7, Chromium, every PR) and `mobile-webkit`
 * (iPhone 15, nightly), at each project's own device size.
 *
 * `KNOWN_SMALL` lists today's exceptions by surface, each a follow-up: a
 * new small control fails the audit, and so does fixing a listed one
 * (remove it from the list).
 */
import { expect, type Page, test } from "@playwright/test";

import { openToolbarTestDoc } from "../helpers/a11y";
import { type SmallTarget, smallTargets } from "../helpers/touch";

/**
 * Surface → the controls below 44 px today, by name pattern (§5.3
 * follow-ups: the sandbox's tab strip and status strip predate the phone
 * rules). Every small control must match one, and every pattern must
 * still match one, so a fix has to remove its line.
 */
const KNOWN_SMALL: Record<string, readonly RegExp[]> = {
  "editor page": [
    // Tab strip: tabs 33 px tall, their close button 18 px, and the strip's
    // New tab, Close all tabs and Recently closed buttons (36 × 37).
    /^Playground$/,
    /^Untitled$/,
    /^Close Untitled$/,
    /^New tab/,
    /^Close all tabs$/,
    /^Recently closed$/,
    // Status strip: the identity chip (20 px tall), Discord and GitHub
    // (28 px) and the Privacy link (16 px tall).
    /^Edit identity: /,
    /^Discord community$/,
    /^Source on GitHub$/,
    /^Privacy$/,
  ],
  "Aa sheet": [],
  "Insert sheet": [],
};

/**
 * Small controls only some platforms show, so their absence proves
 * nothing: the status strip's Install button (iOS gets the Add to Home
 * Screen hint; Chromium only once `beforeinstallprompt` fires), 28 px.
 */
const PLATFORM_SMALL: readonly RegExp[] = [/^Install TinyDocy$/];

async function openDoc(page: Page) {
  expect(
    await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
  ).toBe(true);
  await openToolbarTestDoc(page);
  await expect(page.locator("[data-mobile-bar]")).toBeVisible();
  // Next's dev indicator is not the app's.
  await page.addStyleTag({
    content: "nextjs-portal { display: none !important; }",
  });
}

async function audit(page: Page, surface: string, scope: string) {
  const small = await smallTargets(page, scope);
  const known = KNOWN_SMALL[surface] ?? [];
  const label = (t: SmallTarget) => `${t.name} ${t.width}×${t.height}`;
  const unknown = small.filter(
    (t) => ![...known, ...PLATFORM_SMALL].some((re) => re.test(t.name)),
  );
  expect(unknown.map(label), `${surface}: new controls under 44 px`).toEqual(
    [],
  );
  const fixed = known.filter((re) => !small.some((t) => re.test(t.name)));
  expect(
    fixed.map(String),
    `${surface}: now 44 px; remove from KNOWN_SMALL`,
  ).toEqual([]);
}

test("the editor page: tab strip, status strip and phone bar", async ({
  page,
}) => {
  await openDoc(page);
  await audit(page, "editor page", "body");
});

test("the Aa sheet", async ({ page }) => {
  await openDoc(page);
  await page
    .locator("[data-mobile-bar]")
    .getByRole("button", { name: "Text format" })
    .tap();
  const sheet = page.getByRole("dialog", { name: "Text format" });
  await expect(sheet).toBeVisible();
  await sheet.getByRole("button", { name: "Heading 1" }).waitFor();
  await audit(page, "Aa sheet", '[role="dialog"]');
});

test("the Insert sheet", async ({ page }) => {
  await openDoc(page);
  await page
    .locator("[data-mobile-bar]")
    .getByRole("button", { name: "Insert" })
    .tap();
  const sheet = page.getByRole("dialog", { name: /Insert/ });
  await expect(sheet).toBeVisible();
  await audit(page, "Insert sheet", '[role="dialog"]');
});
