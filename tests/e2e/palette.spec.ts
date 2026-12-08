import { gzipSync } from "node:zlib";

import { expect, type Page, test } from "@playwright/test";

import {
  contrastRatio,
  expectNoSeriousA11yViolations,
  GECKO_ROLE_CRASH,
  resolveRgb,
  setTheme,
} from "./helpers/a11y";
import { EditorPage, typeInNewParagraphAtEnd } from "./helpers/editor-page";
import {
  CHUNK_MARKERS,
  FORMATTER_ENGINE_MARKER,
  FORMATTER_ENGINE_MAX_GZ,
  holdChunk,
  interceptChunk,
  LAZY_CHUNK_TIMEOUT_MS,
} from "./helpers/lazy-chunk";
import { PALETTE_FIRST_OPEN_MS } from "./helpers/palette";

/**
 * PR E (v1.1): the Alt+/ palette, Repeat formatting, Your formats and the
 * Mermaid templates. Needs `next dev` (`window.__tiptap_editor`), except
 * the budget test, which runs against a production build only
 * (`PALETTE_BUDGET=1`).
 */

const PALETTE = "[data-command-palette]";
/**
 * Contract A7 (owner decision O5, 2026-11-13): palette chunk plus cmdk
 * ≤ 20 KB gz (spec: 15). Measured 19,981 B on the r2 rebuild. Raised to
 * 23 KB on 2026-12-02 (byte budgets never block features, owner decision
 * of 2026-11-22): 17,094 B at `f3f33b1` grew to 23,252 B with the
 * palette's own features (the page and view preferences, Print, the
 * shortcut sheet, templates, "Linked from", their icons) and the ICU
 * formatter its plural status line needs (`lib/i18n/format.ts`, 1,865 B).
 * Lowered to 22.25 KB on 2026-12-02 (#404): the formatter's engine is one
 * chunk the lazy surfaces share, counted apart, and the palette measured
 * 21,745 B (from 23,252 B), about 1 KB under.
 */
const PALETTE_BUDGET_BYTES = 22.25 * 1024;
const repeatKey = process.platform === "darwin" ? "Meta+Alt+KeyV" : "F4";
/** Alt+/, then the palette's search focused, its chunks loaded. */
async function openPalette(page: Page): Promise<void> {
  await page.keyboard.press("Alt+Slash");
  await expect(page.getByPlaceholder("Search actions…")).toBeFocused({
    timeout: PALETTE_FIRST_OPEN_MS,
  });
}

type EditorWindow = Window & {
  __tiptap_editor?: {
    state: {
      doc: {
        descendants(
          fn: (
            node: { isText: boolean; text?: string },
            pos: number,
          ) => boolean,
        ): void;
      };
      selection: { from: number; to: number };
    };
    commands: {
      setTextSelection(range: { from: number; to: number }): boolean;
    };
    getHTML(): string;
  };
};

async function openDoc(page: Page): Promise<EditorPage> {
  const editor = new EditorPage(page);
  await editor.goto();
  await editor.waitForSync();
  await typeInNewParagraphAtEnd(page, "alpha beta gamma delta");
  return editor;
}

/** Selects the first occurrence of `text` through the editor. */
async function select(page: Page, text: string): Promise<void> {
  await page.evaluate((needle) => {
    const editor = (window as EditorWindow).__tiptap_editor;
    if (!editor) throw new Error("no editor");
    let range: { from: number; to: number } | null = null;
    editor.state.doc.descendants((node, pos) => {
      if (range || !node.isText) return !range;
      const index = node.text?.indexOf(needle) ?? -1;
      if (index >= 0)
        range = { from: pos + index, to: pos + index + needle.length };
      return false;
    });
    if (!range) throw new Error(`text not found: ${needle}`);
    editor.commands.setTextSelection(range);
  }, text);
}

const html = (page: Page) =>
  page.evaluate(
    () => (window as EditorWindow).__tiptap_editor?.getHTML() ?? "",
  );

const selection = (page: Page) =>
  page.evaluate(() => {
    const s = (window as EditorWindow).__tiptap_editor?.state.selection;
    return s ? { from: s.from, to: s.to } : null;
  });

async function runFromPalette(page: Page, query: string): Promise<void> {
  await openPalette(page);
  await page.keyboard.type(query);
  await page.keyboard.press("Enter");
  await expect(page.locator(PALETTE)).toHaveCount(0);
}

/** Opens the palette's Save view from the list, once the search has focus. */
async function openSaveView(page: Page): Promise<void> {
  await openPalette(page);
  await page.keyboard.type("save selection as format");
  await page
    .locator(`${PALETTE} [cmdk-item][data-action-id="formats.save"]`)
    .first()
    .click();
  await expect(page.getByLabel("Name")).toBeFocused();
}

test.describe("action palette", () => {
  test.skip(process.env.PALETTE_BUDGET === "1", "budget run only");

  test("loads lazily and opens on Alt+/ and Alt+Shift+Z; Esc restores focus and selection", async ({
    page,
  }) => {
    await openDoc(page);
    await expect(page.locator(PALETTE)).toHaveCount(0);
    const scripts: string[] = [];
    page.on("request", (request) => {
      if (request.resourceType() === "script") scripts.push(request.url());
    });
    await select(page, "beta");
    const before = await selection(page);

    await openPalette(page);
    await expect(page.locator(PALETTE)).toBeVisible();
    await expect(page.getByPlaceholder("Search actions…")).toBeFocused();
    expect(scripts.length).toBeGreaterThan(0);
    await page.keyboard.press("Escape");
    await expect(page.locator(PALETTE)).toHaveCount(0);
    await expect(page.locator(".tiptap")).toBeFocused();
    expect(await selection(page)).toEqual(before);

    await page.keyboard.press("Alt+Shift+KeyZ");
    await expect(page.locator(PALETTE)).toBeVisible();
    // Alt+/ inside the palette's own search closes it.
    await page.keyboard.press("Alt+Slash");
    await expect(page.locator(PALETTE)).toHaveCount(0);
    expect(await selection(page)).toEqual(before);
  });

  test("aria-activedescendant follows the highlighted option while filtering (WCAG 4.1.2)", async ({
    page,
  }) => {
    await openDoc(page);
    await openPalette(page);
    const input = page.getByPlaceholder("Search actions…");
    await expect(input).toBeFocused();

    /** The input's active descendant must be the one rendered option cmdk highlights. */
    const expectInSync = async () =>
      expect
        .poll(() =>
          input.evaluate((el) => {
            const id = el.getAttribute("aria-activedescendant");
            const target = id ? document.getElementById(id) : null;
            const highlighted = el
              .closest("[cmdk-root]")
              ?.querySelectorAll('[cmdk-item][aria-selected="true"]');
            return {
              resolves: !!target && target.getAttribute("role") === "option",
              selected: target?.getAttribute("aria-selected") ?? null,
              single: highlighted?.length === 1,
              same: !!target && highlighted?.[0] === target,
            };
          }),
        )
        .toEqual({
          resolves: true,
          selected: "true",
          single: true,
          same: true,
        });

    await expectInSync();
    // Every option is an option with its own selected state.
    expect(
      await page
        .locator(`${PALETTE} [cmdk-item]`)
        .evaluateAll(
          (items) =>
            items.filter(
              (item) =>
                item.getAttribute("role") !== "option" ||
                !["true", "false"].includes(
                  item.getAttribute("aria-selected") ?? "",
                ),
            ).length,
        ),
    ).toBe(0);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expectInSync();
    // Arrowing moves the active descendant, never focus.
    await expect(input).toBeFocused();
    for (const char of "bol") {
      await page.keyboard.type(char);
      await expectInSync();
    }
    await page.keyboard.press("ArrowDown");
    await expectInSync();
    await expect(input).toBeFocused();
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await expectInSync();

    // No results: nothing to point at.
    await page.keyboard.type("zzzzqqq");
    await expect(input).not.toHaveAttribute("aria-activedescendant", /.+/);
    for (let i = 0; i < 7; i += 1) await page.keyboard.press("Backspace");
    await expectInSync();
    await page.keyboard.press("Escape");
  });

  test("shortcut glyphs are hidden; the option names its keys", async ({
    page,
  }) => {
    await openDoc(page);
    await openPalette(page);
    await page.keyboard.type("bold");
    const bold = page.locator(
      `${PALETTE} [cmdk-item][data-action-id="mark.bold"]`,
    );
    await expect(bold).toHaveAttribute(
      "aria-keyshortcuts",
      /^(Meta|Control)\+b$/i,
    );
    await expect(
      bold.locator('[data-slot="command-shortcut"]'),
    ).toHaveAttribute("aria-hidden", "true");
    await expect(bold).toHaveAccessibleName(/^Bold/);
    await expect(bold).not.toHaveAccessibleName(/⌘|Ctrl/);
    await page.keyboard.press("Escape");
  });

  test("typing highlights the best match and a status region announces the results (WCAG 4.1.3)", async ({
    page,
  }) => {
    await openDoc(page);
    // cmdk highlights on pointer move: keep the pointer off the list.
    await page.mouse.move(0, 0);
    await openPalette(page);
    const input = page.getByPlaceholder("Search actions…");
    await expect(input).toBeFocused();
    const status = page.locator(`${PALETTE} [role="status"]`);
    await expect(status).toHaveCount(1);
    await expect(status).toHaveText("");

    await page.keyboard.type("bol");
    const active = page.locator(`${PALETTE} [cmdk-item][data-selected="true"]`);
    await expect(active).toHaveAttribute("data-action-id", "mark.bold");
    await expect(active).toHaveText(/^Bold/);
    await expect(status).toHaveText(/^\d+ actions?$/);

    await page.keyboard.type("zzzzqqq");
    await expect(status).toHaveText("No matching actions");
    for (let i = 0; i < 7; i += 1) await page.keyboard.press("Backspace");
    await expect(status).toHaveText(/^\d+ actions?$/);

    // Enter runs the highlighted option: Bold, not the second row.
    await page.keyboard.press("Escape");
    await select(page, "gamma");
    await runFromPalette(page, "bol");
    expect(await html(page)).toContain("<strong>gamma</strong>");
  });

  test("waits for the shared ICU formatter, so its status is never a raw plural (#404)", async ({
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
    await page.mouse.move(0, 0);
    const paletteChunk = page.waitForResponse(
      async (response) =>
        response.url().includes("/_next/static/chunks/") &&
        (await response.text()).includes(CHUNK_MARKERS.palette),
    );
    await page.keyboard.press("Alt+Slash");
    await paletteChunk;
    // Its chunk is in; the formatter it waits for is not.
    await page.waitForTimeout(500);
    await expect(page.locator(PALETTE)).toHaveCount(0);

    formatter.release();
    await formatter.restore();
    await expect(page.getByPlaceholder("Search actions…")).toBeFocused();
    await page.keyboard.type("bol");
    const status = page.locator(`${PALETTE} [role="status"]`);
    await expect(status).toHaveText(/^\d+ actions?$/);
    expect(early).toEqual([]);
  });

  /**
   * #476: a slow network holds the palette's chunk until `release()`. What
   * is typed after Alt+/ meanwhile is the palette's query, never text in
   * the document; Esc or any other local input drops the open instead.
   * `mounts()` counts the palette's DOM insertions (two per open under
   * `next dev`'s strict mode).
   */
  async function slowOpen(page: Page, before?: () => Promise<unknown>) {
    await page.addInitScript((selector: string) => {
      const w = window as Window & { __paletteMounts?: number };
      w.__paletteMounts = 0;
      new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (
              node instanceof Element &&
              (node.matches(selector) || node.querySelector(selector))
            ) {
              w.__paletteMounts = (w.__paletteMounts ?? 0) + 1;
            }
          }
        }
      }).observe(document, { childList: true, subtree: true });
    }, PALETTE);
    const palette = await holdChunk(page, CHUNK_MARKERS.palette);
    await openDoc(page);
    await before?.();
    const start = await html(page);
    await page.keyboard.press("Alt+Slash");
    return {
      before: start,
      mounts: () =>
        page.evaluate(
          () =>
            (window as Window & { __paletteMounts?: number }).__paletteMounts,
        ),
      async land() {
        const served = page.waitForResponse(
          async (response) =>
            response.url().includes("/_next/static/chunks/") &&
            (await response.text()).includes(CHUNK_MARKERS.palette),
        );
        palette.release();
        await served;
        await palette.restore();
      },
    };
  }

  test("typing while a slow first open loads becomes its query (#476)", async ({
    page,
  }) => {
    const search = page.getByPlaceholder("Search actions…");
    const open = await slowOpen(page);
    await page.keyboard.type("Bolx");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Enter");
    // The chunk is held: nothing can have mounted.
    await expect(page.locator(PALETTE)).toHaveCount(0);
    expect(await html(page)).toBe(open.before);

    await open.land();
    await expect(search).toBeFocused({ timeout: PALETTE_FIRST_OPEN_MS });
    await expect(search).toHaveValue("Bol");
    // The best match is highlighted, as when typed into the open palette.
    const highlighted = page.locator(
      `${PALETTE} [cmdk-item][data-selected="true"]`,
    );
    await expect(highlighted).toHaveAttribute("data-action-id", "mark.bold");
    // The caret is at the end of the query.
    await page.keyboard.type("d");
    await expect(search).toHaveValue("Bold");
    await expect(highlighted).toHaveAttribute("data-action-id", "mark.bold");
    await page.keyboard.press("Escape");
    await expect(page.locator(".tiptap")).toBeFocused();
    expect(await html(page)).toBe(open.before);
  });

  test("a slow first open with nothing typed opens with an empty search (#476)", async ({
    page,
  }) => {
    const search = page.getByPlaceholder("Search actions…");
    const open = await slowOpen(page);
    await open.land();
    await expect(search).toBeFocused({ timeout: PALETTE_FIRST_OPEN_MS });
    await expect(search).toHaveValue("");
  });

  type EditorCommands = Window & {
    __tiptap_editor?: {
      commands: { undo(): boolean; toggleBold(): boolean };
    };
  };
  /**
   * Local input that drops a pending open, and what the document shows
   * after it and "hello" typed next. Undo and the bold toggle also run as
   * commands (the toolbar's and menus' path, no key involved): Yjs undo is
   * a sync transaction, and a mark at the caret changes only stored marks.
   */
  const DROPS: {
    name: string;
    act: (page: Page) => Promise<unknown>;
    after: RegExp;
  }[] = [
    {
      name: "ArrowLeft",
      act: (page) => page.keyboard.press("ArrowLeft"),
      after: /gamma delthelloa/,
    },
    {
      name: "Escape",
      act: (page) => page.keyboard.press("Escape"),
      after: /gamma deltahello/,
    },
    {
      name: "Mod+Z",
      act: (page) => page.keyboard.press("ControlOrMeta+z"),
      after: /^(?![\s\S]*alpha beta gamma delta)[\s\S]*hello/,
    },
    {
      name: "undo from a command",
      act: (page) =>
        page.evaluate(() =>
          (window as EditorCommands).__tiptap_editor?.commands.undo(),
        ),
      after: /^(?![\s\S]*alpha beta gamma delta)[\s\S]*hello/,
    },
    {
      name: "bold toggled at the caret from a command",
      act: (page) =>
        page.evaluate(() =>
          (window as EditorCommands).__tiptap_editor?.commands.toggleBold(),
        ),
      after: /gamma delta<strong>hello<\/strong>/,
    },
  ];
  for (const { name, act, after } of DROPS) {
    test(`${name} drops a slow first open; what follows goes into the document (#476)`, async ({
      page,
    }) => {
      const editor = page.locator(".tiptap");
      const open = await slowOpen(page);
      await act(page);
      await page.keyboard.type("hello");
      await open.land();
      await expect(editor).toBeFocused();
      expect(await html(page)).toMatch(after);
      expect(await open.mounts()).toBe(0);
      // This Alt+/ opens it with an empty search. Had the dropped open
      // still been pending, Alt+/ would have closed it instead, so no wait
      // for a palette that might land later is needed.
      await openPalette(page);
      await expect(page.getByPlaceholder("Search actions…")).toHaveValue("");
      await page.keyboard.press("Escape");
      await expect(editor).toBeFocused();
    });
  }

  test("every key typed while the chunk lands reaches the search (#476)", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName !== "chromium", "CPU throttling needs CDP");
    const search = page.getByPlaceholder("Search actions…");
    const open = await slowOpen(page);
    await page.keyboard.type("Bo");
    // A slow device: the palette renders over several frames once its
    // chunk lands, and keys typed meanwhile must neither be lost nor run
    // the unfiltered list's first row.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 6 });
    const served = open.land();
    let typed = "Bo";
    let after = 0;
    while (after < 3) {
      await page.keyboard.press("x");
      typed += "x";
      if ((await page.locator(PALETTE).count()) > 0) after += 1;
      expect(typed.length).toBeLessThan(400);
    }
    await served;
    await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });
    await expect(search).toBeFocused({ timeout: PALETTE_FIRST_OPEN_MS });
    await expect(search).toHaveValue(typed);
    expect(await html(page)).toBe(open.before);
  });

  test("Option and AltGr characters are part of the query (#476)", async ({
    page,
  }) => {
    const search = page.getByPlaceholder("Search actions…");
    const open = await slowOpen(page);
    await page.keyboard.type("a");
    // AltGr+E on a European layout: Control and Alt are both down.
    await page.evaluate(() =>
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "€",
          code: "KeyE",
          ctrlKey: true,
          altKey: true,
          modifierAltGraph: true,
          bubbles: true,
          cancelable: true,
        } as KeyboardEventInit),
      ),
    );
    await page.keyboard.type("b");
    await open.land();
    await expect(search).toHaveValue("a€b", { timeout: PALETTE_FIRST_OPEN_MS });
    expect(await html(page)).toBe(open.before);
  });

  /** A synthetic `keydown` on the editor, for keys Playwright can't press. */
  const keydown = (page: Page, init: Record<string, string | number>) =>
    page.locator(".tiptap").evaluate(
      (node, options) =>
        node.dispatchEvent(
          new KeyboardEvent("keydown", {
            ...(options as KeyboardEventInit),
            bubbles: true,
            cancelable: true,
          }),
        ),
      init,
    );
  /**
   * Local input that drops a pending open after "za" was typed: the "za"
   * goes back into the document at the caret, before the input's own
   * effect, and "hello" typed next follows. A cancel never loses a key.
   */
  const GIVES_BACK: {
    name: string;
    act: (page: Page) => Promise<unknown>;
    after: RegExp;
  }[] = [
    {
      name: "ArrowLeft",
      act: (page) => page.keyboard.press("ArrowLeft"),
      after: /gamma deltazhelloa</,
    },
    {
      name: "Shift+Enter",
      act: (page) => page.keyboard.press("Shift+Enter"),
      after: /gamma deltaza<br[^>]*>hello</,
    },
    {
      name: "Shift+Backspace",
      act: (page) => page.keyboard.press("Shift+Backspace"),
      after: /gamma deltazhello</,
    },
    {
      name: "a dead key",
      act: (page) => keydown(page, { key: "Dead", code: "Quote" }),
      after: /gamma deltazahello</,
    },
    {
      name: "IME input (keyCode 229)",
      act: (page) => keydown(page, { key: "x", code: "KeyX", keyCode: 229 }),
      after: /gamma deltazahello</,
    },
    {
      name: "an edit without a key (paste, dictation)",
      act: (page) =>
        page.evaluate(() =>
          (
            window as Window & {
              __tiptap_editor?: {
                commands: { insertContent(text: string): boolean };
              };
            }
          ).__tiptap_editor?.commands.insertContent("X"),
        ),
      after: /gamma deltazaXhello</,
    },
  ];
  for (const { name, act, after } of GIVES_BACK) {
    test(`${name} gives what a slow open held back to the document (#476)`, async ({
      page,
    }) => {
      const open = await slowOpen(page);
      await page.keyboard.type("za");
      expect(await html(page)).toBe(open.before);
      await act(page);
      await expect.poll(() => html(page)).toMatch(/gamma deltaz/);
      await page.keyboard.type("hello");
      await open.land();
      await expect(page.locator(".tiptap")).toBeFocused();
      expect(await html(page)).toMatch(after);
      expect(await open.mounts()).toBe(0);
    });
  }

  /** Ends the Yjs undo step being typed, so the next edit is its own. */
  const newUndoStep = (page: Page) =>
    page.evaluate(() => {
      const editor = (
        window as unknown as {
          __tiptap_editor?: {
            state: {
              plugins: {
                key: string;
                getState(state: unknown): {
                  undoManager?: { stopCapturing(): void };
                };
              }[];
            };
          };
        }
      ).__tiptap_editor;
      if (!editor) throw new Error("no editor");
      const undo = editor.state.plugins.find((plugin) =>
        plugin.key.startsWith("y-undo"),
      );
      undo?.getState(editor.state).undoManager?.stopCapturing();
    });
  /**
   * An undo while a slow open holds "za": the undo rewrites the block, so
   * the caret's old place is gone; "za" still goes back, at the restored
   * caret, after the undo (from the keyboard too, so the same Mod+Z
   * doesn't undo it again).
   */
  const UNDOES: { name: string; act: (page: Page) => Promise<unknown> }[] = [
    {
      name: "an undo from a command",
      act: (page) =>
        page.evaluate(() =>
          (window as EditorCommands).__tiptap_editor?.commands.undo(),
        ),
    },
    { name: "Mod+Z", act: (page) => page.keyboard.press("ControlOrMeta+z") },
  ];
  for (const { name, act } of UNDOES) {
    test(`${name} gives what a slow open held back after undoing (#476)`, async ({
      page,
    }) => {
      const open = await slowOpen(page, async () => {
        await newUndoStep(page);
        await page.keyboard.type(" more");
        await newUndoStep(page);
      });
      await page.keyboard.type("za");
      await act(page);
      await expect.poll(() => html(page)).toMatch(/gamma deltaza</);
      await open.land();
      expect(await html(page)).not.toContain("more");
      expect(await open.mounts()).toBe(0);
    });
  }

  test("a cancel never replaces a selection with what was held (#476)", async ({
    page,
  }) => {
    const open = await slowOpen(page, () => select(page, "beta"));
    await page.keyboard.type("bo");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.type("X");
    await open.land();
    expect(await html(page)).toMatch(/alpha Xbetabo gamma delta</);
    expect(await open.mounts()).toBe(0);
  });

  test("a failed load gives what was held back after a selection, kept (#476)", async ({
    page,
  }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const restore = await interceptChunk(
      page,
      CHUNK_MARKERS.palette,
      async (route) => {
        await held;
        await route.abort();
      },
    );
    await openDoc(page);
    await select(page, "beta");
    const range = await selection(page);
    await page.keyboard.press("Alt+Slash");
    await page.keyboard.type("bo");
    release();
    await expect.poll(() => html(page)).toMatch(/alpha betabo gamma/);
    // "beta" is still the selection, so a format applies to it as meant.
    expect(await selection(page)).toEqual(range);
    await restore();
  });

  test("↑, ↓, Page Up and Page Down wait for the list and keep the open (#476)", async ({
    page,
  }) => {
    const search = page.getByPlaceholder("Search actions…");
    const open = await slowOpen(page);
    await page.keyboard.type("bol");
    for (const key of ["ArrowDown", "ArrowUp", "PageDown", "PageUp"]) {
      await page.keyboard.press(key);
    }
    await page.keyboard.type("d");
    expect(await html(page)).toBe(open.before);
    await open.land();
    await expect(search).toHaveValue("bold", {
      timeout: PALETTE_FIRST_OPEN_MS,
    });
    expect(await html(page)).toBe(open.before);
  });

  test("a tab switch gives what a slow open held back to the document left (#476)", async ({
    page,
  }) => {
    const open = await slowOpen(page);
    await page.keyboard.type("za");
    await page
      .locator('.tab-bar-tab-wrapper[data-tab-id="playground"]')
      .click();
    await open.land();
    await page
      .locator(
        '.tab-bar-tab-wrapper[data-tab-id]:not([data-tab-id="playground"])',
      )
      .click();
    await expect.poll(() => html(page)).toMatch(/gamma deltaza</);
    expect(await open.mounts()).toBe(0);
  });

  test("Esc drops a slow open with what it held (#476)", async ({ page }) => {
    const open = await slowOpen(page);
    await page.keyboard.type("za");
    await page.keyboard.press("Escape");
    await page.keyboard.type("hello");
    await open.land();
    expect(await html(page)).toMatch(/gamma deltahello</);
    expect(await open.mounts()).toBe(0);
  });

  test("moving focus into another text field drops a slow open (#476)", async ({
    page,
  }) => {
    const open = await slowOpen(page);
    await page.keyboard.type("za");
    await page.evaluate(() => {
      const input = document.createElement("input");
      input.id = "outside-field";
      document.body.append(input);
    });
    const field = page.locator("#outside-field");
    await field.click();
    await page.keyboard.type("hello");
    await open.land();
    await expect(field).toBeFocused();
    await expect(field).toHaveValue("hello");
    expect(await html(page)).toMatch(/gamma deltaza</);
    expect(await open.mounts()).toBe(0);
  });

  /** Well under the pill's own 2.5 s: it goes because the wait ended. */
  const PILL_GONE_MS = 1_000;
  test("a slow open says it is opening, once (#476)", async ({ page }) => {
    const open = await slowOpen(page);
    await page.keyboard.type("bo");
    await expect(
      page.getByRole("status").getByText("Opening actions…"),
    ).toBeAttached();
    await expect(page.locator("[data-status-pill]")).toContainText(
      "Opening actions…",
    );
    await open.land();
    await expect(page.getByPlaceholder("Search actions…")).toHaveValue("bo", {
      timeout: PALETTE_FIRST_OPEN_MS,
    });
    // Its moment has passed: the pill goes with the wait.
    await expect(
      page.locator("[data-status-pill]", { hasText: "Opening actions…" }),
    ).toHaveCount(0, { timeout: PILL_GONE_MS });
  });

  test("Esc takes the opening pill with the open (#476)", async ({ page }) => {
    const open = await slowOpen(page);
    await expect(page.locator("[data-status-pill]")).toContainText(
      "Opening actions…",
    );
    await page.keyboard.press("Escape");
    await expect(
      page.locator("[data-status-pill]", { hasText: "Opening actions…" }),
    ).toHaveCount(0, { timeout: PILL_GONE_MS });
    await open.land();
  });

  test("a failed slow open gives what it held back to the document (#476)", async ({
    page,
  }) => {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const restore = await interceptChunk(
      page,
      CHUNK_MARKERS.palette,
      async (route) => {
        await held;
        await route.abort();
      },
    );
    await openDoc(page);
    await page.keyboard.press("Alt+Slash");
    await page.keyboard.type("za");
    release();
    await expect(
      page.getByText("Couldn’t open actions", { exact: false }).first(),
    ).toBeAttached({ timeout: PALETTE_FIRST_OPEN_MS });
    await expect.poll(() => html(page)).toMatch(/gamma deltaza</);
    await expect(page.locator(".tiptap")).toBeFocused();
    await page.keyboard.type("hello");
    expect(await html(page)).toMatch(/gamma deltazahello</);
    await restore();
  });

  test("a collaborator's edit while the palette loads keeps the open (#476)", async ({
    page,
    browser,
  }) => {
    const docId = `palette-remote-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const palette = await holdChunk(page, CHUNK_MARKERS.palette);
    const mine = new EditorPage(page);
    await mine.goto(docId);
    await mine.waitForSync();
    await typeInNewParagraphAtEnd(page, "alpha beta");

    const context = await browser.newContext();
    const other = await context.newPage();
    const theirs = new EditorPage(other);
    await theirs.goto(docId);
    await theirs.waitForSync();
    await expect(other.locator(".tiptap")).toContainText("alpha beta");

    await page.keyboard.press("Alt+Slash");
    await typeInNewParagraphAtEnd(other, "from a collaborator");
    await expect(page.locator(".tiptap")).toContainText("from a collaborator");

    palette.release();
    await expect(page.getByPlaceholder("Search actions…")).toBeFocused({
      timeout: PALETTE_FIRST_OPEN_MS,
    });
    await palette.restore();
    await context.close();
  });

  test("leaves Alt+/ to other text fields", async ({ page }) => {
    await openDoc(page);
    await page.evaluate(() => {
      const input = document.createElement("input");
      input.id = "outside-field";
      document.body.append(input);
    });
    await page.locator("#outside-field").focus();
    await page.keyboard.press("Alt+Slash");
    await expect(page.locator(PALETTE)).toHaveCount(0);
  });

  test("Repeat formatting sets, is one undo step, and runs from the key and the palette", async ({
    page,
  }) => {
    await openDoc(page);
    await select(page, "alpha");
    await page.keyboard.press("ControlOrMeta+b");
    await page.keyboard.press("ControlOrMeta+i");

    await select(page, "beta");
    await page.keyboard.press(repeatKey);
    await expect
      .poll(() => html(page))
      .toContain("<strong><em>beta</em></strong>");

    // Sets, never toggles.
    await select(page, "beta");
    await page.keyboard.press(repeatKey);
    await expect
      .poll(() => html(page))
      .toContain("<strong><em>beta</em></strong>");

    // One undo step: one undo reverts beta, alpha keeps its formatting.
    await select(page, "gamma");
    await page.keyboard.press(repeatKey);
    await expect
      .poll(() => html(page))
      .toContain("<strong><em>gamma</em></strong>");
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => html(page)).not.toContain("<em>gamma</em>");
    expect(await html(page)).toContain("<strong><em>alpha</em></strong>");

    // From the palette, where it is suggested, with what it applies as
    // its second line.
    await select(page, "delta");
    await openPalette(page);
    await expect(
      page
        .getByRole("group", { name: "Suggested here" })
        .getByRole("option", { name: /^Repeat formatting/ }),
    ).toBeVisible();
    await expect(page.getByPlaceholder("Search actions…")).toBeFocused();
    await page.keyboard.type("repeat formatting");
    await page.keyboard.press("Enter");
    await expect
      .poll(() => html(page))
      .toContain("<strong><em>delta</em></strong>");

    // Recent remembers the palette pick.
    await page.keyboard.press("Alt+Slash");
    const firstGroup = page.locator(`${PALETTE} [cmdk-group-heading]`).first();
    await expect(firstGroup).toHaveText("Recent");
    await page.keyboard.press("Escape");
  });

  /** Holds the engine chunk until the returned `release` is called. */
  async function holdEngine(page: Page) {
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const unroute = await interceptChunk(
      page,
      CHUNK_MARKERS.engine,
      async (route, response) => {
        await held;
        await route.fulfill({ response });
      },
    );
    return { release, unroute };
  }

  for (const moved of [false, true]) {
    test(`Repeat pressed before the engine lands ${moved ? "is dropped if the selection moves" : "runs once it arrives"}`, async ({
      page,
    }) => {
      const { release, unroute } = await holdEngine(page);
      await openDoc(page);
      await select(page, "alpha");
      await page.keyboard.press("ControlOrMeta+b");
      await page.keyboard.press("ControlOrMeta+i");
      await select(page, "beta");
      await page.keyboard.press(repeatKey);
      // Still loading: nothing applied yet.
      expect(await html(page)).not.toContain("<em>beta</em>");
      if (moved) await select(page, "gamma");

      release();
      if (moved) {
        // Once loaded, the key works on the new selection.
        await page.keyboard.press(repeatKey);
        await expect
          .poll(() => html(page))
          .toContain("<strong><em>gamma</em></strong>");
        expect(await html(page)).not.toContain("<em>beta</em>");
      } else {
        await expect
          .poll(() => html(page))
          .toContain("<strong><em>beta</em></strong>");
      }
      await unroute();
    });
  }

  test("Paint format then Repeat clears formatting it lacks", async ({
    page,
  }) => {
    await openDoc(page);
    await select(page, "alpha");
    await page.keyboard.press("ControlOrMeta+b");
    await select(page, "gamma");
    await page.keyboard.press("ControlOrMeta+i");
    // Its keyword "brush": cmdk's fuzzy match also finds "paint format"
    // in Repeat's "Repeat formatting: Italic", which leads the list from
    // Suggested here.
    await runFromPalette(page, "brush");
    await select(page, "alpha");
    await page.keyboard.press(repeatKey);
    // Italic, and no bold: the picked-up read clears what gamma lacks.
    await expect.poll(() => html(page)).toContain("<em>alpha</em>");
    await expect.poll(() => html(page)).not.toContain("<strong>");
  });

  test("lists unavailable actions with their reason and keeps the palette open", async ({
    page,
  }) => {
    await openDoc(page);
    await page.locator(".tiptap").click();
    await openPalette(page);
    const repeat = page.getByRole("option", { name: /^Repeat formatting/ });
    // cmdk keeps items navigable with aria-disabled="false", so the state
    // is in the name, and the reason is read once.
    await expect(repeat).toHaveAccessibleName(
      /^Repeat formatting ?, unavailable Nothing to repeat yet\. Format some text or use Paint format\./,
    );
    await expect(repeat).not.toHaveAttribute("aria-describedby", /.+/);
    // The default highlight is one Enter can run.
    await expect(
      page.locator(`${PALETTE} [cmdk-item][data-selected="true"]`),
    ).not.toHaveAttribute("data-unavailable", /.*/);
    await expect(
      page.getByRole("option", {
        name: /^Save selection as format… ?, unavailable/,
      }),
    ).toBeVisible();
    await expect(page.getByPlaceholder("Search actions…")).toBeFocused();
    await page.keyboard.type("repeat formatting");
    await page.keyboard.press("Enter");
    await expect(page.locator(PALETTE)).toBeVisible();
    await page.keyboard.press("Escape");
  });

  test("saves and applies a format, kept across reloads", async ({ page }) => {
    await openDoc(page);
    await select(page, "alpha");
    await page.keyboard.press("ControlOrMeta+b");
    await page.keyboard.press("ControlOrMeta+u");
    await openPalette(page);
    await page.keyboard.type("save selection as format");
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("heading", { name: "Save selection as format" }),
    ).toBeVisible();
    const name = page.getByLabel("Name");
    await expect(name).toHaveValue("");
    await expect(name).toHaveAttribute("placeholder", "e.g. Warning");
    await expect(
      page.getByRole("button", { name: "Save", exact: true }),
    ).toBeDisabled();
    await name.fill("Callout");
    await page.keyboard.press("Enter");
    await expect(page.locator(PALETTE)).toHaveCount(0);

    await select(page, "gamma");
    await openPalette(page);
    await page.keyboard.type("callout");
    await page
      .getByRole("group", { name: "Your formats" })
      .getByRole("option", { name: /^Callout/ })
      .click();
    await expect(page.locator(PALETTE)).toHaveCount(0);
    await expect
      .poll(() => html(page))
      .toContain("<strong><u>gamma</u></strong>");

    await page.reload();
    await page.waitForSelector(".tiptap");
    await openPalette(page);
    await page.keyboard.type("callout");
    // D2's memory layer keeps Recent across the reload too, so look in
    // Your formats, where saved formats always appear, by name.
    await expect(
      page
        .getByRole("group", { name: "Your formats" })
        .getByRole("option", { name: /^Callout/ }),
    ).toBeVisible();
  });

  test("inserts a diagram from a template", async ({ page }) => {
    await openDoc(page);
    await page.locator(".tiptap").click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Enter");
    await runFromPalette(page, "insert diagram pie");
    await expect(page.locator(".tiptap svg").first()).toBeVisible({
      timeout: 10_000,
    });
    expect(await html(page)).toContain("pie title Share of time");
  });
});

test.describe("palette design pass (§7, §8)", () => {
  test.skip(process.env.PALETTE_BUDGET === "1", "budget run only");

  test("the Save dialog previews the format and keeps Save disabled until named", async ({
    page,
  }) => {
    await openDoc(page);
    await select(page, "alpha");
    await page.keyboard.press("ControlOrMeta+b");
    await page.keyboard.press("ControlOrMeta+i");
    await openSaveView(page);
    const dialog = page.locator(PALETTE);
    await expect(
      dialog.getByText("Reuse this style anywhere. Saved on this device."),
    ).toBeVisible();
    const preview = dialog.locator("[data-format-preview]");
    await expect(preview).toContainText("Sample text");
    await expect(preview).toContainText("Bold, Italic");
    const sample = await preview.getByText("Sample text").evaluate((el) => ({
      weight: getComputedStyle(el).fontWeight,
      style: getComputedStyle(el).fontStyle,
    }));
    expect(sample).toEqual({ weight: "700", style: "italic" });
    const name = page.getByLabel("Name");
    await expect(name).toBeFocused();
    await expect(name).toHaveAttribute("placeholder", "e.g. Warning");
    await expect(dialog.getByText("Up to 40 characters")).toBeVisible();
    const save = dialog.getByRole("button", { name: "Save", exact: true });
    await expect(save).toBeDisabled();
    await name.fill("  ");
    await expect(save).toBeDisabled();
    await name.fill("Warning");
    await expect(save).toBeEnabled();
    // Counts the pills shown from here on: one notice each.
    await page.evaluate(() => {
      const shown: string[] = [];
      const spoken: { text: string; hidden: boolean }[] = [];
      const w = window as unknown as {
        __pills: string[];
        __spoken: typeof spoken;
      };
      w.__pills = shown;
      w.__spoken = spoken;
      new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node instanceof HTMLElement && node.dataset.statusPill) {
              shown.push(node.textContent ?? "");
            }
          }
          // The live region gets its text: is it exposed at that moment?
          const region =
            record.target instanceof HTMLElement
              ? record.target.closest('.sr-only[role="status"]')
              : null;
          if (region?.textContent) {
            spoken.push({
              text: region.textContent,
              hidden: region.closest('[aria-hidden="true"],[inert]') !== null,
            });
          }
        }
      }).observe(document.body, { childList: true, subtree: true });
    });
    await save.click();
    await expect(dialog).toHaveCount(0);
    // Announced once, as a confirmation (check icon).
    const pill = page.locator('[data-status-pill="desktop"]');
    await expect(pill).toHaveText("Saved format ‘Warning’");
    await expect(pill.locator("svg.lucide-check")).toHaveCount(1);
    expect(
      await page.evaluate(
        () => (window as unknown as { __pills: string[] }).__pills,
      ),
    ).toEqual(["Saved format ‘Warning’"]);
    // Read out once the dialog no longer hides the rest of the page.
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __spoken: { text: string; hidden: boolean }[];
              }
            ).__spoken,
        ),
      )
      .toEqual([{ text: "Saved format ‘Warning’", hidden: false }]);
    await expect(page.locator(".tiptap")).toBeFocused();
    expect(await selection(page)).not.toBeNull();

    // Saving over the name says so first.
    await select(page, "beta");
    await page.keyboard.press("ControlOrMeta+u");
    await openSaveView(page);
    await name.fill("warning");
    await expect(
      dialog.getByText("Replaces your format ‘Warning’."),
    ).toBeVisible();
    await expect(name).toHaveAccessibleDescription(
      "Up to 40 characters Replaces your format ‘Warning’.",
    );
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  });

  test("at 20 formats the Save dialog asks to remove one, with a link", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const formats = Array.from({ length: 20 }, (_, i) => ({
        id: `f${i}`,
        name: `Format ${i}`,
        bundle: { bold: true },
      }));
      localStorage.setItem(
        "tinydocy-formats",
        JSON.stringify({ v: 1, formats }),
      );
    });
    await openDoc(page);
    await select(page, "alpha");
    await page.keyboard.press("ControlOrMeta+b");
    await openSaveView(page);
    const dialog = page.locator(PALETTE);
    await page.getByLabel("Name").fill("Another");
    await expect(
      dialog.getByText("You can keep up to 20 formats. Remove one first."),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Remove a format" }),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Save", exact: true }),
    ).toBeDisabled();
    // An existing name replaces, so the cap does not apply.
    await page.getByLabel("Name").fill("Format 3");
    await expect(
      dialog.getByText("Replaces your format ‘Format 3’."),
    ).toBeVisible();
    await expect(
      dialog.getByRole("button", { name: "Save", exact: true }),
    ).toBeEnabled();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
  });

  test("the cap's Remove a format link opens the style dropdown at Remove a format", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const formats = Array.from({ length: 20 }, (_, i) => ({
        id: `f${i}`,
        name: `Format ${i}`,
        bundle: { bold: true },
      }));
      localStorage.setItem(
        "tinydocy-formats",
        JSON.stringify({ v: 1, formats }),
      );
    });
    await openDoc(page);
    await select(page, "alpha");
    await page.keyboard.press("ControlOrMeta+b");
    await openSaveView(page);
    await page.getByLabel("Name").fill("Another");
    await page
      .locator(PALETTE)
      .getByRole("button", { name: "Remove a format" })
      .click();
    await expect(page.locator(PALETTE)).toHaveCount(0);
    const style = page.getByRole("menu", { name: "Text style" });
    await expect(style).toBeVisible();
    const remove = page.getByRole("menu", { name: "Remove a format" });
    // Your formats is its own chunk, fetched on this first open.
    await expect(remove).toBeVisible({ timeout: LAZY_CHUNK_TIMEOUT_MS });
    await expect(
      remove.getByRole("menuitem", { name: "Format 0", exact: true }),
    ).toBeFocused();
    // Removing one closes the menus, with Undo on the pill.
    await page.keyboard.press("Enter");
    await expect(style).toBeHidden();
    await expect(page.locator('[data-status-pill="desktop"]')).toContainText(
      "Removed ‘Format 0’",
    );
    expect(
      await page.evaluate(
        () =>
          JSON.parse(localStorage.getItem("tinydocy-formats") ?? "{}").formats
            .length,
      ),
    ).toBe(19);
    // The next open is an ordinary one.
    await page
      .getByRole("toolbar", { name: "Formatting", exact: true })
      .getByRole("button", { name: "Text", exact: true })
      .click();
    await expect(style).toBeVisible();
    await expect(remove).toBeHidden();
    await page.keyboard.press("Escape");
  });

  test("RTL: the style dropdown opened from code reads right to left, and Remove a format opens left", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      const formats = Array.from({ length: 20 }, (_, i) => ({
        id: `f${i}`,
        name: `Format ${i}`,
        bundle: { bold: true },
      }));
      localStorage.setItem(
        "tinydocy-formats",
        JSON.stringify({ v: 1, formats }),
      );
    });
    await openDoc(page);
    await page.evaluate(() =>
      document.documentElement.setAttribute("dir", "rtl"),
    );
    await select(page, "alpha");
    await page.keyboard.press("ControlOrMeta+b");
    await openSaveView(page);
    await page.getByLabel("Name").fill("Another");
    // The palette's link opens the menu through its intent, with no press
    // on the menu's trigger.
    await page
      .locator(PALETTE)
      .getByRole("button", { name: "Remove a format" })
      .click();
    const style = page.getByRole("menu", { name: "Text style" });
    const remove = page.getByRole("menu", { name: "Remove a format" });
    await expect(style).toHaveAttribute("dir", "rtl");
    // Your formats is its own chunk, fetched on this first open.
    await expect(remove).toHaveAttribute("dir", "rtl", {
      timeout: LAZY_CHUNK_TIMEOUT_MS,
    });
    await remove.evaluate((el) =>
      Promise.all(el.getAnimations().map((a) => a.finished)),
    );
    const [styleBox, removeBox] = await Promise.all([
      style.boundingBox(),
      remove.boundingBox(),
    ]);
    if (!styleBox || !removeBox) throw new Error("menus not laid out");
    // Toward the inline start of the row's dropdown: left in RTL.
    expect(removeBox.x + removeBox.width / 2).toBeLessThan(
      styleBox.x + styleBox.width / 2,
    );
    // → closes the submenu in RTL, back on its row.
    await expect(
      remove.getByRole("menuitem", { name: "Format 0", exact: true }),
    ).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(remove).toBeHidden();
    await expect(
      style.getByRole("menuitem", { name: "Remove a format" }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
  });

  test("rows: leading icons and chips, bare colour names, reasons on a second line, Suggested once", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName === "firefox", GECKO_ROLE_CRASH);
    await openDoc(page);
    // A remembered bundle and a selection: Repeat is suggested here.
    await select(page, "alpha");
    await page.keyboard.press("ControlOrMeta+b");
    await select(page, "beta");
    await openPalette(page);
    const palette = page.locator(PALETTE);
    const suggested = palette.getByRole("group", { name: "Suggested here" });
    await expect(suggested).toBeVisible();
    const suggestedIds = await suggested
      .getByRole("option")
      .evaluateAll((els) => els.map((el) => el.getAttribute("data-action-id")));
    expect(suggestedIds).toContain("repeat.apply");
    expect(suggestedIds.length).toBeLessThanOrEqual(4);
    for (const id of suggestedIds) {
      // Shown once: Suggested here (and Recent, if picked before) only.
      await expect(
        palette.locator(
          `[cmdk-group]:not(:has([cmdk-group-heading]:text-is("Suggested here"))):not(:has([cmdk-group-heading]:text-is("Recent"))) [data-action-id="${id}"]`,
        ),
      ).toHaveCount(0);
    }

    // Colour rows: "Orange text", with a chip in the leading slot.
    await page.keyboard.type("orange text");
    const orange = palette.getByRole("option", { name: /^Orange text/ });
    await expect(orange).toBeVisible();
    await expect(
      palette.getByRole("option", { name: /^Text colour: Orange/ }),
    ).toHaveCount(0);
    await expect(orange.locator('.st-chip[data-token="orange"]')).toBeVisible();

    // An unavailable row: label at full contrast, reason muted, 48px tall.
    await page.keyboard.press("Escape");
    await expect(palette).toHaveCount(0);
    // A caret: Repeat needs a selection.
    await page.evaluate(() => {
      const editor = (window as EditorWindow).__tiptap_editor;
      const end = editor?.state.selection.to ?? 1;
      editor?.commands.setTextSelection({ from: end, to: end });
    });
    await openPalette(page);
    await page.keyboard.type("repeat formatting");
    const repeat = palette.locator(
      '[cmdk-item][data-action-id="repeat.apply"]',
    );
    await expect(repeat).toHaveAttribute("data-unavailable", "");
    // Layout height (the dialog's zoom-in would scale a bounding box).
    const height = (el: HTMLElement) => el.offsetHeight;
    expect(await repeat.evaluate(height)).toBe(48);
    const colours = await repeat.evaluate((el) => {
      const label = el.querySelector(".truncate") as HTMLElement;
      const reason = label.nextElementSibling as HTMLElement;
      const style = getComputedStyle(el);
      return {
        label: getComputedStyle(label).color,
        reason: getComputedStyle(reason).color,
        item: style.color,
        bg: style.backgroundColor,
        selected: el.getAttribute("data-selected"),
      };
    });
    expect(colours.label).toBe(colours.item);
    expect(colours.reason).not.toBe(colours.label);
    if (colours.selected === "true") {
      expect(
        contrastRatio(
          await resolveRgb(page, colours.reason),
          await resolveRgb(page, colours.bg),
        ),
      ).toBeGreaterThanOrEqual(4.5);
    }
    // No shortcut glyph on an unavailable row.
    await expect(repeat.locator('[data-slot="command-shortcut"]')).toHaveCount(
      0,
    );
    // A runnable single-line row is 32px, with its icon in the slot.
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("bold");
    const bold = palette.locator('[cmdk-item][data-action-id="mark.bold"]');
    await expect(bold.locator("svg").first()).toBeVisible();
    expect(await bold.evaluate(height)).toBe(32);
    await page.keyboard.press("Escape");
  });

  test("Your formats rows show the format as a chip", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        "tinydocy-formats",
        JSON.stringify({
          v: 1,
          formats: [
            {
              id: "w",
              name: "Warning",
              bundle: { bold: true, textColor: "red", highlight: "yellow" },
            },
          ],
        }),
      );
    });
    await openDoc(page);
    await select(page, "alpha");
    await openPalette(page);
    const row = page
      .locator(PALETTE)
      .getByRole("group", { name: "Your formats" })
      .getByRole("option", { name: /^Warning/ });
    const chip = row.locator(".st-chip .st-format-preview");
    await expect(chip).toHaveText("A");
    const style = await chip.evaluate((el) => {
      const computed = getComputedStyle(el);
      return {
        weight: computed.fontWeight,
        color: computed.color,
        fill: computed.backgroundColor,
      };
    });
    expect(style.weight).toBe("700");
    expect(style.color).toBe("rgb(220, 38, 38)");
    expect(style.fill).not.toBe("rgba(0, 0, 0, 0)");
    await page.keyboard.press("Escape");
  });
});

test.describe("palette accessibility", () => {
  test.skip(process.env.PALETTE_BUDGET === "1", "budget run only");

  for (const theme of ["light", "dark"] as const) {
    test(`open palette and save view have no serious axe violations (${theme})`, async ({
      page,
      browserName,
    }) => {
      // Crashes Gecko at its first read of the open palette (role queries
      // on the combobox and listbox first); seen in every Firefox run.
      test.skip(browserName === "firefox", GECKO_ROLE_CRASH);
      await setTheme(page, theme);
      await openDoc(page);
      await select(page, "alpha");
      await page.keyboard.press("ControlOrMeta+b");
      await openPalette(page);
      const input = page.getByRole("combobox", { name: "Search actions" });
      await expect(input).toBeFocused();
      await expect(
        page.getByRole("listbox", { name: "Actions" }),
      ).toBeVisible();

      // The active option carries a 3:1 non-colour marker.
      const active = page.locator(
        `${PALETTE} [cmdk-item][data-selected="true"]`,
      );
      const marker = await active.evaluate((el) => {
        const bar = getComputedStyle(el, "::before");
        const popup = el.closest("[data-slot='command']") as HTMLElement;
        return {
          content: bar.content,
          width: bar.width,
          bar: bar.backgroundColor,
          bg: getComputedStyle(popup).backgroundColor,
        };
      });
      expect(marker.content).not.toBe("none");
      expect(Number.parseFloat(marker.width)).toBeGreaterThanOrEqual(2);
      expect(
        contrastRatio(
          await resolveRgb(page, marker.bar),
          await resolveRgb(page, marker.bg),
        ),
      ).toBeGreaterThanOrEqual(3);

      await expectNoSeriousA11yViolations(page, [PALETTE]);

      await page.keyboard.type("save selection as format");
      await page.keyboard.press("Enter");
      await expect(page.getByLabel("Name")).toBeFocused();
      await expect(page.locator("[data-format-preview]")).toBeVisible();
      await expectNoSeriousA11yViolations(page, [PALETTE]);
      await page.keyboard.type("Callout");
      await expectNoSeriousA11yViolations(page, [PALETTE]);
      await page.keyboard.press("Escape");
    });
  }

  test("forced colours paint the active option with Highlight", async ({
    page,
  }, testInfo) => {
    await page.emulateMedia({ forcedColors: "active" });
    await openDoc(page);
    await openPalette(page);
    const active = page.locator(`${PALETTE} [cmdk-item][data-selected="true"]`);
    await expect(active).toBeVisible();
    const bg = await active.evaluate(
      (el) => getComputedStyle(el).backgroundColor,
    );
    const highlight = await page.evaluate(() => {
      const probe = document.createElement("div");
      probe.style.background = "Highlight";
      document.body.appendChild(probe);
      const color = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return color;
    });
    expect(await resolveRgb(page, bg)).toEqual(
      await resolveRgb(page, highlight),
    );
    // The popup keeps a visible edge: forced colours drop the ring's
    // box-shadow and paint the backdrop and popup as Canvas (spec §4.5).
    const edge = await page.locator(PALETTE).evaluate((el) => {
      const style = getComputedStyle(el);
      return { style: style.borderTopStyle, width: style.borderTopWidth };
    });
    expect(edge.style).not.toBe("none");
    expect(edge.width).not.toBe("0px");
    // No outline painted on every option: an inactive one has none.
    const inactive = page
      .locator(`${PALETTE} [cmdk-item]:not([data-selected="true"])`)
      .first();
    expect(
      await inactive.evaluate((el) => getComputedStyle(el).outlineStyle),
    ).toBe("none");
    await testInfo.attach("palette-forced-colors", {
      body: await page.locator(PALETTE).screenshot(),
      contentType: "image/png",
    });
  });
});

test.describe("palette budget", () => {
  test.skip(process.env.PALETTE_BUDGET !== "1", "production build only");

  test("the palette chunk plus cmdk loads on the first Alt+/ within 22.25 KB gz", async ({
    page,
  }) => {
    const editor = new EditorPage(page);
    await editor.goto();
    await page.waitForLoadState("networkidle");
    await page.locator(".tiptap").first().click();
    const sizes: { url: string; gz: number; engine: boolean }[] = [];
    const pending: Promise<void>[] = [];
    page.on("response", (response) => {
      if (!response.url().endsWith(".js")) return;
      pending.push(
        response.body().then((body) => {
          sizes.push({
            url: response.url(),
            gz: gzipSync(body).length,
            engine: body.includes(FORMATTER_ENGINE_MARKER),
          });
        }),
      );
    });
    await page.keyboard.press("Alt+Slash");
    await expect(page.locator(PALETTE)).toBeVisible();
    await page.waitForLoadState("networkidle");
    await Promise.all(pending);
    // The ICU engine is shared: the "/" menu's idle preload usually has
    // it already. When it loads here, it is its own small chunk, apart.
    const engine = sizes.filter((entry) => entry.engine);
    expect(engine.length).toBeLessThanOrEqual(1);
    for (const entry of engine) {
      expect(entry.gz).toBeLessThanOrEqual(FORMATTER_ENGINE_MAX_GZ);
    }
    const own = sizes.filter((entry) => !entry.engine);
    const total = own.reduce((sum, entry) => sum + entry.gz, 0);
    console.log(
      "palette chunks (gzip bytes):",
      JSON.stringify(own),
      "total",
      total,
      "shared ICU engine",
      JSON.stringify(engine),
    );
    expect(total).toBeGreaterThan(0);
    expect(total).toBeLessThanOrEqual(PALETTE_BUDGET_BYTES);
  });
});
