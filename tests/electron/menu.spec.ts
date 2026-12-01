/**
 * The native menu and window chrome (P2.9a; UX §2.1, §2.4; preferences
 * design §4.5): the menu's items reach the focused window as intents, the
 * window reports what the menu shows, and the title bar row matches the
 * OS. Menu items are clicked through Electron (`MenuItem.click`), the way
 * the OS would; Playwright's keyboard never reaches native accelerators.
 */
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { firstPage, type Launched, launch } from "./helpers";

const EDITOR = '.tiptap[contenteditable="true"]';

let current: Launched | null = null;
test.afterEach(async () => {
  const launched = current;
  current = null;
  if (!launched || launched.hasExited()) return;
  await launched.app.close().catch(() => undefined);
});

/** Clicks a menu item by id, as the OS would, in the focused window. */
async function clickMenu(launched: Launched, id: string): Promise<void> {
  await launched.app.evaluate(({ BrowserWindow, Menu }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    if (!item) throw new Error(`no menu item ${itemId}`);
    const window = BrowserWindow.getAllWindows()[0];
    item.click(undefined, window, window.webContents);
  }, id);
}

/** A menu item's state as the menu shows it now. */
async function menuItem(launched: Launched, id: string) {
  return launched.app.evaluate(({ Menu }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    return item
      ? {
          label: item.label,
          checked: item.checked,
          enabled: item.enabled,
          accelerator: item.accelerator ?? null,
        }
      : null;
  }, id);
}

async function openDocument(launched: Launched): Promise<Page> {
  const page = await firstPage(launched.app);
  await launched.app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    window.setContentSize(1280, 820);
    // Menus act on the focused window, else the newest: a hidden test
    // window is never focused, so it is the newest.
  });
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  return page;
}

test("the menu has every top-level menu and no reload, DevTools or zoom", async () => {
  current = await launch();
  await openDocument(current);
  const menu = await current.app.evaluate(({ Menu }) => {
    const walk = (
      items: Electron.MenuItem[],
    ): { label: string; role: string | null }[] =>
      items.flatMap((item) => [
        { label: item.label, role: item.role ?? null },
        ...(item.submenu ? walk(item.submenu.items) : []),
      ]);
    const top = Menu.getApplicationMenu()?.items ?? [];
    return { top: top.map((item) => item.label), all: walk(top) };
  });
  expect(menu.top).toEqual(
    expect.arrayContaining(["File", "Edit", "View", "Window", "Help"]),
  );
  const roles = menu.all.map((item) => item.role?.toLowerCase());
  for (const role of ["reload", "forcereload", "toggledevtools", "zoomin"])
    expect(roles).not.toContain(role);
});

test("View › Text Size, Page Width and Reading Mode reach the page", async () => {
  current = await launch();
  const launched = current;
  const page = await openDocument(launched);
  const html = page.locator("html");

  // The window told main what its menu shows.
  await expect
    .poll(() => menuItem(launched, "outline.toggle"))
    .toMatchObject({
      enabled: true,
    });

  await clickMenu(launched, "text.larger");
  await expect(html).toHaveAttribute("data-text-size", "18");
  await expect(
    page.getByRole("status").filter({ hasText: "Text size 18 px" }),
  ).toHaveCount(1);
  await clickMenu(launched, "text.reset");
  await expect(html).not.toHaveAttribute("data-text-size", /.+/);

  // Page Width ▸ is this document's (preferences §4.5): its frame, never
  // the app-wide attribute.
  await clickMenu(launched, "page.width.wide");
  await expect(page.locator(".page-frame")).toHaveAttribute(
    "data-doc-width",
    "wide",
  );
  await expect(html).not.toHaveAttribute("data-page-width", "wide");
  await expect
    .poll(async () => (await menuItem(launched, "page.width.wide"))?.checked)
    .toBe(true);

  await clickMenu(launched, "page.font.serif");
  await expect(html).toHaveAttribute("data-page-font", "serif");
  await expect
    .poll(async () => (await menuItem(launched, "page.font.serif"))?.checked)
    .toBe(true);

  await clickMenu(launched, "reading.toggle");
  await expect(html).toHaveAttribute("data-reading", "");
  await expect
    .poll(async () => (await menuItem(launched, "reading.toggle"))?.checked)
    .toBe(true);
  await clickMenu(launched, "reading.toggle");
  await expect(html).not.toHaveAttribute("data-reading", "");
});

test("Edit › Undo runs the editor's undo, not the native one", async () => {
  current = await launch();
  const launched = current;
  const page = await openDocument(launched);
  const title = page.locator(`${EDITOR} h1`).first();
  await title.click();
  await page.keyboard.type("Menu undo");
  await expect(title).toHaveText("Menu undo");
  // Yjs groups typing into one step after its capture timeout.
  await page.waitForTimeout(600);
  await clickMenu(launched, "edit.undo");
  await expect(title).toHaveText("");
  await clickMenu(launched, "edit.redo");
  await expect(title).toHaveText("Menu undo");
});

test("View › Hide Sidebar hides the files sidebar; the title bar row matches the OS", async () => {
  current = await launch();
  const launched = current;
  const page = await openDocument(launched);
  const files = page.getByRole("navigation", { name: "Files" });
  await expect(files).toBeVisible();

  await clickMenu(launched, "sidebar.toggle");
  await expect(files).toBeHidden();
  await expect
    .poll(async () => (await menuItem(launched, "sidebar.toggle"))?.label)
    .toMatch(/^Show sidebar$/i);
  await clickMenu(launched, "sidebar.toggle");
  await expect(files).toBeVisible();

  const titlebar = page.getByTestId("desktop-titlebar");
  if (process.platform === "linux") {
    // The native frame and menu bar; no row of ours at this width.
    await expect(titlebar).toHaveCount(0);
  } else {
    await expect(titlebar).toHaveAttribute("data-platform", process.platform);
    const height = await titlebar.evaluate(
      (node) => node.getBoundingClientRect().height,
    );
    expect(height).toBe(40);
  }
  // The window's title is the document's ("Untitled" until it has one).
  await expect
    .poll(() =>
      launched.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].getTitle(),
      ),
    )
    .toMatch(/^Untitled( – TinyDocy)?$/);
});

test("File › Import… runs the library's import (P2.8b)", async () => {
  current = await launch();
  const launched = current;
  const page = await openDocument(launched);
  await expect
    .poll(async () => (await menuItem(launched, "import"))?.enabled)
    .toBe(true);
  const folder = mkdtempSync(join(tmpdir(), "tinydocy-menu-import-"));
  const file = join(folder, "menu-import.md");
  writeFileSync(file, "# From the menu\n\nImported through File › Import….\n");
  await launched.app.evaluate(({ dialog }, picked) => {
    dialog.showOpenDialog = (async () => ({
      canceled: false,
      filePaths: [picked],
    })) as typeof dialog.showOpenDialog;
  }, file);
  await clickMenu(launched, "import");
  await expect(page.locator(`${EDITOR} h1`).first()).toHaveText(
    "From the menu",
    { timeout: 15_000 },
  );
});
