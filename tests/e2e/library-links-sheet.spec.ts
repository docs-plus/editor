/**
 * The link card as a phone sheet (LK4, search-linking §4.5a Phone) on the
 * library harness's links view, on a 390px touch screen: a real long-press
 * (CDP touch events) opens the sheet with every action as a row, the page
 * behind it is inert, a Not available sheet never focuses Remove Link, a
 * plain tap still shows the preview, and a mouse hold opens no sheet.
 */
import { expect, type Locator, type Page, test } from "@playwright/test";

test.use({ viewport: { width: 390, height: 760 }, hasTouch: true });

const editor = (page: Page) => page.locator(".h-editor .ProseMirror");
const linkTo = (page: Page, text: string) =>
  editor(page).locator("a", { hasText: text }).first();
const sheet = (page: Page) => page.locator(".doc-link-sheet");

async function longPress(page: Page, target: Locator) {
  await target.scrollIntoViewIfNeeded();
  // The first line box: a wrapped link's bounding box centre can fall
  // between its lines, on the paragraph.
  const point = await target.evaluate((el) => {
    const rect = el.getClientRects()[0];
    if (!rect) throw new Error("no line box");
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [point],
  });
  await page.waitForTimeout(700);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
  await cdp.detach();
}

const rows = (page: Page) =>
  sheet(page)
    .locator(".doc-link-sheet-row")
    .evaluateAll((buttons) => buttons.map((b) => b.textContent));

test.beforeEach(async ({ page }) => {
  await page.goto("/?view=links");
  await expect(editor(page)).toBeVisible();
});

test("a long-press opens the sheet with every action, the page inert", async ({
  page,
}) => {
  await longPress(page, linkTo(page, "Old plan"));
  await expect(sheet(page)).toBeVisible();
  await expect(sheet(page)).toHaveRole("dialog");
  await expect(sheet(page)).toHaveAttribute("aria-modal", "true");
  await expect(sheet(page)).toHaveAccessibleName("Old plan");
  await expect(sheet(page)).toContainText("In Trash");
  await expect(sheet(page)).not.toContainText(/tinydocy:|[0-9a-f]{32}/);
  expect(await rows(page)).toEqual([
    "Open",
    "Copy Link",
    "Open in New Tab",
    "Restore",
    "Remove Link",
  ]);
  await expect(sheet(page).getByRole("group")).toHaveAccessibleName(
    "Link actions",
  );
  // No preview popover alongside it, and the page is inert.
  await expect(page.locator(".doc-link-preview")).toHaveCount(0);
  await expect(page.locator(".h-app")).toHaveJSProperty("inert", true);
  await expect(
    sheet(page).getByRole("button", { name: "Open", exact: true }),
  ).toBeFocused();

  await sheet(page).getByRole("button", { name: "Restore" }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.locator(".h-app")).toHaveJSProperty("inert", false);
  await expect(
    linkTo(page, "Old plan").locator(".doc-link-icon"),
  ).toHaveAttribute("data-link-state", "resolves");
});

test("Open in the sheet follows the link", async ({ page }) => {
  await longPress(page, linkTo(page, "Q4 budget"));
  await sheet(page).getByRole("button", { name: "Open", exact: true }).click();
  await expect(page.getByTestId("last-open")).toHaveText("d-budget current");
});

test("a not-available sheet focuses itself, never Remove Link; Esc returns to the editor", async ({
  page,
}) => {
  await longPress(page, linkTo(page, "Someone else's"));
  await expect(sheet(page)).toBeVisible();
  await expect(sheet(page)).toContainText(
    "This document isn't on this device.",
  );
  expect(await rows(page)).toEqual(["Remove Link"]);
  await expect(sheet(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  await expect(editor(page)).toBeFocused();
});

test("Remove Link in the sheet keeps the text", async ({ page }) => {
  await longPress(page, linkTo(page, "Someone else's"));
  await sheet(page).getByRole("button", { name: "Remove Link" }).click();
  await expect(
    editor(page).locator("a", { hasText: "Someone else's" }),
  ).toHaveCount(0);
  await expect(editor(page)).toContainText("Someone else's");
});

test("a tap still shows the preview; a mouse hold opens no sheet", async ({
  page,
}) => {
  await linkTo(page, "Q4 budget").tap();
  await expect(page.locator(".doc-link-preview")).toHaveCount(1);
  await expect(sheet(page)).toHaveCount(0);
  await page.locator(".h-main").click({ position: { x: 5, y: 5 } });

  const box = await linkTo(page, "Old plan").boundingBox();
  if (!box) throw new Error("no link box");
  await page.mouse.move(box.x + 10, box.y + box.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(700);
  await page.mouse.up();
  await expect(sheet(page)).toHaveCount(0);
});
