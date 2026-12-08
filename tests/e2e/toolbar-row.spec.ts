import { mkdirSync } from "node:fs";
import path from "node:path";

import {
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";

import { GECKO_ROLE_CRASH, setTheme } from "./helpers/a11y";
import { EditorPage } from "./helpers/editor-page";
import { LAZY_CHUNK_TIMEOUT_MS } from "./helpers/lazy-chunk";

const toolbar = (page: Page) => page.getByRole("toolbar");
const toolbarButton = (page: Page, name: string) =>
  toolbar(page).getByRole("button", { name, exact: true });

const text = (value: string, marks?: unknown[]) => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});
const heading = (level: number, value: string) => ({
  type: "heading",
  attrs: { level },
  content: [text(value)],
});
const paragraph = (...content: unknown[]) => ({ type: "paragraph", content });

const DOC = {
  type: "doc",
  content: [
    heading(1, "Title"),
    paragraph(text("Plain paragraph")),
    heading(2, "Alpha"),
    paragraph(text("Alpha body")),
    heading(2, "Beta"),
    paragraph(text("Beta body")),
    {
      type: "codeBlock",
      attrs: { language: "typescript" },
      content: [text("const a = 1;")],
    },
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [
            { type: "tableCell", content: [paragraph(text("Cell A"))] },
            { type: "tableCell", content: [paragraph(text("Cell B"))] },
          ],
        },
      ],
    },
    paragraph(
      text("Styled", [
        { type: "bold" },
        { type: "italic" },
        { type: "hyperlink", attrs: { href: "https://example.com" } },
      ]),
      text(" tail"),
    ),
  ],
};

async function openDoc(page: Page, docId?: string): Promise<EditorPage> {
  const editorPage = new EditorPage(page);
  await editorPage.goto(docId);
  await editorPage.waitForSync();
  await editorPage.setContent(DOC);
  return editorPage;
}

/** Puts the caret at the end of the first block whose text starts with `needle`. */
async function caretIn(page: Page, needle: string): Promise<void> {
  await page.evaluate((target) => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("editor missing");
    let pos = -1;
    editor.state.doc.descendants((node, p) => {
      if (pos >= 0) return false;
      if (node.isTextblock && node.textContent.startsWith(target)) {
        pos = p + 1 + node.content.size;
      }
      return true;
    });
    editor.chain().setTextSelection(pos).focus().run();
  }, needle);
  // Tiptap's focus() applies itself a frame later; keys sent before it
  // would go elsewhere or be undone by it.
  await expect(page.locator(".tiptap")).toBeFocused();
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );
}

/** Accessible names of the roving items outside the context slot. */
async function rowNames(page: Page): Promise<string[]> {
  return toolbar(page).evaluate((root) =>
    Array.from(root.querySelectorAll<HTMLElement>("[data-toolbar-item]"))
      // Stand-ins of collapsed tiers are in the DOM but not on screen.
      .filter(
        (el) =>
          el.checkVisibility() && !el.closest('[data-slot="context-slot"]'),
      )
      // The style menu is named by its visible text (M8), without the
      // short value hidden above T5.
      .map(
        (el) =>
          el.getAttribute("aria-label") ??
          Array.from(el.children)
            .filter((child) => child.checkVisibility())
            .map((child) => child.textContent)
            .join("")
            .trim(),
      ),
  );
}

const slot = (page: Page) => page.locator('[data-slot="context-slot"]');

const MEDIA_SVG = encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200"><rect width="320" height="200" fill="#888"/></svg>',
);

/** Every slot kind: the shared doc plus a Mermaid block and an image. */
const SLOT_DOC = {
  ...DOC,
  content: [
    ...DOC.content,
    {
      type: "codeBlock",
      attrs: { language: "mermaid" },
      content: [text("graph TD; A-->B")],
    },
    {
      type: "image",
      attrs: { src: `data:image/svg+xml,${MEDIA_SVG}`, alt: "Sample" },
    },
    paragraph(text("After media")),
  ],
};

/** Selects the first image as a NodeSelection with the editor focused. */
async function selectImage(page: Page): Promise<void> {
  await page.evaluate(() => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("editor missing");
    let pos = -1;
    editor.state.doc.descendants((node, p) => {
      if (pos < 0 && node.type.name === "image") pos = p;
      return pos < 0;
    });
    editor.chain().setNodeSelection(pos).focus().run();
  });
  await expect(page.locator(".tiptap")).toBeFocused();
  await expect(slot(page)).toHaveAttribute("data-kind", "media");
}

/** Arrows through the toolbar from Alt+F10 until `name` has focus. */
async function arrowTo(page: Page, name: string): Promise<void> {
  await page.keyboard.press("Alt+F10");
  for (let i = 0; i < 60; i++) {
    const label = await page.evaluate(() =>
      document.activeElement?.getAttribute("aria-label"),
    );
    if (label === name) return;
    await page.keyboard.press("ArrowRight");
  }
  throw new Error(`never reached ${name}`);
}

/** WCAG 1.4.12 text spacing, as a user stylesheet would apply it. */
const TEXT_SPACING_CSS = `* { line-height: 1.5 !important; letter-spacing: 0.12em !important; word-spacing: 0.16em !important; }
p { margin-bottom: 2em !important; }`;

test.describe("sorted row", () => {
  test("keeps the same order in a paragraph, a heading and a code block", async ({
    page,
  }) => {
    await openDoc(page);
    await caretIn(page, "Plain");
    const inParagraph = await rowNames(page);
    await caretIn(page, "Alpha");
    await expect(slot(page)).toHaveAttribute("aria-label", "Section tools");
    const inHeading = await rowNames(page);
    await caretIn(page, "const");
    await expect(slot(page)).toHaveAttribute("aria-label", "Code block tools");
    const inCode = await rowNames(page);
    // Names of value menus change with the value; positions never do.
    const shape = (names: string[]) =>
      names.map((name) =>
        /^(Text|Heading \d|Title|Mixed|Align .*|Justify)$/.test(name)
          ? "<value>"
          : name,
      );
    expect(shape(inHeading)).toEqual(shape(inParagraph));
    expect(shape(inCode)).toEqual(shape(inParagraph));
    const order = [
      "Undo",
      "Redo",
      "<value>",
      // D2's size stepper sits in the size group, between style and marks.
      "Decrease font size",
      "Font size",
      "Increase font size",
      "Bold",
      "Italic",
      "Underline",
      "Strike",
    ];
    const start = shape(inParagraph).indexOf("Undo");
    expect(shape(inParagraph).slice(start, start + order.length)).toEqual(
      order,
    );
    const names = shape(inParagraph);
    expect(names.indexOf("Link")).toBeLessThan(names.indexOf("Outdent"));
    expect(names.indexOf("Outdent")).toBeLessThan(names.indexOf("Indent"));
    expect(names.indexOf("Indent")).toBeLessThan(
      names.indexOf("More formatting"),
    );
  });

  test("advertises bound shortcuts with aria-keyshortcuts (#612)", async ({
    page,
  }) => {
    await openDoc(page);
    await caretIn(page, "Plain");
    await expect(toolbarButton(page, "Bold")).toHaveAttribute(
      "aria-keyshortcuts",
      /^(Meta|Control)\+B$/,
    );
    await expect(toolbarButton(page, "Undo")).not.toHaveAttribute(
      "aria-pressed",
      /.*/,
    );
    // Menu items too, with the visible hint kept out of the name.
    await toolbarButton(page, "More formatting").click();
    const sup = page.getByRole("menuitemcheckbox", {
      name: "Superscript",
      exact: true,
    });
    await expect(sup).toHaveAttribute("aria-keyshortcuts", /\+\.$/);
    await page.keyboard.press("Escape");
  });
});

/** Each align item's icon, label, check slot and shortcut boxes. */
async function alignItemBoxes(page: Page) {
  // Measured after the menu's open animation (it scales from 95%).
  await page
    .getByRole("menu")
    .evaluate((menu) =>
      Promise.all(menu.getAnimations({ subtree: true }).map((a) => a.finished)),
    );
  return page.getByRole("menuitemradio").evaluateAll((items) =>
    items
      .filter((item) =>
        item.getAttribute("data-action-id")?.startsWith("align."),
      )
      .map((item) => {
        const box = (selector: string) =>
          item.querySelector(selector)?.getBoundingClientRect().toJSON() as
            | DOMRect
            | undefined;
        return {
          id: item.getAttribute("data-action-id"),
          checked: item.getAttribute("aria-checked") === "true",
          icon: box(":scope > svg"),
          label: box(":scope > bdi"),
          check: box('[data-slot="dropdown-menu-radio-item-indicator"]'),
          shortcut: box('[data-slot="dropdown-menu-shortcut"]'),
        };
      }),
  );
}

const spread = (values: number[]) => Math.max(...values) - Math.min(...values);

test.describe("alignment items", () => {
  test("Align ▾ shows icons and shortcuts, the check in a slot before them", async ({
    page,
  }) => {
    await openDoc(page);
    await caretIn(page, "Plain");
    await toolbarButton(page, "Align left").click();
    await expect(
      page.getByRole("menuitemradio", { name: "Align left", exact: true }),
    ).toHaveAttribute("aria-keyshortcuts", /^(Meta|Control)\+Shift\+L$/);
    const boxes = await alignItemBoxes(page);
    expect(boxes.map((box) => box.id)).toEqual([
      "align.left",
      "align.center",
      "align.right",
      "align.justify",
    ]);
    for (const box of boxes) {
      const { icon, label, check, shortcut } = box;
      if (!icon || !label || !check || !shortcut) {
        throw new Error(`${box.id} is missing a part`);
      }
      // Icon, label, check slot, shortcut: left to right on one line.
      expect(icon.right).toBeLessThanOrEqual(label.left);
      expect(check.width).toBe(16);
      expect(check.left).toBeGreaterThan(label.right);
      expect(check.right).toBeLessThanOrEqual(shortcut.left);
      expect(Math.abs(check.top - shortcut.top)).toBeLessThan(8);
    }
    expect(boxes.find((box) => box.checked)?.id).toBe("align.left");
    // Labels start in one column; shortcuts end at one edge.
    expect(spread(boxes.map((box) => box.label?.left ?? 0))).toBeLessThan(1);
    expect(spread(boxes.map((box) => box.shortcut?.right ?? 0))).toBeLessThan(
      1,
    );
    await page.keyboard.press("Escape");
  });

  test("T3 ¶ ends align shortcuts at Outdent's and Indent's edge", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 860, height: 900 });
    await openDoc(page);
    await caretIn(page, "Plain");
    await toolbarButton(page, "Layout").click();
    const indent = page.getByRole("menuitem", { name: /^Indent/ });
    await expect(indent).toBeVisible();
    const boxes = await alignItemBoxes(page);
    const indentRight = await indent.evaluate(
      (item) =>
        item
          .querySelector('[data-slot="dropdown-menu-shortcut"]')
          ?.getBoundingClientRect().right ?? Number.NaN,
    );
    expect(boxes).toHaveLength(4);
    for (const box of boxes) {
      expect(box.icon, `${box.id} icon`).toBeTruthy();
      expect(
        Math.abs((box.shortcut?.right ?? 0) - indentRight),
        `${box.id} shortcut edge`,
      ).toBeLessThan(1);
    }
    await page.keyboard.press("Escape");
  });

  test("off macOS the menu grows so Ctrl+Shift+E stays on its label's line", async ({
    page,
  }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "userAgentData", {
        value: { platform: "Windows" },
      });
    });
    await page.setViewportSize({ width: 860, height: 900 });
    await openDoc(page);
    await caretIn(page, "Plain");
    await toolbarButton(page, "Layout").click();
    await expect(
      page.getByRole("menuitemradio", { name: "Align center", exact: true }),
    ).toHaveAttribute("aria-keyshortcuts", "Control+Shift+E");
    for (const box of await alignItemBoxes(page)) {
      expect(
        Math.abs((box.shortcut?.top ?? 0) - (box.label?.top ?? 0)),
        `${box.id} shortcut on the label's line`,
      ).toBeLessThan(4);
    }
    await page.keyboard.press("Escape");
  });

  // The hints are shown because the browser leaves these keys to the page:
  // Mod+Shift+R (hard reload) and Mod+Shift+J (downloads on macOS) are not
  // reserved, so the editor's keymap takes them first.
  for (const [key, align] of [
    ["L", "left"],
    ["E", "center"],
    ["R", "right"],
    ["J", "justify"],
  ] as const) {
    test(`Mod+Shift+${key} aligns ${align} and stays on the page`, async ({
      page,
    }) => {
      await openDoc(page);
      await caretIn(page, "Plain");
      if (align === "left") {
        await page.evaluate(() =>
          window.__tiptap_editor?.commands.setTextAlign("center"),
        );
      }
      let navigated = false;
      page.on("framenavigated", (frame) => {
        if (frame === page.mainFrame()) navigated = true;
      });
      await page.keyboard.press(`ControlOrMeta+Shift+Key${key}`);
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              window.__tiptap_editor?.state.selection.$head.parent.attrs
                .textAlign,
          ),
        )
        .toBe(align);
      expect(navigated).toBe(false);
      await expect(page.locator(".tiptap")).toBeFocused();
    });
  }
});

test.describe("keyboard model", () => {
  test("the toolbar is one Tab stop", async ({ page }) => {
    await openDoc(page);
    await caretIn(page, "Plain");
    await page.keyboard.press("Alt+F10");
    const first = await page.evaluate(() =>
      document.activeElement?.getAttribute("aria-label"),
    );
    expect(
      await toolbar(page).evaluate((el) => el.contains(document.activeElement)),
    ).toBe(true);
    await page.keyboard.press("ArrowRight");
    const second = await page.evaluate(() =>
      document.activeElement?.getAttribute("aria-label"),
    );
    expect(second).not.toBe(first);
    const tabbable = await toolbar(page).evaluate(
      (el) => el.querySelectorAll('[data-toolbar-item][tabindex="0"]').length,
    );
    expect(tabbable).toBe(1);
    await page.keyboard.press("Tab");
    expect(
      await toolbar(page).evaluate((el) => el.contains(document.activeElement)),
    ).toBe(false);
    await page.keyboard.press("Shift+Tab");
    expect(
      await page.evaluate(() =>
        document.activeElement?.getAttribute("aria-label"),
      ),
    ).toBe(second);
  });

  test("Alt+F10 moves to the toolbar and Esc returns with the selection", async ({
    page,
  }) => {
    await openDoc(page);
    await page.locator(".tiptap p", { hasText: "Plain paragraph" }).click();
    await page.keyboard.press("End");
    for (let i = 0; i < 9; i++) await page.keyboard.press("Shift+ArrowLeft");
    await page.keyboard.press("Alt+F10");
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("ArrowRight");
    // One Esc, even with the item's focus tooltip open (M3).
    await page.keyboard.press("Escape");
    await expect(page.locator(".tiptap")).toBeFocused();
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(
      "paragraph",
    );
  });
});

test.describe("menu focus", () => {
  test("a menu opened while the last one animates out keeps focus and stays open", async ({
    page,
  }) => {
    await openDoc(page);
    await caretIn(page, "Plain paragraph");
    // A slow machine's exit animation, so the next open always lands in it.
    await page.addStyleTag({
      content:
        '[role="menu"][data-closed] { animation-duration: 800ms !important; }',
    });
    await toolbarButton(page, "Align left").click();
    await expect(page.getByRole("menu", { name: "Alignment" })).toBeVisible();
    await page.keyboard.press("Escape");
    await toolbarButton(page, "More formatting").click();
    const more = page.getByRole("menu", { name: "More formatting" });
    await expect(more).toBeVisible();
    // Past the closing menu's unmount, when Base UI returns its focus.
    await expect(page.getByRole("menu", { name: "Alignment" })).toHaveCount(0);
    await page.waitForTimeout(100);
    await expect(more).not.toHaveAttribute("data-closed");
    expect(
      await more.evaluate((menu) => menu.contains(document.activeElement)),
    ).toBe(true);
  });
});

test.describe("more menu groups", () => {
  const openMore = async (page: Page) => {
    await toolbarButton(page, "More formatting").click();
    const more = page.getByRole("menu", { name: "More formatting" });
    await expect(more).toBeVisible();
    return more;
  };
  const idsIn = (group: Locator) =>
    group
      .locator('[role^="menuitem"]')
      .evaluateAll((els) =>
        els.map((el) => el.getAttribute("data-action-id") ?? el.textContent),
      );

  test("Text, Block, View, Document and Help groups, then Forget my choices alone", async ({
    page,
    browserName,
  }) => {
    test.skip(browserName === "firefox", GECKO_ROLE_CRASH);
    await openDoc(page);
    await caretIn(page, "Plain paragraph");
    const more = await openMore(page);
    const groups = more.getByRole("group");
    await expect(groups).toHaveCount(5);
    const names = ["Text", "Block", "View", "Document", "Help"];
    // Named by the visible heading (aria-labelledby from the group label).
    for (const [index, name] of names.entries()) {
      await expect(groups.nth(index)).toHaveAccessibleName(name);
    }
    expect(await idsIn(more.getByRole("group", { name: "Text" }))).toEqual([
      "mark.superscript",
      "mark.subscript",
      "mark.inlineCode",
      "format.clear",
      "repeat.copy",
    ]);
    // P2.12: Block (details spec E4) and Document (E3, E6).
    expect(await idsIn(more.getByRole("group", { name: "Block" }))).toEqual([
      "block.moveUp",
      "block.moveDown",
      "block.duplicate",
    ]);
    // P2.10: Download ▸ (the web only) between them.
    expect(await idsIn(more.getByRole("group", { name: "Document" }))).toEqual([
      "document.wordCount",
      "Download",
      "document.print",
    ]);
    const view = more.getByRole("group", { name: "View" });
    // P2.9c-2: Page width ▸ and Page… lead View (bubble design §9.2).
    expect(await idsIn(view)).toEqual([
      "Page width",
      "Page…",
      "view.simpleToolbar",
      "Appearance",
    ]);
    await expect(view.getByRole("menuitemcheckbox")).toHaveAccessibleName(
      "Simplified toolbar",
    );
    await expect(view.getByRole("menuitem")).toHaveText([
      "Page width",
      "Page…",
      "Appearance",
    ]);
    // Help and Forget are asserted unconditionally: this app always
    // registers palette.open and memory.forget.
    const help = more.getByRole("group", { name: "Help" });
    expect(await idsIn(help)).toEqual(["palette.open"]);
    await expect(help.getByRole("menuitem")).toHaveAccessibleName(
      /All actions/,
    );
    const last = more.locator('[role^="menuitem"]').last();
    await expect(last).toHaveAttribute("data-action-id", "memory.forget");
    await expect(last).toHaveAccessibleName(/Forget my choices/);
    expect(
      await last.evaluate((el) => el.closest('[role="group"]') === null),
    ).toBe(true);
    for (const heading of names) {
      await expect(more.getByText(heading, { exact: true })).toBeVisible();
    }
  });

  test("ArrowDown crosses the groups and never lands on a heading", async ({
    page,
  }) => {
    await openDoc(page);
    await caretIn(page, "Plain paragraph");
    const more = await openMore(page);
    const total = await more.locator('[role^="menuitem"]').count();
    const seen: string[] = [];
    const roles: (string | null)[] = [];
    await page.keyboard.press("ArrowDown");
    for (let i = 0; i < total; i++) {
      const current = await page.evaluate(() => {
        const el = document.activeElement;
        return {
          id: el?.getAttribute("data-action-id") ?? el?.textContent ?? "",
          role: el?.getAttribute("role") ?? null,
        };
      });
      seen.push(current.id);
      roles.push(current.role);
      await page.keyboard.press("ArrowDown");
    }
    expect(seen.slice(0, 5)).toEqual([
      "mark.superscript",
      "mark.subscript",
      "mark.inlineCode",
      "format.clear",
      "repeat.copy",
    ]);
    expect(seen.slice(5)).toEqual([
      // Block (P2.12): Move block up is unavailable under the title, but
      // stays focusable so its reason is read.
      "block.moveUp",
      "block.moveDown",
      "block.duplicate",
      "Page width",
      "Page…",
      "view.simpleToolbar",
      "Appearance",
      "document.wordCount",
      // P2.10: Download ▸ (the web only).
      "Download",
      "document.print",
      "palette.open",
      "memory.forget",
    ]);
    expect(roles.every((role) => role?.startsWith("menuitem"))).toBe(true);
  });

  test("Simplified toolbar flips aria-checked with Enter and Space", async ({
    page,
  }) => {
    await openDoc(page);
    await caretIn(page, "Plain paragraph");
    const item = (menu: Locator) =>
      menu.getByRole("menuitemcheckbox", { name: "Simplified toolbar" });
    for (const [key, expected] of [
      ["Enter", "true"],
      ["Space", "false"],
    ] as const) {
      const more = await openMore(page);
      await expect(item(more)).toHaveAttribute(
        "aria-checked",
        expected === "true" ? "false" : "true",
      );
      await item(more).focus();
      await page.keyboard.press(key);
      await expect(more).toHaveCount(0);
      const reopened = await openMore(page);
      await expect(item(reopened)).toHaveAttribute("aria-checked", expected);
      await page.keyboard.press("Escape");
      await expect(reopened).toHaveCount(0);
    }
  });
});

test.describe("context slot", () => {
  test("follows the selection and hides from AT when empty", async ({
    page,
  }) => {
    await openDoc(page);
    await caretIn(page, "Plain");
    await expect(slot(page)).toHaveAttribute("aria-hidden", "true");
    await caretIn(page, "Title");
    await expect(slot(page)).toHaveAttribute("aria-label", "Title");
    await caretIn(page, "Alpha");
    const group = page.getByRole("group", { name: "Section tools" });
    await expect(group.getByRole("button")).toHaveCount(3);
    await expect(
      group.getByRole("button", { name: "Move section up" }),
    ).toHaveAttribute("aria-disabled", "true");
    await caretIn(page, "Cell A");
    const table = page.getByRole("group", { name: "Table tools" });
    await expect(
      table.getByRole("button", { name: "Row", exact: true }),
    ).toBeVisible();
    await expect(
      table.getByRole("button", { name: "Header row" }),
    ).toBeVisible();
    await caretIn(page, "const");
    const code = page.getByRole("group", { name: "Code block tools" });
    await expect(
      code.getByRole("button", { name: "TypeScript" }),
    ).toHaveAttribute("aria-haspopup", "menu");
  });

  test("Row and Column menus give every item an icon, none inset", async ({
    page,
  }) => {
    await openDoc(page);
    await caretIn(page, "Cell A");
    const table = page.getByRole("group", { name: "Table tools" });
    for (const [trigger, remove] of [
      ["Row", "Delete row"],
      ["Column", "Delete column"],
    ]) {
      await table.getByRole("button", { name: trigger, exact: true }).click();
      const menu = page.getByRole("menu", { name: trigger });
      const items = menu.getByRole("menuitem");
      await expect(items).toHaveCount(3);
      await expect(menu.locator("[data-inset]")).toHaveCount(0);
      for (const item of await items.all()) {
        await expect(item.locator("svg")).toHaveCount(1);
      }
      await expect(
        menu.getByRole("menuitem", { name: remove }).locator("svg"),
      ).toHaveClass(/lucide-trash/);
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
    }
  });

  test("Move section up moves the section and keeps focus on the button", async ({
    page,
  }) => {
    await openDoc(page);
    await caretIn(page, "Beta");
    const up = slot(page).getByRole("button", { name: "Move section up" });
    await up.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator(".tiptap h2").first()).toHaveText("Beta");
    await expect(up).toBeFocused();
  });

  test("Fold section folds the heading at the caret", async ({ page }) => {
    const editorPage = await openDoc(page);
    await caretIn(page, "Alpha");
    const tocId = await page.evaluate(() => {
      let id: string | null = null;
      window.__tiptap_editor?.state.doc.forEach((node) => {
        if (node.textContent === "Alpha") id = node.attrs["data-toc-id"];
      });
      return id;
    });
    expect(tocId).toBeTruthy();
    await slot(page).getByRole("button", { name: "Fold section" }).click();
    await expect
      .poll(() => editorPage.isSectionFolded(tocId as unknown as string))
      .toBe(true);
  });

  test("remote heading deletion while the slot is focused", async ({
    browser,
  }) => {
    const docId = `slot-remote-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const contexts: BrowserContext[] = [];
    const openUser = async (name: string) => {
      const ctx = await browser.newContext();
      contexts.push(ctx);
      const page = await ctx.newPage();
      await page.addInitScript(
        `window.__HOCUS_TOKEN = ${JSON.stringify(`${name}-${docId}`)}`,
      );
      const editorPage = new EditorPage(page);
      await editorPage.goto(docId);
      await editorPage.waitForSync();
      return page;
    };
    try {
      const a = await openUser("slot-a");
      // After "Beta" goes, B's caret maps into a heading that could move
      // up, so only the held heading id stops a move of the wrong section.
      await new EditorPage(a).setContent({
        type: "doc",
        content: [
          heading(1, "Title"),
          heading(2, "Alpha"),
          heading(2, "Gamma"),
          heading(2, "Beta"),
          heading(2, "Delta"),
        ],
      });
      const b = await openUser("slot-b");
      await expect(b.locator(".tiptap h2", { hasText: "Beta" })).toBeVisible();
      await caretIn(b, "Beta");
      const up = slot(b).getByRole("button", { name: "Move section up" });
      await expect(up).toBeVisible();
      await up.focus();

      // A deletes "Beta" (and its body); B's caret maps into another block.
      await a.evaluate(() => {
        const editor = window.__tiptap_editor;
        if (!editor) throw new Error("editor missing");
        let from = -1;
        let to = -1;
        editor.state.doc.forEach((node, pos) => {
          if (node.textContent === "Beta") {
            from = pos;
            to = pos + node.nodeSize;
          }
        });
        editor.view.dispatch(editor.state.tr.delete(from, to));
      });
      await expect(b.locator(".tiptap h2", { hasText: "Beta" })).toHaveCount(0);
      // Focus never drops to <body>; the held control stays put.
      await expect(up).toBeFocused();
      await b.keyboard.press("Enter");
      await b.waitForTimeout(300);
      const order = await a.evaluate(() => {
        const names: string[] = [];
        window.__tiptap_editor?.state.doc.forEach((node) => {
          if (node.type.name === "heading") names.push(node.textContent);
        });
        return names;
      });
      expect(order).toEqual(["Title", "Alpha", "Gamma", "Delta"]);
    } finally {
      await Promise.all(contexts.map((ctx) => ctx.close()));
    }
  });
});

test.describe("formatting", () => {
  test("More formatting > Clear formatting keeps the link", async ({
    page,
  }) => {
    await openDoc(page);
    await page.evaluate(() => {
      const editor = window.__tiptap_editor;
      if (!editor) throw new Error("editor missing");
      let from = -1;
      editor.state.doc.descendants((node, pos) => {
        if (from < 0 && node.isText && node.text === "Styled") from = pos;
      });
      editor
        .chain()
        .focus()
        .setTextSelection({ from, to: from + 6 })
        .run();
    });
    await toolbarButton(page, "More formatting").click();
    await page.getByRole("menuitem", { name: /Clear formatting/ }).click();
    const marks = await page.evaluate(() => {
      const editor = window.__tiptap_editor;
      let names: string[] = [];
      editor?.state.doc.descendants((node) => {
        if (node.isText && node.text === "Styled") {
          names = node.marks.map((mark) => mark.type.name);
        }
      });
      return names;
    });
    expect(marks).toEqual(["hyperlink"]);
  });

  test("read-only keeps every control in place and focused", async ({
    page,
  }) => {
    await openDoc(page);
    await caretIn(page, "Plain");
    // D1's registry controls; D2's stand-ins (colour, Insert) follow later.
    const registryIds = () =>
      toolbar(page).evaluate((root) =>
        Array.from(root.querySelectorAll("[data-action-id]")).map((el) =>
          el.getAttribute("data-action-id"),
        ),
      );
    const before = await registryIds();
    const indent = toolbarButton(page, "Indent");
    await indent.focus();
    await page.evaluate(() => window.__tiptap_editor?.setEditable(false));
    await expect(indent).toHaveAttribute("aria-disabled", "true");
    await expect(indent).toHaveAccessibleDescription(
      "This document is read-only.",
    );
    await expect(indent).toBeFocused();
    expect(await registryIds()).toEqual(before);
    await expect(toolbarButton(page, "Text")).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });
});

test.describe("Style ▾ turn into (spec §7.4, BQ10, BQ11)", () => {
  /** The top-level block holding `needle`, by its node type. */
  const blockOf = (page: Page, needle: string) =>
    page.evaluate((target) => {
      const doc = window.__tiptap_editor?.state.doc;
      let type = "";
      doc?.forEach((node) => {
        if (!type && node.textContent.startsWith(target)) {
          type = node.type.name;
        }
      });
      return type;
    }, needle);

  test("the row face reads Text in a paragraph", async ({ page }) => {
    await openDoc(page);
    await caretIn(page, "Plain");
    const face = toolbarButton(page, "Text");
    await expect(face).toBeVisible();
    await expect(face).toHaveAttribute("aria-haspopup", "menu");
  });

  for (const [item, type] of [
    ["Quote", "blockquote"],
    ["Code block", "codeBlock"],
  ] as const) {
    test(`${item} converts a paragraph in one undo step`, async ({ page }) => {
      await openDoc(page);
      await caretIn(page, "Plain");
      await toolbarButton(page, "Text").click();
      const menu = page.getByRole("menu", { name: "Text style" });
      // Shared body: no Markdown chips, a trailing check cell, and Your
      // formats below the block types in the row only (its own chunk,
      // fetched on this first open).
      await expect(
        menu.getByRole("menuitemradio", { name: "Text" }),
      ).toHaveAttribute("aria-checked", "true");
      await expect(menu.getByText("Your formats")).toBeVisible({
        timeout: LAZY_CHUNK_TIMEOUT_MS,
      });
      await menu.getByRole("menuitemradio", { name: item }).click();
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect.poll(() => blockOf(page, "Plain")).toBe(type);
      await expect(page.locator(".tiptap")).toBeFocused();
      await page.keyboard.press("ControlOrMeta+z");
      await expect.poll(() => blockOf(page, "Plain")).toBe("paragraph");
    });
  }

  test("More headings holds H4–H6 and the title disables every row", async ({
    page,
  }) => {
    await openDoc(page);
    await caretIn(page, "Plain");
    await toolbarButton(page, "Text").click();
    const menu = page.getByRole("menu", { name: "Text style" });
    await expect(
      menu.getByRole("menuitemradio", { name: "Heading 4" }),
    ).toHaveCount(0);
    await menu.getByRole("menuitem", { name: "More headings" }).hover();
    await page.getByRole("menuitemradio", { name: "Heading 5" }).click();
    await expect.poll(() => blockOf(page, "Plain")).toBe("heading");
    await caretIn(page, "Title");
    await toolbarButton(page, "Title").click();
    const quote = page
      .getByRole("menu", { name: "Text style" })
      .getByRole("menuitemradio", { name: "Quote" });
    await expect(quote).toHaveAttribute("aria-disabled", "true");
    await expect(quote).toHaveAccessibleDescription("Title is always H1.");
  });
});

test.describe("⋯ More formatting in RTL", () => {
  test("every row's label starts at the same inline start", async ({
    page,
  }) => {
    await openDoc(page);
    await page.evaluate(() =>
      document.documentElement.setAttribute("dir", "rtl"),
    );
    await caretIn(page, "Plain");
    await toolbarButton(page, "More formatting").click();
    const menu = page.getByRole("menu", { name: "More formatting" });
    await expect(menu).toBeVisible();
    await menu.evaluate((el) =>
      Promise.all(el.getAnimations().map((a) => a.finished)),
    );
    const edges = await menu.evaluate((el) =>
      ["Superscript", "Subscript", "Inline code", "Clear formatting"].map(
        (name) => {
          const item = [...el.querySelectorAll('[role^="menuitem"]')].find(
            (node) => node.textContent?.includes(name),
          );
          const label = [...(item?.querySelectorAll("span") ?? [])].find(
            (span) => span.textContent === name,
          );
          return Math.round(label?.getBoundingClientRect().right ?? -1);
        },
      ),
    );
    // In RTL a label starts at its right edge: all the same.
    expect(new Set(edges).size, JSON.stringify(edges)).toBe(1);
  });
});

test.describe("menu row polish", () => {
  test("RTL: ⋯ shortcuts end at the row's inline end, all in one line", async ({
    page,
  }) => {
    await openDoc(page);
    await page.evaluate(() =>
      document.documentElement.setAttribute("dir", "rtl"),
    );
    await caretIn(page, "Plain");
    await toolbarButton(page, "More formatting").click();
    const menu = page.getByRole("menu", { name: "More formatting" });
    await expect(menu).toBeVisible();
    await menu.evaluate((el) =>
      Promise.all(el.getAnimations().map((a) => a.finished)),
    );
    const edges = await menu.evaluate((el) =>
      [...el.querySelectorAll('[data-slot="dropdown-menu-shortcut"]')].map(
        (node) => {
          const item = node.closest('[role^="menuitem"]') as HTMLElement;
          return {
            shortcut: Math.round(node.getBoundingClientRect().left),
            item: Math.round(item.getBoundingClientRect().left),
          };
        },
      ),
    );
    expect(edges.length).toBeGreaterThan(2);
    // Every shortcut's inline end (its left in RTL) at the same x, near the
    // row's own left edge, not right after the label.
    expect(new Set(edges.map((edge) => edge.shortcut)).size).toBe(1);
    for (const edge of edges) {
      expect(edge.shortcut - edge.item).toBeLessThan(40);
    }
  });

  test("Text style: every label starts at one x, More headings too; digits line up", async ({
    page,
  }) => {
    await openDoc(page);
    await caretIn(page, "Plain");
    await toolbarButton(page, "Text").click();
    const menu = page.getByRole("menu", { name: "Text style" });
    await expect(menu).toBeVisible();
    await menu.evaluate((el) =>
      Promise.all(el.getAnimations().map((a) => a.finished)),
    );
    const geometry = await menu.evaluate((el) => {
      const rows = [...el.querySelectorAll('[role^="menuitem"]')].filter(
        (row) =>
          /^(Text|Heading \d|More headings|Bullet list|Quote)/.test(
            row.textContent ?? "",
          ),
      );
      const labelLeft = (row: Element) => {
        const span = [...row.querySelectorAll("span")].find((node) =>
          /^(Text|Heading \d|More headings|Bullet list|Quote)$/.test(
            node.textContent ?? "",
          ),
        );
        return Math.round(span?.getBoundingClientRect().left ?? -1);
      };
      const box = (kbd: Element) => {
        const r = kbd.getBoundingClientRect();
        return { width: r.width, right: r.right };
      };
      // Text and Heading 1–3 share one combo shape (⌘⌥0 … ⌘⌥3, or
      // Ctrl+Alt+0 … Ctrl+Alt+3 off macOS), so only their widths compare;
      // the lists' Ctrl+Shift+8 is wider than Ctrl+Alt+0 on Linux.
      const styleKbds = [
        ...el.querySelectorAll('[data-action-id^="style."] kbd'),
      ].map(box);
      const allKbds = [...el.querySelectorAll("kbd")]
        .filter((kbd) => (kbd.textContent ?? "") !== "")
        .map(box);
      return { labels: rows.map(labelLeft), styleKbds, allKbds };
    });
    expect(new Set(geometry.labels).size, JSON.stringify(geometry.labels)).toBe(
      1,
    );
    const spread = (values: number[]) =>
      Math.max(...values) - Math.min(...values);
    // ⌘⌥0 … ⌘⌥3 ask for tabular digits, so the four are one width where the
    // font has them; a font without tabular figures (CI's Linux fallback)
    // still differs by a pixel, so allow up to 1.5 px. The shared inline end
    // below is what keeps the digits in one column.
    expect(geometry.styleKbds).toHaveLength(4);
    expect(
      spread(geometry.styleKbds.map((kbd) => kbd.width)),
      JSON.stringify(geometry.styleKbds),
    ).toBeLessThanOrEqual(1.5);
    // Every shortcut ends at one inline end, so the digits line up.
    expect(
      spread(geometry.allKbds.map((kbd) => kbd.right)),
      JSON.stringify(geometry.allKbds),
    ).toBeLessThan(0.5);
  });
});

test.describe("context slot fit and focus (WCAG 1.4.12, 2.4.11)", () => {
  test("no slot kind overflows its fixed width with text spacing", async ({
    page,
  }) => {
    const editorPage = new EditorPage(page);
    await editorPage.goto();
    await editorPage.waitForSync();
    await editorPage.setContent(SLOT_DOC);
    await page.addStyleTag({ content: TEXT_SPACING_CSS });
    const fits = async () =>
      slot(page).evaluate((el) => ({
        scroll: el.scrollWidth,
        client: el.clientWidth,
      }));
    for (const [kind, needle] of [
      ["title", "Title"],
      ["heading", "Alpha"],
      ["code", "const"],
      ["mermaid", "graph"],
      ["table", "Cell A"],
    ] as const) {
      await caretIn(page, needle);
      await expect(slot(page)).toHaveAttribute("data-kind", kind);
      const { scroll, client } = await fits();
      expect(scroll, `${kind} slot`).toBeLessThanOrEqual(client);
    }
    await selectImage(page);
    const { scroll, client } = await fits();
    expect(scroll, "media slot").toBeLessThanOrEqual(client);
  });

  test("a focused slot control keeps its whole focus outline", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1400, height: 700 });
    const editorPage = new EditorPage(page);
    await editorPage.goto();
    await editorPage.waitForSync();
    await editorPage.setContent(SLOT_DOC);
    await caretIn(page, "graph");
    const trigger = slot(page).getByRole("button", { name: "Mermaid diagram" });
    await arrowTo(page, "Mermaid diagram");
    await expect(trigger).toBeFocused();
    // Nothing between the control and the toolbar clips its outline.
    const clipped = await trigger.evaluate((el) => {
      let node = el.parentElement;
      while (node && node.getAttribute("role") !== "toolbar") {
        const style = getComputedStyle(node);
        if (style.overflowX !== "visible" || style.overflowY !== "visible") {
          return node.getAttribute("data-slot") ?? node.tagName;
        }
        node = node.parentElement;
      }
      return null;
    });
    expect(clipped).toBeNull();
    const dir = path.join(process.cwd(), ".superpowers", "screens-D1");
    mkdirSync(dir, { recursive: true });
    await toolbar(page).screenshot({
      path: path.join(dir, "slot-focused-mermaid.png"),
    });
    await selectImage(page);
    await toolbar(page).screenshot({
      path: path.join(dir, "slot-media.png"),
    });
    await caretIn(page, "Title");
    await toolbar(page).screenshot({
      path: path.join(dir, "slot-title.png"),
    });
  });
});

test.describe("media options by keyboard (WCAG 2.1.1)", () => {
  test("opens the kit toolbar with focus inside and Esc returns", async ({
    page,
  }) => {
    const editorPage = new EditorPage(page);
    await editorPage.goto();
    await editorPage.waitForSync();
    await editorPage.setContent(SLOT_DOC);
    await page.locator('.tiptap img[alt="Sample"]').scrollIntoViewIfNeeded();
    await selectImage(page);
    await arrowTo(page, "Media options…");
    const button = slot(page).getByRole("button", { name: "Media options…" });
    await expect(button).toBeFocused();
    await page.keyboard.press("Enter");
    await expect
      .poll(() =>
        page.evaluate(
          () => !!document.activeElement?.closest("[data-hm-toolbar]"),
        ),
      )
      .toBe(true);
    await page.keyboard.press("Escape");
    await expect(button).toBeFocused();
    await expect(
      page.locator("[data-hm-toolbar]:not([data-hm-closing])"),
    ).toHaveCount(0);
  });
});

test.describe("toolbar keys", () => {
  test("one Esc closes a focus tooltip and returns to the editor (M3)", async ({
    page,
  }) => {
    await openDoc(page);
    await caretIn(page, "Plain");
    await page.keyboard.press("Alt+F10");
    await page.keyboard.press("ArrowRight");
    const focused = page.locator(":focus");
    // Base UI marks the trigger while its tooltip is open.
    await expect(focused).toHaveAttribute("data-popup-open", "");
    const tips = page.locator('[data-slot="tooltip-content"]:visible');
    await expect(tips).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(page.locator(".tiptap")).toBeFocused();
    await expect(tips).toHaveCount(0);
  });

  test("stays one Tab stop after the slot swaps while the editor has focus", async ({
    page,
  }) => {
    await openDoc(page);
    const tabStops = () =>
      toolbar(page).evaluate(
        (el) =>
          Array.from(el.querySelectorAll<HTMLElement>("button")).filter(
            (b) =>
              b.checkVisibility() &&
              b.tabIndex >= 0 &&
              b.getAttribute("tabindex") !== "-1",
          ).length,
      );
    await caretIn(page, "Alpha");
    // The stop lives in the slot, then the slot swaps under it.
    await arrowTo(page, "Fold section");
    await page.keyboard.press("Escape");
    for (const needle of ["const", "Cell A", "Beta", "Plain", "Alpha"]) {
      await caretIn(page, needle);
      await page.waitForTimeout(50);
      expect(await tabStops(), needle).toBe(1);
    }
  });
});

test.describe("screenshots", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`row and slot (${theme})`, async ({ page }) => {
      await setTheme(page, theme);
      await page.setViewportSize({ width: 1400, height: 700 });
      await openDoc(page);
      const dir = path.join(process.cwd(), ".superpowers", "screens-D1");
      mkdirSync(dir, { recursive: true });
      for (const [where, needle] of [
        ["paragraph", "Plain"],
        ["heading", "Beta"],
        ["code", "const"],
        ["table", "Cell A"],
      ] as const) {
        await caretIn(page, needle);
        await page.waitForTimeout(150);
        await toolbar(page).screenshot({
          path: path.join(dir, `row-${where}-${theme}.png`),
        });
      }
      await toolbarButton(page, "More formatting").click();
      await page.waitForTimeout(200);
      await page.screenshot({
        path: path.join(dir, `overflow-${theme}.png`),
        clip: { x: 0, y: 0, width: 1400, height: 320 },
      });
    });
  }
});

test.describe("submenus follow the direction (bubble design §17, decision 7)", () => {
  type Dir = "ltr" | "rtl";

  /** The page in `dir`, or LTR with only the toolbar in a `dir="rtl"` block. */
  async function openIn(page: Page, dir: Dir | "toolbar-rtl", width = 1400) {
    await page.setViewportSize({ width, height: 800 });
    await openDoc(page);
    await page.evaluate((value) => {
      if (value === "toolbar-rtl") {
        document.querySelector('[role="toolbar"]')?.setAttribute("dir", "rtl");
      } else document.documentElement.setAttribute("dir", value);
    }, dir);
    await caretIn(page, "Plain");
    await toolbarButton(page, "More formatting").click();
    const more = page.getByRole("menu", { name: "More formatting" });
    await expect(more).toBeVisible();
    const trigger = more.getByRole("menuitem", { name: "Appearance" });
    await trigger.focus();
    return { more, trigger };
  }

  const appearanceMenu = (page: Page) =>
    page.getByRole("menu").filter({ hasText: "System" });

  /**
   * Where the open Appearance submenu sits (physically, from the boxes)
   * and where its trigger's chevron points.
   */
  async function sides(page: Page, more: Locator, trigger: Locator) {
    const submenu = appearanceMenu(page);
    await expect(submenu).toBeVisible();
    await submenu.evaluate((el) =>
      Promise.all(el.getAnimations().map((a) => a.finished)),
    );
    const [menuBox, popupBox] = await Promise.all([
      more.boundingBox(),
      submenu.boundingBox(),
    ]);
    if (!menuBox || !popupBox) throw new Error("menus not laid out");
    const chevron = trigger.locator("svg[data-submenu-side]");
    // A chevron turned half a turn (Tailwind's `rotate`) points left.
    const rotate = await chevron.evaluate(
      (svg) => getComputedStyle(svg).rotate,
    );
    return {
      opened:
        popupBox.x + popupBox.width / 2 < menuBox.x + menuBox.width / 2
          ? "left"
          : "right",
      chevron: await chevron.getAttribute("data-submenu-side"),
      pointsLeft: rotate === "180deg",
    };
  }

  // Inline end first; at 900 px ⋯ sits by the window edge on the inline-end
  // side, so the submenu flips to the inline start.
  const EXPECTED: Record<Dir, Record<number, "left" | "right">> = {
    ltr: { 1400: "right", 900: "left" },
    rtl: { 1400: "left", 900: "right" },
  };
  for (const dir of ["ltr", "rtl"] as const) {
    for (const width of [1400, 900]) {
      test(`${dir} at ${width} px: Appearance opens ${EXPECTED[dir][width]}, and its chevron points there`, async ({
        page,
      }) => {
        const { more, trigger } = await openIn(page, dir, width);
        await page.keyboard.press("Enter");
        const found = await sides(page, more, trigger);
        expect(found.opened).toBe(EXPECTED[dir][width]);
        expect(found.chevron).toBe(found.opened);
        expect(found.pointsLeft).toBe(found.opened === "left");
      });
    }
  }

  for (const dir of ["ltr", "rtl"] as const) {
    const [open, close] =
      dir === "rtl" ? ["ArrowLeft", "ArrowRight"] : ["ArrowRight", "ArrowLeft"];
    test(`${dir}: ${open} opens a submenu and ${close} closes it`, async ({
      page,
    }) => {
      const { trigger } = await openIn(page, dir);
      // The closed chevron already points at the inline end.
      await expect(trigger.locator("svg[data-submenu-side]")).toHaveAttribute(
        "data-submenu-side",
        dir === "rtl" ? "left" : "right",
      );
      // The wrong way does nothing.
      await page.keyboard.press(close);
      await expect(appearanceMenu(page)).toHaveCount(0);
      await page.keyboard.press(open);
      const submenu = appearanceMenu(page);
      await expect(submenu).toBeVisible();
      await expect(submenu).toHaveAttribute("dir", dir);
      await expect
        .poll(() =>
          submenu.evaluate((el) => el.contains(document.activeElement)),
        )
        .toBe(true);
      await page.keyboard.press(close);
      await expect(submenu).toHaveCount(0);
      await expect(trigger).toBeFocused();
    });
  }

  test("a dir=rtl block around the trigger turns its menus right to left in an LTR page", async ({
    page,
  }) => {
    const { more, trigger } = await openIn(page, "toolbar-rtl");
    await expect(more).toHaveAttribute("dir", "rtl");
    await page.keyboard.press("ArrowLeft");
    const found = await sides(page, more, trigger);
    expect(found.opened).toBe("left");
    expect(found.chevron).toBe("left");
  });
});
