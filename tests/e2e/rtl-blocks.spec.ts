import { expect, type Page, test } from "@playwright/test";

import { dispatchClipboardEvent } from "./helpers/clipboard-event";
import { EditorPage } from "./helpers/editor-page";

/**
 * Right-to-left document blocks (P2.13, details E5, languages design §4.7).
 * Runs on the chromium and firefox projects (test strategy Q7: P2.13's
 * exit needs the RTL specs green on Gecko).
 */

const PERSIAN = "سلام دنیا، این یک آزمایش است";
const MIXED = "Next.js در ایران";
const text = (value: string) => ({ type: "text", text: value });
const paragraph = (value: string) => ({
  type: "paragraph",
  content: [text(value)],
});

async function openDoc(page: Page, ...blocks: object[]): Promise<EditorPage> {
  const editor = new EditorPage(page);
  await editor.goto();
  await editor.waitForSync();
  await editor.setContent({
    type: "doc",
    content: [
      { type: "heading", attrs: { level: 1 }, content: [text("RTL")] },
      ...blocks,
    ],
  });
  return editor;
}

/** Puts the caret at the end of the text block that contains `value`. */
async function caretAtEndOf(page: Page, value: string): Promise<void> {
  await page.evaluate((needle) => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("no editor");
    let pos = -1;
    editor.state.doc.descendants((node, at) => {
      if (node.isTextblock && node.textContent.includes(needle)) {
        pos = at + 1 + node.content.size;
      }
    });
    editor.chain().focus().setTextSelection(pos).run();
  }, value);
  // Tiptap focuses a frame later; keys sent before that go to the page.
  await expect(page.locator(".tiptap")).toBeFocused();
}

/** The text block holding the caret: its `dir`, direction and caret side. */
function caretBlock(page: Page) {
  return page.evaluate(() => {
    const view = window.__tiptap_editor?.view;
    if (!view) throw new Error("no editor");
    const { $head } = view.state.selection;
    const block = view.nodeDOM($head.before()) as HTMLElement;
    // `coordsAtPos`: WebKit measures a collapsed DOM range as 0×0.
    const caret = view.coordsAtPos($head.pos);
    const box = block.getBoundingClientRect();
    return {
      dir: block.getAttribute("dir"),
      direction: getComputedStyle(block).direction,
      // Which half of the block the caret is drawn in.
      side: caret.left > box.left + box.width / 2 ? "right" : "left",
    };
  });
}

/** `dir` attributes of the stored body blocks, in document order. */
function storedDirs(page: Page) {
  return page.evaluate(() => {
    const found: Array<[string, unknown]> = [];
    window.__tiptap_editor?.state.doc.descendants((node) => {
      if (node.attrs.dir !== undefined && node.type.name !== "heading") {
        found.push([node.type.name, node.attrs.dir]);
      }
    });
    return found;
  });
}

async function pickFromAlignMenu(page: Page, name: string): Promise<void> {
  await page
    .getByRole("button", { name: /^Align|^Justify/ })
    .first()
    .click();
  await page.getByRole("menuitemradio", { name }).click();
}

test.describe("right-to-left blocks", () => {
  test("a Persian paragraph is right to left by itself, and Enter keeps the caret on the right", async ({
    page,
  }) => {
    await openDoc(page, paragraph("English first"));
    await caretAtEndOf(page, "English first");
    await page.keyboard.press("Enter");
    await page.keyboard.type(PERSIAN);
    expect(await caretBlock(page)).toMatchObject({
      dir: "auto",
      direction: "rtl",
    });

    // The empty block continues right to left before its first letter, so
    // the caret starts on the right (an empty `dir="auto"` block is ltr).
    await page.keyboard.press("Enter");
    expect(await caretBlock(page)).toEqual({
      dir: "auto",
      direction: "rtl",
      side: "right",
    });
    await page.keyboard.type("ب");
    expect(await caretBlock(page)).toMatchObject({ direction: "rtl" });
    await expect(page.locator(".tiptap .is-rtl-caret")).toHaveCount(0);

    // Nothing was stored: every block still follows its text.
    expect((await storedDirs(page)).every(([, dir]) => dir === null)).toBe(
      true,
    );
  });

  test("smart quotes follow the script: « » in Persian, “ ” in English and Hebrew (§6.5)", async ({
    page,
  }) => {
    await openDoc(page, paragraph("English first"), paragraph("שלום"));
    await caretAtEndOf(page, "English first");
    await page.keyboard.type(' "a"');
    await caretAtEndOf(page, "שלום");
    await page.keyboard.type(' "b"');
    // An empty line after Persian takes its script before its first letter.
    await page.keyboard.press("Enter");
    await page.keyboard.type(`${PERSIAN} "c"`);
    await page.keyboard.press("Enter");
    await page.keyboard.type('"Next.js" است');

    await expect(page.locator(".tiptap > p")).toHaveText([
      "English first “a”",
      "שלום “b”",
      `${PERSIAN} «c»`,
      "«Next.js» است",
    ]);
  });

  test("the heading drag handle sits on the start side of each heading", async ({
    page,
  }) => {
    await openDoc(
      page,
      { type: "heading", attrs: { level: 2 }, content: [text("English")] },
      paragraph("a"),
      { type: "heading", attrs: { level: 2 }, content: [text("سرفصل")] },
      paragraph("b"),
      {
        type: "heading",
        attrs: { level: 2, dir: "rtl" },
        content: [text("Override")],
      },
      paragraph("c"),
    );
    const handle = page.locator(".heading-drag-handle");
    for (const [name, side] of [
      ["English", "left"],
      ["سرفصل", "right"],
      ["Override", "right"],
    ] as const) {
      const heading = page.locator(".tiptap > h2", { hasText: name });
      await heading.hover();
      await expect(handle).toBeVisible();
      // The handle sits outside the heading's box, on its start side.
      await expect
        .poll(async () => {
          const box = await heading.boundingBox();
          const grip = await handle.boundingBox();
          if (!box || !grip) return null;
          if (grip.x + grip.width <= box.x) return "left";
          return grip.x >= box.x + box.width ? "right" : "inside";
        })
        .toBe(side);
    }
  });

  test("Right to left from the Align menu stores an override; Automatic clears it", async ({
    page,
  }) => {
    await openDoc(page, paragraph(MIXED));
    await caretAtEndOf(page, MIXED);
    expect(await caretBlock(page)).toMatchObject({ direction: "ltr" });
    await expect(
      page.getByRole("button", { name: "Align left" }),
    ).toBeVisible();

    await pickFromAlignMenu(page, "Right to left");
    await expect(page.locator(".tiptap > p").first()).toHaveAttribute(
      "dir",
      "rtl",
    );
    expect(await storedDirs(page)).toEqual([["paragraph", "rtl"]]);
    // With no alignment stored, Align follows the direction.
    await expect(
      page.getByRole("button", { name: "Align right" }),
    ).toBeVisible();

    await pickFromAlignMenu(page, "Automatic direction");
    await expect(page.locator(".tiptap > p").first()).toHaveAttribute(
      "dir",
      "auto",
    );
    expect(await storedDirs(page)).toEqual([["paragraph", null]]);
  });

  test("a right-to-left list moves its markers to the right", async ({
    page,
  }) => {
    await openDoc(page, {
      type: "bulletList",
      content: [
        { type: "listItem", content: [paragraph(MIXED)] },
        { type: "listItem", content: [paragraph("two")] },
      ],
    });
    await caretAtEndOf(page, MIXED);
    await pickFromAlignMenu(page, "Right to left");
    const list = page.locator(".tiptap ul");
    await expect(list).toHaveAttribute("dir", "rtl");
    const padding = await list.evaluate((element) => {
      const style = getComputedStyle(element);
      return [style.paddingLeft, style.paddingRight];
    });
    expect(padding[0]).toBe("0px");
    expect(Number.parseFloat(padding[1])).toBeGreaterThan(0);
  });

  test("paste keeps a direction only where it overrides the text", async ({
    page,
  }) => {
    await openDoc(page, { type: "paragraph" });
    await caretAtEndOf(page, "");
    // The first pasted paragraph merges into the empty one and keeps its
    // attributes, as any paste into a paragraph does.
    await dispatchClipboardEvent(page, "paste", {
      "text/html": `<p>intro</p><p dir="rtl">${MIXED}</p><p dir="rtl">${PERSIAN}</p><p dir="ltr">Google Docs marks every paragraph</p>`,
      "text/plain": `intro\n${MIXED}\n${PERSIAN}`,
    });
    await expect(page.locator(".tiptap > p")).toHaveCount(4);
    expect((await storedDirs(page)).slice(1, 4)).toEqual([
      ["paragraph", "rtl"],
      ["paragraph", null],
      ["paragraph", null],
    ]);
  });

  test("a stored direction survives a reload and selection maps back", async ({
    page,
  }) => {
    const editor = await openDoc(page, paragraph(MIXED), paragraph(PERSIAN));
    await caretAtEndOf(page, MIXED);
    await pickFromAlignMenu(page, "Right to left");
    await editor.expectSavedToServer();
    await page.reload();
    await editor.waitForSync();
    await expect(page.locator(".tiptap > p").first()).toHaveAttribute(
      "dir",
      "rtl",
    );

    // A double-click selects the same Persian word in the DOM and the doc
    // (on the first word, at the right: the paragraph is right-aligned).
    const word = page.locator(".tiptap > p", { hasText: PERSIAN });
    const box = await word.boundingBox();
    if (!box) throw new Error("no paragraph box");
    await word.dblclick({ position: { x: box.width - 12, y: box.height / 2 } });
    const selected = () =>
      page.evaluate(() => {
        const editor = window.__tiptap_editor;
        const { from, to } = editor?.state.selection ?? { from: 0, to: 0 };
        return {
          dom: getSelection()?.toString().trim(),
          doc: editor?.state.doc.textBetween(from, to).trim(),
        };
      });
    // ProseMirror reads the DOM selection on `selectionchange`.
    await expect.poll(async () => (await selected()).doc).toBeTruthy();
    const { dom, doc } = await selected();
    expect(doc).toBe(dom);
    expect(PERSIAN).toContain(doc as string);
  });

  test("the outline isolates each title in its own direction", async ({
    page,
  }) => {
    await openDoc(
      page,
      { type: "heading", attrs: { level: 2 }, content: [text("فهرست مطالب")] },
      paragraph(PERSIAN),
    );
    const title = page.locator(".toc-sidebar-item bdi", {
      hasText: "فهرست مطالب",
    });
    await expect(title).toBeVisible();
    expect(
      await title.evaluate((element) => getComputedStyle(element).direction),
    ).toBe("rtl");
  });

  test("letter spacing leaves joined Persian letters joined (languages §5.3)", async ({
    page,
  }) => {
    // Every letter of "بیستمین" joins both neighbours; "abcdefg" has as many.
    await openDoc(page, paragraph("بیستمین"), paragraph("abcdefg"));
    const widths = () =>
      page.evaluate(() =>
        Array.from(document.querySelectorAll(".tiptap > p"), (element) => {
          const range = document.createRange();
          range.selectNodeContents(element);
          return range.getBoundingClientRect().width;
        }),
      );
    const before = await widths();
    await page.addStyleTag({
      content: ".tiptap.ProseMirror { letter-spacing: 0.12em; }",
    });
    const after = await widths();
    // 0.12em at 16px is 1.92px a letter: Latin grows by about 7 of them,
    // the joined word by at most one (a trailing gap), never per letter.
    expect(after[1] - before[1]).toBeGreaterThan(10);
    expect(after[0] - before[0]).toBeLessThan(3);
  });
});
