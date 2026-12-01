import { expect, type Page, test } from "@playwright/test";

import { EditorPage } from "./helpers/editor-page";

/*
 * Bubble P5 (bubble and quick insert design §7.2, §7.6, §15): the bubble's
 * 💬 Comment, last after a separator, with its icon, where the document
 * takes comments; in reading mode with comments, a comment-only bubble
 * (💬 alone); and no bubble in reading mode without comments (the web
 * sandbox). Comments are on through the dev hook (`window.__COMMENTS_TEST`),
 * as `comments.spec.ts` does.
 *
 * `PAGE_UI_SHOTS_DIR=<dir>` also saves the design-review screenshots.
 */

const SHOTS = process.env.PAGE_UI_SHOTS_DIR;
const BUBBLE = "[data-smart-bubble]";
const COMMENT = `${BUBBLE} [data-action-id="comment.add"]`;

const paragraph = (text: string) => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});
const DOC = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: "Bubble comments" }],
    },
    paragraph("The desktop app keeps every document on this computer."),
    paragraph("Second paragraph with some words to discuss."),
  ],
};

async function open(
  page: Page,
  { comments, dark = false }: { comments: boolean; dark?: boolean },
) {
  await page.addInitScript(
    ({ comments, dark }) => {
      if (comments) window.__COMMENTS_TEST = true;
      localStorage.setItem("tinydocy-theme", dark ? "dark" : "light");
    },
    { comments, dark },
  );
  const editor = new EditorPage(page);
  await editor.goto();
  await editor.waitForSync();
  await editor.setContent(DOC);
  await page.addStyleTag({
    content: "nextjs-portal { display: none !important; }",
  });
  if (comments) {
    await page.waitForFunction(() => window.__comments !== undefined);
    expect(await page.evaluate(() => window.__comments?.ready())).toBe(true);
    await page
      .locator('.document-editor-wrapper[data-comments="on"]')
      .waitFor({ state: "attached" });
  }
  return editor;
}

/** Reading mode, through the prefs runtime's dev hook. */
async function readingMode(page: Page) {
  await page.waitForFunction(() => window.__tinydocyPrefs !== undefined);
  await page.evaluate(() => window.__tinydocyPrefs?.setReadingMode(true));
  await expect(page.locator(".tiptap.ProseMirror")).toHaveAttribute(
    "contenteditable",
    "false",
  );
}

/** Double-clicks `word` as a reader would (a read-only editor takes no focus). */
async function selectWord(page: Page, word: string) {
  const point = await page.evaluate((needle) => {
    const root = document.querySelector(".tiptap.ProseMirror");
    if (!root) throw new Error("no editor");
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node as Text;
      const start = text.data.indexOf(needle);
      if (start === -1) continue;
      const range = document.createRange();
      range.setStart(text, start);
      range.setEnd(text, start + needle.length);
      const rect = range.getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    }
    throw new Error(`no text "${needle}"`);
  }, word);
  await page.mouse.dblclick(point.x, point.y);
}

/** Selects text through the editor, focused (an editable document). */
async function selectText(page: Page, needle: string) {
  await page.evaluate((needle) => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("no editor");
    let from = -1;
    editor.state.doc.descendants((node, pos) => {
      if (from !== -1) return false;
      if (node.isText && node.text?.includes(needle))
        from = pos + (node.text?.indexOf(needle) ?? 0);
      return true;
    });
    editor
      .chain()
      .focus()
      .setTextSelection({ from, to: from + needle.length })
      .run();
  }, needle);
}

test.describe("bubble P5: Comment", () => {
  test.use({ viewport: { width: 1280, height: 820 } });

  test("💬 is last, after a separator, with its icon", async ({ page }) => {
    await open(page, { comments: true });
    await selectText(page, "desktop app");
    const comment = page.locator(COMMENT);
    await expect(comment).toBeVisible();
    await expect(comment).toHaveAccessibleName(/^Comment/);
    await expect(comment.locator("svg")).toHaveCount(1);
    // Last item of the bubble's toolbar.
    const last = await page
      .locator(`${BUBBLE} [role="toolbar"]`)
      .evaluate((bar) => {
        const items = bar.querySelectorAll(
          'button, [data-slot="toolbar-separator"]',
        );
        return [
          items[items.length - 2]?.getAttribute("data-slot"),
          items[items.length - 1]?.getAttribute("data-action-id"),
        ];
      });
    expect(last).toEqual(["toolbar-separator", "comment.add"]);
    if (SHOTS)
      await page.screenshot({ path: `${SHOTS}/bubble-comment-light.png` });
  });

  test("reading mode with comments: a comment-only bubble opens the draft", async ({
    page,
  }) => {
    await open(page, { comments: true });
    await readingMode(page);
    await selectWord(page, "desktop");
    const bubble = page.locator(`${BUBBLE} [data-comment-only]`);
    await expect(bubble).toBeVisible();
    await expect(bubble.getByRole("button")).toHaveCount(1);
    await expect(bubble).toHaveAccessibleName("Comment");
    if (SHOTS)
      await page.screenshot({ path: `${SHOTS}/bubble-comment-only-light.png` });
    await page.locator(COMMENT).click();
    const field = page.getByRole("textbox", { name: "Add a comment…" });
    await expect(field).toBeFocused();
    await field.fill("Noted while reading");
    await field.press("ControlOrMeta+Enter");
    await expect(page.locator(".comment-range")).toHaveText("desktop");
    // The text itself is untouched, and the document still reads only.
    await expect(page.locator(".tiptap.ProseMirror p").first()).toHaveText(
      "The desktop app keeps every document on this computer.",
    );
    await expect(page.locator(".tiptap.ProseMirror")).toHaveAttribute(
      "contenteditable",
      "false",
    );
  });

  test("reading mode without comments (the sandbox): no bubble", async ({
    page,
  }) => {
    await open(page, { comments: false });
    await readingMode(page);
    await selectWord(page, "desktop");
    await page.waitForTimeout(600);
    await expect(page.locator(`${BUBBLE} [role="toolbar"]`)).toHaveCount(0);
    // An editable sandbox document has no 💬 either.
    await page.evaluate(() => window.__tinydocyPrefs?.setReadingMode(false));
    await selectText(page, "desktop app");
    await expect(page.locator(`${BUBBLE} [role="toolbar"]`)).toBeVisible();
    await expect(page.locator(COMMENT)).toHaveCount(0);
  });

  test("dark screenshots", async ({ page }) => {
    test.skip(!SHOTS, "PAGE_UI_SHOTS_DIR is not set");
    await open(page, { comments: true, dark: true });
    await selectText(page, "desktop app");
    await expect(page.locator(COMMENT)).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/bubble-comment-dark.png` });
    await readingMode(page);
    await selectWord(page, "Second");
    await expect(page.locator(`${BUBBLE} [data-comment-only]`)).toBeVisible();
    await page.screenshot({ path: `${SHOTS}/bubble-comment-only-dark.png` });
  });
});
