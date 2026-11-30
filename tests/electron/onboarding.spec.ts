/**
 * Onboarding on desktop (OB1, onboarding design §1.1–§1.3, §5.4): the
 * first run opens the teaching Playground behind the welcome sheet, Start
 * Writing makes "Untitled", the sheet never comes back, Reset Playground
 * puts the original back, and the Playground makes no network request.
 *
 * The other specs run with `TINYDOCY_ONBOARDING=off` (helpers.ts); this one
 * turns onboarding back on. Screenshots for the design review land in
 * `test-results-electron/` (`onboarding-*.png`); `DESIGN_SHOTS=<dir>` also
 * copies them there.
 */
import { Database } from "bun:sqlite";
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { firstPage, type Launched, launch, newUserData, ROOT } from "./helpers";

const EDITOR = '.tiptap[contenteditable="true"]';
const RESULTS = join(ROOT, "test-results-electron");
const ON = { TINYDOCY_ONBOARDING: "on" };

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

async function setTheme(page: Page, theme: "light" | "dark") {
  await page.emulateMedia({ colorScheme: theme });
  await page.waitForTimeout(300);
}

const titleHeading = (page: Page) => page.locator(`${EDITOR} h1`).first();
const sheet = (page: Page) => page.getByTestId("welcome-sheet");
const playgroundRow = (page: Page) =>
  page
    .getByRole("navigation", { name: "Files" })
    .getByRole("button", { name: "Playground", exact: true });

/** The status pill's visible text (its live-region twin is hidden). */
const pillText = (page: Page, text: string) =>
  page.locator('span[aria-hidden="true"]', { hasText: text });

/** Every request the page made that isn't the app's own origin. */
function watchRequests(page: Page): string[] {
  const leaving: string[] = [];
  page.on("request", (request) => {
    const url = request.url();
    if (!/^(app:\/\/tinydocy\/|data:|blob:)/.test(url)) leaving.push(url);
  });
  return leaving;
}

test("first run: the Playground behind the welcome sheet, then Start Writing", async () => {
  const userData = newUserData();
  current = await launch({ userData, env: ON });
  const page = await firstPage(current.app);
  const leaving = watchRequests(page);
  await setSize(current, 1280, 820);

  await expect(sheet(page)).toBeVisible({ timeout: 60_000 });
  await expect(
    sheet(page).getByRole("heading", { name: "Welcome to TinyDocy" }),
  ).toBeVisible();
  await expect(sheet(page)).toContainText(
    "Your documents are kept in TinyDocy's library on this computer.",
  );
  await expect(sheet(page)).toContainText(
    "Update checks send only the app version and your system.",
  );
  // Start Writing is the default button.
  await expect(
    sheet(page).getByRole("button", { name: "Start Writing" }),
  ).toBeFocused();
  // Behind it: the teaching Playground, filled, with its bundled image.
  await expect(titleHeading(page)).toHaveText("Welcome to TinyDocy");
  // (The modal sheet hides the page from the accessibility tree.)
  await expect(
    page.locator(`${EDITOR} h2`, { hasText: "Keyboard shortcuts" }),
  ).toBeAttached();
  await expect(page.locator(`${EDITOR} img`).first()).toBeAttached({
    timeout: 15_000,
  });
  await shot(page, "onboarding-welcome-light");
  await setTheme(page, "dark");
  await shot(page, "onboarding-welcome-dark");
  await setSize(current, 390, 760);
  await shot(page, "onboarding-welcome-dark-390");
  await setTheme(page, "light");
  await shot(page, "onboarding-welcome-light-390");
  await setSize(current, 1280, 820);

  await sheet(page).getByRole("button", { name: "Start Writing" }).click();
  await expect(sheet(page)).toBeHidden();
  // "Untitled" at the Library root, caret in its empty title.
  await expect(titleHeading(page)).toHaveText("", { timeout: 15_000 });
  await expect
    .poll(() =>
      page.evaluate(() => {
        const node = window.getSelection()?.anchorNode;
        const element = node instanceof Element ? node : node?.parentElement;
        return Boolean(element?.closest(".tiptap h1"));
      }),
    )
    .toBe(true);
  await page.keyboard.type("First document");
  await expect(
    page
      .getByRole("tree", { name: "Library" })
      .getByRole("treeitem", { name: /First document/ }),
  ).toBeVisible({ timeout: 15_000 });
  // The Playground keeps its own row, and is not in the Library.
  await expect(playgroundRow(page)).toBeVisible();
  await expect(
    page
      .getByRole("tree", { name: "Library" })
      .getByRole("treeitem", { name: /Welcome to TinyDocy/ }),
  ).toHaveCount(0);
  await playgroundRow(page).click();
  await expect(titleHeading(page)).toHaveText("Welcome to TinyDocy");
  await shot(page, "onboarding-playground-light");
  await setTheme(page, "dark");
  await shot(page, "onboarding-playground-dark");
  await setSize(current, 390, 760);
  await shot(page, "onboarding-playground-dark-390");
  await setTheme(page, "light");
  await shot(page, "onboarding-playground-light-390");
  await setSize(current, 1280, 820);
  // With the Playground open, the app made no network request.
  expect(leaving).toEqual([]);

  // The sheet never shows again.
  await current.app.close();
  current = await launch({ userData, env: ON });
  const again = await firstPage(current.app);
  await again.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await again.waitForTimeout(1500);
  await expect(sheet(again)).toHaveCount(0);
});

test("Esc is Explore the Playground; Reset Playground puts the original back", async () => {
  current = await launch({ env: ON });
  const page = await firstPage(current.app);
  await setSize(current, 1280, 820);
  await expect(sheet(page)).toBeVisible({ timeout: 60_000 });
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toBeHidden();
  await expect(titleHeading(page)).toHaveText("Welcome to TinyDocy");
  // Explore: the caret sits at the start of the first section.
  await expect
    .poll(() =>
      page.evaluate(() => {
        const node = window.getSelection()?.anchorNode;
        return (node?.textContent ?? "").trim();
      }),
    )
    .toBe("Write");

  // Change the title, then Document › Reset Playground….
  await titleHeading(page).click();
  await page.keyboard.press(
    process.platform === "darwin" ? "Meta+ArrowRight" : "End",
  );
  await page.keyboard.type(" (mine)");
  await expect(titleHeading(page)).toHaveText("Welcome to TinyDocy (mine)");
  await current.app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send("app.menuIntent", {
      intent: "playground.reset",
    });
  });
  const dialog = page.getByTestId("reset-playground");
  await expect(dialog).toContainText("Reset the Playground?");
  await expect(dialog).toContainText(
    "Your changes to it will be replaced with the original.",
  );
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await shot(page, "onboarding-reset-light");
  await setTheme(page, "dark");
  await shot(page, "onboarding-reset-dark");
  await setTheme(page, "light");
  await dialog.getByRole("button", { name: "Reset" }).click();
  await expect(titleHeading(page)).toHaveText("Welcome to TinyDocy");
  // One undo step: ⌘Z brings the person's version back.
  await page.locator(EDITOR).first().click();
  await page.keyboard.press(
    process.platform === "darwin" ? "Meta+z" : "Control+z",
  );
  await expect(titleHeading(page)).toHaveText("Welcome to TinyDocy (mine)");
});

test("⌘/ and Help › Keyboard Shortcuts open the sheet; ⌘S says it saves as you type", async () => {
  current = await launch();
  const page = await firstPage(current.app);
  await setSize(current, 1280, 820);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await titleHeading(page).click();
  const mod = process.platform === "darwin" ? "Meta" : "Control";

  // ⌘S: nothing to save; the hint shows once.
  await page.keyboard.press(`${mod}+s`);
  await expect(pillText(page, "TinyDocy saves as you type.")).toBeVisible();

  const sheet = page.getByTestId("shortcut-sheet");
  await page.keyboard.press(`${mod}+Slash`);
  await expect(sheet).toBeVisible();
  // The desktop's own rows, from the keymap the menus read.
  await expect(sheet.getByText("New document", { exact: true })).toBeVisible();
  await expect(sheet.getByText("Close tab", { exact: true })).toHaveCount(0);
  await shot(page, "shortcut-sheet-desktop-light");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  await current.app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows()[0].webContents.send("app.menuIntent", {
      intent: "shortcuts.open",
    });
  });
  await expect(sheet).toBeVisible();
});

test("What's New: one pill after a minor upgrade, never after a first run (OB3)", async () => {
  const userData = newUserData();
  current = await launch({ userData, env: ON });
  let page = await firstPage(current.app);
  await expect(sheet(page)).toBeVisible({ timeout: 60_000 });
  await sheet(page).getByRole("button", { name: "Start Writing" }).click();
  await expect(sheet(page)).toBeHidden();
  const version = await current.app.evaluate(({ app }) => app.getVersion());
  await current.app.close();

  // The library remembers this version: fake the one before (a minor below).
  const [major, minor] = version.split(".").map(Number);
  const older = minor > 0 ? `${major}.${minor - 1}.0` : `${major - 1}.9.0`;
  const library = new Database(join(userData, "library", "library.sqlite"));
  expect(
    library
      .query("SELECT value FROM meta WHERE key = 'last_seen_version'")
      .get(),
  ).toEqual({ value: version });
  library.run("UPDATE meta SET value = ? WHERE key = 'last_seen_version'", [
    older,
  ]);
  library.close();

  // This version has notes bundled (the build lists `desktop/whats-new/`).
  current = await launch({
    userData,
    env: { ...ON, TINYDOCY_NOTES_VERSIONS_TEST: JSON.stringify([version]) },
  });
  page = await firstPage(current.app);
  await setSize(current, 1280, 820);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  const pill = pillText(page, `TinyDocy is updated to ${major}.${minor}.`);
  await expect(pill).toBeVisible({ timeout: 20_000 });
  // The pill stays 5 s. (Below 720 px the editor's pills sit above the
  // phone bar, which shows only while editing: no narrow shot.)
  await shot(page, "onboarding-whats-new-pill-light");
  await page.emulateMedia({ colorScheme: "dark" });
  await shot(page, "onboarding-whats-new-pill-dark");
  await page.emulateMedia({ colorScheme: "light" });
  // It never takes focus.
  await expect(page.locator(EDITOR).first()).not.toBeFocused();
  const opened = current.app.waitForEvent("window", {
    predicate: (window) => window.url().includes("/whats-new"),
  });
  await page.getByRole("button", { name: "What's New" }).click();
  expect((await opened).url()).toContain("/whats-new");
  // A trip through a list and back never shows it again (#285 review).
  await page
    .getByRole("navigation", { name: "Files" })
    .getByRole("button", { name: "Recent", exact: true })
    .click();
  await page
    .getByRole("navigation", { name: "Files" })
    .getByRole("button", { name: "Playground", exact: true })
    .click();
  await page.locator(EDITOR).first().waitFor();
  await page.waitForTimeout(12_000);
  await expect(pill).toHaveCount(0);
  await current.app.close();

  const after = new Database(join(userData, "library", "library.sqlite"));
  expect(
    after.query("SELECT value FROM meta WHERE key = 'last_seen_version'").get(),
  ).toEqual({ value: version });
  after.close();
});
