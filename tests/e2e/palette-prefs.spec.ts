import { expect, type Page, test } from "@playwright/test";

import { EditorPage } from "./helpers/editor-page";
import { paletteFocus } from "./helpers/palette";

/*
 * The palette's preferences (preferences design §4.5): every page and view
 * preference is reachable from Alt+/ (`lib/editor-actions/prefs-actions.ts`),
 * applies at once and changes nothing in the document.
 *
 * `PAGE_UI_SHOTS_DIR=<dir>` also saves the design-review screenshots.
 */

const SHOTS = process.env.PAGE_UI_SHOTS_DIR;
const PALETTE = "[data-command-palette]";
const html = (page: Page) => page.locator("html");

async function open(page: Page, { dark = false } = {}) {
  await page.addInitScript((dark) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("tinydocy-look", "new");
    localStorage.setItem("tinydocy-theme", dark ? "dark" : "light");
  }, dark);
  const editor = new EditorPage(page);
  await editor.goto();
  await editor.waitForSync();
  await page.addStyleTag({
    content: "nextjs-portal { display: none !important; }",
  });
  await page.locator(".tiptap").first().click();
  return editor;
}

async function search(page: Page, query: string) {
  await page.keyboard.press("Alt+Slash");
  await expect(page.getByPlaceholder("Search actions…")).toBeFocused(
    paletteFocus,
  );
  await page.keyboard.type(query);
}

/** Runs the first match of `query`, which must be the row named `name`. */
async function run(page: Page, query: string, name: string) {
  await search(page, query);
  await expect(
    page.locator(`${PALETTE} [cmdk-item][data-selected="true"]`),
  ).toContainText(name);
  await page.keyboard.press("Enter");
  await expect(page.locator(PALETTE)).toHaveCount(0);
}

test.describe("palette: page and view preferences", () => {
  test("each knob applies at once and the document stays unchanged", async ({
    page,
  }) => {
    const editor = await open(page);
    const before = await editor.getEditorJSON();

    await run(page, "page width wide", "Page width: Wide");
    await expect(html(page)).toHaveAttribute("data-page-width", "wide");
    await run(page, "larger text", "Larger text");
    await expect(html(page)).toHaveAttribute("data-text-size", "18");
    await expect(page.locator("[data-status-pill]")).toContainText(
      "Text size 18 px",
    );
    await run(page, "page style compact", "Page style: Compact");
    await expect(html(page)).toHaveAttribute("data-page-style", "compact");
    await run(page, "font serif", "Font: Serif (Source Serif)");
    await expect(html(page)).toHaveAttribute("data-page-font", "serif");
    await run(page, "spacing relaxed", "Spacing: Relaxed");
    await expect(html(page)).toHaveAttribute("data-spacing", "relaxed");
    await run(page, "letter spacing wider", "Letter spacing: Wider");
    await expect(html(page)).toHaveAttribute("data-letters", "wider");
    await run(page, "check spelling", "Check spelling while typing");
    await expect(html(page)).toHaveAttribute("spellcheck", "false");
    await run(page, "increase contrast", "Increase contrast");
    await expect(html(page)).toHaveAttribute("data-contrast", "more");
    await run(page, "appearance dark", "Appearance: Dark");
    await expect(html(page)).toHaveClass(/\bdark\b/);

    expect(await editor.getEditorJSON()).toEqual(before);
    // Kept across a reload: each wrote through the prefs store.
    await page.reload();
    await new EditorPage(page).waitForSync();
    await expect(html(page)).toHaveAttribute("data-page-style", "compact");
    await expect(html(page)).toHaveAttribute("data-page-font", "serif");
  });

  test("the choice in effect is marked current", async ({ page }) => {
    await open(page);
    await search(page, "page width");
    const row = page.locator(
      `${PALETTE} [cmdk-item][data-action-id="prefs.pageWidth"]`,
    );
    await expect(row.filter({ hasText: "Standard" })).toContainText(
      ", current",
    );
    await expect(row.filter({ hasText: "Wide" })).not.toContainText(
      ", current",
    );
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/palette-width.png` });
    await page.keyboard.press("Escape");
  });

  test("reading mode, then Page settings opens the Page sheet", async ({
    page,
  }) => {
    await open(page);
    await run(page, "reading mode", "Reading mode");
    await expect(html(page)).toHaveAttribute("data-reading", "");
    // The toolbar is hidden, so the Page controls open as a sheet.
    await page.locator(".tiptap").first().click();
    await run(page, "page settings", "Page settings");
    await expect(page.getByRole("dialog", { name: "Page" })).toBeVisible();
  });

  test("Page settings opens the popover beside ⋯", async ({ page }) => {
    await open(page);
    await run(page, "page settings", "Page settings");
    const dialog = page.getByRole("dialog", { name: "Page" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("radio", { name: "Wide" }).click();
    await expect(html(page)).toHaveAttribute("data-page-width", "wide");
  });

  test("design-review screenshots", async ({ browser }) => {
    test.skip(!SHOTS, "PAGE_UI_SHOTS_DIR is not set");
    for (const dark of [false, true])
      for (const width of [1280, 390]) {
        const context = await browser.newContext({
          viewport: { width, height: 844 },
          colorScheme: dark ? "dark" : "light",
          baseURL: test.info().project.use.baseURL,
          serviceWorkers: "block",
        });
        const page = await context.newPage();
        await open(page, { dark });
        await search(page, "page");
        await page.waitForTimeout(200);
        await page.screenshot({
          path: `${SHOTS}/palette-page-${dark ? "dark" : "light"}-${width}.png`,
        });
        await context.close();
      }
  });
});
