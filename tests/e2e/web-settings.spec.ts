import { expect, type Locator, type Page, test } from "@playwright/test";

import {
  expectNoSeriousA11yViolations,
  GECKO_ROLE_CRASH,
} from "./helpers/a11y";
import { EditorPage, typeInNewParagraphAtEnd } from "./helpers/editor-page";
import { type Look, lookMarker } from "./helpers/look";
import { storedCopies } from "./helpers/offline-store";
import { paletteFocus } from "./helpers/palette";

/*
 * The web Settings dialog (W13, preferences design §4.2): ⋯ › Settings…,
 * the palette and the Page popover's "Page settings…" open it; a Dialog
 * with a vertical tablist from 640 px, a full-height sheet with a pane
 * list below. Every control applies at once through the stores the rest of
 * the page already reads.
 *
 * The dialog lands dark (`NEXT_PUBLIC_WEB_SETTINGS`): `open()` sets
 * `window.__TINYDOCY_WEB_SETTINGS`, which `next dev` honours.
 *
 * Every browser opens in the new look; `open(page, "classic")` seeds the
 * `classic-kept` marker for the previous look (`helpers/look.ts`).
 *
 * `SETTINGS_SHOTS_DIR=<dir>` also saves the design-review screenshots.
 */

const SHOTS = process.env.SETTINGS_SHOTS_DIR;
const PHONE = { width: 390, height: 844 };

async function open(
  page: Page,
  look: Look,
  { dark = false, docId }: { dark?: boolean; docId?: string } = {},
) {
  await page.addInitScript(
    ({ look, dark }) => {
      // The dialog is dark (NEXT_PUBLIC_WEB_SETTINGS); `next dev` turns it
      // on for a test that asks.
      window.__TINYDOCY_WEB_SETTINGS = true;
      if (sessionStorage.getItem("seeded")) return;
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem("tinydocy-look", look);
      localStorage.setItem("tinydocy-theme", dark ? "dark" : "light");
    },
    { look: lookMarker(look), dark },
  );
  const editor = new EditorPage(page);
  await editor.goto(docId);
  await editor.waitForSync();
  // Next's dev indicator sits over the bar's first cells on phones.
  await page.addStyleTag({
    content: "nextjs-portal { display: none !important; }",
  });
  return editor;
}

const html = (page: Page) => page.locator("html");
const more = (page: Page) =>
  page
    .locator('[role="toolbar"][data-variant="fixed"]')
    .getByRole("button", { name: "More formatting" });
const settings = (page: Page) =>
  page.getByRole("dialog", { name: /^Settings/ });

async function settled(dialog: Locator) {
  await dialog.evaluate((el) =>
    Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)),
  );
}

async function openFromMore(page: Page) {
  await more(page).click();
  await page
    .getByRole("menu", { name: "More formatting" })
    .getByRole("menuitem", { name: "Settings…" })
    .click();
  const dialog = settings(page);
  await expect(dialog).toBeVisible();
  await settled(dialog);
  return dialog;
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

test.describe("web Settings dialog", () => {
  test("⋯ › Settings… opens General; arrows switch panes; Esc returns to ⋯", async ({
    page,
  }) => {
    await open(page, "new");
    const dialog = await openFromMore(page);
    const tabs = dialog.getByRole("tablist", { name: "Settings" });
    await expect(tabs.getByRole("tab")).toHaveText([
      "General",
      "Page",
      "Writing",
      "Privacy",
    ]);
    const general = tabs.getByRole("tab", { name: "General" });
    await expect(general).toHaveAttribute("aria-selected", "true");
    await expect(general).toBeFocused();
    await expect(
      dialog.getByRole("tabpanel").getByRole("heading", { name: "General" }),
    ).toBeVisible();

    await page.keyboard.press("ArrowDown");
    await expect(tabs.getByRole("tab", { name: "Page" })).toBeFocused();
    await expect(
      dialog.getByText("For all documents in this browser."),
    ).toBeVisible();
    await page.keyboard.press("End");
    await expect(tabs.getByRole("tab", { name: "Privacy" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.keyboard.press("ArrowDown");
    await expect(general).toHaveAttribute("aria-selected", "true");

    await expectNoSeriousA11yViolations(page, ['[role="dialog"]']);
    await page.keyboard.press("Escape");
    // Not `toBeHidden()` on the role locator: reading the closing dialog's
    // name crashes Playwright's Gecko (GECKO_ROLE_CRASH, helpers/a11y.ts).
    await expect(page.locator('[role="dialog"]')).toHaveCount(0);
    await expect(more(page)).toBeFocused();
  });

  test("reopens on the last pane used", async ({ page }) => {
    await open(page, "new");
    let dialog = await openFromMore(page);
    await dialog.getByRole("tab", { name: "Writing" }).click();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    dialog = await openFromMore(page);
    await expect(dialog.getByRole("tab", { name: "Writing" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(
      dialog.getByRole("switch", { name: "Smart quotes and dashes" }),
    ).toBeChecked();
  });

  test("General: appearance, contrast and motion apply at once; Reset has Undo", async ({
    page,
  }) => {
    await open(page, "new");
    const dialog = await openFromMore(page);
    const appearance = dialog.getByRole("radiogroup", { name: "Appearance" });
    await expect(
      appearance.getByRole("radio", { name: "Light" }),
    ).toBeChecked();
    await appearance.getByRole("radio", { name: "Dark" }).click();
    await expect(html(page)).toHaveClass(/\bdark\b/);

    await dialog
      .getByRole("radiogroup", { name: "Increase contrast" })
      .getByRole("radio", { name: "Always" })
      .click();
    await expect(html(page)).toHaveAttribute("data-contrast", "more");
    await dialog
      .getByRole("radiogroup", { name: "Reduce motion" })
      .getByRole("radio", { name: "Always" })
      .click();
    await expect(html(page)).toHaveAttribute("data-motion", "reduce");

    await dialog.getByRole("button", { name: "Reset to defaults" }).click();
    await expect(html(page)).not.toHaveAttribute("data-motion", "reduce");
    await expect(
      appearance.getByRole("radio", { name: "System" }),
    ).toBeChecked();
    await expect(page.locator("[data-status-pill]")).toContainText(
      "General settings reset in this browser.",
    );
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(html(page)).toHaveAttribute("data-motion", "reduce");
    await expect(html(page)).toHaveClass(/\bdark\b/);
  });

  test("Your name: saved on Enter, shown on the status card", async ({
    page,
  }) => {
    await open(page, "new");
    const dialog = await openFromMore(page);
    const name = dialog.getByRole("textbox", { name: "Your name" });
    await name.fill("Quick Otter");
    await name.press("Enter");
    await dialog.getByRole("radio", { name: "Teal" }).click();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(
      page.getByRole("button", { name: "Edit identity: Quick Otter" }),
    ).toBeVisible();
    const stored = await page.evaluate(() =>
      JSON.parse(localStorage.getItem("tinydocy-user") ?? "{}"),
    );
    expect(stored.name).toBe("Quick Otter");
  });

  test("a browser that kept the classic look keeps it until a change", async ({
    page,
  }) => {
    await open(page, "classic");
    await expect(html(page)).toHaveAttribute("data-page-style", "classic");
    const dialog = await openFromMore(page);
    await dialog.getByRole("tab", { name: "Page" }).click();
    await dialog.getByRole("tab", { name: "Writing" }).click();
    await dialog.getByRole("tab", { name: "Privacy" }).click();
    await page.keyboard.press("Escape");
    await expect(html(page)).toHaveAttribute("data-page-style", "classic");
  });

  test("Privacy: deleting offline copies asks first and keeps the open document", async ({
    page,
  }) => {
    const docId = `settings-offline-${Date.now()}`;
    await open(page, "new", { docId });
    await typeInNewParagraphAtEnd(page, "kept-marker");
    await expect
      .poll(() => storedCopies(page), { timeout: 10_000 })
      .toContain(docId);
    // A copy of a document that isn't open here: it goes.
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const req = indexedDB.open("tinydocy-offline");
          req.onsuccess = () => {
            const tx = req.result.transaction("docs", "readwrite");
            const store = tx.objectStore("docs");
            const get = store.getAll();
            get.onsuccess = () => {
              const [any] = get.result as { key: string; name: string }[];
              store.put({
                ...any,
                key: any.key.replace(any.name, "not-open-doc"),
                name: "not-open-doc",
              });
            };
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error);
          };
        }),
    );
    expect(await storedCopies(page)).toContain("not-open-doc");

    const dialog = await openFromMore(page);
    await dialog.getByRole("tab", { name: "Privacy" }).click();
    await dialog
      .getByRole("button", { name: "Delete offline copies…" })
      .click();
    await expect(
      dialog.getByText(/other open tabs save theirs again/),
    ).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog
      .getByRole("button", { name: "Delete offline copies…" })
      .click();
    await dialog
      .getByRole("button", { name: "Delete offline copies", exact: true })
      .click();
    await expect(
      dialog.getByText("Offline copies deleted from this browser."),
    ).toBeVisible();
    const left = await storedCopies(page);
    expect(left).toContain(docId);
    expect(left).not.toContain("not-open-doc");
    await expect(
      dialog.getByRole("link", { name: /Privacy policy/ }),
    ).toHaveAttribute("href", "/privacy");
  });

  test("Privacy: after a delete, another open tab saves its document's copy again", async ({
    context,
    page,
  }) => {
    const otherDoc = `settings-other-${Date.now()}`;
    const other = await context.newPage();
    await open(other, "new", { docId: otherDoc });
    await typeInNewParagraphAtEnd(other, "other-tab-marker");
    await expect
      .poll(() => storedCopies(other), { timeout: 10_000 })
      .toContain(otherDoc);
    // Let the other tab's debounced save finish: nothing stays pending.
    await other.waitForTimeout(1500);

    const docId = `settings-this-${Date.now()}`;
    await open(page, "new", { docId });
    await expect
      .poll(() => storedCopies(page), { timeout: 10_000 })
      .toContain(docId);
    const dialog = await openFromMore(page);
    await dialog.getByRole("tab", { name: "Privacy" }).click();
    await dialog
      .getByRole("button", { name: "Delete offline copies…" })
      .click();
    await dialog
      .getByRole("button", { name: "Delete offline copies", exact: true })
      .click();
    await expect(
      dialog.getByText("Offline copies deleted from this browser."),
    ).toBeVisible();
    // Deleted here (not open in this tab), then written again by its tab.
    await expect
      .poll(() => storedCopies(page), { timeout: 10_000 })
      .toEqual(expect.arrayContaining([docId, otherDoc]));
    await other.close();
  });

  test("the Page popover's Page settings… opens Settings on Page", async ({
    page,
  }) => {
    await open(page, "new");
    await more(page).click();
    await page
      .getByRole("menu", { name: "More formatting" })
      .getByRole("menuitem", { name: "Page…" })
      .click();
    const popover = page.getByRole("dialog", { name: "Page" });
    await popover.getByRole("button", { name: "Page settings…" }).click();
    const dialog = settings(page);
    await expect(dialog).toBeVisible();
    await expect(popover).toBeHidden();
    await expect(dialog.getByRole("tab", { name: "Page" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.keyboard.press("Escape");
    await expect(more(page)).toBeFocused();
  });

  test("the palette opens a pane", async ({ page }) => {
    await open(page, "new");
    await page.locator(".tiptap").first().click();
    await page.keyboard.press("Alt+Slash");
    await expect(page.getByPlaceholder("Search actions…")).toBeFocused(
      paletteFocus,
    );
    await page.keyboard.type("settings privacy");
    await expect(
      page.locator('[data-command-palette] [cmdk-item][data-selected="true"]'),
    ).toContainText("Settings: Privacy");
    await page.keyboard.press("Enter");
    const dialog = settings(page);
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("tab", { name: "Privacy" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  for (const dark of [false, true]) {
    const theme = dark ? "dark" : "light";
    test(`design shots: every pane (${theme})`, async ({ page }) => {
      test.skip(!SHOTS, "set SETTINGS_SHOTS_DIR=<dir>");
      await page.setViewportSize({ width: 1440, height: 900 });
      await open(page, "new", { dark });
      const dialog = await openFromMore(page);
      for (const pane of ["General", "Page", "Writing", "Privacy"]) {
        await dialog.getByRole("tab", { name: pane }).click();
        await shot(page, `desktop-${pane.toLowerCase()}-${theme}`);
      }
    });
  }
});

test("off by default: no Settings… in ⋯ and no Page settings…", async ({
  page,
}) => {
  const editor = new EditorPage(page);
  await editor.goto();
  await editor.waitForSync();
  await more(page).click();
  const menu = page.getByRole("menu", { name: "More formatting" });
  await expect(menu.getByRole("menuitem", { name: "Page…" })).toBeVisible();
  await expect(menu.getByRole("menuitem", { name: "Settings…" })).toHaveCount(
    0,
  );
  await menu.getByRole("menuitem", { name: "Page…" }).click();
  const popover = page.getByRole("dialog", { name: "Page" });
  await expect(popover).toBeVisible();
  await expect(popover.getByText("Page settings…")).toHaveCount(0);
});

test.describe("phone: the Settings sheet", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: PHONE });

  for (const dark of [false, true]) {
    const theme = dark ? "dark" : "light";
    test(`Page › Page settings… drills into Page; Back lists the panes (${theme})`, async ({
      page,
      browserName,
    }) => {
      test.skip(browserName === "firefox", GECKO_ROLE_CRASH);
      await open(page, "new", { dark });
      const bar = page.getByRole("toolbar", { name: "Formatting" });
      await bar.getByRole("button", { name: "Text format" }).tap();
      await page
        .getByRole("dialog", { name: "Text format" })
        .getByRole("button", { name: "Page" })
        .tap();
      const pageSheet = page.getByRole("dialog", { name: "Page", exact: true });
      await pageSheet.getByRole("button", { name: "Page settings…" }).tap();
      await expect(pageSheet).toBeHidden();

      await expect(
        page.getByRole("dialog", { name: "Settings: Page" }),
      ).toBeVisible();
      const panel = page.locator("[data-web-settings]");
      await expect(panel).toBeVisible();
      await settled(panel);
      await expect(
        panel.getByText("For all documents in this browser."),
      ).toBeVisible();
      await shot(page, `phone-page-${theme}`);

      await panel.getByRole("button", { name: "Settings" }).tap();
      await expect(
        panel.getByRole("button", { name: "General" }),
      ).toBeVisible();
      await expect(panel.getByRole("button", { name: "Page" })).toBeFocused();
      await shot(page, `phone-list-${theme}`);
      await expectNoSeriousA11yViolations(page, ["[data-web-settings]"]);

      await panel.getByRole("button", { name: "General" }).tap();
      await expect(
        panel.getByRole("radiogroup", { name: "Appearance" }),
      ).toBeVisible();
      await shot(page, `phone-general-${theme}`);
      await panel.getByRole("button", { name: "Done" }).tap();
      await expect(panel).toBeHidden();
    });
  }
});
