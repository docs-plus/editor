/**
 * Templates on desktop (TM1, onboarding design §3, §5.4): Save as Template
 * → New from Template with the variables filled, a starter from the
 * keyboard, templates never in the Library tree or Recent, Manage
 * Templates opening one with its Template notice. Screenshots for the
 * design review land in `test-results-electron/` (`templates-*.png`);
 * `DESIGN_SHOTS=<dir>` also copies them there.
 */
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { firstPage, type Launched, launch, ROOT } from "./helpers";

const EDITOR = '.tiptap[contenteditable="true"]';
const RESULTS = join(ROOT, "test-results-electron");

let current: Launched | null = null;
test.afterEach(async () => {
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  await launched.app.close().catch(() => undefined);
});

async function shot(page: Page, name: string): Promise<void> {
  const path = join(RESULTS, `${name}.png`);
  mkdirSync(RESULTS, { recursive: true });
  await page.screenshot({ path });
  const design = process.env.DESIGN_SHOTS;
  if (design) {
    mkdirSync(design, { recursive: true });
    copyFileSync(path, join(design, `${name}.png`));
  }
}

async function setSize(launched: Launched, width: number, height: number) {
  await launched.app.evaluate(
    ({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows()[0];
      window.setMinimumSize(320, 400);
      window.setContentSize(size.width, size.height);
    },
    { width, height },
  );
}

async function menu(launched: Launched, intent: string) {
  await launched.app.evaluate(({ BrowserWindow }, name) => {
    BrowserWindow.getAllWindows()[0].webContents.send("app.menuIntent", {
      intent: name,
    });
  }, intent);
}

/** Today as `YYYY-MM-DD` in the app's local time. */
const isoToday = () => {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const titleHeading = (page: Page) => page.locator(`${EDITOR} h1`).first();
const tree = (page: Page) => page.getByRole("tree", { name: "Library" });

test("Save as Template, then New from Template fills the variables", async () => {
  current = await launch();
  const launched = current;
  const page = await firstPage(launched.app);
  await setSize(launched, 1280, 820);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });

  // A document to save as a template.
  await titleHeading(page).click();
  await page.keyboard.type("Client call");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Date: {{date:iso}}");
  await expect(
    tree(page).getByRole("treeitem", { name: /Client call/ }),
  ).toBeVisible({ timeout: 15_000 });

  await menu(launched, "template.save");
  const save = page.getByTestId("save-template");
  await expect(save).toContainText("Save “Client call” as a template?");
  await expect(save.getByRole("textbox", { name: "Name" })).toHaveValue(
    "Client call",
  );
  await shot(page, "templates-save-light");
  // An empty name says so and keeps the dialog.
  await save.getByRole("textbox", { name: "Name" }).fill("  ");
  await save.getByRole("button", { name: "Save Template" }).click();
  await expect(save.getByRole("alert")).toHaveText("Enter a name.");
  await save.getByRole("textbox", { name: "Name" }).fill("Client call");
  await save.getByRole("button", { name: "Save Template" }).click();
  await expect(
    page.locator('span[aria-hidden="true"]', {
      hasText: "Saved “Client call” as a template.",
    }),
  ).toBeVisible();
  // Never in the Library tree (one "Client call": the document).
  await expect(
    tree(page).getByRole("treeitem", { name: /Client call/ }),
  ).toHaveCount(1);

  // New from Template: the picker, with yours and the starters.
  await menu(launched, "template.new");
  const picker = page.getByTestId("template-picker");
  await expect(picker).toBeVisible();
  const filter = picker.getByRole("combobox", { name: "Filter templates" });
  await expect(filter).toBeFocused();
  await expect(
    picker.getByRole("group", { name: "Your templates" }),
  ).toContainText("Client call");
  await expect(picker.getByRole("group", { name: "Starters" })).toContainText(
    "Meeting notes",
  );
  await filter.fill("client");
  await expect(picker.getByTestId("template-preview")).toContainText(
    `Date: ${isoToday()}`,
  );
  // The pill and the dialog's fade settle before the shots.
  await page.waitForTimeout(6_000);
  await shot(page, "templates-picker-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot(page, "templates-picker-dark");
  await setSize(launched, 390, 760);
  await shot(page, "templates-picker-dark-390");
  await page.emulateMedia({ colorScheme: "light" });
  await shot(page, "templates-picker-light-390");
  await setSize(launched, 1280, 820);
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await expect(page.locator(`${EDITOR} p`).first()).toHaveText(
    `Date: ${isoToday()}`,
  );
  await expect(
    tree(page).getByRole("treeitem", { name: /Client call/ }),
  ).toHaveCount(2);

  // A starter from the keyboard: the journal's title is today's date.
  await menu(launched, "template.new");
  await expect(filter).toBeFocused();
  await page.keyboard.type("journal");
  await page.keyboard.press("Enter");
  await expect(titleHeading(page)).toHaveText(isoToday(), { timeout: 15_000 });
  await expect(page.locator(`${EDITOR} h2`).first()).toHaveText("Today");

  // Manage Templates opens a template, which says what it is.
  await menu(launched, "template.manage");
  const manage = page.getByTestId("manage-templates");
  await expect(manage).toContainText("Client call");
  await manage.getByRole("button", { name: "Open “Client call”" }).click();
  await expect(page.getByTestId("template-banner")).toHaveText(
    "A template. Documents made from it don't change when you edit it.",
  );
  await expect(titleHeading(page)).toHaveText("Client call");
  await shot(page, "templates-open-template-light");

  // Moved to Trash while open: the Trash notice, and no longer editable
  // (#446 review: a trashed template is a Trash row, not in `trashed`).
  await menu(launched, "template.manage");
  await manage
    .getByRole("button", { name: "Move “Client call” to Trash" })
    .click();
  await expect(manage).toContainText("No templates yet");
  await manage.getByRole("button", { name: "Done" }).click();
  await expect(manage).toBeHidden();
  const trashNotice = page.getByText(
    "“Client call” is in Trash. Restore it to keep editing.",
  );
  await expect(trashNotice).toBeVisible();
  await expect(page.locator(EDITOR)).toHaveCount(0);
  await expect(page.locator(".tiptap h1").first()).toHaveText("Client call");
  // Reopened by a reload: the same, never a skeleton that waits for it.
  await page.evaluate(() => window.location.reload());
  await expect(trashNotice).toBeVisible({ timeout: 30_000 });
  await expect(page.locator(".tiptap h1").first()).toHaveText("Client call");
  await expect(page.locator(EDITOR)).toHaveCount(0);
});
