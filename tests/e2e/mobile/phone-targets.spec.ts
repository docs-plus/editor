/**
 * The phone target-size audit (phones and tablets design §5.3, §9.2, PR
 * M28): every visible control on a phone is at least 44 × 44 CSS px. Runs
 * in the `mobile` project (Pixel 7, Chromium, every PR) and `mobile-webkit`
 * (iPhone 15, nightly), at each project's own device size.
 *
 * `KNOWN_SMALL` lists today's exceptions by region, each a follow-up: a
 * new small control fails the audit, and so does fixing a listed one
 * (remove it from the list).
 */
import { expect, type Page, test } from "@playwright/test";

import { openToolbarTestDoc } from "../helpers/a11y";
import { type SmallTarget, smallTargets } from "../helpers/touch";

/** The sandbox's tab strip and status strip (the identity chip's corner). */
const TAB_STRIP = ".tab-bar";
const STATUS_STRIP = "[data-collab-status]";

/**
 * The controls below 44 px today, by region and name pattern (§5.3
 * follow-ups: the sandbox's tab strip and status strip predate the phone
 * rules). A pattern exempts only its own region. Every small control in a
 * region must match one of its patterns, and every pattern must still
 * match one, so a fix has to remove its line.
 */
const KNOWN_SMALL: Record<string, readonly RegExp[]> = {
  // Tabs 33 px tall, their close button 18 px, and the strip's New tab,
  // Close all tabs and Recently closed buttons (36 × 37).
  [TAB_STRIP]: [
    /^Playground$/,
    /^Untitled$/,
    /^Close Untitled$/,
    /^New tab/,
    /^Close all tabs$/,
    /^Recently closed$/,
    // W5's Public place chip (28 px, library builds only): the strip is
    // 38 px tall, so it can't reach 44 px here; M21 (the library on
    // phones) moves it out of the strip on phones and removes this line.
    /^Public$/,
  ],
  // The identity chip (20 px tall), Discord and GitHub (28 px) and the
  // Privacy link (16 px tall).
  [STATUS_STRIP]: [
    /^Edit identity: /,
    /^Discord community$/,
    /^Source on GitHub$/,
    /^Privacy$/,
  ],
};

/**
 * Small controls only some platforms show, so their absence proves
 * nothing, by region: the status strip's Install button (iOS gets the Add
 * to Home Screen hint; Chromium only once `beforeinstallprompt` fires),
 * 28 px, and the tab strip's Public chip (library builds only).
 */
const PLATFORM_SMALL: Record<string, readonly RegExp[]> = {
  [STATUS_STRIP]: [/^Install TinyDocy$/],
  // W5's Public chip (28 px tall) shows only with `NEXT_PUBLIC_LIBRARY=1`,
  // as CI runs; a follow-up with the rest of the tab strip.
  [TAB_STRIP]: [/^Public$/],
};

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

/**
 * Audits `scope` (a region, or the page less `exclude`) against the
 * region's known small controls.
 */
async function audit(page: Page, scope: string, exclude = ".tiptap") {
  const small = await smallTargets(page, scope, { exclude });
  const known = KNOWN_SMALL[scope] ?? [];
  const allowed = [...known, ...(PLATFORM_SMALL[scope] ?? [])];
  const label = (t: SmallTarget) => `${t.name} ${t.width}×${t.height}`;
  const unknown = small.filter((t) => !allowed.some((re) => re.test(t.name)));
  expect(unknown.map(label), `${scope}: new controls under 44 px`).toEqual([]);
  const fixed = known.filter((re) => !small.some((t) => re.test(t.name)));
  expect(
    fixed.map(String),
    `${scope}: now 44 px; remove from KNOWN_SMALL`,
  ).toEqual([]);
}

test("the editor page: tab strip, status strip and phone bar", async ({
  page,
}) => {
  await openDoc(page);
  await audit(page, TAB_STRIP);
  await audit(page, STATUS_STRIP);
  // Everything else on the page (the phone bar among it), no exceptions.
  await audit(page, "body", `.tiptap, ${TAB_STRIP}, ${STATUS_STRIP}`);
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
  await audit(page, '[role="dialog"]');
});

test("the Insert sheet", async ({ page }) => {
  await openDoc(page);
  await page
    .locator("[data-mobile-bar]")
    .getByRole("button", { name: "Insert" })
    .tap();
  const sheet = page.getByRole("dialog", { name: /Insert/ });
  await expect(sheet).toBeVisible();
  await audit(page, '[role="dialog"]');
});
