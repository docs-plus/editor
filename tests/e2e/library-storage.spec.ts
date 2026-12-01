/**
 * Storage honesty in My documents (web library §9, §6.5, W6): the storage
 * card in the This browser chip, Delete my library across two tabs (the
 * other tab is told, never "updated"), and a library the browser cleared.
 * Needs a dev server with `NEXT_PUBLIC_LIBRARY=1`; every test starts with
 * empty storage (a new context).
 */
import { expect, type Page, test } from "@playwright/test";

const sidebar = (page: Page) =>
  page.getByRole("navigation", { name: "My documents" });
const editor = (page: Page) => page.locator(".lw-doc .ProseMirror");

async function openLibrary(page: Page): Promise<void> {
  await page.goto("/library");
  await expect(sidebar(page)).toBeVisible({ timeout: 30_000 });
}

async function newDocument(page: Page, title: string): Promise<void> {
  await sidebar(page)
    .getByRole("button", { name: "New Document", exact: true })
    .click();
  await expect(editor(page)).toBeVisible({ timeout: 30_000 });
  await editor(page).locator("h1").first().click();
  await page.keyboard.type(title);
  await expect(
    page
      .getByRole("tree", { name: "Library" })
      .getByRole("treeitem", { name: title, exact: true }),
  ).toBeVisible();
}

async function openCard(page: Page) {
  await page.getByTestId("browser-chip").click();
  const card = page.locator(".lw-storage-card");
  await expect(card).toBeVisible();
  return card;
}

test.describe("library storage", () => {
  test("the storage card says what this browser promises", async ({ page }) => {
    await openLibrary(page);
    const card = await openCard(page);
    await expect(card).toContainText("Where these documents are");
    await expect(card).toContainText(
      "In a private window, everything here is deleted when you close the window.",
    );
    await expect(
      card.getByRole("button", {
        name: "Delete my library from this browser…",
      }),
    ).toBeVisible();
  });

  test("Delete my library deletes everything, and another tab is told", async ({
    context,
  }) => {
    const mine = await context.newPage();
    await openLibrary(mine);
    await newDocument(mine, "Plans");
    const other = await context.newPage();
    await openLibrary(other);

    const card = await openCard(mine);
    await card
      .getByRole("button", { name: "Delete my library from this browser…" })
      .click();
    const dialog = mine.getByTestId("delete-library");
    await expect(dialog).toContainText(
      "Delete 1 document stored in this browser?",
    );
    const remove = dialog.getByRole("button", { name: "Delete everything" });
    await expect(remove).toBeDisabled();
    await expect(remove).toBeEnabled({ timeout: 5_000 });
    await remove.click();

    // The other tab closes its connection and says why, as an alert.
    await expect(
      other.locator('[data-problem="library_deleted"][role="alert"]'),
    ).toBeVisible({ timeout: 15_000 });
    // This tab reloads into an empty library.
    await expect(
      mine.getByText(
        "Documents you create here are saved in this browser on this device.",
        { exact: false },
      ),
    ).toBeVisible({ timeout: 30_000 });
  });

  test("a library the browser cleared says so until the person chooses", async ({
    page,
  }) => {
    // A marker naming a library this browser no longer has.
    await page.addInitScript(() => {
      if (!sessionStorage.getItem("seeded")) {
        localStorage.setItem("tinydocy-library-id", "a-library-that-is-gone");
        sessionStorage.setItem("seeded", "1");
      }
    });
    await openLibrary(page);
    const removed = page.locator('[data-problem="library_removed"]');
    await expect(removed).toContainText(
      "Your browser removed the documents stored here.",
    );
    await removed.getByRole("button", { name: "Start empty" }).click();
    await expect(
      page.getByText(
        "Documents you create here are saved in this browser on this device.",
        { exact: false },
      ),
    ).toBeVisible();
    await page.reload();
    await expect(sidebar(page)).toBeVisible({ timeout: 30_000 });
    await expect(removed).toHaveCount(0);
  });

  test("a library is marked only once it holds a document", async ({
    page,
  }) => {
    await openLibrary(page);
    const marker = () =>
      page.evaluate(() => localStorage.getItem("tinydocy-library-id"));
    // Opened and never used: a later cleared browser reads as a first run.
    expect(await marker()).toBeNull();
    await newDocument(page, "Kept");
    await expect.poll(marker).not.toBeNull();
  });
});
