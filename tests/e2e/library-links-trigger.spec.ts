/**
 * The `[[` link trigger (LK3, search-linking §4.2) on the library harness's
 * links view: `[[q4` lists documents under the caret with the combobox
 * attributes on the editor, Enter links, `[[#` lists this document's
 * headings, `[[doc#heading` another document's, Esc and `]` leave the
 * text, and focus never leaves the editor. Runs in the `library` project.
 */
import { expect, type Page, test } from "@playwright/test";

const BUDGET = "1111111111111111aaaaaaaaaaaaaaaa";
const TRAVEL = "00000000-0000-4000-8000-000000000004";
const SECOND = "00000000-0000-4000-8000-000000000002";

const editor = (page: Page) => page.locator(".h-editor .ProseMirror");
const menu = (page: Page) => page.locator(".doc-link-trigger");

async function atEnd(page: Page) {
  await editor(page).locator("p").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" ");
}

test.beforeEach(async ({ page }) => {
  await page.goto("/?view=links");
  await expect(editor(page)).toBeVisible();
});

test("[[ lists documents under the caret; Enter replaces [[query with the link", async ({
  page,
}) => {
  await atEnd(page);
  await page.keyboard.type("[[q4");
  await expect(menu(page).getByRole("option")).toHaveCount(1);
  await expect(editor(page)).toBeFocused();
  await expect(editor(page)).toHaveAttribute(
    "aria-activedescendant",
    /-opt-0$/,
  );
  await expect(editor(page)).not.toHaveAttribute("aria-expanded", /./);
  await page.keyboard.press("Enter");
  await expect(menu(page)).toHaveCount(0);
  await expect(
    editor(page).locator(`a[href="tinydocy:doc/${BUDGET}"]`).last(),
  ).toHaveText("Q4 budget");
  await expect(editor(page).locator("p").last()).toHaveText(
    "The end. Q4 budget",
  );
  await expect(editor(page)).not.toHaveAttribute("aria-activedescendant", /./);
});

test("[[# lists this document's headings, [[doc# another's", async ({
  page,
}) => {
  await atEnd(page);
  await page.keyboard.type("[[#sec");
  await expect(menu(page).getByRole("option")).toHaveText(["Second section"]);
  await page.keyboard.press("Enter");
  await expect(
    editor(page).locator(`a[href="tinydocy:here#${SECOND}"]`).last(),
  ).toHaveText("Second section");

  await page.keyboard.type(" [[q4#trav");
  await expect(menu(page).getByRole("option")).toHaveText([
    "Whole document",
    "Travel",
  ]);
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  await expect(
    editor(page).locator(`a[href="tinydocy:doc/${BUDGET}#${TRAVEL}"]`).last(),
  ).toHaveText("Q4 budget › Travel");
});

test("Esc and ] leave the typed text; a click on a row links", async ({
  page,
}) => {
  await atEnd(page);
  await page.keyboard.type("[[q4");
  await page.keyboard.press("Escape");
  await expect(menu(page)).toHaveCount(0);
  await expect(editor(page).locator("p").last()).toHaveText("The end. [[q4");
  await page.keyboard.type("]] [[old");
  await expect(menu(page)).toHaveCount(1);
  await page.keyboard.type("]");
  await expect(menu(page)).toHaveCount(0);
  await page.keyboard.type(" [[budget");
  await menu(page).getByRole("option").first().click();
  await expect(editor(page)).toBeFocused();
  await expect(
    editor(page).locator(`a[href="tinydocy:doc/${BUDGET}"]`).last(),
  ).toHaveText("Q4 budget");
});
