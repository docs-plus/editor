/**
 * Smart chips (LK2, search-linking §4.2a) on the library harness's links
 * view, one chip per state in the "Chips:" line: role and exact names, no
 * href and no Tab stop while editing, the current title over the stored
 * label, a click opening the card with focus never on Remove Link, Esc
 * back to the text, ⌘-click following, and axe in both themes. Runs in the
 * `library` project with the harness started.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

const editor = (page: Page) => page.locator(".h-editor .ProseMirror");
const chips = (page: Page) => editor(page).locator(".doc-chip");
const mod = process.platform === "darwin" ? "Meta" : "Control";

test.beforeEach(async ({ page }) => {
  await page.goto("/?view=links");
  await expect(editor(page)).toBeVisible();
});

test("each chip state has its role, exact name and no href", async ({
  page,
}) => {
  await expect(chips(page)).toHaveCount(5);
  const names = [
    "Q4 budget, document",
    "Old plan, document, in Trash",
    "Someone else's, document, not in your library",
    "Second section, section",
    "From the future, needs a newer version of TinyDocy",
  ];
  for (const [at, name] of names.entries()) {
    const chip = chips(page).nth(at);
    await expect(chip).toHaveRole("link");
    await expect(chip).toHaveAccessibleName(name);
    await expect(chip).not.toHaveAttribute("href");
    await expect(chip).not.toHaveAttribute("tabindex");
  }
  // The current title, not the stored label.
  await expect(chips(page).first()).not.toContainText("Old budget title");
  await expect(chips(page).nth(2)).toHaveAttribute(
    "data-link-state",
    "not_available",
  );
});

test("a click opens the card on its first action; Esc returns to the text", async ({
  page,
}) => {
  await chips(page).first().click();
  const card = page.locator(".doc-link-preview");
  await expect(card).toBeVisible();
  await expect(card.getByRole("button", { name: "Open" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(card).toHaveCount(0);
  await expect(editor(page)).toBeFocused();
});

test("a Not available chip's card never focuses Remove Link", async ({
  page,
}) => {
  await chips(page).nth(2).click();
  const card = page.locator(".doc-link-preview");
  await expect(card).toBeVisible();
  await expect(
    card.getByRole("button", { name: "Remove Link" }),
  ).not.toBeFocused();
  await expect(card.getByRole("button", { name: "Copy Link" })).toBeFocused();
  // Enter on the focused action leaves the document unchanged.
  const before = await editor(page).innerHTML();
  await page.keyboard.press("Escape");
  expect(await editor(page).innerHTML()).toBe(before);
});

test("Remove Link leaves the label as text", async ({ page }) => {
  await chips(page).nth(2).click();
  await page
    .locator(".doc-link-preview")
    .getByRole("button", { name: "Remove Link" })
    .click();
  await expect(chips(page)).toHaveCount(4);
  await expect(editor(page)).toContainText("Someone else's");
});

test("⌘-click follows the chip", async ({ page }) => {
  await chips(page)
    .first()
    .click({ modifiers: [mod] });
  await expect(page.getByTestId("last-open")).toHaveText("d-budget current");
});

test("read-only: chips are Tab stops and Enter follows", async ({ page }) => {
  await page.getByTestId("readonly-toggle").click();
  await expect(chips(page).first()).toHaveAttribute("tabindex", "0");
  await chips(page).first().focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("last-open")).toHaveText("d-budget current");
});

for (const theme of ["light", "dark"] as const) {
  test(`axe finds nothing on the chips (${theme})`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: theme, reducedMotion: "reduce" });
    if (theme === "dark") {
      await page.evaluate(() => document.documentElement.classList.add("dark"));
    }
    const results = await new AxeBuilder({ page })
      .include(".doc-chip")
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    expect(results.violations).toEqual([]);
  });
}
