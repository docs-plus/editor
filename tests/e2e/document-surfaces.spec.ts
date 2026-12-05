import { expect, type Page, test } from "@playwright/test";

import { expectNoSeriousA11yViolations } from "./helpers/a11y";
import { EditorPage } from "./helpers/editor-page";

/*
 * P2.12's surfaces (details spec §5: E2 hint, E3 word count, E4 block move
 * and duplicate, E6 print): ⋯ › Block and Document, the palette, the
 * phone's Aa sheet, and the one-time Markdown paste hint.
 *
 * `P212_SHOTS_DIR=<dir>` also saves the design-review screenshots.
 */

const SHOTS = process.env.P212_SHOTS_DIR;
const PHONE = { width: 390, height: 844 };

const text = (value: string) => [{ type: "text", text: value }];
const DOC = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 }, content: text("Title") },
    { type: "paragraph", content: text("Alpha beta gamma") },
    { type: "paragraph", content: text("Second block") },
    { type: "paragraph", content: text("Third block") },
  ],
};

async function open(page: Page, { dark = false }: { dark?: boolean } = {}) {
  await page.addInitScript((dark) => {
    if (sessionStorage.getItem("seeded")) return;
    sessionStorage.setItem("seeded", "1");
    localStorage.setItem("tinydocy-theme", dark ? "dark" : "light");
  }, dark);
  // Counts print calls instead of opening the OS dialog, and notes whether
  // a menu or dialog was still on the page when it ran.
  await page.addInitScript(() => {
    const target = window as unknown as {
      __prints: { open: boolean }[];
    };
    target.__prints = [];
    window.print = () => {
      target.__prints.push({
        open: !!document.querySelector('[role="menu"], [role="dialog"]'),
      });
    };
  });
  const editor = new EditorPage(page);
  await editor.goto();
  await editor.waitForSync();
  await editor.setContent(DOC);
  // Next's dev indicator sits over the bar's first cells on phones.
  await page.addStyleTag({
    content: "nextjs-portal { display: none !important; }",
  });
  return editor;
}

/** The body's blocks, in order. */
const blocks = (page: Page) =>
  page.evaluate(() => {
    const out: string[] = [];
    window.__tiptap_editor?.state.doc.forEach((node) => {
      out.push(node.textContent);
    });
    return out.filter(Boolean);
  });

/** Puts the caret in the first block whose text starts with `needle`. */
async function caretIn(page: Page, needle: string, select = false) {
  await page.evaluate(
    ({ needle, select }) => {
      const editor = window.__tiptap_editor;
      if (!editor) throw new Error("editor missing");
      let from = -1;
      let to = -1;
      editor.state.doc.descendants((node, pos) => {
        if (from >= 0) return false;
        if (node.isTextblock && node.textContent.startsWith(needle)) {
          from = pos + 1;
          to = from + node.content.size;
        }
        return true;
      });
      editor
        .chain()
        .setTextSelection(select ? { from, to } : from + 1)
        .focus()
        .run();
    },
    { needle, select },
  );
  await expect(page.locator(".tiptap")).toBeFocused();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
}

const row = (page: Page) =>
  page.locator('[role="toolbar"][data-variant="fixed"]');
const more = (page: Page) =>
  row(page).getByRole("button", { name: "More formatting" });
const moreMenu = (page: Page) =>
  page.getByRole("menu", { name: "More formatting" });
const pill = (page: Page) => page.locator("[data-status-pill]");
const wordCount = (page: Page) =>
  page.getByRole("dialog", { name: "Word count" });

async function settled(page: Page, locator = moreMenu(page)) {
  await expect(locator).toBeVisible();
  await locator.evaluate((el) =>
    Promise.all(el.getAnimations({ subtree: true }).map((a) => a.finished)),
  );
}

async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

/**
 * The figures the word count shows, by `data-count`. A plain DOM read from
 * the dialog: `evaluateAll` under the role locator crashes Playwright's
 * Gecko (GECKO_ROLE_CRASH, helpers/a11y.ts).
 */
const figures = (dialog: ReturnType<typeof wordCount>) =>
  dialog.evaluate((element) =>
    Object.fromEntries(
      [...element.querySelectorAll("dd[data-count]")].map((dd) => [
        dd.getAttribute("data-count"),
        dd.textContent,
      ]),
    ),
  );

test.describe("⋯ › Block (E4)", () => {
  test("moves the caret's block down and up, and says so", async ({ page }) => {
    await open(page);
    await caretIn(page, "Alpha");
    await more(page).click();
    await settled(page);
    const block = moreMenu(page).getByRole("group", { name: "Block" });
    // Each item's text may end with its reason line.
    await expect(block.getByRole("menuitem")).toHaveText([
      /^Move block up/,
      /^Move block down/,
      /^Duplicate block/,
    ]);
    // The first block under the title can't go up, and says why.
    const up = block.getByRole("menuitem", { name: "Move block up" });
    await expect(up).toHaveAttribute("aria-disabled", "true");
    await expect(up).toContainText("Already the first block.");
    await block.getByRole("menuitem", { name: "Move block down" }).click();
    await expect(moreMenu(page)).toBeHidden();
    expect(await blocks(page)).toEqual([
      "Title",
      "Second block",
      "Alpha beta gamma",
      "Third block",
    ]);
    await expect(pill(page)).toContainText("Block moved down.");
    // Focus goes back to the text, with the caret still in the block.
    await expect(page.locator(".tiptap")).toBeFocused();
    await page.keyboard.type("!");
    expect((await blocks(page))[2]).toMatch(/!/);
    await page.keyboard.press("Backspace");

    await more(page).click();
    await moreMenu(page)
      .getByRole("menuitem", { name: "Move block up" })
      .click();
    expect(await blocks(page)).toEqual([
      "Title",
      "Alpha beta gamma",
      "Second block",
      "Third block",
    ]);
    // One undo step per move.
    await page.keyboard.press("ControlOrMeta+z");
    expect((await blocks(page))[2]).toBe("Alpha beta gamma");
  });

  test("duplicates the block, never the title", async ({ page }) => {
    await open(page);
    await caretIn(page, "Title");
    await more(page).click();
    await settled(page);
    const duplicate = moreMenu(page).getByRole("menuitem", {
      name: "Duplicate block",
    });
    await expect(duplicate).toContainText("The title can't be duplicated.");
    await page.keyboard.press("Escape");
    await caretIn(page, "Second");
    await more(page).click();
    await duplicate.click();
    expect(await blocks(page)).toEqual([
      "Title",
      "Alpha beta gamma",
      "Second block",
      "Second block",
      "Third block",
    ]);
    await expect(pill(page)).toContainText("Block duplicated.");
  });
});

test.describe("⋯ › Document", () => {
  for (const dark of [false, true]) {
    test(`Word count opens beside ⋯ and returns focus to the text (${dark ? "dark" : "light"})`, async ({
      page,
    }) => {
      await open(page, { dark });
      await caretIn(page, "Second");
      await more(page).click();
      await settled(page);
      await shot(page, `more-menu-${dark ? "dark" : "light"}`);
      await moreMenu(page)
        .getByRole("group", { name: "Document" })
        .getByRole("menuitem", { name: "Word count" })
        .click();
      const dialog = wordCount(page);
      await settled(page, dialog);
      await expect(dialog).toContainText("In this document");
      // Title 1 + 3 + 2 + 2 words.
      expect(await figures(dialog)).toEqual({
        words: "8",
        characters: "44",
        charactersWithoutSpaces: "40",
      });
      // Beside ⋯, under it.
      const anchor = await more(page).boundingBox();
      const box = await dialog.boundingBox();
      expect(box && anchor && box.y >= anchor.y + anchor.height).toBe(true);
      await shot(page, `word-count-${dark ? "dark" : "light"}`);
      await expectNoSeriousA11yViolations(page, ['[role="dialog"]']);
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(page.locator(".tiptap")).toBeFocused();
    });
  }

  test("Word count counts the selection beside the document", async ({
    page,
  }) => {
    await open(page);
    await caretIn(page, "Alpha", true);
    await more(page).click();
    await moreMenu(page).getByRole("menuitem", { name: "Word count" }).click();
    const dialog = wordCount(page);
    await expect(dialog).toContainText("In the selection");
    expect((await figures(dialog)).words).toBe("3 of 8");
  });

  test("Print… shows the browser's key and prints once the menu has closed", async ({
    page,
  }) => {
    await open(page);
    await caretIn(page, "Alpha");
    await more(page).click();
    const item = moreMenu(page).getByRole("menuitem", { name: "Print…" });
    await expect(item).toHaveAttribute(
      "aria-keyshortcuts",
      /^(Meta|Control)\+P$/,
    );
    await item.click();
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as never as { __prints: unknown[] }).__prints,
        ),
      )
      .toEqual([{ open: false }]);
  });
});

test.describe("palette (Alt+/)", () => {
  const palette = (page: Page) =>
    page.locator("[data-command-palette]").getByRole("combobox");

  test("lists Block in Format and Document in View, and runs them", async ({
    page,
  }) => {
    await open(page);
    await caretIn(page, "Alpha");
    await page.keyboard.press("Alt+/");
    await expect(palette(page)).toBeFocused();
    await page.keyboard.type("move block down");
    const option = page.getByRole("option", { name: /Move block down/ });
    await expect(option).toBeVisible();
    await page.keyboard.press("Enter");
    expect(await blocks(page)).toEqual([
      "Title",
      "Second block",
      "Alpha beta gamma",
      "Third block",
    ]);

    await page.keyboard.press("Alt+/");
    await page.keyboard.type("word count");
    await page.keyboard.press("Enter");
    const dialog = wordCount(page);
    await expect(dialog).toBeVisible();
    expect((await figures(dialog)).words).toBe("8");
    await page.keyboard.press("Escape");
    await expect(page.locator(".tiptap")).toBeFocused();

    await page.keyboard.press("Alt+/");
    await page.keyboard.type("print");
    await page.keyboard.press("Enter");
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as never as { __prints: unknown[] }).__prints,
        ),
      )
      .toEqual([{ open: false }]);
  });
});

test.describe("phone: the Aa sheet", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: PHONE });

  const aa = (page: Page) =>
    page
      .getByRole("toolbar", { name: "Formatting" })
      .getByRole("button", { name: "Text format" });
  const sheet = (page: Page) =>
    page.getByRole("dialog", { name: "Text format" });

  for (const dark of [false, true]) {
    test(`Block moves the block, Word count opens a sheet (${dark ? "dark" : "light"})`, async ({
      page,
    }) => {
      await open(page, { dark });
      await caretIn(page, "Alpha");
      await aa(page).tap();
      const format = sheet(page);
      await settled(page, format);
      const block = format.getByRole("region", { name: "Block" });
      await block.scrollIntoViewIfNeeded();
      await shot(page, `phone-block-${dark ? "dark" : "light"}`);
      const down = block.getByRole("button", { name: "Move block down" });
      expect((await down.boundingBox())?.height).toBeGreaterThanOrEqual(44);
      await down.tap();
      // The sheet stays open, so a block can move again.
      await expect(format).toBeVisible();
      expect(await blocks(page)).toEqual([
        "Title",
        "Second block",
        "Alpha beta gamma",
        "Third block",
      ]);
      await format
        .getByRole("region", { name: "Document" })
        .getByRole("button", { name: "Word count" })
        .tap();
      await expect(format).toBeHidden();
      const dialog = wordCount(page);
      await settled(page, dialog);
      expect((await figures(dialog)).words).toBe("8");
      await shot(page, `phone-word-count-${dark ? "dark" : "light"}`);
      await expectNoSeriousA11yViolations(page, ['[role="dialog"]']);
      await dialog.getByRole("button", { name: "Done" }).tap();
      await expect(dialog).toBeHidden();
      await expect(aa(page)).toBeFocused();
    });
  }
});

test.describe("Markdown paste hint (E2)", () => {
  /**
   * Pastes `value` as a clipboard with only plain text, and resolves once
   * it has landed: a paste that looks like Markdown is held back while the
   * worker converts it, then lands as formatting or, late, as plain text.
   */
  const paste = (page: Page, value: string) =>
    page.locator(".tiptap").evaluate(
      (dom, value) =>
        new Promise<void>((resolve, reject) => {
          const editor = window.__tiptap_editor;
          if (!editor) throw new Error("editor missing");
          const before = editor.state.doc;
          const data = new DataTransfer();
          data.setData("text/plain", value);
          // Gecko's ClipboardEvent constructor drops `clipboardData`
          // (helpers/clipboard-event.ts): attach it as an own property.
          const pasteEvent = new ClipboardEvent("paste", {
            bubbles: true,
            cancelable: true,
          });
          Object.defineProperty(pasteEvent, "clipboardData", { value: data });
          dom.dispatchEvent(pasteEvent);
          const started = performance.now();
          const check = () => {
            if (editor.state.doc !== before) resolve();
            else if (performance.now() - started > 10_000)
              reject(new Error(`nothing landed: ${value}`));
            else setTimeout(check, 10);
          };
          check();
        }),
      value,
    );

  /**
   * Pastes `markdown` on a new line after the block starting `after` until
   * it lands as formatting, so as `heading` (the first line's `##`): the
   * rule's chunk loads when the browser is first idle after the sync, and
   * until then, or when the worker misses its deadline on a loaded machine,
   * a paste lands as plain text.
   */
  const pasteAsFormatting = async (
    page: Page,
    after: string,
    markdown: string,
    heading: string,
  ) => {
    await expect
      .poll(
        async () => {
          await caretIn(page, after);
          await page.keyboard.press("End");
          await page.keyboard.press("Enter");
          await paste(page, markdown);
          return page.locator(".tiptap h2", { hasText: heading }).count();
        },
        { timeout: 20_000 },
      )
      .toBeGreaterThan(0);
  };

  test("shows once, the first time Markdown pastes as formatting", async ({
    page,
  }) => {
    await open(page);
    await pasteAsFormatting(page, "Third", "## Pasted\n\n- one", "Pasted");
    await expect(pill(page)).toHaveText(
      /Pasted as formatted text\. (⌘⇧V|Ctrl\+Shift\+V) pastes plain text\./,
    );
    await shot(page, "paste-hint-light");
    await expect(pill(page)).toBeHidden({ timeout: 10_000 });
    await pasteAsFormatting(page, "Second", "## Again\n\n- two", "Again");
    // Every try landed before the next, so only the last is a heading.
    await expect(page.locator(".tiptap h2", { hasText: "Again" })).toHaveCount(
      1,
    );
    await page.waitForTimeout(500);
    await expect(pill(page)).toBeHidden();
    // Kept across reloads.
    expect(
      await page.evaluate(() => localStorage.getItem("tinydocy-ui")),
    ).toContain('"markdownPasteHint"');
  });
});
