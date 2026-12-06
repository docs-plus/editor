import { gzipSync } from "node:zlib";

import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

import { expectNoSeriousA11yViolations, setTheme } from "./helpers/a11y";
import { EditorPage, typeInNewParagraphAtEnd } from "./helpers/editor-page";
import {
  CHUNK_MARKERS,
  FORMATTER_ENGINE_MARKER,
  FORMATTER_ENGINE_MAX_GZ,
  holdChunk,
  interceptChunk,
  LAZY_CHUNK_TIMEOUT_MS,
} from "./helpers/lazy-chunk";
import { getPlaywrightModifierKey } from "./helpers/playwright-modifier-key";

/**
 * The "/" block menu: typed "/" opens a listbox of block actions under the
 * caret, typing filters it, Enter or a click runs the pick as one undo
 * step, and focus never leaves the editor. Needs `next dev`
 * (`window.__tiptap_editor`), except the budget test, which runs against
 * a production build only (`SLASH_BUDGET=1`).
 */

const MENU = "[data-slash-menu]";
/**
 * Slash chunk budget (gzip). Raised from 6 KB to 7 KB by the owner's decision
 * of 2026-11-22 for the quick-insert phase (P2), which added, in gz: the
 * `+`'s undo handling 336 B, the footer 269 B, the "Type to search" hint
 * 258 B, Suggested 154 B and the RTL anchor 66 B (measured 7,041 B).
 * Raised to 10 KB on 2026-12-02 (byte budgets never block features, owner
 * decision of 2026-11-22): 6,999 B at `f3f33b1` grew to 9,786 B with the
 * ICU formatter its plural announcement needs (`lib/i18n/format.ts`,
 * 1,862 B), the keyboard-inset store it follows (911 B) and its i18n keys.
 * Lowered to 9.25 KB on 2026-12-02 (#404): the formatter's engine is one
 * chunk the lazy surfaces share, outside this group, and the menu
 * measured 8,376 B (from 9,786 B), about 1 KB under.
 */
const SLASH_BUDGET_BYTES = 9.25 * 1024;
const SCREENS = process.env.SLASH_SCREENS_DIR;

type EditorWindow = Window & {
  __tiptap_editor?: {
    state: {
      selection: {
        from: number;
        $head: {
          parent: {
            type: { name: string };
            attrs: Record<string, unknown>;
            textContent: string;
          };
          parentOffset: number;
        };
      };
    };
    setEditable(editable: boolean): void;
    getHTML(): string;
  };
};

const menu = (page: Page) => page.locator(MENU);

/** Waits for the menu's 100 ms fade (axe reads colours mid-fade). */
const settled = (page: Page) =>
  page.evaluate(() => {
    const popup = document.querySelector("[data-slash-menu]");
    const fades = popup?.getAnimations({ subtree: true }) ?? [];
    return Promise.all(fades.map((animation) => animation.finished));
  });

/** A design-review screenshot, once the menu's fade has finished. */
async function shot(page: Page, path: string) {
  await settled(page);
  // Two frames: a caret moved by a late render re-places the list in one.
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
  await page.screenshot({ path });
}

/**
 * axe on the open menu. `scrollable-region-focusable` is off for the list
 * alone: axe exempts a scrolling listbox only when a `role="combobox"`
 * controls it, and this one is controlled by the editor, a `textbox`,
 * through `aria-controls` and `aria-activedescendant` (the arrows move
 * and scroll it; a focusable list would take focus out of the editor and
 * close it). Every other rule runs, and the editor is checked in full.
 */
async function expectMenuAxeClean(page: Page) {
  await settled(page);
  const { violations } = await new AxeBuilder({ page })
    .include(MENU)
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
    .disableRules(["scrollable-region-focusable"])
    .analyze();
  const serious = violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map(
      (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(" | ")}`,
    );
  expect(serious, serious.join("\n")).toEqual([]);
  await expectNoSeriousA11yViolations(page, [".tiptap"]);
}
const editorDom = (page: Page) => page.locator(".tiptap").first();
const ghost = (page: Page) => page.locator("[data-slash-ghost]");
const footerTip = (page: Page) => page.locator(`${MENU} [data-slash-tip]`);
const options = (page: Page) => page.locator(`${MENU} [role="option"]`);

/** The caret's block: type, heading level, text and caret offset. */
const caretBlock = (page: Page) =>
  page.evaluate(() => {
    const editor = (window as EditorWindow).__tiptap_editor;
    if (!editor) throw new Error("no editor");
    const { $head } = editor.state.selection;
    return {
      type: $head.parent.type.name,
      level: ($head.parent.attrs.level as number | undefined) ?? null,
      text: $head.parent.textContent,
      offset: $head.parentOffset,
    };
  });

/**
 * Home or End as a caret key on every platform: Chromium's line commands,
 * which Linux and Windows run for these keys (macOS maps them to scrolling,
 * so `keyboard.press` would not move the caret there).
 */
async function pressCaretKey(page: Page, key: "Home" | "End") {
  const cdp = await page.context().newCDPSession(page);
  const keyCode = key === "Home" ? 36 : 35;
  const event = { key, code: key, windowsVirtualKeyCode: keyCode };
  await cdp.send("Input.dispatchKeyEvent", {
    ...event,
    type: "rawKeyDown",
    commands: [key === "Home" ? "moveToBeginningOfLine" : "moveToEndOfLine"],
  });
  await cdp.send("Input.dispatchKeyEvent", { ...event, type: "keyUp" });
  await cdp.detach();
}

const editorFocused = (page: Page) =>
  page.evaluate(() =>
    Boolean(document.activeElement?.classList.contains("ProseMirror")),
  );

async function openDoc(page: Page, docId?: string): Promise<EditorPage> {
  const editor = new EditorPage(page);
  await editor.goto(docId);
  await editor.waitForSync();
  // Next's dev indicator sits in the corner; keep it out of the evidence.
  await page.addStyleTag({
    content: "nextjs-portal { display: none !important; }",
  });
  return editor;
}

/** A new empty paragraph at the end, then `text` typed into it. */
const typeAtEnd = (page: Page, text: string) =>
  typeInNewParagraphAtEnd(page, text);

/**
 * "/quo" lists Quote; then the line is wrapped in a quote while the menu
 * is open (as a collaborator's edit would), and Enter picks the stale row.
 */
async function refusePick(page: Page) {
  await typeAtEnd(page, "/quo");
  await expect(options(page).first()).toHaveText(/Quote/);
  await page.evaluate(() =>
    (
      window as unknown as {
        __tiptap_editor: { commands: { setBlockquote(): boolean } };
      }
    ).__tiptap_editor.commands.setBlockquote(),
  );
  await expect(options(page).first()).toHaveText(/Quote/);
  await page.keyboard.press("Enter");
  await expect(menu(page)).toHaveCount(0);
}

/** The refused pick's pill, once its enter animation has finished. */
async function refusedShot(page: Page, pill: string, name: string) {
  await refusePick(page);
  const notice = page.locator(`[data-status-pill="${pill}"]`);
  await expect(notice).toHaveText("Quote: Already in a quote.");
  await notice.evaluate((el) =>
    Promise.all(el.getAnimations().map((animation) => animation.finished)),
  );
  await page.screenshot({ path: `${SCREENS}/${name}.png` });
}

async function expectComboboxAttributes(page: Page) {
  const listbox = await editorDom(page).getAttribute("aria-controls");
  expect(listbox).toMatch(/^slash-menu-[\w-]+$/);
  await expect(page.locator(`#${listbox}[role="listbox"]`)).toBeVisible();
  await expect(editorDom(page)).toHaveAttribute("aria-autocomplete", "list");
  await expect(editorDom(page)).toHaveAttribute("aria-haspopup", "listbox");
  await expect(editorDom(page)).not.toHaveAttribute("aria-expanded", /.*/);
  const active = await editorDom(page).getAttribute("aria-activedescendant");
  expect(active).toBeTruthy();
  await expect(page.locator(`[id="${active}"]`)).toHaveAttribute(
    "aria-selected",
    "true",
  );
}

/**
 * The active option (at `index`, when given): selected, named by the
 * editor's `aria-activedescendant` and fully shown inside the list.
 * Returns its index and whether the option after it is fully shown too.
 */
async function expectActiveOption(page: Page, index?: number) {
  const selected = menu(page).locator('[role="option"][aria-selected="true"]');
  await expect(selected).toHaveCount(1);
  if (index !== undefined) {
    await expect(options(page).nth(index)).toHaveAttribute(
      "aria-selected",
      "true",
    );
  }
  await expect(editorDom(page)).toHaveAttribute(
    "aria-activedescendant",
    (await selected.getAttribute("id")) ?? "",
  );
  const state = await page.evaluate((selector) => {
    const box = document.querySelector(`${selector} [role="listbox"]`);
    const rows = [...document.querySelectorAll(`${selector} [role="option"]`)];
    const at = rows.findIndex(
      (row) => row.getAttribute("aria-selected") === "true",
    );
    const view = box?.getBoundingClientRect();
    const shown = (row?: Element) => {
      const rect = row?.getBoundingClientRect();
      return Boolean(
        view &&
          rect &&
          rect.top >= view.top - 0.5 &&
          rect.bottom <= view.bottom + 0.5,
      );
    };
    return {
      index: at,
      fullyShown: shown(rows[at]),
      nextFullyShown: shown(rows[at + 1]),
    };
  }, MENU);
  expect(state.fullyShown).toBe(true);
  return state;
}

async function expectNoComboboxAttributes(page: Page) {
  for (const name of [
    "aria-controls",
    "aria-activedescendant",
    "aria-autocomplete",
    "aria-haspopup",
  ]) {
    await expect(editorDom(page)).not.toHaveAttribute(name, /.*/);
  }
}

test.describe("slash menu", () => {
  test.skip(process.env.SLASH_BUDGET === "1", "budget run only");

  test("'/' opens the menu at the caret; typing filters; Enter applies Heading 2 as one undo step", async ({
    page,
  }) => {
    await openDoc(page);
    await typeAtEnd(page, "/");
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    await expect(options(page).first()).toHaveText(/^Text/);
    // Under the "/", left-aligned with it. ProseMirror's coordinates: a
    // collapsed DOM range measures 0×0 at the origin in WebKit.
    const caret = await page.evaluate(() => {
      const view = window.__tiptap_editor?.view;
      if (!view) return null;
      const rect = view.coordsAtPos(view.state.selection.from);
      return { x: rect.left, bottom: rect.bottom };
    });
    const box = await menu(page).boundingBox();
    expect(caret && box).toBeTruthy();
    if (caret && box) {
      expect(box.y).toBeGreaterThanOrEqual(caret.bottom);
      expect(Math.abs(box.x - caret.x)).toBeLessThan(24);
    }

    await page.keyboard.type("h2");
    await expect(options(page).first()).toHaveText(/Heading 2/);
    await expect(options(page).first()).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await page.keyboard.press("Enter");
    await expect(menu(page)).toHaveCount(0);
    expect(await caretBlock(page)).toEqual({
      type: "heading",
      level: 2,
      text: "",
      offset: 0,
    });
    expect(await editorFocused(page)).toBe(true);

    await page.keyboard.press(`${getPlaywrightModifierKey()}+z`);
    await expect
      .poll(() => caretBlock(page))
      .toMatchObject({ type: "paragraph", text: "/h2" });
  });

  test("focus never leaves the editor, and the combobox attributes follow the menu", async ({
    page,
  }) => {
    await openDoc(page);
    await typeAtEnd(page, "/");
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    // A bare "/" has no active row until an arrow.
    await expect(editorDom(page)).not.toHaveAttribute(
      "aria-activedescendant",
      /.*/,
    );
    await expect(menu(page).locator('[aria-selected="true"]')).toHaveCount(0);
    await page.keyboard.press("ArrowDown");
    await expect(options(page).first()).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expectComboboxAttributes(page);
    expect(await editorFocused(page)).toBe(true);

    // ↓ moves the active option; ↑ from the first wraps to the last.
    const first = await editorDom(page).getAttribute("aria-activedescendant");
    await page.keyboard.press("ArrowDown");
    await expect(editorDom(page)).not.toHaveAttribute(
      "aria-activedescendant",
      first ?? "",
    );
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    const last = options(page).last();
    await expect(last).toHaveAttribute("aria-selected", "true");
    await expect(editorDom(page)).toHaveAttribute(
      "aria-activedescendant",
      (await last.getAttribute("id")) ?? "",
    );
    await expect(last).toBeInViewport();
    expect(await editorFocused(page)).toBe(true);

    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    await expectNoComboboxAttributes(page);
  });

  test("Home, End, Page Up and Page Down move the active option; Home and End are caret keys once it closes", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "CDP only (caret keys)");
    await openDoc(page);
    await typeAtEnd(page, "ab /");
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    const count = await options(page).count();
    const caret = await caretBlock(page);

    // End: the last option, scrolled into the list; the caret stays put.
    await page.keyboard.press("End");
    await expectActiveOption(page, count - 1);
    expect(await caretBlock(page)).toEqual(caret);
    // Home: the first option, the list back at its top.
    await page.keyboard.press("Home");
    await expectActiveOption(page, 0);
    expect(await caretBlock(page)).toEqual(caret);

    // Page Down: the last option fully shown with the first (the list ends
    // halfway through a row, so the next one is cut).
    await page.keyboard.press("PageDown");
    const firstPage = await expectActiveOption(page);
    expect(firstPage.index).toBeGreaterThan(1);
    expect(firstPage.nextFullyShown).toBe(false);
    // Page Down again goes a page further and scrolls it into view.
    await page.keyboard.press("PageDown");
    const secondPage = await expectActiveOption(page);
    expect(secondPage.index).toBeGreaterThan(firstPage.index + 1);
    // Page Down at the end stays on the last option (no wrap).
    await page.keyboard.press("End");
    await page.keyboard.press("PageDown");
    await expectActiveOption(page, count - 1);
    // Page Up goes back by a page, never past the first option.
    await page.keyboard.press("PageUp");
    const back = await expectActiveOption(page);
    expect(back.index).toBeLessThan(count - 2);
    for (let i = 0; i < 6; i++) await page.keyboard.press("PageUp");
    await expectActiveOption(page, 0);
    expect(await editorFocused(page)).toBe(true);

    // Closed: Home and End reach the editor again, not the menu's
    // listener. On macOS the editor's line keys (`LineBoundaryKeys`, #401)
    // take them; elsewhere the browser moves the DOM caret and ProseMirror
    // reads it on the asynchronous `selectionchange`, a beat later.
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    const mac = await page.evaluate(() => /Mac/.test(navigator.platform));
    await page.evaluate(() => {
      const seen: { key: string; prevented: boolean }[] = [];
      (window as unknown as { __keys: typeof seen }).__keys = seen;
      document.addEventListener("keydown", (event) => {
        seen.push({ key: event.key, prevented: event.defaultPrevented });
      });
    });
    await pressCaretKey(page, "Home");
    await expect
      .poll(() => caretBlock(page))
      .toMatchObject({ text: "ab /", offset: 0 });
    await pressCaretKey(page, "End");
    await expect
      .poll(() => caretBlock(page))
      .toMatchObject({ text: "ab /", offset: 4 });
    expect(
      await page.evaluate(
        () => (window as unknown as { __keys: unknown[] }).__keys,
      ),
    ).toEqual([
      { key: "Home", prevented: mac },
      { key: "End", prevented: mac },
    ]);
    await expect(menu(page)).toHaveCount(0);
  });

  test("Esc leaves '/query' as typed text and the caret after it", async ({
    page,
  }) => {
    await openDoc(page);
    await typeAtEnd(page, "/quo");
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    expect(await caretBlock(page)).toEqual({
      type: "paragraph",
      level: null,
      text: "/quo",
      offset: 4,
    });
    // Typing on stays text; the menu does not come back.
    await page.keyboard.type("te");
    await expect(menu(page)).toHaveCount(0);
  });

  test("a click runs the pick and keeps focus in the editor", async ({
    page,
  }) => {
    await openDoc(page);
    await typeAtEnd(page, "/list");
    await options(page).filter({ hasText: "Numbered list" }).click();
    await expect(menu(page)).toHaveCount(0);
    expect(await editorFocused(page)).toBe(true);
    expect(
      await page.evaluate(() =>
        (window as EditorWindow).__tiptap_editor?.getHTML(),
      ),
    ).toContain("<ol");
    expect(await caretBlock(page)).toMatchObject({ text: "" });
  });

  test("Suggested shows the last insert kinds after use, until Forget", async ({
    page,
  }) => {
    await openDoc(page);
    const groups = menu(page).locator('[role="group"]');
    await typeAtEnd(page, "/");
    await expect(groups.first()).toHaveAccessibleName("Text");
    await page.keyboard.type("div");
    await page.keyboard.press("Enter");
    await expect(menu(page)).toHaveCount(0);
    await typeAtEnd(page, "/quo");
    await page.keyboard.press("Enter");
    await typeAtEnd(page, "/");
    await expect(groups.first()).toHaveAccessibleName("Suggested");
    await expect(groups.first().getByRole("option")).toHaveText([
      /Quote/,
      /Divider/,
    ]);
    // A query lists each kind once, in its own section.
    await page.keyboard.type("quo");
    await expect(options(page)).toHaveCount(1);
    await page.keyboard.press("Escape");

    await page
      .getByRole("toolbar", { name: "Formatting" })
      .getByRole("button", { name: "More formatting" })
      .click();
    await page.getByRole("menuitem", { name: "Forget my choices" }).click();
    await typeAtEnd(page, "/");
    await expect(groups.first()).toHaveAccessibleName("Text");
  });

  test("'and/or', a URL, a heading and the title never open it", async ({
    page,
  }) => {
    const editor = await openDoc(page);
    await typeAtEnd(page, "and/or https://example.com/path");
    await expect(menu(page)).toHaveCount(0);
    await page.keyboard.press("Enter");
    await page.keyboard.press(`${getPlaywrightModifierKey()}+Alt+2`);
    await page.keyboard.type("/heading");
    await expect(menu(page)).toHaveCount(0);
    await editor.focusTitle();
    await page.keyboard.type(" /");
    await expect(menu(page)).toHaveCount(0);
  });

  test("in a list item and a quote the menu takes Enter before them", async ({
    page,
  }) => {
    await openDoc(page);
    await typeAtEnd(page, "- item /task");
    await expect(options(page).first()).toHaveText(/Task list/);
    await page.keyboard.press("Enter");
    await expect(menu(page)).toHaveCount(0);
    const html = () =>
      page.evaluate(
        () => (window as EditorWindow).__tiptap_editor?.getHTML() ?? "",
      );
    expect(await html()).toContain('data-type="taskList"');
    expect(await caretBlock(page)).toMatchObject({ text: "item " });

    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("> quoted /h3");
    await expect(options(page).first()).toHaveText(/Heading 3/);
    await page.keyboard.press("Enter");
    await expect(menu(page)).toHaveCount(0);
    expect(await caretBlock(page)).toMatchObject({
      type: "heading",
      level: 3,
      text: "quoted ",
    });
    // A text style lifts the block out of the quote, as the row's does.
    expect(await html()).toMatch(/<h3[^>]*>quoted <\/h3>/);
  });

  test("the ghost hint shows at an empty line's end, not mid-line", async ({
    page,
  }) => {
    await openDoc(page);
    await typeAtEnd(page, "/");
    await expect(ghost(page)).toHaveText("Type to search");
    await expect(ghost(page)).toBeVisible();
    // Just after the "/", on its line, in the muted colour.
    const geometry = await page.evaluate(() => {
      const view = window.__tiptap_editor?.view;
      const el = document.querySelector<HTMLElement>("[data-slash-ghost]");
      if (!view || !el) return null;
      const caret = view.coordsAtPos(view.state.selection.from);
      const box = el.getBoundingClientRect();
      return {
        dx: box.left - caret.left,
        dy: box.top - caret.top,
        hidden: el.getAttribute("aria-hidden"),
      };
    });
    expect(geometry?.hidden).toBe("true");
    expect(Math.abs(geometry?.dx ?? 99)).toBeLessThanOrEqual(2);
    expect(Math.abs(geometry?.dy ?? 99)).toBeLessThanOrEqual(2);
    await page.keyboard.type("h");
    await expect(ghost(page)).toBeHidden();
    await page.keyboard.press("Backspace");
    await expect(ghost(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(ghost(page)).toHaveCount(0);

    // Mid-line: the footer says it instead.
    await typeAtEnd(page, "one two");
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowLeft");
    await page.keyboard.type("/");
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    await expect(ghost(page)).toBeHidden();
    await expect(footerTip(page)).toHaveText("Type to filter");
  });

  test("the ghost hides as IME composition starts and when text follows the caret", async ({
    page,
  }) => {
    await openDoc(page);
    await typeAtEnd(page, "/");
    await expect(ghost(page)).toBeVisible();
    await editorDom(page).dispatchEvent("compositionstart", { data: "" });
    await expect(ghost(page)).toBeHidden();
    await editorDom(page).dispatchEvent("compositionend", { data: "" });
    await page.keyboard.press("Escape");
    // Text arriving after the caret (a collaborator typing there), the
    // caret and the empty query unchanged: the ghost goes.
    await typeAtEnd(page, "/");
    await expect(ghost(page)).toBeVisible();
    await page.evaluate(() => {
      type Sel = { from: number; constructor: unknown };
      const ed = (
        window as unknown as {
          __tiptap_editor: {
            state: {
              selection: Sel;
              tr: {
                doc: unknown;
                insertText(t: string, at: number): unknown;
              };
            };
            view: { dispatch(tr: unknown): void };
          };
        }
      ).__tiptap_editor;
      const { from } = ed.state.selection;
      const Selection = ed.state.selection.constructor as {
        create(doc: unknown, pos: number): unknown;
      };
      const tr = ed.state.tr.insertText(" after", from) as {
        doc: unknown;
        setSelection(sel: unknown): unknown;
      };
      ed.view.dispatch(tr.setSelection(Selection.create(tr.doc, from)));
    });
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    await expect(ghost(page)).toBeHidden();
  });

  test("the footer tip follows the active row, and Close leaves '/' as text", async ({
    page,
  }) => {
    await openDoc(page);
    await typeAtEnd(page, "/");
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    expect((await menu(page).boundingBox())?.width).toBe(320);
    await expect(footerTip(page)).toHaveText("↑ ↓ to move · ↵ to insert");
    await page.keyboard.press("ArrowDown");
    await expect(footerTip(page)).toHaveText("↑ ↓ to move · ↵ to insert");
    await page.keyboard.press("ArrowDown");
    await expect(footerTip(page)).toHaveText("Type # then space for Heading 1");
    await page.keyboard.press("ArrowDown");
    await expect(footerTip(page)).toHaveText(
      "Type ## then space for Heading 2",
    );
    await page.keyboard.press("End");
    await page.keyboard.type("div");
    await expect(footerTip(page)).toHaveText("Type --- for Divider");

    await menu(page).getByRole("button", { name: /Close/ }).click();
    await expect(menu(page)).toHaveCount(0);
    expect(await editorFocused(page)).toBe(true);
    expect(await caretBlock(page)).toEqual({
      type: "paragraph",
      level: null,
      text: "/div",
      offset: 4,
    });
  });

  test("a New badge shows before its date and not after first use", async ({
    page,
  }) => {
    const tomorrow = new Date(Date.now() + 86_400_000);
    const until = [
      tomorrow.getFullYear(),
      String(tomorrow.getMonth() + 1).padStart(2, "0"),
      String(tomorrow.getDate()).padStart(2, "0"),
    ].join("-");
    // Dev-only override of the (empty) shipped table.
    await page.addInitScript((date) => {
      (window as { __SLASH_NEW_UNTIL?: unknown }).__SLASH_NEW_UNTIL = {
        "insert.divider": date,
      };
    }, until);
    await openDoc(page);
    await typeAtEnd(page, "/div");
    const divider = options(page).filter({ hasText: "Divider" });
    await expect(divider).toHaveAccessibleName(/^Divider, new/);
    await expect(divider.locator("[data-slash-new]")).toHaveText("New");
    await page.keyboard.press("Enter");
    await typeAtEnd(page, "/div");
    await expect(divider.first()).toHaveAccessibleName(/^Divider/);
    await expect(menu(page).locator("[data-slash-new]")).toHaveCount(0);
  });

  test("in an RTL paragraph the list's right edge is at the '/'", async ({
    page,
  }) => {
    await openDoc(page);
    // Each block takes its own direction (P2.13): Persian makes this one
    // right to left, whatever the interface's direction.
    await typeAtEnd(page, "سلام /");
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    const caretX = await page.evaluate(() => {
      const view = window.__tiptap_editor?.view;
      return view ? view.coordsAtPos(view.state.selection.from - 1).left : null;
    });
    const box = await menu(page).boundingBox();
    if (caretX === null || !box) throw new Error("no geometry");
    expect(Math.abs(box.x + box.width - caretX)).toBeLessThanOrEqual(2);
    // The ghost extends toward the inline end (left) from the "/".
    const ghostBox = await ghost(page).boundingBox();
    expect(ghostBox && ghostBox.x + ghostBox.width).toBeLessThanOrEqual(
      caretX + 2,
    );
  });

  test("'/' then Enter is a line break until the writer types or arrows", async ({
    page,
  }) => {
    await openDoc(page);
    await typeAtEnd(page, "and /");
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    await page.keyboard.press("Enter");
    await expect(menu(page)).toHaveCount(0);
    expect(await caretBlock(page)).toMatchObject({
      type: "paragraph",
      text: "",
    });
    await expect(editorDom(page)).toContainText("and /");
    // Arrowed: Enter picks (↓ Text, ↓ Heading 1).
    await page.keyboard.type("/");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(menu(page)).toHaveCount(0);
    expect(await caretBlock(page)).toMatchObject({ type: "heading", level: 1 });
  });

  test("each section shows once, best match first ('/b', '/c')", async ({
    page,
  }) => {
    await openDoc(page);
    await typeAtEnd(page, "");
    for (const query of ["/b", " /c"]) {
      await page.keyboard.type(query);
      await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
      const headings = await page
        .locator(`${MENU} [role="group"]`)
        .evaluateAll((groups) =>
          groups.map((group) => group.getAttribute("aria-labelledby")),
        );
      expect(new Set(headings).size).toBe(headings.length);
      await expectMenuAxeClean(page);
      await page.keyboard.press("Escape");
    }
  });

  test("a hidden match says why; a finished word with no match closes", async ({
    page,
  }) => {
    await openDoc(page);
    await typeAtEnd(page, "> quoted /quo");
    await expect(
      menu(page).getByText("Quote: Already in a quote."),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.type(" /zzz");
    await expect(menu(page).getByText("No matching blocks")).toBeVisible();
    await page.keyboard.type(" ");
    await expect(menu(page)).toHaveCount(0);
  });

  test("with no match it says so, and Enter is a newline again", async ({
    page,
  }) => {
    await openDoc(page);
    await typeAtEnd(page, "/zzz");
    await expect(menu(page).getByText("No matching blocks")).toBeVisible();
    await expect(options(page)).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(menu(page)).toHaveCount(0);
    expect(await caretBlock(page)).toMatchObject({
      type: "paragraph",
      text: "",
    });
  });

  test("the live region announces the active option and 'No matching blocks'", async ({
    page,
  }) => {
    await openDoc(page);
    const status = page.locator("[data-slash-status]");
    await expect(status).toHaveAttribute("role", "status");
    await expect(status).toBeEmpty();
    await typeAtEnd(page, "/");
    // The first message says a menu opened.
    await expect(status).toHaveText(/^Block menu, \d+ options\.$/);
    await page.keyboard.press("ArrowDown");
    await expect(status).toHaveText(/^Text, 1 of \d+$/);
    await page.keyboard.press("ArrowDown");
    await expect(status).toHaveText(/^Heading 1, 2 of \d+$/);
    // A visible note is spoken too ("×" reads badly).
    await page.keyboard.type("tab");
    await expect(status).toHaveText(/^Table, \d+ by \d+, 1 of \d+$/);
    await page.keyboard.type("zzz");
    await expect(status).toHaveText("No matching blocks");
    await page.keyboard.press("Escape");
    await expect(status).toBeEmpty();
  });

  test("opens once the shared ICU formatter is in, announcing a formatted plural (#404)", async ({
    page,
  }) => {
    const early: string[] = [];
    page.on("console", (message) => {
      if (message.text().includes("before loadFormatter")) {
        early.push(message.text());
      }
    });
    const formatter = await holdChunk(page, FORMATTER_ENGINE_MARKER);
    await openDoc(page);
    const status = page.locator("[data-slash-status]");
    await typeAtEnd(page, "/");
    // The menu's chunk may be in (idle preload); the formatter is not.
    await page.waitForTimeout(500);
    await expect(menu(page)).toHaveCount(0);
    await expect(status).toBeEmpty();

    formatter.release();
    await formatter.restore();
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    await expect(status).toHaveText(/^Block menu, \d+ options\.$/);
    expect(early).toEqual([]);
  });

  test("Enter before the chunk lands is a newline", async ({ page }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const restore = await interceptChunk(
      page,
      CHUNK_MARKERS.slashMenu,
      async (route, response) => {
        await held;
        await route.fulfill({ response });
      },
    );
    await openDoc(page);
    await typeAtEnd(page, "/h");
    await page.keyboard.press("Enter");
    expect(await caretBlock(page)).toMatchObject({
      type: "paragraph",
      text: "",
    });
    release();
    await restore();
    await page.keyboard.type("after");
    await expect(menu(page)).toHaveCount(0);
    await expect(editorDom(page)).toContainText("/h");
  });

  test("read-only while open closes the menu", async ({ page }) => {
    await openDoc(page);
    await typeAtEnd(page, "/");
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    await page.evaluate(() =>
      (window as EditorWindow).__tiptap_editor?.setEditable(false),
    );
    await expect(menu(page)).toHaveCount(0);
    await expectNoComboboxAttributes(page);
    // Nothing of the menu holds focus. (A contenteditable that turns
    // read-only drops DOM focus in Chromium, menu or not.)
    expect(
      await page.evaluate(() =>
        Boolean(document.activeElement?.closest("[data-slash-menu]")),
      ),
    ).toBe(false);
  });

  test("a pick refused since the menu opened says why on the status pill", async ({
    page,
  }) => {
    await openDoc(page);
    await refusePick(page);
    await expect(page.locator('[data-status-pill="desktop"]')).toHaveText(
      "Quote: Already in a quote.",
    );
    // Spoken too, by the announcer's region (the menu's own has closed).
    await expect(
      page.locator('body > [role="status"][aria-live="polite"]'),
    ).toHaveText("Quote: Already in a quote.");
    // Nothing changed: "/quo" stays as typed, the caret after it.
    expect(await caretBlock(page)).toMatchObject({
      type: "paragraph",
      text: "/quo",
      offset: 4,
    });
    await expect(editorDom(page).locator("blockquote")).toHaveCount(1);
  });

  test("near the bottom edge the list flips above the caret, clear of its line", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 520 });
    await openDoc(page);
    await typeAtEnd(page, "x");
    // Push the caret's line to the bottom of the viewport.
    await page.evaluate(() => {
      const wrapper = document.querySelector(".document-editor-wrapper");
      const block = window.getSelection()?.anchorNode?.parentElement;
      if (!wrapper || !block) throw new Error("no wrapper");
      const pad = wrapper.clientHeight - block.getBoundingClientRect().bottom;
      wrapper.scrollTop -= pad - 40;
    });
    await page.keyboard.type(" /");
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    const caret = await page.evaluate(() => {
      const rect = window.getSelection()?.getRangeAt(0).getBoundingClientRect();
      return rect ? { top: rect.top, bottom: rect.bottom } : null;
    });
    const box = await menu(page).boundingBox();
    if (!caret || !box) throw new Error("no geometry");
    const below = box.y >= caret.bottom;
    const above = box.y + box.height <= caret.top;
    expect(below || above).toBe(true);
    expect(box.y + box.height).toBeLessThanOrEqual(520);

    // The empty state too: never over the caret line.
    await page.keyboard.type("zzz");
    await expect(menu(page).getByText("No matching blocks")).toBeVisible();
    const line = await page.evaluate(() => {
      const rect = window.getSelection()?.getRangeAt(0).getBoundingClientRect();
      return rect ? { top: rect.top, bottom: rect.bottom } : null;
    });
    const empty = await menu(page).boundingBox();
    if (!line || !empty) throw new Error("no geometry");
    expect(empty.y >= line.bottom || empty.y + empty.height <= line.top).toBe(
      true,
    );
    expect(empty.y + empty.height).toBeLessThanOrEqual(520);
  });

  test("a collaborator deleting the '/' closes the menu", async ({
    browser,
  }) => {
    const docId = `test-slash-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    try {
      const pageA = await contextA.newPage();
      const pageB = await contextB.newPage();
      await openDoc(pageA, docId);
      await openDoc(pageB, docId);
      await typeAtEnd(pageA, "/hea");
      await expect(menu(pageA)).toBeVisible();
      await expect(editorDom(pageB)).toContainText("/hea");
      // B selects the "/" and deletes it.
      await pageB.evaluate(() => {
        const ed = (
          window as unknown as {
            __tiptap_editor: {
              state: {
                doc: {
                  descendants(
                    fn: (
                      node: { isText: boolean; text?: string },
                      pos: number,
                    ) => void,
                  ): void;
                };
              };
              commands: {
                deleteRange(range: { from: number; to: number }): boolean;
              };
            };
          }
        ).__tiptap_editor;
        let at = -1;
        ed.state.doc.descendants((node, pos) => {
          const index = node.isText ? (node.text?.indexOf("/hea") ?? -1) : -1;
          if (index >= 0 && at < 0) at = pos + index;
        });
        ed.commands.deleteRange({ from: at, to: at + 1 });
      });
      await expect(editorDom(pageA)).not.toContainText("/hea");
      await expect(menu(pageA)).toHaveCount(0);
    } finally {
      await contextA.close();
      await contextB.close();
    }
  });

  for (const theme of ["light", "dark"] as const) {
    test(`axe with the menu open, filtered and empty (${theme})`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await setTheme(page, theme);
      await openDoc(page);
      await typeAtEnd(page, "/");
      await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
      await expectMenuAxeClean(page);
      if (SCREENS) await shot(page, `${SCREENS}/open-1440-${theme}.png`);
      await page.keyboard.type("h");
      await expect(options(page).first()).toHaveText(/Heading 1/);
      await expectMenuAxeClean(page);
      if (SCREENS)
        await page.screenshot({
          path: `${SCREENS}/filtered-1440-${theme}.png`,
        });
      await page.keyboard.type("zzz");
      await expect(menu(page).getByText("No matching blocks")).toBeVisible();
      await expectMenuAxeClean(page);
      if (SCREENS) await shot(page, `${SCREENS}/empty-1440-${theme}.png`);
    });
  }

  test("forced colours keep the active row visible", async ({ page }) => {
    await page.emulateMedia({ forcedColors: "active" });
    await openDoc(page);
    await typeAtEnd(page, "/");
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    await page.keyboard.press("ArrowDown");
    const active = options(page).first();
    await expect(active).toHaveAttribute("aria-selected", "true");
    const fill = await active.evaluate(
      (el) => getComputedStyle(el).backgroundColor,
    );
    const other = await options(page)
      .nth(1)
      .evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(fill).not.toBe(other);
  });
});

test.describe("the + on an empty line", () => {
  test.skip(process.env.SLASH_BUDGET === "1", "budget run only");

  const plus = (page: Page) => page.locator("[data-empty-line-plus]");

  /** Entries on the collaborative undo stack (Yjs UndoManager). */
  const undoDepth = (page: Page) =>
    page.evaluate(() => {
      const editor = (
        window as unknown as {
          __tiptap_editor: {
            state: {
              plugins: {
                key: string;
                getState(state: unknown): {
                  undoManager?: { undoStack: unknown[] };
                } | null;
              }[];
            };
          };
        }
      ).__tiptap_editor;
      const plugin = editor.state.plugins.find((p) =>
        p.key.startsWith("y-undo"),
      );
      return (
        plugin?.getState(editor.state)?.undoManager?.undoStack.length ?? -1
      );
    });

  /** A new empty paragraph at the end, with the caret in it. */
  async function emptyLine(page: Page) {
    await page.locator(".tiptap").click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Enter");
  }

  test("shows beside an empty paragraph, in the grip column, and not by the title", async ({
    page,
  }) => {
    await openDoc(page);
    await emptyLine(page);
    await expect(plus(page)).toBeVisible();
    await expect(plus(page)).toHaveAttribute("aria-label", "Insert block");
    await expect(plus(page)).toHaveAttribute("aria-haspopup", "listbox");
    await expect(plus(page)).toHaveAttribute("tabindex", "-1");
    const geometry = await page.evaluate(() => {
      const view = window.__tiptap_editor?.view;
      const button = document.querySelector("[data-empty-line-plus]");
      if (!view || !button) return null;
      const { $head } = view.state.selection;
      const block = (
        view.nodeDOM($head.before()) as HTMLElement
      ).getBoundingClientRect();
      const line = view.coordsAtPos($head.pos);
      const box = button.getBoundingClientRect();
      return {
        gap: block.left - box.right,
        width: box.width,
        middle: box.top + box.height / 2 - (line.top + line.bottom) / 2,
      };
    });
    expect(geometry?.width).toBe(28);
    expect(Math.abs(geometry?.gap ?? 99)).toBeLessThanOrEqual(1);
    expect(Math.abs(geometry?.middle ?? 99)).toBeLessThanOrEqual(1);

    // Typing hides it; the title, a list item and a quote never get one.
    await page.keyboard.type("x");
    await expect(plus(page)).toBeHidden();
    await page.keyboard.press("Backspace");
    await expect(plus(page)).toBeVisible();
    await page.keyboard.press("ControlOrMeta+Home");
    await expect(plus(page)).toBeHidden();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.type("- ");
    await page.waitForTimeout(400);
    await expect(plus(page)).toBeHidden();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await page.keyboard.type("> ");
    await page.waitForTimeout(400);
    await expect(plus(page)).toBeHidden();
  });

  test("a click opens the '/' menu with its ghost; Esc leaves the line empty and no undo step", async ({
    page,
  }) => {
    await openDoc(page);
    await emptyLine(page);
    await expect(plus(page)).toBeVisible();
    const depth = await undoDepth(page);
    await plus(page).click();
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    await expect(ghost(page)).toBeVisible();
    expect(await editorFocused(page)).toBe(true);
    expect(await caretBlock(page)).toMatchObject({ text: "/", offset: 1 });
    await expect(plus(page)).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    expect(await caretBlock(page)).toEqual({
      type: "paragraph",
      level: null,
      text: "",
      offset: 0,
    });
    expect(await undoDepth(page)).toBe(depth);

    // Typed after a click, a query filters as after a typed "/"; Esc then
    // leaves "/query" as text.
    await plus(page).click();
    await page.keyboard.type("quo");
    await expect(options(page).first()).toHaveText(/Quote/);
    await page.keyboard.press("Escape");
    expect(await caretBlock(page)).toMatchObject({ text: "/quo" });
  });

  test("a pick from a + menu is one undo step", async ({ page }) => {
    await openDoc(page);
    await emptyLine(page);
    await expect(plus(page)).toBeVisible();
    const depth = await undoDepth(page);
    await plus(page).click();
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    for (let i = 0; i < 3; i++) await page.keyboard.press("ArrowDown");
    await expect(footerTip(page)).toHaveText(/Heading 2/);
    await page.keyboard.press("Enter");
    expect(await caretBlock(page)).toEqual({
      type: "heading",
      level: 2,
      text: "",
      offset: 0,
    });
    expect(await undoDepth(page)).toBe(depth + 1);
    await page.keyboard.press(`${getPlaywrightModifierKey()}+z`);
    await expect
      .poll(() => caretBlock(page))
      .toMatchObject({ type: "paragraph", text: "" });
  });

  test("shows on hover over an empty line after a dwell", async ({ page }) => {
    await openDoc(page);
    await emptyLine(page);
    await page.keyboard.press("Enter");
    await page.keyboard.type("text");
    // The caret is in a line with text: no + until the pointer rests on
    // the empty line above.
    await expect(plus(page)).toBeHidden();
    // Mounted (hidden) once the bubble chunk has loaded on idle.
    await expect(plus(page)).toBeAttached();
    const empty = page.locator(".tiptap > p").filter({ hasText: /^$/ }).last();
    await empty.hover();
    await expect(plus(page)).toBeVisible();
    const [line, box] = await Promise.all([
      empty.boundingBox(),
      plus(page).boundingBox(),
    ]);
    expect(
      Math.abs((line?.x ?? 0) - ((box?.x ?? 0) + (box?.width ?? 0))),
    ).toBeLessThanOrEqual(1);
    // Onto the + itself: it stays, and a click opens the menu there.
    await plus(page).click();
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    expect(await caretBlock(page)).toMatchObject({ text: "/", offset: 1 });
  });

  test("a + menu closed before it mounts leaves a later typed '/' alone", async ({
    page,
  }) => {
    await openDoc(page);
    await emptyLine(page);
    await expect(plus(page)).toBeVisible();
    // Close it inside the "/" transaction itself: before any React render.
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          type Tr = { docChanged: boolean };
          const ed = (
            window as unknown as {
              __tiptap_editor: {
                on(e: string, f: (p: { transaction: Tr }) => void): void;
                off(e: string, f: (p: { transaction: Tr }) => void): void;
                state: { tr: { setMeta(k: string, v: unknown): unknown } };
                view: { dispatch(tr: unknown): void };
              };
            }
          ).__tiptap_editor;
          const close = ({ transaction }: { transaction: Tr }) => {
            if (!transaction.docChanged) return;
            ed.off("transaction", close);
            ed.view.dispatch(ed.state.tr.setMeta("blur", true));
            resolve();
          };
          ed.on("transaction", close);
          document
            .querySelector<HTMLElement>("[data-empty-line-plus]")
            ?.click();
        }),
    );
    await expect(menu(page)).toHaveCount(0);
    expect(await caretBlock(page)).toMatchObject({ text: "/", offset: 1 });
    await page.keyboard.press("Backspace");
    // Past the undo manager's capture window, so the "/" is its own step.
    await page.waitForTimeout(600);
    const depth = await undoDepth(page);
    await page.keyboard.type("/");
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    await page.keyboard.press("Escape");
    expect(await caretBlock(page)).toMatchObject({ text: "/", offset: 1 });
    await page.keyboard.press(`${getPlaywrightModifierKey()}+z`);
    await expect.poll(() => undoDepth(page)).toBe(depth);
    expect(await caretBlock(page)).toMatchObject({ text: "" });
  });

  test("a collaborator's edit above a + menu: Esc still removes its '/'", async ({
    browser,
  }) => {
    const docId = `test-plus-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    try {
      const pageA = await contextA.newPage();
      const pageB = await contextB.newPage();
      await openDoc(pageA, docId);
      await openDoc(pageB, docId);
      await emptyLine(pageA);
      await expect(plus(pageA)).toBeVisible();
      const depth = await undoDepth(pageA);
      await plus(pageA).click();
      await expect(menu(pageA)).toBeVisible();
      await expect(editorDom(pageB)).toContainText("/");
      // B adds a paragraph right after the title, above A's line.
      await pageB.evaluate(() => {
        const ed = (
          window as unknown as {
            __tiptap_editor: {
              state: { doc: { child(i: number): { nodeSize: number } } };
              commands: {
                insertContentAt(pos: number, content: unknown): boolean;
              };
            };
          }
        ).__tiptap_editor;
        ed.commands.insertContentAt(ed.state.doc.child(0).nodeSize, {
          type: "paragraph",
          content: [{ type: "text", text: "remote line" }],
        });
      });
      await expect(editorDom(pageA)).toContainText("remote line");
      await expect(menu(pageA)).toBeVisible();
      await pageA.keyboard.press("Escape");
      await expect(menu(pageA)).toHaveCount(0);
      expect(await caretBlock(pageA)).toMatchObject({
        type: "paragraph",
        text: "",
      });
      await expect(editorDom(pageB)).not.toContainText("/");
      expect(await undoDepth(pageA)).toBe(depth);
    } finally {
      await contextA.close();
      await contextB.close();
    }
  });

  test("sits in the right margin of an RTL line", async ({ page }) => {
    await openDoc(page);
    // An empty line after Persian continues right to left (P2.13).
    await typeAtEnd(page, "سلام");
    await page.keyboard.press("Enter");
    await expect(plus(page)).toBeVisible();
    const gap = await page.evaluate(() => {
      const view = window.__tiptap_editor?.view;
      const button = document.querySelector("[data-empty-line-plus]");
      if (!view || !button) return null;
      const { $head } = view.state.selection;
      const block = (
        view.nodeDOM($head.before()) as HTMLElement
      ).getBoundingClientRect();
      return button.getBoundingClientRect().left - block.right;
    });
    expect(Math.abs(gap ?? 99)).toBeLessThanOrEqual(1);
  });

  test("hides as IME composition starts, before any text lands", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "CDP IME input");
    await openDoc(page);
    await emptyLine(page);
    await expect(plus(page)).toBeVisible();
    // compositionstart alone: the line is still empty, so only the
    // composition can hide it.
    await editorDom(page).dispatchEvent("compositionstart", { data: "" });
    await expect(plus(page)).toBeHidden();
    expect(await caretBlock(page)).toMatchObject({ text: "" });
    // Then a real composition (CDP) commits text: still hidden.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Input.imeSetComposition", {
      text: "に",
      selectionStart: 1,
      selectionEnd: 1,
    });
    await expect(plus(page)).toBeHidden();
    await cdp.send("Input.insertText", { text: "に" });
    await cdp.detach();
    await page.keyboard.press("Backspace");
    await expect(plus(page)).toBeVisible();
  });

  test("after a typed query it is an ordinary '/': a pick undoes to '/h2'", async ({
    page,
  }) => {
    await openDoc(page);
    await emptyLine(page);
    await expect(plus(page)).toBeVisible();
    await plus(page).click();
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    await page.keyboard.type("h2");
    await expect(options(page).first()).toHaveText(/Heading 2/);
    await page.keyboard.press("Enter");
    expect(await caretBlock(page)).toMatchObject({ type: "heading", level: 2 });
    await page.keyboard.press(`${getPlaywrightModifierKey()}+z`);
    await expect
      .poll(() => caretBlock(page))
      .toMatchObject({ type: "paragraph", text: "/h2" });
  });

  test("after a typed query Esc leaves '/quo', and undo takes it all back", async ({
    page,
  }) => {
    await openDoc(page);
    await emptyLine(page);
    await expect(plus(page)).toBeVisible();
    const depth = await undoDepth(page);
    await plus(page).click();
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    await page.keyboard.type("quo");
    await page.keyboard.press("Escape");
    await expect(menu(page)).toHaveCount(0);
    expect(await caretBlock(page)).toMatchObject({ text: "/quo" });
    // Every step of it is undoable, the "/" too.
    for (let i = 0; i < 3 && (await undoDepth(page)) > depth; i++) {
      await page.keyboard.press(`${getPlaywrightModifierKey()}+z`);
    }
    await expect.poll(() => undoDepth(page)).toBe(depth);
    expect(await caretBlock(page)).toMatchObject({ text: "" });
  });
});

test.describe("the + on a coarse pointer", () => {
  test.skip(process.env.SLASH_BUDGET === "1", "budget run only");
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 375, height: 812 },
  });

  test("never shows", async ({ page }) => {
    await openDoc(page);
    await page.locator(".tiptap").tap();
    await page.evaluate(() =>
      (
        window as unknown as {
          __tiptap_editor: { commands: { focus(at: string): boolean } };
        }
      ).__tiptap_editor.commands.focus("end"),
    );
    await page.keyboard.press("Enter");
    await page.waitForTimeout(600);
    await expect(page.locator("[data-empty-line-plus]")).toHaveCount(0);
  });
});

test.describe("slash menu on touch", () => {
  test.skip(process.env.SLASH_BUDGET === "1", "budget run only");
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 375, height: 812 },
  });

  for (const theme of ["light", "dark"] as const) {
    test(`rows are 44 px, the list stays above the bar and keyboard, a tap applies (${theme})`, async ({
      page,
    }) => {
      await setTheme(page, theme);
      await openDoc(page);
      expect(
        await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
      ).toBe(true);
      // Chromium has no on-screen keyboard: stand in a shrunken visualViewport.
      await page.evaluate(() => {
        const vv = window.visualViewport;
        if (!vv) throw new Error("no visualViewport");
        Object.defineProperty(vv, "height", {
          configurable: true,
          get: () => window.innerHeight - 300,
        });
        vv.dispatchEvent(new Event("resize"));
      });
      await typeAtEnd(page, "/");
      await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
      const heights = await options(page).evaluateAll((rows) =>
        rows.map((row) => row.getBoundingClientRect().height),
      );
      expect(Math.min(...heights)).toBeGreaterThanOrEqual(44);
      const bar = await page
        .getByRole("toolbar", { name: "Formatting" })
        .boundingBox();
      const box = await menu(page).boundingBox();
      if (!bar || !box) throw new Error("no geometry");
      expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
      await expectMenuAxeClean(page);
      if (SCREENS) await shot(page, `${SCREENS}/open-375-${theme}.png`);
      await page.keyboard.type("bul");
      if (SCREENS) await shot(page, `${SCREENS}/filtered-375-${theme}.png`);
      await options(page).first().tap();
      await expect(menu(page)).toHaveCount(0);
      expect(await editorFocused(page)).toBe(true);
      expect(
        await page.evaluate(() =>
          (window as EditorWindow).__tiptap_editor?.getHTML(),
        ),
      ).toContain("<ul");
      await page.keyboard.type("/zzz");
      await expect(menu(page).getByText("No matching blocks")).toBeVisible();
      if (SCREENS) await shot(page, `${SCREENS}/empty-375-${theme}.png`);
    });
  }
});

/** Types `count` lines at the end, so the caret ends at the bottom. */
async function fillToBottom(page: Page, count: number) {
  await typeAtEnd(page, "Line 1");
  for (let line = 2; line <= count; line++) {
    await page.keyboard.press("Enter");
    await page.keyboard.type(`Line ${line}`);
  }
}

/**
 * The list is hidden (its caret out of view) or next to its caret line,
 * clear of it, and above the docked bar with the caret line.
 */
async function expectAttachedOrHidden(page: Page) {
  const hidden = await menu(page).evaluate(
    (el) => getComputedStyle(el).visibility === "hidden",
  );
  if (hidden) return;
  const box = await menu(page).boundingBox();
  const line = await page.evaluate(() => {
    const rect = window.getSelection()?.getRangeAt(0).getBoundingClientRect();
    return rect ? { top: rect.top, bottom: rect.bottom } : null;
  });
  if (!box || !line) throw new Error("no geometry");
  const gapBelow = box.y - line.bottom;
  const gapAbove = line.top - (box.y + box.height);
  expect(gapBelow >= 0 || gapAbove >= 0).toBe(true);
  expect(Math.min(Math.abs(gapBelow), Math.abs(gapAbove))).toBeLessThan(16);
  const dock = page.locator('[data-slot="toolbar"][data-variant="docked"]');
  if ((await dock.count()) > 0) {
    const bar = await dock.boundingBox();
    if (!bar) throw new Error("no bar");
    expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
    expect(line.bottom).toBeLessThanOrEqual(bar.y);
  }
}

/** Open and close a query, shooting the menu as `name`. */
async function shotQuery(page: Page, query: string, name: string) {
  await page.keyboard.type(query);
  await expect(menu(page)).toHaveCount(1);
  await shot(page, `${SCREENS}/${name}.png`);
  await expectAttachedOrHidden(page);
  await page.keyboard.press("Escape");
}

/** "/ta", "/dia" (after a Flowchart, so it is "Last used"), the full list's end and "/b". */
async function insertAndDiagramShots(page: Page, suffix: string) {
  await typeAtEnd(page, "/flow");
  await expect(options(page).first()).toHaveText(/Flowchart/);
  await page.keyboard.press("Enter");
  await expect(menu(page)).toHaveCount(0);
  // Let the diagram render (it moves everything after it).
  await expect(page.locator(".tiptap svg").first()).toBeVisible();
  // The new diagram took the caret: back to the empty line after it.
  await page.evaluate(() =>
    (
      window as unknown as {
        __tiptap_editor: { commands: { focus(at: string): boolean } };
      }
    ).__tiptap_editor.commands.focus("end"),
  );
  await shotQuery(page, "/ta", `table-${suffix}`);
  await shotQuery(page, " /dia", `diagrams-${suffix}`);
  await page.keyboard.type(" /");
  await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
  // ↑ from the first row wraps to the last: the list's end.
  await page.keyboard.press("ArrowUp");
  await shot(page, `${SCREENS}/list-end-${suffix}.png`);
  await expectAttachedOrHidden(page);
  await page.keyboard.press("Escape");
  await shotQuery(page, " /b", `b-${suffix}`);
  // A match that cannot go here says why.
  await page.keyboard.press("Enter");
  await page.keyboard.type("> quoted /quo");
  await expect(menu(page)).toContainText("Quote: Already in a quote.");
  await shot(page, `${SCREENS}/reason-${suffix}.png`);
  await expectAttachedOrHidden(page);
  await page.keyboard.press("Escape");
}

/** The list clears the docked bar, and the caret line is above it too. */
async function expectClearOfBar(page: Page) {
  const bar = await page
    .getByRole("toolbar", { name: "Formatting" })
    .boundingBox();
  const box = await menu(page).boundingBox();
  const caret = await page.evaluate(() => {
    const rect = window.getSelection()?.getRangeAt(0).getBoundingClientRect();
    return rect ? rect.bottom : null;
  });
  if (!bar || !box || caret === null) throw new Error("no geometry");
  expect(box.y + box.height).toBeLessThanOrEqual(bar.y);
  expect(caret).toBeLessThanOrEqual(bar.y);
}

/** Chromium has no on-screen keyboard: stand in a shrunken visualViewport. */
const standInKeyboard = (page: Page) =>
  page.evaluate(() => {
    const vv = window.visualViewport;
    if (!vv) throw new Error("no visualViewport");
    Object.defineProperty(vv, "height", {
      configurable: true,
      get: () => window.innerHeight - 300,
    });
    vv.dispatchEvent(new Event("resize"));
  });

test.describe("slash menu design-review screenshots", () => {
  test.skip(!SCREENS, "SLASH_SCREENS_DIR only");

  for (const theme of ["light", "dark"] as const) {
    test(`near the bottom edge at 1440 (${theme})`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await setTheme(page, theme);
      await openDoc(page);
      await fillToBottom(page, 40);
      await page.keyboard.type(" /");
      await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
      await shot(page, `${SCREENS}/edge-1440-${theme}.png`);
      await page.keyboard.type("zzz");
      await expect(menu(page).getByText("No matching blocks")).toBeVisible();
      await shot(page, `${SCREENS}/edge-empty-1440-${theme}.png`);
    });

    test(`Insert and Diagrams at 1440 (${theme})`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await setTheme(page, theme);
      await openDoc(page);
      await insertAndDiagramShots(page, `1440-${theme}`);
    });

    test(`refused pick at 1440 (${theme})`, async ({ page }) => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await setTheme(page, theme);
      await openDoc(page);
      await refusedShot(page, "desktop", `refused-1440-${theme}`);
    });
  }
});

test.describe("slash menu design-review screenshots on touch", () => {
  test.skip(!SCREENS, "SLASH_SCREENS_DIR only");
  test.use({
    hasTouch: true,
    isMobile: true,
    viewport: { width: 375, height: 812 },
  });

  for (const theme of ["light", "dark"] as const) {
    test(`near the bottom edge at 375, keyboard up (${theme})`, async ({
      page,
    }) => {
      await setTheme(page, theme);
      await openDoc(page);
      await standInKeyboard(page);
      await fillToBottom(page, 30);
      await page.keyboard.type(" /");
      await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
      await expectClearOfBar(page);
      await shot(page, `${SCREENS}/edge-375-${theme}.png`);
      await page.keyboard.type("zzz");
      await expect(menu(page).getByText("No matching blocks")).toBeVisible();
      await expectClearOfBar(page);
      await shot(page, `${SCREENS}/edge-empty-375-${theme}.png`);
    });

    test(`Insert and Diagrams at 375 (${theme})`, async ({ page }) => {
      await setTheme(page, theme);
      await openDoc(page);
      await standInKeyboard(page);
      await insertAndDiagramShots(page, `375-${theme}`);
    });

    test(`refused pick at 375 (${theme})`, async ({ page }) => {
      await setTheme(page, theme);
      await openDoc(page);
      await refusedShot(page, "phone", `refused-375-${theme}`);
    });
  }
});

test.describe("RTL rows", () => {
  test.skip(process.env.SLASH_BUDGET === "1", "budget run only");

  test("RTL: a row's Markdown hint sits at its inline end, away from the label", async ({
    page,
  }) => {
    await openDoc(page);
    await page.evaluate(() =>
      document.documentElement.setAttribute("dir", "rtl"),
    );
    await typeAtEnd(page, "/");
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    const row = options(page).filter({ hasText: "Heading 2" }).first();
    const boxes = await row.evaluate((el) => {
      // The key cap around the left-to-right hint text.
      const hint = el.querySelector("[dir=ltr]")?.parentElement as HTMLElement;
      const label = el.querySelector(".truncate") as HTMLElement;
      const r = el.getBoundingClientRect();
      return {
        row: { left: r.left, right: r.right },
        hint: hint.getBoundingClientRect().left,
        label: label.getBoundingClientRect().left,
        text: hint.textContent,
      };
    });
    expect(boxes.text).toBe("##");
    // The inline end of an RTL row is its left edge (8px padding).
    expect(boxes.hint - boxes.row.left).toBeLessThan(12);
    expect(boxes.label - boxes.hint).toBeGreaterThan(40);
  });
});

test.describe("slash budget", () => {
  test.skip(process.env.SLASH_BUDGET !== "1", "production build only");

  test("the slash chunk is at most 9.25 KB gz", async ({ page }) => {
    const bodies = new Map<string, Buffer>();
    const pending: Promise<void>[] = [];
    page.on("response", (response) => {
      if (!response.url().endsWith(".js")) return;
      pending.push(
        response.body().then((body) => {
          bodies.set(new URL(response.url()).pathname, body);
        }),
      );
    });
    const editor = new EditorPage(page);
    await editor.goto();
    await editor.waitForSync();
    await page.locator(".tiptap").first().click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("/");
    await expect(menu(page)).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    await page.waitForLoadState("networkidle");
    await Promise.all(pending);
    // The chunk that renders the menu ("No matching blocks" survives
    // minification), and the group its loader fetches with it.
    const chunk = [...bodies].find(([, body]) =>
      body.includes("No matching blocks"),
    )?.[0];
    expect(chunk).toBeTruthy();
    const file = chunk?.split("/").pop() ?? "";
    let group = [chunk as string];
    for (const [, body] of bodies) {
      for (const [, list] of body
        .toString()
        .matchAll(/Promise\.all\(\[([^\]]*)\]/g)) {
        if (!list.includes(file)) continue;
        group = [...list.matchAll(/"(static\/chunks\/[^"]+)"/g)].map(
          (match) => `/_next/${match[1]}`,
        );
      }
    }
    const sizes = group.map((path) => ({
      path,
      gz: gzipSync(bodies.get(path) ?? Buffer.alloc(0)).length,
    }));
    const total = sizes.reduce((sum, entry) => sum + entry.gz, 0);
    // The ICU engine the menu waited for: one copy, in its own small
    // chunk outside the group (#404).
    const engines = [...bodies].filter(([, body]) =>
      body.includes(FORMATTER_ENGINE_MARKER),
    );
    expect(engines).toHaveLength(1);
    const [enginePath, engineBody] = engines[0];
    const engineGz = gzipSync(engineBody).length;
    console.log(
      "slash chunks (gzip bytes):",
      JSON.stringify(sizes),
      "total",
      total,
      "shared ICU engine",
      engineGz,
    );
    expect(group).not.toContain(enginePath);
    expect(engineGz).toBeLessThanOrEqual(FORMATTER_ENGINE_MAX_GZ);
    expect(sizes.every((entry) => entry.gz > 0)).toBe(true);
    expect(total).toBeLessThanOrEqual(SLASH_BUDGET_BYTES);
  });
});
