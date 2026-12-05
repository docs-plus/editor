import { expect, type Page, test } from "@playwright/test";

import { EditorPage } from "./helpers/editor-page";
import { getPlaywrightModifierKey } from "./helpers/playwright-modifier-key";

/** A key whose `key` and `code` differ needs CDP's raw key events. */
const PERSIAN_LAYOUT_CDP = "a Persian layout's key is CDP input: Chromium";

/**
 * ⌘⇧F (Ctrl+Shift+F off macOS) pressed on a Persian layout, where the F key
 * types "ب": a real key event, so `event.key` is not a Latin letter.
 */

async function pressFilterKeyOnPersianLayout(page: Page) {
  const mac = getPlaywrightModifierKey() === "Meta";
  const cdp = await page.context().newCDPSession(page);
  const event = {
    key: "ب",
    code: "KeyF",
    windowsVirtualKeyCode: 70,
    // CDP modifiers: Ctrl 2, Meta 4, Shift 8.
    modifiers: (mac ? 4 : 2) | 8,
  };
  await cdp.send("Input.dispatchKeyEvent", { ...event, type: "rawKeyDown" });
  await cdp.send("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
  await cdp.detach();
}

test.describe("heading filter", () => {
  let editorPage: EditorPage;

  test.beforeEach(async ({ page }) => {
    editorPage = new EditorPage(page);
    await editorPage.goto();
    await editorPage.waitForSync();
    await editorPage.buildDocument([
      { level: 1, text: "Test Document" },
      { level: 2, text: "Alpha Section" },
      { level: 2, text: "Beta Section" },
      { level: 2, text: "Gamma Section" },
    ]);
  });

  test("CMD+SHIFT+F opens filter panel", async ({ page }) => {
    await editorPage.openFilter();
    const panel = page.getByRole("search", { name: "Document filter" });
    await expect(panel).toBeVisible({ timeout: 2000 });
  });

  test("CMD+SHIFT+F works on a Persian layout", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", PERSIAN_LAYOUT_CDP);
    await page.click(".tiptap");
    await pressFilterKeyOnPersianLayout(page);
    await expect(page.getByLabel("Filter term")).toBeVisible();
  });

  test("CMD+SHIFT+F toggles: in the filter's own field it closes the bar", async ({
    page,
  }) => {
    await editorPage.openFilter();
    const input = page.getByLabel("Filter term");
    await expect(input).toBeFocused();
    await page.keyboard.press(`${getPlaywrightModifierKey()}+Shift+f`);
    await expect(input).toBeHidden();
    // Back in the editor, the same key opens it again.
    await expect(page.locator(".tiptap")).toBeFocused();
    await page.keyboard.press(`${getPlaywrightModifierKey()}+Shift+f`);
    await expect(input).toBeVisible();
  });

  test("CMD+SHIFT+F works in reading mode (a read-only document)", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", PERSIAN_LAYOUT_CDP);
    // The preferences runtime (and its dev hook) loads once the page idles.
    await page.waitForFunction(() => window.__tinydocyPrefs !== undefined);
    await page.evaluate(() => window.__tinydocyPrefs?.setReadingMode(true));
    await expect(page.locator(".tiptap.ProseMirror")).toHaveAttribute(
      "contenteditable",
      "false",
    );
    await page.locator(".tiptap h2").first().click();
    await pressFilterKeyOnPersianLayout(page);
    await expect(page.getByLabel("Filter term")).toBeVisible();
    await page.evaluate(() => window.__tinydocyPrefs?.setReadingMode(false));
  });

  test("another text field keeps CMD+SHIFT+F", async ({ page }) => {
    await page.evaluate(() => {
      const field = document.createElement("input");
      field.setAttribute("aria-label", "Other field");
      document.body.append(field);
    });
    await page.getByLabel("Other field").focus();
    await page.keyboard.press(`${getPlaywrightModifierKey()}+Shift+f`);
    // Give a stray listener a frame to open the bar.
    await page.evaluate(
      () => new Promise((resolve) => requestAnimationFrame(resolve)),
    );
    await expect(page.getByLabel("Filter term")).toBeHidden();
  });

  test("typing filter query highlights matches", async ({ page }) => {
    await editorPage.openFilter();
    await editorPage.typeFilter("Alpha");
    await editorPage.commitFilter();

    const highlights = page.locator(".heading-filter-highlight");
    await expect(highlights.first()).toBeVisible({ timeout: 5000 });
  });

  test("a ?filter= link applies the filter once the doc syncs", async ({
    page,
  }) => {
    // The headings must be on the server before a shared link opens.
    await editorPage.expectSavedToServer();
    await page.goto("/?filter=alpha&mode=or");
    await editorPage.waitForSync();

    const panel = page.getByRole("search", { name: "Document filter" });
    await expect(panel).toBeVisible();
    await expect(
      panel.getByRole("button", { name: "Remove filter: alpha" }),
    ).toBeVisible();
    await expect(page.locator(".heading-filter-highlight")).toHaveText("Alpha");
    // The unmatched sections fold away; the match stays open.
    const heading = (text: string) =>
      page.locator(".tiptap h2").filter({ hasText: text });
    await expect(heading("Beta Section")).toHaveClass(/heading-section-folded/);
    await expect(heading("Gamma Section")).toHaveClass(
      /heading-section-folded/,
    );
    await expect(heading("Alpha Section")).not.toHaveClass(
      /heading-section-folded/,
    );
    // The URL keeps describing the filter, and loses it once cleared.
    expect(new URL(page.url()).searchParams.get("filter")).toBe("alpha");

    await panel.getByRole("button", { name: "Clear all filters" }).click();
    await expect
      .poll(() => new URL(page.url()).searchParams.has("filter"))
      .toBe(false);
  });

  test("a ?filter= link over the cap applies only its first 8 words", async ({
    page,
  }) => {
    // The headings must be on the server before a shared link opens.
    await editorPage.expectSavedToServer();
    // Beta and Gamma come 9th and 10th, so they must be dropped unmatched.
    const kept = ["alpha", "w2", "w3", "w4", "w5", "w6", "w7", "w8"];
    await page.goto(`/?filter=${[...kept, "beta", "gamma"].join("|")}&mode=or`);
    await editorPage.waitForSync();

    const panel = page.getByRole("search", { name: "Document filter" });
    const chips = panel.getByRole("button", { name: /^Remove filter: / });
    await expect(chips).toHaveCount(kept.length);
    await expect(
      panel.getByRole("button", { name: "Remove filter: beta" }),
    ).toHaveCount(0);
    const heading = (text: string) =>
      page.locator(".tiptap h2").filter({ hasText: text });
    await expect(heading("Beta Section")).toHaveClass(/heading-section-folded/);
    await expect(heading("Gamma Section")).toHaveClass(
      /heading-section-folded/,
    );
    await expect(heading("Alpha Section")).not.toHaveClass(
      /heading-section-folded/,
    );
    // Once applied, the URL mirrors the filter: the dropped words are gone.
    await expect
      .poll(() => new URL(page.url()).searchParams.get("filter"))
      .toBe(kept.join("|"));
  });
});
