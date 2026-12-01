/**
 * Linked from (LK4, search-linking §5) on the library harness's links view:
 * hidden when nothing links here, collapsed to one row, a keyboard
 * toggle, rows from a document never opened (the derived rows), a row
 * opening its source at that section, and a new link elsewhere appearing
 * live. Runs in the `library` project with the harness started.
 */
import { expect, type Page, test } from "@playwright/test";

const editor = (page: Page) => page.locator(".h-editor .ProseMirror");
const section = (page: Page) => page.getByTestId("linked-from");
const toggle = (page: Page) =>
  section(page).getByRole("button", { name: /^Linked from/ });

test.beforeEach(async ({ page }) => {
  await page.goto("/?view=links");
  await expect(editor(page)).toBeVisible();
});

async function openBudget(page: Page) {
  await editor(page)
    .locator("a", { hasText: "Q4 budget" })
    .first()
    .click({ modifiers: ["ControlOrMeta"] });
  await expect(page.locator('[data-doc="d-budget"]')).toBeVisible();
}

test("hidden when nothing links here; collapsed with a count when something does", async ({
  page,
}) => {
  await expect(section(page)).toHaveCount(0);
  await openBudget(page);
  await expect(section(page)).toBeVisible();
  await expect(section(page)).toHaveRole("region");
  await expect(section(page)).toHaveAccessibleName("Linked from 2 documents");
  await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
  await expect(section(page).getByRole("link")).toHaveCount(0);
});

test("the toggle is in the Tab order and expands with Enter", async ({
  page,
}) => {
  await openBudget(page);
  await toggle(page).focus();
  await page.keyboard.press("Enter");
  await expect(toggle(page)).toHaveAttribute("aria-expanded", "true");
  const rows = section(page).getByRole("link");
  await expect(rows).toHaveCount(2);
  // "Board notes" was never opened: its row comes from the derived links.
  const board = rows.filter({ hasText: "Board notes" });
  await expect(board).toContainText("Decisions");
  await expect(board.locator(".linked-from-context b")).toHaveText("Q4 budget");
  await page.keyboard.press("Enter");
  await expect(toggle(page)).toHaveAttribute("aria-expanded", "false");
});

test("a row opens its source at that section", async ({ page }) => {
  await openBudget(page);
  await toggle(page).click();
  await section(page)
    .getByRole("link")
    .filter({ hasText: "Board notes" })
    .press("Enter");
  await expect(page.locator('[data-doc="d-board"]')).toBeVisible();
  await expect(page.getByTestId("last-open")).toHaveText("d-board current");
  await expect
    .poll(() =>
      page.evaluate(() => {
        const node = window.getSelection()?.anchorNode ?? null;
        const el = node instanceof Element ? node : node?.parentElement;
        return el?.closest("h1")?.textContent ?? null;
      }),
    )
    .toBe("Decisions");
  // Board notes itself has no links to it.
  await expect(section(page)).toHaveCount(0);
});

test("a new link in another document appears live", async ({ page }) => {
  await openBudget(page);
  await expect(section(page)).toHaveAccessibleName("Linked from 2 documents");
  await page.evaluate(() => {
    type Library = {
      create(init: { title: string }): { id: string } | null;
      setLinks(id: string, links: unknown[]): void;
    };
    const library = (window as unknown as { __library: Library }).__library;
    const doc = library.create({ title: "Offsite" });
    if (!doc) throw new Error("no document");
    library.setLinks(doc.id, [
      {
        targetKey: "1111111111111111aaaaaaaaaaaaaaaa",
        srcTocId: null,
        text: "Q4 budget",
        context: "Flights follow the Q4 budget.",
      },
    ]);
  });
  await expect(section(page)).toHaveAccessibleName("Linked from 3 documents", {
    timeout: 3_000,
  });
});
