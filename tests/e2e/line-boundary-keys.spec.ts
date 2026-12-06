/**
 * Home, End, Shift+Home and Shift+End act on the current visual line (#401).
 * macOS browsers apply the Cocoa bindings (Playwright too, on a Mac host):
 * Shift+Home selected to the start of the document, which with an empty
 * title is inside the title, and Home only scrolled. On Linux and Windows
 * the browser already moved by line; these tests hold on every platform
 * except the stale line-end case, which runs only on macOS.
 * The extension handles the keys only on macOS (and hands the moved
 * selection to ProseMirror inside the keydown); on Linux and Windows these
 * tests pin the browser's own keys, so selections are read after flushing
 * ProseMirror's DOM observer, and they fail without the fix only on a Mac
 * host.
 */
import { expect, type Page, test } from "@playwright/test";

import { EditorPage } from "./helpers/editor-page";

const LONG =
  "This paragraph is long enough to wrap onto several visual lines at the " +
  "test viewport's width, so Home and End must stop at the soft wraps and " +
  "never at the paragraph's own start or end. Another sentence makes sure " +
  "of a third line, and one more sentence makes sure of a fourth one too.";

const paragraph = (text?: string) => ({
  type: "paragraph",
  ...(text ? { content: [{ type: "text", text }] } : {}),
});

async function open(page: Page, title: string, body: object[]) {
  const editor = new EditorPage(page);
  await editor.goto();
  await editor.waitForSync();
  await editor.setContent({
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        ...(title ? { content: [{ type: "text", text: title }] } : {}),
      },
      ...body,
    ],
  });
}

/**
 * ProseMirror's selection, and the text it covers. Off macOS the browser's
 * own keys move the DOM caret and ProseMirror reads it on the asynchronous
 * `selectionchange`, so its observer is flushed first: it reads the DOM
 * selection now, as the extension does inside the keydown on macOS.
 */
const selection = (page: Page) =>
  page.evaluate(() => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("no editor");
    (
      editor.view as unknown as { domObserver: { flush(): void } }
    ).domObserver.flush();
    const { doc, selection } = editor.state;
    const { from, to, anchor, head } = selection;
    return { from, to, anchor, head, text: doc.textBetween(from, to) };
  });

/**
 * Puts the caret at `pos` and focuses the editor. Tiptap's `focus()` sets
 * the DOM selection again in the next frame; a key pressed before that
 * frame would be undone by it.
 */
const caretAt = (page: Page, pos: number) =>
  page.evaluate(
    (at) =>
      new Promise<void>((resolve) => {
        window.__tiptap_editor?.chain().focus().setTextSelection(at).run();
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
    pos,
  );

/** The top of the line box at `pos`, for "same visual line" checks. */
const lineTop = (page: Page, pos: number) =>
  page.evaluate((at) => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("no editor");
    return Math.round(editor.view.coordsAtPos(at).top);
  }, pos);

test.describe("Home and End keys (#401)", () => {
  test("Shift+Home on the last line stops at its start, not in the empty title", async ({
    page,
  }) => {
    // Empty title (1), empty paragraph (3), "floor check" at 5–16: the
    // share-view document where #401 was seen.
    await open(page, "", [paragraph(), paragraph("floor check")]);
    await caretAt(page, 16);

    await page.keyboard.press("Shift+Home");
    expect(await selection(page)).toMatchObject({
      anchor: 16,
      head: 5,
      text: "floor check",
    });
    // The bubble's selection and ProseMirror's agree.
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe(
      "floor check",
    );
  });

  test("Home and End move the caret to the line's start and end", async ({
    page,
  }) => {
    await open(page, "", [paragraph(), paragraph("floor check")]);
    await caretAt(page, 10);

    await page.keyboard.press("Home");
    expect(await selection(page)).toMatchObject({ from: 5, to: 5 });
    await page.keyboard.press("End");
    expect(await selection(page)).toMatchObject({ from: 16, to: 16 });
  });

  test("Shift+Home and Shift+End stop at soft wraps", async ({ page }) => {
    await open(page, "Title", [paragraph(LONG)]);
    // The paragraph's text runs from 8 to 8 + LONG.length.
    const start = 8;
    const end = start + LONG.length;
    expect(await lineTop(page, end)).toBeGreaterThan(
      await lineTop(page, start),
    );

    // From the paragraph's end: back to the start of its last visual line.
    await caretAt(page, end);
    await page.keyboard.press("Shift+Home");
    const last = await selection(page);
    expect(last.anchor).toBe(end);
    expect(last.head).toBeGreaterThan(start);
    expect(await lineTop(page, last.head)).toBe(await lineTop(page, end));

    // From the paragraph's start: to the end of its first visual line.
    await caretAt(page, start);
    await page.keyboard.press("Shift+End");
    const first = await selection(page);
    expect(first.anchor).toBe(start);
    expect(first.head).toBeLessThan(end);
    expect(first.text.length).toBeGreaterThan(0);
    expect(await lineTop(page, first.head - 1)).toBe(
      await lineTop(page, start),
    );

    // Home and End from inside the first line keep to that line.
    await caretAt(page, start + 3);
    await page.keyboard.press("End");
    expect((await selection(page)).head).toBe(first.head);
    await page.keyboard.press("Home");
    expect((await selection(page)).head).toBe(start);
  });

  test("Shift+Home then Shift+End keeps the anchor", async ({ page }) => {
    // macOS extends from the selection's edge and can swap the anchor.
    await open(page, "", [paragraph(), paragraph("floor check")]);
    await caretAt(page, 10);
    await page.keyboard.press("Shift+Home");
    expect(await selection(page)).toMatchObject({ anchor: 10, head: 5 });
    await page.keyboard.press("Shift+End");
    expect(await selection(page)).toMatchObject({
      anchor: 10,
      head: 16,
      text: " check",
    });
  });

  test("End brings a scrolled-away caret back into view", async ({ page }) => {
    const filler = Array.from({ length: 80 }, (_, i) =>
      paragraph(`Filler paragraph ${i + 1}`),
    );
    await open(page, "Title", [paragraph("floor check"), ...filler]);
    await caretAt(page, 10);
    const caretTop = () => lineTop(page, 10);
    const box = await page.locator(".ProseMirror").boundingBox();
    if (!box) throw new Error("no editor box");
    await page.mouse.move(box.x + box.width / 2, box.y + 40);
    await page.mouse.wheel(0, 4000);
    await expect.poll(caretTop).toBeLessThan(0);
    await page.keyboard.press("End");
    await expect
      .poll(async () => lineTop(page, (await selection(page)).head))
      .toBeGreaterThanOrEqual(0);
  });

  test("Shift keys at a soft wrap keep to the right line", async ({ page }) => {
    // At a soft wrap the end of one line and the start of the next are the
    // same position; the caret's side decides which line a key acts on.
    await open(page, "Title", [paragraph(LONG)]);
    const start = 8;
    await caretAt(page, start);
    await page.keyboard.press("End");
    const wrap = (await selection(page)).head;
    expect(await lineTop(page, wrap + 1)).toBeGreaterThan(
      await lineTop(page, start),
    );

    // End, then Shift+Home: back over the first line.
    await page.keyboard.press("Shift+Home");
    expect(await selection(page)).toMatchObject({ anchor: wrap, head: start });

    // Shift+End twice: the second press stays at the first line's end.
    await caretAt(page, start);
    await page.keyboard.press("Shift+End");
    await page.keyboard.press("Shift+End");
    expect(await selection(page)).toMatchObject({ anchor: start, head: wrap });

    // From inside the second line, Shift+End twice keeps the anchor.
    const inSecond = wrap + 10;
    await caretAt(page, inSecond);
    await page.keyboard.press("Shift+End");
    const secondEnd = (await selection(page)).head;
    expect(secondEnd).toBeGreaterThan(inSecond);
    await page.keyboard.press("Shift+End");
    expect(await selection(page)).toMatchObject({
      anchor: inSecond,
      head: secondEnd,
    });

    // Shift+End to the wrap, then Shift+Home: back to the first line's
    // start, anchor kept.
    await caretAt(page, start + 5);
    await page.keyboard.press("Shift+End");
    expect(await selection(page)).toMatchObject({ head: wrap });
    await page.keyboard.press("Shift+Home");
    expect(await selection(page)).toMatchObject({
      anchor: start + 5,
      head: start,
    });
  });

  test("Shift+Home after a collaborator types above still leaves the wrap's line", async ({
    browser,
  }) => {
    // Two pages, each syncing a document: slow on a loaded runner.
    test.slow();
    const docId = `line-keys-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const contextA = await browser.newContext();
    const contextB = await browser.newContext();
    try {
      const pageA = await contextA.newPage();
      const pageB = await contextB.newPage();
      await pageA.addInitScript(
        `window.__HOCUS_TOKEN = ${JSON.stringify(`a-${docId}`)}`,
      );
      await pageB.addInitScript(
        `window.__HOCUS_TOKEN = ${JSON.stringify(`b-${docId}`)}`,
      );
      const editorA = new EditorPage(pageA);
      await editorA.goto(docId);
      await editorA.waitForSync();
      await editorA.setContent({
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [{ type: "text", text: "Title" }],
          },
          paragraph(LONG),
        ],
      });
      const editorB = new EditorPage(pageB);
      await editorB.goto(docId);
      await editorB.waitForSync();
      await expect(pageB.locator(".tiptap")).toContainText(LONG.slice(0, 40));

      const start = 8;
      await caretAt(pageA, start + 5);
      await pageA.keyboard.press("Shift+End");
      const wrap = (await selection(pageA)).head;

      // B types in the title, above A's selection: A's positions shift by
      // one and y-tiptap restores the selection as a new object.
      await pageB.evaluate(() =>
        window.__tiptap_editor?.commands.insertContentAt(6, "X"),
      );
      await expect
        .poll(async () => (await selection(pageA)).head)
        .toBe(wrap + 1);

      await pageA.keyboard.press("Shift+Home");
      expect(await selection(pageA)).toMatchObject({
        anchor: start + 6,
        head: start + 1,
      });

      // B types earlier in A's line with the keyboard: B's caret is drawn
      // inside A's paragraph and splits A's text node, so neither A's DOM
      // focus nor its positions stay as Shift+End left them. B types a
      // zero-width space, so the line keeps its width: a visible letter
      // could push the line's last word onto the next line whenever the
      // line has no slack (it has none in the Default page look), and
      // Shift+Home would then rightly stop at that next line's start.
      await caretAt(pageA, start + 6);
      await pageA.keyboard.press("Shift+End");
      const wrap2 = (await selection(pageA)).head;
      await caretAt(pageB, start + 3);
      await pageB.keyboard.type("\u200B");
      await expect
        .poll(async () => (await selection(pageA)).head)
        .toBe(wrap2 + 1);
      await pageA.keyboard.press("Shift+Home");
      expect(await selection(pageA)).toMatchObject({
        anchor: start + 7,
        head: start + 1,
      });
    } finally {
      await contextA.close();
      await contextB.close();
    }
  });

  test("Shift+Home after End, then other keys, stays on the line", async ({
    page,
  }) => {
    // End leaves the caret at a line end; keys this extension doesn't
    // handle (⌘←, Shift+↓) then move the selection. Shift+Home must not
    // step back as if the head were still at that line end.
    test.skip(
      process.platform !== "darwin",
      "LineBoundaryKeys runs only on macOS; elsewhere the browser's own Shift+Home leaves the wrap",
    );
    await open(page, "Title", [paragraph(LONG)]);
    const start = 8;
    await caretAt(page, start);
    await page.keyboard.press("End");
    const wrap = (await selection(page)).head;
    await page.keyboard.press("Meta+ArrowLeft");
    expect(await selection(page)).toMatchObject({ head: start });
    await page.keyboard.press("Shift+ArrowDown");
    const extended = await selection(page);
    expect(extended.anchor).toBe(start);
    expect(await lineTop(page, extended.head)).toBe(
      await lineTop(page, wrap + 1),
    );
    await page.keyboard.press("Shift+Home");
    expect(await selection(page)).toMatchObject({ anchor: start, head: wrap });
  });

  test("Shift+Home in the title stays in the title", async ({ page }) => {
    await open(page, "Title", [paragraph("body")]);
    await caretAt(page, 6);
    await page.keyboard.press("Shift+Home");
    expect(await selection(page)).toMatchObject({ from: 1, to: 6 });
  });
});
