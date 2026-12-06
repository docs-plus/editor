import { mkdirSync } from "node:fs";

import { expect, type Page, test } from "@playwright/test";

import { expectNoSeriousA11yViolations, setTheme } from "./helpers/a11y";
import { EditorPage } from "./helpers/editor-page";
import { LAZY_CHUNK_TIMEOUT_MS } from "./helpers/lazy-chunk";
import { paletteFocus } from "./helpers/palette";

/**
 * The keyboard shortcut sheet (onboarding design §2.2, OB2): ⌘/ / Ctrl+/
 * or the palette's "Keyboard shortcuts" opens a lazy dialog generated from
 * the action registry and the app keymap. On the sandbox it lists the tab
 * keys, never the desktop window's.
 */

const SHEET = '[data-testid="shortcut-sheet"]';
/** Design-review screenshots (`SHEET_SCREENSHOTS=<dir>`). */
const screens = process.env.SHEET_SCREENSHOTS;

async function open(page: Page): Promise<EditorPage> {
  const editor = new EditorPage(page);
  await editor.goto();
  await editor.waitForSync();
  await page.addStyleTag({
    content: "nextjs-portal { display: none !important; }",
  });
  await editor.focusTitle();
  return editor;
}

async function shot(page: Page, name: string) {
  if (!screens) return;
  mkdirSync(screens, { recursive: true });
  await page.screenshot({ path: `${screens}/${name}.png` });
}

test.describe("Keyboard shortcut sheet", () => {
  test("⌘/ opens it on its filter; the filter narrows and counts; Esc closes", async ({
    page,
  }) => {
    await open(page);
    await page.keyboard.press("ControlOrMeta+Slash");
    const sheet = page.locator(SHEET);
    await expect(sheet).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    await expect(
      sheet.getByRole("heading", { name: "Keyboard shortcuts" }),
    ).toBeVisible();
    const filter = sheet.getByRole("searchbox", { name: "Filter shortcuts" });
    await expect(filter).toBeFocused();
    // Editor rows from the registry, app rows from the keymap (web: tabs).
    for (const group of ["Text", "Lists", "Find", "Markdown you can type"])
      await expect(sheet.getByRole("heading", { name: group })).toBeVisible();
    // ⌘W closes the browser's tab: listed only in the installed app.
    await expect(sheet.getByText("Next tab", { exact: true })).toBeVisible();
    await expect(sheet.getByText("Close tab", { exact: true })).toHaveCount(0);
    await expect(sheet.getByText("New document", { exact: true })).toHaveCount(
      0,
    );
    await shot(page, "shortcut-sheet-light");

    await filter.fill("bold");
    await expect(sheet.getByRole("status")).toHaveText(/^\d+ shortcuts?$/);
    await expect(
      sheet.locator("dt", { hasText: "Bold" }).first(),
    ).toBeVisible();
    await expect(sheet.locator("dt", { hasText: "Italic" })).toHaveCount(0);
    await filter.fill("nothing like this");
    await expect(sheet).toContainText("No shortcuts match");
    await expect(sheet.getByRole("status")).toHaveText("0 shortcuts");

    await page.keyboard.press("Escape");
    await expect(sheet).toHaveCount(0);
  });

  test("the palette's Keyboard shortcuts opens it", async ({ page }) => {
    await open(page);
    await page.keyboard.press("Alt+Slash");
    const input = page.getByPlaceholder("Search actions…");
    await expect(input).toBeFocused(paletteFocus);
    await input.fill("keyboard shortcuts");
    await page.getByRole("option", { name: /Keyboard shortcuts/ }).click();
    await expect(page.locator(SHEET)).toBeVisible({
      timeout: LAZY_CHUNK_TIMEOUT_MS,
    });
  });

  test("dark, phone width and no serious axe findings", async ({ page }) => {
    await setTheme(page, "dark");
    await open(page);
    await page.keyboard.press("ControlOrMeta+Slash");
    await expect(page.locator(SHEET)).toBeVisible({
      timeout: LAZY_CHUNK_TIMEOUT_MS,
    });
    await expectNoSeriousA11yViolations(page, [SHEET]);
    await shot(page, "shortcut-sheet-dark");
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator(SHEET)).toBeVisible();
    await shot(page, "shortcut-sheet-dark-390");
  });

  test("light at phone width", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await open(page);
    await page.keyboard.press("ControlOrMeta+Slash");
    await expect(page.locator(SHEET)).toBeVisible({
      timeout: LAZY_CHUNK_TIMEOUT_MS,
    });
    await expectNoSeriousA11yViolations(page, [SHEET]);
    await shot(page, "shortcut-sheet-light-390");
  });
});
