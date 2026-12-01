/**
 * The Settings window (P2.9b; UX §7, preferences design §4.1): one
 * instance on its own page, main's preferences in `meta('prefs')` applied
 * live to every window, the page preferences shared with document windows,
 * Back up now over the storage worker, and a sender check that keeps the
 * window off the document channels.
 *
 * Screenshots for the design review land in `test-results-electron/`
 * (`settings-*.png`); `DESIGN_SHOTS=<dir>` also copies them there.
 */
import { copyFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { firstPage, type Launched, launch, newUserData, ROOT } from "./helpers";

const EDITOR = '.tiptap[contenteditable="true"]';
const RESULTS = join(ROOT, "test-results-electron");

type Bridge = {
  invoke(
    channel: string,
    args: unknown,
  ): Promise<{ ok: boolean; value?: unknown; error?: { code: string } }>;
};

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

async function documentWindow(launched: Launched): Promise<Page> {
  const page = await firstPage(launched.app);
  await page.locator(EDITOR).first().waitFor({ timeout: 60_000 });
  return page;
}

/** Opens Settings from the menu, as ⌘, would, and returns its page. */
async function openSettings(launched: Launched): Promise<Page> {
  const opened = launched.app.waitForEvent("window", {
    predicate: (page) => page.url().includes("/settings"),
  });
  await launched.app.evaluate(({ Menu }) => {
    Menu.getApplicationMenu()?.getMenuItemById("settings.open")?.click();
  });
  const page = await opened;
  await page.getByRole("tablist", { name: "Settings" }).waitFor();
  return page;
}

const settingsWindows = (launched: Launched) =>
  launched.app.evaluate(
    ({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().filter((window) =>
        window.webContents.getURL().includes("/settings"),
      ).length,
  );

test("General: Appearance and Interface zoom apply to every window and persist", async () => {
  const userData = newUserData();
  current = await launch({ userData });
  let launched = current;
  const doc = await documentWindow(launched);
  const settings = await openSettings(launched);
  await expect(settings).toHaveTitle("General");
  await expect(
    settings.getByRole("tab", { name: "General", selected: true }),
  ).toBeFocused();

  await settings.getByRole("radio", { name: "Dark" }).click();
  await expect
    .poll(() =>
      launched.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource),
    )
    .toBe("dark");
  await expect(doc.locator("html")).toHaveClass(/\bdark\b/);
  await expect(settings.locator("html")).toHaveClass(/\bdark\b/);

  await settings.getByRole("combobox", { name: "Interface zoom" }).click();
  await settings.getByRole("option", { name: "125 %" }).click();
  await expect
    .poll(() =>
      launched.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map((window) =>
          window.webContents.getZoomFactor(),
        ),
      ),
    )
    .toEqual([1.25, 1.25]);
  await shot(settings, "settings-general-dark");

  // A second open brings the same window forward on the pane it names.
  await doc.evaluate(() =>
    (window as unknown as { tinydocy: Bridge }).tinydocy.invoke(
      "settings.open",
      { pane: "storage" },
    ),
  );
  await expect(settings).toHaveTitle("Storage");
  expect(await settingsWindows(launched)).toBe(1);

  // Stored in the library: a new run starts dark, zoomed, on Storage.
  await launched.app.close();
  current = await launch({ userData });
  launched = current;
  await documentWindow(launched);
  await expect
    .poll(() =>
      launched.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource),
    )
    .toBe("dark");
  const again = await openSettings(launched);
  await expect(again).toHaveTitle("Storage");
  await expect(again.getByRole("radio", { name: "Dark" })).toHaveCount(0);
  await again.getByRole("tab", { name: "General" }).click();
  await expect(again.getByRole("radio", { name: "Dark" })).toBeChecked();

  // Reset to defaults, with Undo.
  await again.getByRole("button", { name: "Reset to defaults" }).click();
  await expect
    .poll(() =>
      launched.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource),
    )
    .toBe("system");
  await again.getByRole("button", { name: "Undo" }).click();
  await expect
    .poll(() =>
      launched.app.evaluate(({ nativeTheme }) => nativeTheme.themeSource),
    )
    .toBe("dark");
});

test("Page and Writing change every document window at once", async () => {
  current = await launch();
  const launched = current;
  const doc = await documentWindow(launched);
  const settings = await openSettings(launched);
  const html = doc.locator("html");

  await settings.getByRole("tab", { name: "Page" }).click();
  await expect(settings).toHaveTitle("Page");
  await expect(
    settings.getByText("For all documents on this computer."),
  ).toBeVisible();
  await expect(settings.getByText("Reading mode")).toHaveCount(0);
  await settings
    .getByRole("radiogroup", { name: "Width" })
    .getByRole("radio", { name: "Wide" })
    .check();
  await expect(html).toHaveAttribute("data-page-width", "wide");
  await settings.getByRole("button", { name: "Larger text" }).click();
  await expect(html).toHaveAttribute("data-text-size", "18");
  await shot(settings, "settings-page-light");

  // Chip colour (search-linking §4.2a C10): one Tab stop; the arrows move
  // and apply it; no attribute means Blue, the default.
  const chipColours = settings.getByRole("radiogroup", { name: "Chip colour" });
  await expect(chipColours.getByRole("radio")).toHaveCount(6);
  await expect(
    chipColours.getByRole("radio", { name: "Blue (default)" }),
  ).toBeChecked();
  await expect(html).not.toHaveAttribute("data-chip-color", /./);
  await chipColours.getByRole("radio", { name: "Teal" }).click();
  await expect(html).toHaveAttribute("data-chip-color", "teal");
  await chipColours.getByRole("radio", { name: "Teal" }).press("ArrowLeft");
  await expect(html).toHaveAttribute("data-chip-color", "rose");
  await chipColours.getByRole("radio", { name: "Blue (default)" }).click();
  await expect(html).not.toHaveAttribute("data-chip-color", /./);
  await shot(settings, "settings-page-chip-colour-light");

  await settings.getByRole("tab", { name: "Writing" }).click();
  const spelling = settings.getByRole("switch", {
    name: "Check spelling while typing",
  });
  await spelling.click();
  await expect(html).toHaveAttribute("spellcheck", "false");
  await settings
    .getByRole("switch", { name: "Smart quotes and dashes" })
    .click();
  await expect(html).toHaveAttribute("data-smart-quotes", "off");
  await shot(settings, "settings-writing-light");
});

test("Storage: Back up now takes today's snapshot", async () => {
  current = await launch();
  const launched = current;
  await documentWindow(launched);
  const settings = await openSettings(launched);
  await settings.getByRole("tab", { name: "Storage" }).click();
  await expect(settings.getByTestId("snapshot-status")).toHaveText(
    /No daily snapshots yet|kept/,
  );
  await settings.getByRole("button", { name: "Back up now" }).click();
  await expect(settings.getByTestId("snapshot-status")).toHaveText(
    /1 kept · last taken today\./,
    { timeout: 20_000 },
  );
  await shot(settings, "settings-storage-light");
  await settings.getByRole("tab", { name: "About" }).click();
  await expect(settings.getByText(/^TinyDocy \d/)).toBeVisible();
  await expect(settings.getByText(/Electron \d+/)).toBeVisible();
});

test("the Settings window gets the Settings channels only", async () => {
  current = await launch();
  const launched = current;
  await documentWindow(launched);
  const settings = await openSettings(launched);
  const answers = await settings.evaluate(async () => {
    const t = (window as unknown as { tinydocy: Bridge }).tinydocy;
    const code = async (channel: string, args: unknown) => {
      const result = await t.invoke(channel, args);
      return result.ok ? "ok" : result.error?.code;
    };
    return {
      prefs: await code("prefs.get", {}),
      open: await code("doc.open", {
        docId: "00000000-0000-4000-8000-000000000000",
      }),
      sidebar: await code("index.sidebar", {}),
      menu: await code("app.menuState", {}),
      badZoom: await code("prefs.set", { zoom: 33 }),
      extraKey: await code("prefs.set", { appearance: "dark", font: "x" }),
    };
  });
  expect(answers).toEqual({
    prefs: "ok",
    open: "forbidden",
    sidebar: "forbidden",
    menu: "forbidden",
    badZoom: "invalid_argument",
    extraKey: "invalid_argument",
  });
});

test("⌘, in a document window opens Settings, and Esc closes it", async () => {
  current = await launch();
  const launched = current;
  const doc = await documentWindow(launched);
  await doc.locator(EDITOR).first().click();
  const opened = launched.app.waitForEvent("window", {
    predicate: (page) => page.url().includes("/settings"),
  });
  await doc.keyboard.press("ControlOrMeta+Comma");
  const settings = await opened;
  await settings.getByRole("tablist", { name: "Settings" }).waitFor();
  // ⌘, opened Settings, so Subscript didn't run in the document.
  expect(await doc.locator(`${EDITOR} sub`).count()).toBe(0);
  // The window closes during the key press.
  await settings.keyboard.press("Escape").catch(() => undefined);
  await expect.poll(() => settingsWindows(launched)).toBe(0);
});

test("interface zoom keeps the native chrome in step (#216 review)", async () => {
  current = await launch();
  const launched = current;
  const doc = await documentWindow(launched);
  const settings = await openSettings(launched);
  const shots = process.env.DESIGN_SHOTS;
  await launched.app.evaluate(({ BrowserWindow }) => {
    for (const window of BrowserWindow.getAllWindows())
      if (!window.webContents.getURL().includes("/settings"))
        window.setContentSize(1280, 820);
  });
  for (const zoom of [75, 100, 150, 200]) {
    await settings.getByRole("combobox", { name: "Interface zoom" }).click();
    await settings
      .getByRole("option", { name: `${zoom} %`, exact: true })
      .click();
    const factor = zoom / 100;
    // The Settings window is 680 px of panes at the zoom, kept inside its
    // display's work area (a 200 % zoom on a 1024 px CI display is clamped:
    // #216 review). Main and the test read the same work area.
    await expect
      .poll(async () => {
        const windows = await launched.app.evaluate(
          ({ BrowserWindow, screen }) =>
            BrowserWindow.getAllWindows().map((window) => ({
              settings: window.webContents.getURL().includes("/settings"),
              zoom: window.webContents.getZoomFactor(),
              width: window.getSize()[0],
              areaWidth: screen.getDisplayMatching(window.getBounds()).workArea
                .width,
              buttons:
                process.platform === "darwin"
                  ? window.getWindowButtonPosition()
                  : null,
            })),
        );
        const settingsWindow = windows.find((window) => window.settings);
        const docWindow = windows.find((window) => !window.settings);
        return {
          settingsZoom: settingsWindow?.zoom,
          // 0 when it is exactly 680 × zoom, or the work area's width.
          settingsWidthOff:
            settingsWindow &&
            settingsWindow.width -
              Math.min(Math.round(680 * factor), settingsWindow.areaWidth),
          docZoom: docWindow?.zoom,
          // macOS: traffic lights centred in the zoomed row; other OSes
          // have none (Windows draws its caption, Linux a native frame).
          buttons: docWindow?.buttons ?? null,
        };
      })
      .toEqual({
        settingsZoom: factor,
        settingsWidthOff: 0,
        docZoom: factor,
        buttons:
          process.platform === "darwin"
            ? { x: 14, y: Math.round((Math.round(40 * factor) - 14) / 2) }
            : null,
      });
    if (process.platform === "darwin") {
      const inset = await doc
        .getByTestId("desktop-titlebar")
        .evaluate((row) => getComputedStyle(row).paddingInlineStart);
      expect(Number.parseFloat(inset)).toBeCloseTo(78 / factor, 1);
    }
    if (shots) await shot(doc, `zoom-${zoom}-${process.platform}`);
  }
});
