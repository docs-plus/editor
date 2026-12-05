/**
 * My documents on a phone (phones and tablets §4.2, §4.3, §4.5, §5.2,
 * §5.3, PR M21): the list-first home, 48 px rows with a 44 px ⋯ that
 * opens a sheet, the drawer, ‹ Back, rename from the header, Quick Open
 * as a full-screen sheet, Move to… as a sheet, the New button, the tablet
 * docking rule, and the 44 px target audit. Runs in `mobile` (Pixel 7)
 * and `mobile-webkit` (iPhone 15); needs a dev server with
 * `NEXT_PUBLIC_LIBRARY=1` (CI's `make dev` sets it). Each test starts with
 * empty storage (a new context).
 */
import { expect, type Page, test } from "@playwright/test";

import { smallTargets } from "../helpers/touch";

const editor = (page: Page) => page.locator(".lw-doc .ProseMirror");
const home = (page: Page) => page.locator(".lwp-home");
const sheet = (page: Page) => page.locator('[data-slot="sheet-content"]');
/** The header's title (a document's is a Rename button around it). */
const headerTitle = (page: Page) =>
  page.locator(".lwp-title bdi, span.lwp-title, h1.lwp-title").first();

async function openLibrary(page: Page): Promise<void> {
  const response = await page.goto("/library");
  expect(response?.status()).toBe(200);
  // Next's dev indicator is not the app's.
  await page.addStyleTag({
    content: "nextjs-portal { display: none !important; }",
  });
}

/** Creates a document from the first run (or the New button) and titles it. */
async function newDocument(page: Page, title: string): Promise<void> {
  const firstRun = page.getByRole("button", {
    name: "New document",
    exact: true,
  });
  const fab = page.locator(".lwp-fab");
  await expect(firstRun.or(fab)).toBeVisible({ timeout: 30_000 });
  await ((await fab.isVisible()) ? fab : firstRun).click();
  await expect(editor(page)).toBeVisible({ timeout: 30_000 });
  await editor(page).locator("h1").first().click();
  await page.keyboard.type(title);
  await page.keyboard.press("Enter");
  await page.keyboard.type("Body text");
  // The header shows the saved title once the batch is written.
  await expect(headerTitle(page)).toHaveText(title);
}

async function back(page: Page): Promise<void> {
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(home(page)).toBeVisible();
}

test.describe("library on a phone (M21)", () => {
  test("list-first home: sections, 48 px rows, ⋯ sheet, New, Back", async ({
    page,
  }) => {
    await openLibrary(page);
    await newDocument(page, "Q4 plan");
    // A document: ‹ Back, the title (renames), ⋯; no chip, no New.
    await expect(page.getByRole("button", { name: "Back" })).toBeVisible();
    await expect(page.locator(".lwp-fab")).toHaveCount(0);
    await expect(page.getByTestId("browser-chip")).toHaveCount(0);

    await back(page);
    await expect(
      page.getByRole("heading", { name: "My documents", level: 1 }),
    ).toBeVisible();
    const recent = page.getByRole("region", { name: "Recent" });
    const library = page.getByRole("region", { name: "Library" });
    await expect(recent.getByText("Q4 plan")).toBeVisible();
    await expect(library.getByText("Q4 plan")).toBeVisible();

    const row = library.locator(".lwp-row").first();
    const box = await row.boundingBox();
    expect(box?.height).toBeGreaterThanOrEqual(48);
    // A long press on a row neither selects nor calls out (§5.2).
    expect(await row.evaluate((el) => getComputedStyle(el).userSelect)).toBe(
      "none",
    );

    // ⋯ opens the row's menu as a sheet titled with the document.
    await library.getByRole("button", { name: "More for Q4 plan" }).click();
    await expect(sheet(page)).toBeVisible();
    await expect(
      sheet(page).getByRole("heading", { name: "Q4 plan" }),
    ).toBeVisible();
    // No in-app tabs on phones.
    await expect(
      sheet(page).getByRole("button", { name: "Open in New Tab" }),
    ).toHaveCount(0);
    await sheet(page).getByRole("button", { name: "Pin", exact: true }).click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Pinned" })).toBeVisible();

    // [ + New ] sits above the safe area on the home only, 56 px tall.
    const fab = page.locator(".lwp-fab");
    expect((await fab.boundingBox())?.height).toBeGreaterThanOrEqual(56);
    await fab.click();
    await expect(editor(page)).toBeVisible({ timeout: 30_000 });
    // The system Back returns to the list, as ‹ does.
    await page.goBack();
    await expect(home(page)).toBeVisible();
  });

  test("the drawer: close button, Esc, the page behind inert", async ({
    page,
  }) => {
    await openLibrary(page);
    await newDocument(page, "Trip notes");
    await back(page);
    await page.getByRole("button", { name: "Show sidebar" }).click();
    const drawer = page.getByRole("navigation", { name: "My documents" });
    await expect(drawer).toBeVisible();
    await expect(page.locator(".lw-main")).toHaveAttribute("inert", "");
    const width = (await drawer.boundingBox())?.width ?? 0;
    expect(width).toBeLessThanOrEqual(320);
    await expect(drawer.getByRole("button", { name: "Storage" })).toBeVisible();
    await drawer.getByRole("button", { name: "Hide sidebar" }).click();
    await expect(drawer).toHaveCount(0);

    await page.getByRole("button", { name: "Show sidebar" }).click();
    await expect(drawer).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer).toHaveCount(0);
  });

  test("rename from the header, Quick Open and Move to… as sheets", async ({
    page,
  }) => {
    await openLibrary(page);
    await newDocument(page, "Draft");
    // The title in the header renames (details §2.3), in a sheet.
    await page.getByRole("button", { name: "Draft, Rename" }).click();
    const field = sheet(page).getByRole("textbox", { name: "Title" });
    await expect(field).toBeFocused();
    await field.fill("Budget");
    await sheet(page).getByRole("button", { name: "Rename" }).click();
    await expect(headerTitle(page)).toHaveText("Budget");
    await expect(editor(page).locator("h1").first()).toHaveText("Budget");
    await back(page);

    // 🔍 opens Quick Open full screen, the field at the top.
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(sheet(page)).toHaveAttribute("data-phone-sheet", "full");
    const viewport = page.viewportSize();
    // Once it has slid in: from the top, the whole width.
    await expect.poll(async () => (await sheet(page).boundingBox())?.y).toBe(0);
    expect((await sheet(page).boundingBox())?.width).toBe(viewport?.width);
    await expect(sheet(page).getByRole("combobox")).toHaveAttribute(
      "enterkeyhint",
      "search",
    );
    await sheet(page).getByRole("button", { name: "Close" }).click();
    await expect(sheet(page)).toHaveCount(0);

    // A folder, from the drawer.
    await page.getByRole("button", { name: "Show sidebar" }).click();
    const drawer = page.getByRole("navigation", { name: "My documents" });
    await drawer.getByRole("button", { name: "New Folder" }).click();
    await page.keyboard.type("Work");
    await page.keyboard.press("Enter");
    await drawer.getByRole("button", { name: "Hide sidebar" }).click();

    // Move to… is a bottom sheet; the document lands in the folder.
    const library = page.getByRole("region", { name: "Library" });
    await library.getByRole("button", { name: "More for Budget" }).click();
    await sheet(page).getByRole("button", { name: "Move to…" }).click();
    await expect(sheet(page)).toHaveAttribute("data-phone-sheet", "bottom");
    await sheet(page).getByRole("treeitem", { name: /Work/ }).click();
    await sheet(page)
      .getByRole("button", { name: "Move", exact: true })
      .click();
    await expect(sheet(page)).toHaveCount(0);

    // Folders drill in; ‹ comes back.
    await library.getByRole("button", { name: "Work", exact: true }).click();
    await expect(headerTitle(page)).toHaveText("Work");
    await expect(page.locator(".lwp-place").getByText("Budget")).toBeVisible();
    await back(page);
  });

  test("every control is at least 44 × 44 px (§5.3)", async ({ page }) => {
    await openLibrary(page);
    await newDocument(page, "Targets");
    const label = (t: { name: string; width: number; height: number }) =>
      `${t.name} ${t.width}×${t.height}`;
    // The document header (the phone bar is M28's audit).
    expect((await smallTargets(page, ".lwp-bar")).map(label)).toEqual([]);
    await back(page);
    expect((await smallTargets(page, ".lw-main")).map(label)).toEqual([]);
    await page
      .getByRole("region", { name: "Library" })
      .getByRole("button", { name: "More for Targets" })
      .click();
    expect(
      (await smallTargets(page, '[data-slot="sheet-content"]')).map(label),
    ).toEqual([]);
    await page.keyboard.press("Escape");
    await expect(sheet(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Show sidebar" }).click();
    expect((await smallTargets(page, ".lw-side")).map(label)).toEqual([]);
  });

  test("tablets dock the sidebar only beside a whole page card (§4.3)", async ({
    page,
  }) => {
    await openLibrary(page);
    await newDocument(page, "Wide");
    // iPad portrait: the row toolbar, the sidebar a drawer.
    await page.setViewportSize({ width: 820, height: 1180 });
    await expect(page.locator(".lwp-bar")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Show sidebar" }),
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "My documents" }),
    ).toHaveCount(0);
    // iPad landscape: docked.
    await page.setViewportSize({ width: 1180, height: 820 });
    await expect(
      page.getByRole("navigation", { name: "My documents" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Show sidebar" }),
    ).toHaveCount(0);
    // On touch the docked sidebar and the header keep 44 px targets.
    const small = [
      ...(await smallTargets(page, ".lw-side")),
      ...(await smallTargets(page, ".lw-bar")),
    ].map((t) => `${t.name} ${t.width}×${t.height}`);
    expect(small).toEqual([]);
  });

  test("a Back gesture closes the Rename sheet for good", async ({ page }) => {
    await openLibrary(page);
    await newDocument(page, "First");
    await back(page);
    await newDocument(page, "Second");
    await page.getByRole("button", { name: "Second, Rename" }).click();
    await expect(sheet(page)).toBeVisible();
    // Android's Back gesture: a popstate under the open sheet.
    await page.evaluate(() => history.back());
    await expect(home(page)).toBeVisible();
    await expect(sheet(page)).toHaveCount(0);
    // Neither the next document nor the same one again brings it back.
    await page
      .getByRole("region", { name: "Library" })
      .getByRole("button", { name: /^First/ })
      .click();
    await expect(headerTitle(page)).toHaveText("First");
    await expect(sheet(page)).toHaveCount(0);
    await back(page);
    await page.evaluate(() => history.forward());
    await expect(headerTitle(page)).toHaveText("First");
    await expect(sheet(page)).toHaveCount(0);
  });

  test("the phone's arrows point the reading way under ar-XB", async ({
    page,
  }) => {
    const response = await page.goto("/library?lang=ar-XB");
    expect(response?.status()).toBe(200);
    // The pseudo-locale's catalogs load before the library renders: on a
    // cold dev server that can take longer than the default 5 s.
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dir), {
        timeout: 30_000,
      })
      .toBe("rtl");
    await newDocument(page, "RTL");
    const flipped = (selector: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((el) => getComputedStyle(el).transform);
    // ‹ Back points right in a right-to-left interface.
    expect(await flipped(".lwp-bar .lwp-flip")).toBe(
      "matrix(-1, 0, 0, 1, 0, 0)",
    );
    await back(page);
    await page.getByRole("button", { name: "Show sidebar" }).click();
    const drawer = page.getByRole("navigation", { name: "My documents" });
    await drawer.getByRole("button", { name: "New Folder" }).click();
    await page.keyboard.type("Folder");
    await page.keyboard.press("Enter");
    await drawer.getByRole("button", { name: "Hide sidebar" }).click();
    // A folder's drill-in chevron too.
    expect(await flipped(".lwp-chevron")).toBe("matrix(-1, 0, 0, 1, 0, 0)");
  });

  test("every phone sheet keeps 44 px targets (§5.3)", async ({ page }) => {
    await openLibrary(page);
    await newDocument(page, "Sheets");
    const label = (t: { name: string; width: number; height: number }) =>
      `${t.name} ${t.width}×${t.height}`;
    const auditSheet = async () =>
      expect(
        (await smallTargets(page, '[data-slot="sheet-content"]')).map(label),
      ).toEqual([]);
    // Rename, from the title.
    await page.getByRole("button", { name: "Sheets, Rename" }).click();
    await expect(sheet(page)).toBeVisible();
    await auditSheet();
    await page.keyboard.press("Escape");
    await expect(sheet(page)).toHaveCount(0);
    await back(page);
    // Move to…, from a row's ⋯.
    await page
      .getByRole("region", { name: "Library" })
      .getByRole("button", { name: "More for Sheets" })
      .click();
    await sheet(page).getByRole("button", { name: "Move to…" }).click();
    await expect(sheet(page)).toHaveAttribute("data-phone-sheet", "bottom");
    await auditSheet();
    await page.keyboard.press("Escape");
    await expect(sheet(page)).toHaveCount(0);
    // Quick Open.
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await expect(sheet(page)).toHaveAttribute("data-phone-sheet", "full");
    await auditSheet();
    await page.keyboard.press("Escape");
    await expect(sheet(page)).toHaveCount(0);
    // The storage card.
    await page
      .getByRole("button", { name: /^Stored in this browser/ })
      .first()
      .click();
    await expect(sheet(page)).toBeVisible();
    await auditSheet();
  });
});
