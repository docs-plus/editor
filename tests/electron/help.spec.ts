/**
 * The Help menu's P3.4 items (test and release strategy §4.5, §5.4):
 * - What's New opens one window on the bundled notes, with no preload,
 *   that never loads another app page; About › Release notes opens it too;
 * - Report a Problem shows the native dialog and opens the mail app on the
 *   feedback alias, or the `desktop-bug` form, with versions only.
 *
 * The native dialog and `shell.openExternal` are replaced in main through
 * Playwright (`app.evaluate` gets main's `electron` module), the way the
 * menu specs click items: Playwright can't press a native dialog's buttons.
 */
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

async function documentWindow(launched: Launched): Promise<Page> {
  const page = await firstPage(launched.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  return page;
}

async function clickMenu(launched: Launched, id: string): Promise<void> {
  await launched.app.evaluate(({ BrowserWindow, Menu }, itemId) => {
    const item = Menu.getApplicationMenu()?.getMenuItemById(itemId);
    if (!item) throw new Error(`no menu item ${itemId}`);
    const window = BrowserWindow.getAllWindows()[0];
    item.click(undefined, window, window.webContents);
  }, id);
}

const whatsNewWindows = (launched: Launched) =>
  launched.app.evaluate(
    ({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().filter((window) =>
        window.webContents.getURL().endsWith("/whats-new"),
      ).length,
  );

async function openWhatsNew(launched: Launched): Promise<Page> {
  const opened = launched.app.waitForEvent("window", {
    predicate: (page) => page.url().includes("/whats-new"),
  });
  await clickMenu(launched, "help.whatsNew");
  const page = await opened;
  await page.getByRole("heading", { level: 1, name: "What's New" }).waitFor();
  return page;
}

test("What's New: one window on the bundled notes, with no bridge", async () => {
  current = await launch();
  await documentWindow(current);
  const page = await openWhatsNew(current);
  await expect(page).toHaveTitle("What's New");
  expect(await page.evaluate(() => "tinydocy" in window)).toBe(false);

  // Its page never becomes another app page (a document window without
  // its preload): a navigation to the app's root is refused.
  await page.evaluate(() => {
    window.location.href = "app://tinydocy/";
  });
  await page.waitForTimeout(500);
  expect(page.url()).toBe("app://tinydocy/whats-new");

  // Opening it again brings the same window forward.
  await clickMenu(current, "help.whatsNew");
  await page.waitForTimeout(300);
  expect(await whatsNewWindows(current)).toBe(1);
});

test("About › Release notes opens What's New over the guarded channel", async () => {
  current = await launch();
  const launched = current;
  await documentWindow(launched);
  const settingsOpened = launched.app.waitForEvent("window", {
    predicate: (page) => page.url().includes("/settings"),
  });
  await clickMenu(launched, "settings.open");
  const settings = await settingsOpened;
  await settings.getByRole("tablist", { name: "Settings" }).waitFor();
  await settings.getByRole("tab", { name: "About" }).click();

  const opened = launched.app.waitForEvent("window", {
    predicate: (page) => page.url().includes("/whats-new"),
  });
  await settings.getByRole("button", { name: "Release notes" }).click();
  await (await opened)
    .getByRole("heading", { level: 1, name: "What's New" })
    .waitFor();
  expect(await whatsNewWindows(launched)).toBe(1);
});

type Opened = { urls: string[]; boxes: { buttons: string[] }[] };

/** Answers the next Report dialogs with `responses`, and records opens. */
async function stubReport(launched: Launched, responses: number[]) {
  await launched.app.evaluate(({ dialog, shell }, answers) => {
    const record: Opened = { urls: [], boxes: [] };
    (globalThis as { __report?: Opened }).__report = record;
    const queue = [...answers];
    const show = async (...args: unknown[]) => {
      const options = args.at(-1) as { buttons: string[] };
      record.boxes.push({ buttons: options.buttons });
      return { response: queue.shift() ?? -1, checkboxChecked: false };
    };
    dialog.showMessageBox = show as typeof dialog.showMessageBox;
    shell.openExternal = (async (url: string) => {
      record.urls.push(url);
    }) as typeof shell.openExternal;
  }, responses);
}

const reported = (launched: Launched) =>
  launched.app.evaluate(
    () => (globalThis as { __report?: Opened }).__report as Opened,
  );

test("Report a Problem: email by default, GitHub, or nothing", async () => {
  current = await launch({
    env: {
      TINYDOCY_FEEDBACK_EMAIL: "feedback@example.com",
      // Open for real, into the stub below (not just a log line).
      TINYDOCY_EXTERNAL_OPEN: "open",
    },
  });
  const launched = current;
  await documentWindow(launched);
  await stubReport(launched, [0, 1, 2]);
  for (let i = 0; i < 3; i++) await clickMenu(launched, "help.report");
  await expect
    .poll(async () => (await reported(launched)).boxes.length)
    .toBe(3);

  const { urls, boxes } = await reported(launched);
  expect(boxes[0]?.buttons).toEqual(["Email…", "GitHub…", "Cancel"]);
  expect(urls).toHaveLength(2);
  const version = await launched.app.evaluate(({ app }) => app.getVersion());
  const mail = new URL(urls[0] ?? "");
  expect(mail.protocol).toBe("mailto:");
  expect(mail.pathname).toBe("feedback@example.com");
  expect(mail.searchParams.get("subject")).toBe(`TinyDocy ${version} problem`);
  expect(mail.searchParams.get("body")).toContain(`TinyDocy ${version}`);
  const issue = new URL(urls[1] ?? "");
  expect(issue.searchParams.get("template")).toBe("desktop-bug.yml");
  expect(issue.searchParams.get("version")).toBe(version);
  expect(issue.searchParams.get("os")).toMatch(/^(macOS|Windows|Linux) /);
});

test("Report a Problem shows one dialog at a time", async () => {
  current = await launch({ env: { TINYDOCY_EXTERNAL_OPEN: "open" } });
  const launched = current;
  await documentWindow(launched);
  // A dialog that stays open until the test answers it.
  await launched.app.evaluate(({ dialog }) => {
    const state = globalThis as {
      __shown?: number;
      __answer?: (value: {
        response: number;
        checkboxChecked: boolean;
      }) => void;
    };
    state.__shown = 0;
    dialog.showMessageBox = (() => {
      state.__shown = (state.__shown ?? 0) + 1;
      return new Promise((resolve) => {
        state.__answer = resolve;
      });
    }) as unknown as typeof dialog.showMessageBox;
  });
  const shown = () =>
    launched.app.evaluate(() => (globalThis as { __shown?: number }).__shown);
  await clickMenu(launched, "help.report");
  await clickMenu(launched, "help.report");
  await expect.poll(shown).toBe(1);
  // Cancel it; the next click shows a dialog again.
  await launched.app.evaluate(() => {
    const state = globalThis as {
      __answer?: (value: {
        response: number;
        checkboxChecked: boolean;
      }) => void;
    };
    state.__answer?.({ response: -1, checkboxChecked: false });
  });
  await expect
    .poll(async () => {
      await clickMenu(launched, "help.report");
      return shown();
    })
    .toBe(2);
});

test("Report a Problem without an alias offers GitHub only", async () => {
  current = await launch({
    env: { TINYDOCY_FEEDBACK_EMAIL: "", TINYDOCY_EXTERNAL_OPEN: "open" },
  });
  const launched = current;
  await documentWindow(launched);
  await stubReport(launched, [0]);
  await clickMenu(launched, "help.report");
  await expect.poll(async () => (await reported(launched)).urls.length).toBe(1);
  const { urls, boxes } = await reported(launched);
  expect(boxes[0]?.buttons).toEqual(["GitHub…", "Cancel"]);
  expect(urls[0]).toContain("template=desktop-bug.yml");
});
