import { expect, type Page, test } from "@playwright/test";
import type { JSONContent } from "@tiptap/core";

import { setTheme } from "./helpers/a11y";
import { EditorPage } from "./helpers/editor-page";

/**
 * The comments UI (comments design §11, P4.10) on the sandbox's editor,
 * mounted as a Local document by the dev hook (`window.__COMMENTS_TEST`):
 * comments are dark on the web.
 */

const paragraph = (text: string): JSONContent => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});

const DOC: JSONContent = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: "Comments test" }],
    },
    paragraph("The desktop app keeps every document on this computer."),
    paragraph("Second paragraph with some words to discuss."),
    paragraph("Third paragraph closes the page."),
  ],
};

async function openWithComments(
  page: Page,
  content: JSONContent | null = DOC,
  docId?: string,
) {
  await page.addInitScript(() => {
    window.__COMMENTS_TEST = true;
  });
  const editor = new EditorPage(page);
  await editor.goto(docId);
  await editor.waitForSync();
  if (content) await editor.setContent(content);
  await page.waitForFunction(() => window.__comments !== undefined);
  expect(await page.evaluate(() => window.__comments?.ready())).toBe(true);
  // The lazy layer (draft card, rail, panel) is on.
  await page.locator('.document-editor-wrapper[data-comments="on"]').waitFor({
    state: "attached",
  });
  return editor;
}

/** Selects the first occurrence of `text` in the document, focused. */
async function selectText(page: Page, text: string) {
  await page.evaluate((needle) => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("no editor");
    let from = -1;
    editor.state.doc.descendants((node, pos) => {
      if (from !== -1) return false;
      if (node.isText && node.text?.includes(needle)) {
        from = pos + (node.text?.indexOf(needle) ?? 0);
      }
      return true;
    });
    if (from === -1) throw new Error(`no text "${needle}"`);
    editor
      .chain()
      .focus()
      .setTextSelection({ from, to: from + needle.length })
      .run();
  }, text);
}

/** Runs the palette's Comment (Alt+/), for when the bubble is away. */
async function paletteComment(page: Page) {
  await page.keyboard.press("Alt+/");
  await page.keyboard.type("Comment");
  await page
    .locator("[data-command-palette]")
    .getByRole("option", { name: /^Comment/ })
    .first()
    .click();
}

/** Clicks the selection bubble's Comment (spec §7.6). */
async function commentCommand(page: Page) {
  await page
    .locator('[data-smart-bubble] [data-action-id="comment.add"]')
    .click();
}

const RAIL = "[data-comments-rail]";
const PANEL = "[data-comments-panel]";
const card = (page: Page, text: string) =>
  page.locator("[data-comment-card]").filter({ hasText: text });
/** Clicks a card on its first message's text (its centre may be a button). */
const clickCard = (page: Page, text: string) =>
  card(page, text).getByText(text, { exact: true }).first().click();

/** Selects `text`, runs Comment, types `body` and posts it with ⌘Enter. */
async function addComment(page: Page, text: string, body: string) {
  await selectText(page, text);
  await commentCommand(page);
  const field = page.getByRole("textbox", { name: "Add a comment…" });
  await expect(field).toBeFocused();
  await field.fill(body);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(field).toHaveCount(0);
}

test.describe("comments UI: the rail (wide window)", () => {
  // Wide enough for the rail beside the docked outline (§11.2).
  test.use({ viewport: { width: 1680, height: 900 } });

  test("Comment opens the draft card beside the range, ⌘Enter posts it", async ({
    page,
  }) => {
    await openWithComments(page);
    await selectText(page, "desktop app");
    await commentCommand(page);
    const draft = page.locator("[data-comment-draft]");
    await expect(draft).toBeVisible();
    await expect(page.locator(`${RAIL} [data-comment-draft]`)).toBeVisible();
    // The range gets the draft tint; first use names the writer.
    await expect(page.locator(".comment-range--draft")).toHaveText(
      "desktop app",
    );
    await expect(draft.locator("[data-comment-as]")).toContainText(
      "Commenting as",
    );
    await expect(draft.getByRole("textbox")).toHaveAttribute(
      "placeholder",
      "Add a comment…",
    );
    await page.keyboard.type("Is this true on Windows too?");
    await page.keyboard.press("ControlOrMeta+Enter");

    await expect(page.locator(".comment-range")).toHaveText("desktop app");
    await expect(card(page, "Is this true on Windows too?")).toBeVisible();
    // Focus returns to the editor, collapsed at the end of the range.
    const caret = await page.evaluate(() => {
      const editor = window.__tiptap_editor;
      const { from, to } = editor?.state.selection ?? { from: 0, to: 0 };
      return {
        focused: editor?.view.hasFocus(),
        empty: from === to,
        before: editor?.state.doc.textBetween(from - 11, from),
      };
    });
    expect(caret).toEqual({
      focused: true,
      empty: true,
      before: "desktop app",
    });
  });

  test("Esc on a draft with text asks first; Keep Editing and Discard", async ({
    page,
  }) => {
    await openWithComments(page);
    await selectText(page, "some words");
    await commentCommand(page);
    await page.keyboard.type("Half a thought");
    await page.keyboard.press("Escape");
    const dialog = page.getByRole("dialog", { name: "Discard this comment?" });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Keep Editing" }).click();
    await expect(
      page.getByRole("textbox", { name: "Add a comment…" }),
    ).toHaveValue("Half a thought");
    await page.keyboard.press("Escape");
    await dialog.getByRole("button", { name: "Discard" }).click();
    await expect(page.locator("[data-comment-draft]")).toHaveCount(0);
    await expect(page.locator(".comment-range--draft")).toHaveCount(0);
    // An empty draft cancels at once (the palette: the dialog's exit can
    // keep the bubble away for a moment).
    await selectText(page, "Third paragraph");
    await paletteComment(page);
    await expect(
      page.getByRole("textbox", { name: "Add a comment…" }),
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.locator("[data-comment-draft]")).toHaveCount(0);
  });

  test("reply, resolve with Undo, and delete with a confirm and Undo", async ({
    page,
  }) => {
    await openWithComments(page);
    await addComment(page, "desktop app", "First thought");
    const thread = card(page, "First thought");
    await clickCard(page, "First thought");
    await expect(thread).toHaveAttribute("data-active", "true");
    const reply = thread.getByRole("textbox", { name: "Reply…" });
    await reply.fill("A reply");
    await reply.press("ControlOrMeta+Enter");
    await expect(thread).toContainText("A reply");

    await thread.getByRole("button", { name: "Resolve" }).click();
    await expect(page.locator("[data-comment-pill]")).toContainText(
      "Resolved.",
    );
    await expect(page.locator(".comment-range")).toHaveCount(0);
    await page
      .locator("[data-comment-pill]")
      .getByRole("button", { name: "Undo" })
      .click();
    await expect(page.locator(".comment-range")).toHaveText("desktop app");

    await clickCard(page, "First thought");
    await card(page, "First thought").locator("[data-comment-delete]").click();
    const dialog = page.getByRole("dialog", {
      name: "Delete this comment and its reply?",
    });
    await dialog.getByRole("button", { name: "Delete" }).click();
    await expect(page.locator("[data-comment-pill]")).toContainText(
      "Comment deleted.",
    );
    await expect(page.locator("[data-comment-card]")).toHaveCount(0);
    await page
      .locator("[data-comment-pill]")
      .getByRole("button", { name: "Undo" })
      .click();
    await expect(card(page, "First thought")).toContainText("1 reply");
  });

  test("a collaborator typing in the draft's paragraph keeps the draft", async ({
    page,
    browser,
  }) => {
    const docId = `comments-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await openWithComments(page, DOC, docId);
    const other = await browser.newContext({
      viewport: { width: 1680, height: 900 },
    });
    const peer = await other.newPage();
    await openWithComments(peer, null, docId);
    await selectText(page, "desktop app");
    await commentCommand(page);
    const field = page.getByRole("textbox", { name: "Add a comment…" });
    await expect(field).toBeFocused();
    await field.fill("Typed while they edit");
    // The collaborator types before and after the range, in its paragraph.
    await peer.evaluate(() => {
      const editor = window.__tiptap_editor;
      editor
        ?.chain()
        .insertContentAt(2 + "Comments test".length + 1, "Now ")
        .run();
      const end = (editor?.state.doc.child(1).nodeSize ?? 0) + 15;
      editor
        ?.chain()
        .insertContentAt(end - 2, " Really.")
        .run();
    });
    await expect(page.locator(".tiptap p").first()).toContainText("Now The");
    await expect(field).toHaveValue("Typed while they edit");
    await expect(page.locator(".comment-range--draft")).toHaveText(
      "desktop app",
    );
    await field.press("ControlOrMeta+Enter");
    await expect(page.locator(".comment-range")).toHaveText("desktop app");
    await expect(card(page, "Typed while they edit")).toBeVisible();
    await other.close();
  });

  test("clicking a highlight activates its thread", async ({ page }) => {
    await openWithComments(page);
    await addComment(page, "desktop app", "One");
    await addComment(page, "some words", "Two");
    await page.locator(".comment-range", { hasText: "some words" }).click();
    await expect(card(page, "Two")).toHaveAttribute("data-active", "true");
    await expect(card(page, "One")).not.toHaveAttribute("data-active");
    await expect(page.locator(".comment-range--active")).toHaveText(
      "some words",
    );
  });

  test("a collaborator sees the thread and its reply", async ({
    page,
    browser,
  }) => {
    const docId = `comments-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await openWithComments(page, DOC, docId);
    const other = await browser.newContext({
      viewport: { width: 1680, height: 900 },
    });
    const peer = await other.newPage();
    await openWithComments(peer, null, docId);
    await addComment(page, "desktop app", "From the first window");
    await expect(card(peer, "From the first window")).toBeVisible();
    await expect(peer.locator(".comment-range")).toHaveText("desktop app");
    await clickCard(peer, "From the first window");
    const reply = card(peer, "From the first window").getByRole("textbox", {
      name: "Reply…",
    });
    await reply.fill("Seen it");
    await reply.press("ControlOrMeta+Enter");
    await clickCard(page, "From the first window");
    await expect(card(page, "From the first window")).toContainText("Seen it");
    await other.close();
  });
});

test.describe("comments UI: markers and the panel", () => {
  // The docked outline leaves less than 280 px right of the page.
  test.use({ viewport: { width: 1100, height: 800 } });

  test("the draft opens in the panel; a marker opens its thread", async ({
    page,
  }) => {
    await openWithComments(page);
    await selectText(page, "desktop app");
    await commentCommand(page);
    await expect(page.locator(`${PANEL} [data-comment-draft]`)).toBeVisible();
    await expect(page.locator(PANEL)).toHaveAttribute("aria-label", "Comments");
    await page.keyboard.type("In the panel");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(card(page, "In the panel")).toBeVisible();
    // Posting returns focus to the editor, even from the panel.
    await expect
      .poll(() => page.evaluate(() => window.__tiptap_editor?.view.hasFocus()))
      .toBe(true);
    // Esc closes the panel and returns to the editor.
    await card(page, "In the panel").focus();
    await page.keyboard.press("Escape");
    await expect(page.locator(PANEL)).toHaveCount(0);
    await expect
      .poll(() => page.evaluate(() => window.__tiptap_editor?.view.hasFocus()))
      .toBe(true);

    const marker = page.locator("[data-comment-marker]");
    await expect(marker).toHaveCount(1);
    await expect(marker).toHaveAccessibleName("Show comments on this line");
    await marker.click();
    await expect(page.locator(PANEL)).toBeVisible();
    await expect(card(page, "In the panel")).toBeFocused();
    await expect(page.locator(PANEL)).toContainText("Names aren't verified.");
  });
});

test.describe("comments UI: phones", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("only highlights show; a tap opens the thread in the bottom sheet", async ({
    page,
  }) => {
    await openWithComments(page);
    await page.evaluate(() => {
      // Phones have no selection bubble Comment yet (M26): post through
      // the hook's store, as another device would.
      window.__comments?.seed(1);
    });
    await expect(page.locator(".comment-range")).toHaveCount(1);
    await expect(page.locator("[data-comment-marker]")).toHaveCount(0);
    await expect(page.locator(RAIL)).toHaveCount(0);
    await page.locator(".comment-range").tap();
    const panel = page.locator(PANEL);
    await expect(panel).toBeVisible();
    const box = await panel.boundingBox();
    expect(box?.width).toBe(390);
    expect((box?.y ?? 0) + (box?.height ?? 0)).toBeCloseTo(844, 0);
  });
});

/** Waits out the 120 ms card slide and any fonts. */
const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        void document.fonts.ready.then(() => setTimeout(resolve, 250));
      }),
  );

/** Design-review screenshots, committed with the PR (`COMMENTS_SCREENSHOTS=1`). */
const SCREENS = "docs/design/feat-comments-draft-card-and-markers";

test.describe("comments UI: design screenshots", () => {
  test.skip(
    process.env.COMMENTS_SCREENSHOTS !== "1",
    "design evidence: COMMENTS_SCREENSHOTS=1 writes docs/design screenshots",
  );

  for (const theme of ["light", "dark"] as const) {
    test(`rail, markers, panel and phone sheet (${theme})`, async ({
      page,
    }) => {
      test.setTimeout(120_000);
      await setTheme(page, theme);
      await page.setViewportSize({ width: 1680, height: 900 });
      await openWithComments(page);
      await addComment(page, "desktop app", "Is this true on Windows too?");
      await clickCard(page, "Is this true on Windows too?");
      const reply = page.getByRole("textbox", { name: "Reply…" });
      await reply.fill("Yes, the same folder layout.");
      await reply.press("ControlOrMeta+Enter");
      await selectText(page, "some words");
      await commentCommand(page);
      const draft = page.getByRole("textbox", { name: "Add a comment…" });
      await expect(draft).toBeFocused();
      await page.keyboard.type("Which words?");
      await settle(page);
      await page.screenshot({ path: `${SCREENS}/rail-draft-${theme}.png` });
      await page.keyboard.press("ControlOrMeta+Enter");
      await page.locator(".comment-range", { hasText: "desktop app" }).click();
      await settle(page);
      await page.screenshot({ path: `${SCREENS}/rail-active-${theme}.png` });

      await page.setViewportSize({ width: 1100, height: 800 });
      await expect(page.locator("[data-comment-marker]")).toHaveCount(2);
      await page.screenshot({ path: `${SCREENS}/markers-${theme}.png` });
      await page.locator("[data-comment-marker]").first().click();
      await expect(page.locator(PANEL)).toBeVisible();
      await settle(page);
      await page.screenshot({ path: `${SCREENS}/panel-${theme}.png` });
      await page.keyboard.press("Escape");

      await page.setViewportSize({ width: 390, height: 844 });
      await expect(page.locator("[data-comment-marker]")).toHaveCount(0);
      await page.locator(".comment-range", { hasText: "some words" }).click();
      await expect(page.locator(PANEL)).toBeVisible();
      await settle(page);
      await page.screenshot({ path: `${SCREENS}/phone-sheet-${theme}.png` });
    });
  }
});
