/**
 * File › Send a Copy ▸ and File › Print… (P2.8+; details spec §8.1, UX
 * §2.4): the app menu runs the same actions as the document's ⋯ › Send a
 * Copy ▸ for the document on screen. Print… is on ⌘P / Ctrl+P and waits
 * for images (P2.9b+). Both are disabled while the window shows a list,
 * not a document. Menu items are clicked as the OS would; the save dialog
 * is stubbed in main and `window.print` is a recorder.
 */
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  type ElectronApplication,
  expect,
  type Page,
  test,
} from "@playwright/test";

import { firstPage, type Launched, launch } from "./helpers";

const EDITOR = '.tiptap[contenteditable="true"]';

let current: Launched | null = null;
test.afterEach(async () => {
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  await launched.app.close().catch(() => undefined);
});

function stubSave(app: ElectronApplication, path: string) {
  return app.evaluate(({ dialog }, filePath) => {
    dialog.showSaveDialog = (async () => ({
      canceled: false,
      filePath,
    })) as typeof dialog.showSaveDialog;
  }, path);
}

type MenuItemState = {
  enabled: boolean;
  accelerator: string | null;
} | null;

const menuItem = (app: ElectronApplication, id: string) =>
  app.evaluate(({ Menu }, itemId): MenuItemState => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    return item
      ? { enabled: item.enabled, accelerator: item.accelerator ?? null }
      : null;
  }, id);

/** Clicks an application menu item for the first window, as the OS would. */
const clickMenu = (app: ElectronApplication, id: string) =>
  app.evaluate(({ BrowserWindow, Menu }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    const window = BrowserWindow.getAllWindows()[0];
    item?.click(undefined, window, window.webContents);
  }, id);

const prints = (page: Page) =>
  page.evaluate(() => (window as unknown as { __prints?: number }).__prints);

test("File › Send a Copy ▸ and Print… act on the document on screen", async () => {
  current = await launch();
  const { app } = current;
  const page = await firstPage(app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  await page.locator(`${EDITOR} h1`).first().click();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("Menus");
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("Sent from the File menu.");
  await expect(page.getByRole("tree", { name: "Library" })).toContainText(
    "Menus",
    { timeout: 15_000 },
  );

  // A document on screen: everything is on, Print… on ⌘P / Ctrl+P.
  await expect
    .poll(async () => (await menuItem(app, "sendCopy"))?.enabled)
    .toBe(true);
  expect(await menuItem(app, "doc.print")).toEqual({
    enabled: true,
    accelerator: "CmdOrCtrl+P",
  });
  expect((await menuItem(app, "sendCopy.share")) !== null).toBe(
    process.platform === "darwin",
  );

  const dir = mkdtempSync(join(tmpdir(), "tinydocy-send-copy-"));
  await stubSave(app, join(dir, "Menus.md"));
  await clickMenu(app, "sendCopy.md");
  await expect(page.getByText("Exported “Menus.md”.").first()).toBeVisible({
    timeout: 15_000,
  });
  expect(readFileSync(join(dir, "Menus.md"), "utf8")).toContain(
    "Sent from the File menu.",
  );

  await stubSave(app, join(dir, "Menus.html"));
  await clickMenu(app, "sendCopy.html");
  await expect(page.getByText("Exported “Menus.html”.").first()).toBeVisible({
    timeout: 15_000,
  });
  expect(readFileSync(join(dir, "Menus.html"), "utf8")).toContain(
    "<title>Menus</title>",
  );

  await app.evaluate(({ clipboard }) => clipboard.clear());
  await clickMenu(app, "sendCopy.copyMarkdown");
  await expect
    .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
    .toContain("Sent from the File menu.");

  await page.evaluate(() => {
    const target = window as unknown as { __prints: number };
    target.__prints = 0;
    window.print = () => {
      target.__prints += 1;
    };
  });
  await clickMenu(app, "doc.print");
  await expect.poll(() => prints(page)).toBe(1);

  // The Settings window focused: the menu follows it, never a document
  // behind it, so both are off; back on the document window, both are on.
  // (Hidden test windows can't take focus, so the focus is stood in for.)
  const settingsOpened = app.waitForEvent("window", {
    predicate: (opened) => opened.url().includes("/settings"),
  });
  await app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById("settings.open")?.click();
  });
  await settingsOpened;
  const focus = (which: "settings" | "document") =>
    app.evaluate(({ app: electronApp, BrowserWindow }, target) => {
      const all = BrowserWindow.getAllWindows();
      const window = all.find(
        (candidate) =>
          candidate.webContents.getURL().includes("/settings") ===
          (target === "settings"),
      );
      BrowserWindow.getFocusedWindow = () => window ?? null;
      electronApp.emit("browser-window-focus", {}, window);
    }, which);
  await focus("settings");
  await expect
    .poll(async () => (await menuItem(app, "sendCopy"))?.enabled)
    .toBe(false);
  expect((await menuItem(app, "doc.print"))?.enabled).toBe(false);
  await focus("document");
  await expect
    .poll(async () => (await menuItem(app, "sendCopy"))?.enabled)
    .toBe(true);
  expect((await menuItem(app, "doc.print"))?.enabled).toBe(true);

  // A list on screen (Trash): nothing to send or print.
  await page
    .getByRole("navigation", { name: "Files" })
    .getByRole("button", { name: /^Trash/ })
    .click();
  await expect(page.getByRole("heading", { name: "Trash" })).toBeVisible();
  await expect
    .poll(async () => (await menuItem(app, "sendCopy"))?.enabled)
    .toBe(false);
  expect((await menuItem(app, "sendCopy.md"))?.enabled).toBe(false);
  expect((await menuItem(app, "doc.print"))?.enabled).toBe(false);
});
