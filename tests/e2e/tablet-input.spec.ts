/**
 * Tablets with a trackpad or a hardware keyboard (phones and tablets design
 * §5.10, PR M27), dark behind `NEXT_PUBLIC_TABLET_INPUT=1`: on a touch-first
 * device, a mouse or trackpad hover shows tooltips and a finger never does;
 * shortcut glyphs in menus appear only after a key press with ⌘, Ctrl or
 * Alt. Skipped unless the dev server was started with the flag.
 */
import { expect, type Page, test } from "@playwright/test";

import { openToolbarTestDoc, setTheme } from "./helpers/a11y";

const TABLET = { width: 1024, height: 768 };
const SCREENS = process.env.TABLET_INPUT_SCREENS_DIR;

test.use({ hasTouch: true, viewport: TABLET });

const row = (page: Page) =>
  page.locator('[role="toolbar"][data-variant="fixed"]');
const tooltip = (page: Page) =>
  page.locator('[data-slot="tooltip-content"]').first();
const more = (page: Page) =>
  row(page).getByRole("button", { name: "More formatting" });
const glyphs = (page: Page) =>
  page.locator('[role="menu"] [data-slot="dropdown-menu-shortcut"]');

async function openDoc(page: Page) {
  await openToolbarTestDoc(page);
  expect(
    await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
  ).toBe(true);
  // A mouse move: the listener marks it, when the flag is on.
  await page.mouse.move(5, 300);
  await page.mouse.move(10, 310);
  const on = await page.evaluate(() =>
    document.documentElement.hasAttribute("data-pointer"),
  );
  test.skip(!on, "needs NEXT_PUBLIC_TABLET_INPUT=1");
}

async function hoverBold(page: Page) {
  const bold = row(page).getByRole("button", { name: "Bold" });
  const box = await bold.boundingBox();
  if (!box) throw new Error("Bold not laid out");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, {
    steps: 4,
  });
}

test("a trackpad hover shows the tooltip; a finger doesn't", async ({
  page,
}) => {
  await openDoc(page);
  await expect(page.locator("html")).toHaveAttribute("data-pointer", "mouse");
  await hoverBold(page);
  await expect(tooltip(page)).toBeVisible();
  await expect(tooltip(page)).toContainText("Bold");

  // A finger on the page: the next tooltip (any) stays hidden.
  await page.locator(".tiptap").tap();
  await expect(page.locator("html")).toHaveAttribute("data-pointer", "touch");
  await row(page).getByRole("button", { name: "Italic" }).tap();
  await expect(
    page.locator('[data-slot="tooltip-content"]:visible'),
  ).toHaveCount(0);
});

test("shortcut glyphs show only after a hardware key press with a modifier", async ({
  page,
}) => {
  await openDoc(page);
  await more(page).tap();
  // The first open waits for the menu chunk (compiled on demand by
  // `next dev`).
  await expect(page.getByRole("menu")).toBeVisible({ timeout: 15_000 });
  expect(await glyphs(page).count()).toBeGreaterThan(0);
  await expect(
    page.locator('[role="menu"] [data-slot="dropdown-menu-shortcut"]:visible'),
  ).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();

  // Typing alone is no proof of a hardware keyboard.
  await page.locator(".tiptap").tap();
  await page.keyboard.type("x");
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-hardware-keyboard",
    "",
  );
  await page.keyboard.press("ControlOrMeta+b");
  await expect(page.locator("html")).toHaveAttribute(
    "data-hardware-keyboard",
    "",
  );
  await more(page).tap();
  await expect(page.getByRole("menu")).toBeVisible();
  await expect(glyphs(page).first()).toBeVisible();
});

for (const theme of ["light", "dark"] as const) {
  test(`screenshots: trackpad tooltip and glyphs on a touch tablet (${theme})`, async ({
    page,
  }) => {
    test.skip(!SCREENS, "set TABLET_INPUT_SCREENS_DIR");
    await setTheme(page, theme);
    await openDoc(page);
    await hoverBold(page);
    await expect(tooltip(page)).toBeVisible();
    await page.screenshot({
      path: `${SCREENS}/tablet-1024-tooltip-${theme}.png`,
    });
    await page.locator(".tiptap").tap();
    await page.keyboard.press("ControlOrMeta+b");
    await more(page).tap();
    await expect(glyphs(page).first()).toBeVisible();
    await page
      .getByRole("menu")
      .evaluate((el) =>
        Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)),
      );
    await page.screenshot({
      path: `${SCREENS}/tablet-1024-glyphs-${theme}.png`,
    });
  });
}
