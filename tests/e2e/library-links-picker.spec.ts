/**
 * The ⌘K link picker (LK2, search-linking §4.2) on the library harness's
 * links view: Documents and In this document, the heading step on a
 * closed document (its headings answer late, as storage would), web
 * addresses as before, keys, the one-time hint, and axe. Runs in the
 * `library` project with the harness started.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

const BUDGET = "1111111111111111aaaaaaaaaaaaaaaa";
const TRAVEL = "00000000-0000-4000-8000-000000000004";
const SECOND = "00000000-0000-4000-8000-000000000002";

const editor = (page: Page) => page.locator(".h-editor .ProseMirror");
const picker = (page: Page) => page.getByRole("combobox", { name: "Link to" });
const said = (page: Page) =>
  page.locator('body > div[role="status"]:not([id^="DndLiveRegion"])');
const mod = process.platform === "darwin" ? "Meta" : "Control";

/** Caret at the end of the last paragraph ("The end."), then ⌘K. */
async function openPicker(page: Page) {
  await editor(page).locator("p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.press(`${mod}+k`);
  await expect(picker(page)).toBeFocused();
}

const activeOption = (page: Page) =>
  picker(page).evaluate((input) => {
    const id = input.getAttribute("aria-activedescendant");
    return id ? document.getElementById(id)?.textContent : null;
  });

test.beforeEach(async ({ page }) => {
  await page.goto("/?view=links");
  await expect(editor(page)).toBeVisible();
});

test("⌘K lists documents and this document's headings, and links the pick", async ({
  page,
}) => {
  await openPicker(page);
  const list = page.getByRole("listbox", { name: "Link targets" });
  // No query: this document's headings (nothing was opened yet).
  await expect(list.getByRole("option")).toHaveText(["Second section"]);
  await picker(page).fill("q4");
  await expect(list.getByRole("option")).toHaveCount(1);
  await expect(
    list.getByRole("option", { name: /^Q4 budget ?, in Work$/ }),
  ).toBeVisible();
  await expect.poll(() => activeOption(page)).toMatch(/^Q4 budget/);
  await page.keyboard.press("Enter");
  await expect(picker(page)).toHaveCount(0);
  const link = editor(page).locator(`a[href="tinydocy:doc/${BUDGET}"]`).last();
  await expect(link).toHaveText("Q4 budget");
  // The first document link on this device carries the one-time hint.
  await expect(said(page)).toContainText("Linked to Q4 budget.");
  await expect(said(page)).toContainText("Link text is part of the document.");
  await expect(editor(page)).toBeFocused();
});

test("⇥ lists a document's headings, and a heading links as Title › Heading", async ({
  page,
}) => {
  await openPicker(page);
  await picker(page).fill("budget");
  await page.keyboard.press("Tab");
  await expect(picker(page)).toHaveValue("");
  await expect(page.getByRole("option")).toHaveText([
    "Whole document",
    "Travel",
  ]);
  await page.keyboard.press("ArrowDown");
  await expect.poll(() => activeOption(page)).toBe("Travel");
  await page.keyboard.press("Enter");
  const link = editor(page)
    .locator(`a[href="tinydocy:doc/${BUDGET}#${TRAVEL}"]`)
    .last();
  await expect(link).toHaveText("Q4 budget › Travel");
  // It follows like any document link.
  await link.click({ modifiers: [mod] });
  await expect(page.getByTestId("last-open")).toHaveText("d-budget current");
});

test("⇧⇥ goes back to the search with its query", async ({ page }) => {
  await openPicker(page);
  await picker(page).fill("budget");
  await page.keyboard.press("Tab");
  await expect(page.getByRole("option").first()).toHaveText("Whole document");
  await page.keyboard.press("Shift+Tab");
  await expect(picker(page)).toHaveValue("budget");
  await expect(page.getByRole("option").first()).toHaveText(/Q4 budget/);
});

test("a heading of this document links as here#", async ({ page }) => {
  await openPicker(page);
  await picker(page).fill("second");
  await expect(page.getByRole("option")).toHaveText(["Second section"]);
  await page.keyboard.press("Enter");
  await expect(
    editor(page).locator(`a[href="tinydocy:here#${SECOND}"]`).last(),
  ).toHaveText("Second section");
});

test("a web address links as before; Esc closes and returns to the text", async ({
  page,
}) => {
  await openPicker(page);
  await picker(page).fill("example.org");
  await expect(page.getByRole("option")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(
    editor(page).locator('a[href="https://example.org"]'),
  ).toHaveCount(1);
  await expect(picker(page)).toHaveCount(0);
  await openPicker(page);
  await page.keyboard.press("Escape");
  await expect(picker(page)).toHaveCount(0);
  await expect(editor(page)).toBeFocused();
});

for (const theme of ["light", "dark"] as const) {
  test(`axe finds nothing in the open picker (${theme})`, async ({ page }) => {
    // No fade-in: axe would blend the text with a half-opaque frame.
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    if (theme === "dark") {
      await page.evaluate(() => document.documentElement.classList.add("dark"));
    }
    await openPicker(page);
    await picker(page).fill("q");
    const results = await new AxeBuilder({ page })
      .include(".doc-link-picker")
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });
}
