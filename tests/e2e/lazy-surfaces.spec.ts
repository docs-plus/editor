/**
 * Lazy surface chunks that fail to load (offline, or a deploy replaced
 * them) leave the editor and the tab strip mounted and typing working; a
 * popup names what did not load, with Retry (design pass §12), and Retry
 * or the next open fetches the chunk again. The palette says it could not
 * open.
 */
import { expect, type Page, test } from "@playwright/test";

import { openToolbarTestDoc } from "./helpers/a11y";
import { typeInNewParagraphAtEnd } from "./helpers/editor-page";
import {
  CHUNK_MARKERS,
  interceptChunk,
  LAZY_CHUNK_TIMEOUT_MS,
} from "./helpers/lazy-chunk";
import { openPalette, paletteFocus, paletteSearch } from "./helpers/palette";

const row = (page: Page) =>
  page.locator('[role="toolbar"][data-variant="fixed"]');

/** Fails the chunk that defines `marker` with a 404 until the returned call. */
const failChunk = (page: Page, marker: string) =>
  interceptChunk(page, marker, (route) => route.fulfill({ status: 404 }));

const hint = (name: string) => `Couldn’t load ${name}.Retry`;
const PALETTE_FAILED =
  "Couldn’t open actions. Check your connection and try again.";
const MENU_FAILED =
  "Couldn’t open the menu. Check your connection and try again.";

/**
 * Holds the menu chunk until `release()`; `restore()` waits until it has
 * been served. Call before load, so the idle and focus preloads wait too.
 */
async function holdMenuChunk(page: Page) {
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const restore = await interceptChunk(
    page,
    CHUNK_MARKERS.menus,
    async (route, response) => {
      await held;
      await route.fulfill({ response });
    },
  );
  return { release, restore };
}

/** No failure hint on screen: the bubble just stays away. */
const expectNoVisibleHint = (page: Page) =>
  expect(
    page.getByText(/^Couldn’t (load|open)/).filter({ visible: true }),
  ).toHaveCount(0);

/** The page survived: editor and tabs mounted, and typing reaches the doc. */
async function expectEditorAlive(page: Page, word: string) {
  await expect(page.locator(".tiptap")).toBeVisible();
  await expect(page.locator("[data-tab-id]").first()).toBeVisible();
  await typeInNewParagraphAtEnd(page, word);
  await expect(page.locator(".tiptap")).toContainText(word);
}

test.describe("lazy surface chunks", () => {
  let pageErrors: Error[];

  test.beforeEach(({ page }) => {
    pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error));
  });

  test.afterEach(async ({ page }) => {
    // A test that failed before its restore() leaves chunk fetches in
    // flight; their errors must not fail the next test too.
    await page.unrouteAll({ behavior: "ignoreErrors" });
    expect(pageErrors.map((error) => error.message)).toEqual([]);
  });

  test("a colour popover chunk that 404s leaves the editor working", async ({
    page,
  }) => {
    // Before load, so the idle preload fails too (quietly).
    const restore = await failChunk(page, CHUNK_MARKERS.colorPanel);
    await openToolbarTestDoc(page);
    const chevron = row(page)
      .getByRole("button", { name: "More text colours" })
      .first();
    const dialog = page.getByRole("dialog", { name: "Text colours" });

    await chevron.click();
    await expect(dialog).toBeVisible();
    // The loading placeholder goes for a short hint; no swatch arrives.
    await expect(dialog.locator(".st-color-panel-fallback")).toHaveCount(0, {
      timeout: 10_000,
    });
    await expect(dialog.getByRole("status")).toHaveText(hint("colours"));
    // Only Retry: no swatch arrived.
    await expect(dialog.getByRole("button")).toHaveCount(1);
    await expect(dialog.getByRole("button", { name: "Retry" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expectEditorAlive(page, "afterColour");

    // Back online: the next open fetches the chunk again.
    await restore();
    await chevron.click();
    await expect(dialog.getByRole("menuitemradio").first()).toBeVisible();
    await expect(dialog.getByRole("status")).toHaveCount(0);
  });

  test("an Insert step chunk that 404s leaves the editor working", async ({
    page,
  }) => {
    const restore = await failChunk(page, CHUNK_MARKERS.insertStep);
    await openToolbarTestDoc(page);
    const trigger = row(page)
      .locator('[data-toolbar-group="insert"]')
      .getByRole("button", { name: "Insert", exact: true });
    const dialog = page.getByRole("dialog", { name: "Insert table" });
    const openGrid = async () => {
      // Inserts are refused in the title: caret at the end of the body.
      await page.evaluate(() => {
        const editor = window.__tiptap_editor;
        if (!editor) throw new Error("editor missing");
        const end = editor.state.doc.content.size;
        editor
          .chain()
          .focus()
          .insertContentAt(end, { type: "paragraph" })
          .setTextSelection(end + 1)
          .run();
      });
      await trigger.click();
      await page.getByRole("menuitem", { name: "Table" }).click();
      await expect(dialog).toBeVisible();
    };

    await openGrid();
    await expect(dialog.getByRole("status")).toHaveText(
      hint("the table picker"),
      { timeout: 10_000 },
    );
    await expect(dialog.getByRole("button")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expectEditorAlive(page, "afterInsert");

    await restore();
    await openGrid();
    await expect(
      dialog.getByRole("button", { name: "3 by 3 table" }),
    ).toBeVisible();
  });

  test("a bubble chunk that 404s leaves the editor working", async ({
    page,
  }) => {
    const restore = await failChunk(page, CHUNK_MARKERS.bubble);
    await openToolbarTestDoc(page);
    await page.keyboard.type("Some words to select");
    await page.keyboard.press("Shift+Home");
    await page.waitForTimeout(1_500);
    await expect(page.locator("[data-smart-bubble]")).toHaveCount(0);
    await expectNoVisibleHint(page);
    await expectEditorAlive(page, "afterBubble");
    // Ends with no chunk fetch in flight: one still running when the page
    // closes fails the next test in this worker ("Test ended").
    await restore();
  });
  test("a palette chunk that 404s leaves the editor working; the next Alt+/ loads it", async ({
    page,
  }) => {
    const restore = await failChunk(page, CHUNK_MARKERS.palette);
    await openToolbarTestDoc(page);
    const palette = page.locator("[data-command-palette]");
    await page.keyboard.press("Alt+Slash");
    // Never silent (design pass §8): the status pill says why, with Retry,
    // and the live region reads it.
    const pill = page.locator('[data-status-pill="desktop"]');
    await expect(pill).toContainText(PALETTE_FAILED, { timeout: 10_000 });
    await expect(
      page.getByRole("status").filter({ hasText: PALETTE_FAILED }),
    ).toHaveCount(1);
    await expect(
      page.getByRole("alert").filter({ hasText: PALETTE_FAILED }),
    ).toHaveCount(0);
    await expect(palette).toHaveCount(0);
    // Focus never left the document.
    await expect(page.locator(".tiptap")).toBeFocused();
    await expectEditorAlive(page, "afterPalette");

    // Back online: the next Alt+/ opens it.
    await restore();
    await openPalette(page);
    await expect(palette).toBeVisible();
    await expect(
      page.getByRole("combobox", { name: "Search actions" }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
  });

  test("Retry on the palette's failure pill opens it", async ({ page }) => {
    const restore = await failChunk(page, CHUNK_MARKERS.palette);
    await openToolbarTestDoc(page);
    await page.keyboard.press("Alt+Slash");
    const pill = page.locator('[data-status-pill="desktop"]');
    await expect(pill).toContainText(PALETTE_FAILED, { timeout: 10_000 });
    await restore();
    await pill.getByRole("button", { name: /^Retry/ }).click();
    await expect(paletteSearch(page)).toBeFocused(paletteFocus);
    await expect(page.locator("[data-command-palette]")).toBeVisible();
    await expect(
      page.getByRole("combobox", { name: "Search actions" }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
  });

  test("Retry in the colour popover fetches the chunk again in place", async ({
    page,
  }) => {
    const restore = await failChunk(page, CHUNK_MARKERS.colorPanel);
    await openToolbarTestDoc(page);
    await row(page)
      .getByRole("button", { name: "More text colours" })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: "Text colours" });
    const retry = dialog.getByRole("button", { name: "Retry" });
    await expect(retry).toBeVisible({ timeout: 10_000 });
    // The icon is muted, never red: nothing the writer did is wrong.
    const colours = await dialog.getByRole("status").evaluate((el) => ({
      icon: getComputedStyle(el.querySelector("svg") as Element).color,
      text: getComputedStyle(el).color,
    }));
    expect(colours.icon).not.toBe(colours.text);

    await restore();
    await retry.click();
    await expect(
      dialog.getByRole("menuitemradio", { name: "Red text" }),
    ).toBeVisible();
    await expect(dialog.getByRole("status")).toHaveCount(0);
  });

  test("a brush click whose engine chunk 404s says so, with Retry", async ({
    page,
  }) => {
    const restore = await failChunk(page, CHUNK_MARKERS.engine);
    await openToolbarTestDoc(page);
    await typeInNewParagraphAtEnd(page, "paint me");
    await page.keyboard.press("Shift+Home");
    const brush = page
      .getByRole("toolbar", { name: "Selection formatting" })
      .getByRole("button", { name: "Paint format" });
    await brush.click();
    const pill = page.locator('[data-status-pill="desktop"]');
    await expect(pill).toContainText("Couldn’t load formatting tools.");
    await expect(page.getByText("still loading")).toHaveCount(0);

    // Back online: Retry fetches the engine and runs the click.
    await restore();
    await pill.getByRole("button", { name: /^Retry/ }).click();
    // The click kept the editor's focus and selection, and the bubble.
    await expect(brush).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".document-editor-content")).toHaveClass(
      /is-painting/,
    );
  });

  test("the Repeat key whose engine chunk 404s says so, with Retry", async ({
    page,
  }) => {
    const restore = await failChunk(page, CHUNK_MARKERS.engine);
    await openToolbarTestDoc(page);
    await typeInNewParagraphAtEnd(page, "repeat me");
    await page.keyboard.press("Shift+Home");
    await page.keyboard.press(
      process.platform === "darwin" ? "Meta+Alt+KeyV" : "F4",
    );
    const pill = page.locator('[data-status-pill="desktop"]');
    await expect(pill).toContainText("Couldn’t load formatting tools.");
    await expect(page.getByText("still loading")).toHaveCount(0);

    // Back online: Retry fetches the engine and runs the key.
    await restore();
    await pill.getByRole("button", { name: /^Retry/ }).click();
    await expect(pill).toContainText("Nothing to repeat yet");
  });

  test("an E engine chunk that 404s leaves the editor and the palette working", async ({
    page,
  }) => {
    const restore = await failChunk(page, CHUNK_MARKERS.engine);
    await openToolbarTestDoc(page);
    await expectEditorAlive(page, "afterEngine");
    const repeatRow = page
      .locator(
        '[data-command-palette] [cmdk-item][data-action-id="repeat.apply"]',
      )
      .last();
    await openPalette(page);
    await page.keyboard.type("repeat formatting");
    // Loading is never a state the user sees (design pass §6).
    await expect(repeatRow).toBeVisible();
    await expect(repeatRow).not.toContainText("still loading");
    // Running it says the tools did not load, once the palette closes.
    await page.keyboard.press("Enter");
    const pill = page.locator('[data-status-pill="desktop"]');
    await expect(pill).toContainText("Couldn’t load formatting tools.");
    await expect(pill.getByRole("button", { name: /^Retry/ })).toBeVisible();
    await page.keyboard.press("Escape");

    // Back online: the next palette open fetches the engine again.
    await restore();
    await page.keyboard.press("Alt+Slash");
    await page.keyboard.type("repeat formatting");
    // The engine's chunk, fetched again on this open.
    await expect(repeatRow).toContainText("Nothing to repeat yet", {
      timeout: LAZY_CHUNK_TIMEOUT_MS,
    });
    await page.keyboard.press("Escape");
  });

  test("a menu chunk that 404s says so on the pill; Retry opens the menu", async ({
    page,
  }) => {
    const restore = await failChunk(page, CHUNK_MARKERS.menus);
    await openToolbarTestDoc(page);
    const trigger = row(page).getByRole("button", { name: "More formatting" });
    const menu = page.getByRole("menu", { name: "More formatting" });
    await trigger.click();
    const pill = page.locator('[data-status-pill="desktop"]');
    await expect(pill).toContainText(MENU_FAILED, { timeout: 10_000 });
    await expect(menu).toHaveCount(0);
    await expect(trigger).toHaveAttribute("aria-expanded", "false");

    await restore();
    await pill.getByRole("button", { name: /^Retry/ }).click();
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitemcheckbox").first()).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expectEditorAlive(page, "afterMenu");
  });

  test("a menu chunk that 404s leaves the editor working; the next open loads it", async ({
    page,
  }) => {
    const restore = await failChunk(page, CHUNK_MARKERS.menus);
    await openToolbarTestDoc(page);
    const trigger = row(page).getByRole("button", { name: "More formatting" });
    await trigger.click();
    await expect(page.locator('[data-status-pill="desktop"]')).toContainText(
      MENU_FAILED,
      { timeout: 10_000 },
    );
    await expectEditorAlive(page, "afterMenu");

    await restore();
    await trigger.click();
    await expect(
      page.getByRole("menu", { name: "More formatting" }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
  });

  test("a keyboard open that waits for the menu chunk loses no key", async ({
    page,
  }) => {
    const { release, restore } = await holdMenuChunk(page);
    await openToolbarTestDoc(page);
    await typeInNewParagraphAtEnd(page, "Held keys");
    const trigger = row(page).getByRole("button", {
      name: "Text",
      exact: true,
    });
    await trigger.focus();
    // Enter opens at the first item; two ArrowDowns reach Heading 2.
    await page.keyboard.press("Enter");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    // Held on the trigger: nothing moved along the toolbar meanwhile.
    await expect(trigger).toBeFocused();
    release();
    const menu = page.getByRole("menu", { name: "Text style" });
    await expect(menu).toBeVisible();
    await expect(
      menu.getByRole("menuitemradio", { name: "Heading 2" }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(menu).toBeHidden();
    await expect(
      page.locator(".tiptap h2", { hasText: "Held keys" }),
    ).toHaveCount(1);
    await restore();
  });

  test("Esc while the menu chunk loads cancels the open, focus stays on the trigger", async ({
    page,
  }) => {
    const { release, restore } = await holdMenuChunk(page);
    await openToolbarTestDoc(page);
    await typeInNewParagraphAtEnd(page, "Cancel by key");
    const trigger = row(page).getByRole("button", {
      name: "Text",
      exact: true,
    });
    await trigger.focus();
    await page.keyboard.press("Enter");
    // As on an open menu, Esc closes it and stays in the toolbar.
    await page.keyboard.press("Escape");
    await expect(trigger).toBeFocused();
    release();
    await restore();
    await page.waitForTimeout(300);
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute("aria-expanded", "false");
    // The next open is immediate.
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu", { name: "Text style" })).toBeVisible();
    await page.keyboard.press("Escape");
  });

  test("a click elsewhere while the menu chunk loads cancels the open", async ({
    page,
  }) => {
    const { release, restore } = await holdMenuChunk(page);
    await openToolbarTestDoc(page);
    await typeInNewParagraphAtEnd(page, "Cancel by click");
    await row(page).getByRole("button", { name: "More formatting" }).click();
    await page.locator(".tiptap").click();
    release();
    await restore();
    await page.waitForTimeout(300);
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(page.locator(".tiptap")).toBeFocused();
    // Typing still reaches the document.
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type(" still here");
    await expect(page.locator(".tiptap")).toContainText(
      "Cancel by click still here",
    );
  });

  test("a slash chunk that 404s leaves the editor working; the next '/' loads it", async ({
    page,
  }) => {
    let served = () => {};
    const failed = new Promise<void>((resolve) => {
      served = resolve;
    });
    const restore = await interceptChunk(
      page,
      CHUNK_MARKERS.slashMenu,
      async (route) => {
        await route.fulfill({ status: 404 });
        served();
      },
    );
    await openToolbarTestDoc(page);
    await typeInNewParagraphAtEnd(page, "/");
    await failed;
    await page.waitForTimeout(300);
    await expect(page.locator("[data-slash-menu]")).toHaveCount(0);
    await expectNoVisibleHint(page);
    // Typing goes on; Enter is a newline (no menu took it).
    await page.keyboard.type("h");
    await page.keyboard.press("Enter");
    await expectEditorAlive(page, "Slash survived");
    await restore();
    await page.keyboard.type(" /");
    await expect(page.locator("[data-slash-menu]")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-slash-menu]")).toHaveCount(0);
  });

  test("a '/' typed while a failed slash chunk is still failing loads it once it can", async ({
    page,
  }) => {
    // The runtime fetches a failed chunk once more, a moment later
    // (Turbopack's `CHUNK_LOAD_RETRY_MAX_ATTEMPTS`); that retry is held
    // here while the chunk becomes reachable and the next "/" is typed, so
    // the "/" joins a fetch that then fails. (Were the runtime to stop
    // retrying, `retried` never resolves and this times out.)
    let failing = true;
    let fetches = 0;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let onRetry = () => {};
    const retried = new Promise<void>((resolve) => {
      onRetry = resolve;
    });
    await page.route("**/_next/static/chunks/**", async (route) => {
      const response = await route.fetch();
      const slash = (await response.text()).includes(CHUNK_MARKERS.slashMenu);
      if (!failing || !slash) return route.fulfill({ response });
      fetches += 1;
      if (fetches > 1) {
        onRetry();
        await held;
      }
      await route.fulfill({ status: 404 });
    });
    await openToolbarTestDoc(page);
    await typeInNewParagraphAtEnd(page, "/");
    await retried;
    await page.keyboard.press("Enter");
    await page.keyboard.type("Back online");
    failing = false;
    await page.keyboard.type(" /");
    await expect
      .poll(() => page.evaluate(() => window.__tiptap_editor?.getText()))
      .toContain("Back online /");
    release();
    await expect(page.locator("[data-slash-menu]")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-slash-menu]")).toHaveCount(0);
  });
});
