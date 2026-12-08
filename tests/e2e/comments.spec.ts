import { expect, type Page, test } from "@playwright/test";
import type { JSONContent } from "@tiptap/core";

import { setTheme } from "./helpers/a11y";
import { EditorPage } from "./helpers/editor-page";
import { openPalette } from "./helpers/palette";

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
  await openPalette(page);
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
    // Keys sent before the draft takes focus never reach it.
    await expect(
      page.getByRole("textbox", { name: "Add a comment…" }),
    ).toBeFocused();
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

test.describe("comments in shares: the New dot (P4.11)", () => {
  test.use({ viewport: { width: 1680, height: 900 } });

  test("a collaborator's thread is New until it has been on screen", async ({
    page,
    browser,
  }) => {
    const docId = `comments-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await page.addInitScript(() => {
      window.__COMMENTS_SEEN = true;
    });
    await openWithComments(page, DOC, docId);
    await addComment(page, "desktop app", "My own note");
    const other = await browser.newContext({
      viewport: { width: 1680, height: 900 },
    });
    const peer = await other.newPage();
    await openWithComments(peer, null, docId);
    await addComment(peer, "some words", "From a collaborator");

    const theirs = card(page, "From a collaborator");
    await expect(theirs).toHaveAttribute("data-new", "true");
    await expect(theirs).toHaveAccessibleName(/^New: /);
    // Mine is never New.
    await expect(card(page, "My own note")).not.toHaveAttribute(
      "data-new",
      /.*/,
    );
    // Shown for a second, it is seen, and the record says so.
    await expect(theirs).not.toHaveAttribute("data-new", /.*/, {
      timeout: 5_000,
    });
    await page.evaluate(() => window.dispatchEvent(new Event("pagehide")));
    const record = await page.evaluate(() => window.__commentsSeenRecord);
    expect(record?.pending).toEqual([]);

    // A later reply makes it New again.
    await clickCard(peer, "From a collaborator");
    const reply = card(peer, "From a collaborator").getByRole("textbox", {
      name: "Reply…",
    });
    await reply.fill("One more thing");
    await reply.press("ControlOrMeta+Enter");
    await expect(theirs).toHaveAttribute("data-new", "true");
    await other.close();
  });
});

test.describe("comments: a click before a highlight redraw (gate 2)", () => {
  test.use({ viewport: { width: 1680, height: 900 } });

  test("a click the editor hasn't read yet survives a highlight redraw", async ({
    page,
  }) => {
    await openWithComments(page);
    await page.evaluate(() => window.__comments?.seed(3));
    // The caret at the document's end, as after loading it.
    await page.evaluate(() => {
      const editor = window.__tiptap_editor;
      editor
        ?.chain()
        .focus()
        .setTextSelection(editor.state.doc.content.size)
        .run();
    });
    const at = await page.evaluate(() => {
      // What a click does at mouseup: the DOM selection moves, and the
      // editor reads it only on the next selectionchange (a later task).
      // The redraw runs first, in this task, as on a busy page.
      const paragraph = document.querySelector(".tiptap p");
      // Its first text node (a highlight may wrap the first characters).
      const text = paragraph
        ? document.createTreeWalker(paragraph, NodeFilter.SHOW_TEXT).nextNode()
        : null;
      if (!text || (text.textContent?.length ?? 0) < 3)
        throw new Error("no paragraph text");
      document.getSelection()?.collapse(text, 3);
      window.__comments?.redraw();
      return window.__tiptap_editor?.state.selection.from ?? -1;
    });
    const firstParagraph = await page.evaluate(() => {
      const editor = window.__tiptap_editor;
      let start = -1;
      editor?.state.doc.forEach((node, offset) => {
        if (start < 0 && node.type.name === "paragraph") start = offset + 1;
      });
      return start;
    });
    // Adopted before the redraw, never written over by it.
    expect(at).toBe(firstParagraph + 3);
    await page.keyboard.type("Z");
    await expect(page.locator(".tiptap p").first()).toContainText("TheZ");
  });
});

test.describe("comments UI: filters, count, Hide Comments, reading mode", () => {
  test.use({ viewport: { width: 1680, height: 900 } });

  test("the count button survives the row being re-created", async ({
    page,
  }) => {
    await openWithComments(page);
    await addComment(page, "desktop app", "Counted");
    const count = page.locator("[data-comments-count]");
    await expect(count).toHaveAccessibleName("Comments (1)");
    // Phone width replaces the row with the phone bar, then back.
    await page.setViewportSize({ width: 600, height: 900 });
    await expect(count).toHaveCount(0);
    await page.setViewportSize({ width: 1680, height: 900 });
    await expect(count).toHaveAccessibleName("Comments (1)");
    await count.click();
    await expect(page.locator(PANEL)).toBeVisible();
  });

  test("the count button opens the panel; Open and Resolved tabs; sort", async ({
    page,
  }) => {
    await openWithComments(page);
    const count = page.locator("[data-comments-count]");
    // No open threads: no button.
    await expect(count).toHaveCount(0);
    await addComment(page, "desktop app", "Older thread");
    await addComment(page, "some words", "Newer thread");
    await expect(count).toHaveAccessibleName("Comments (2)");
    await count.click();
    const panel = page.locator(PANEL);
    await expect(panel).toBeVisible();
    await expect(panel.getByRole("tab", { name: "Open (2)" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // Document order, then Newest after a reply to the older thread.
    const firstCard = panel.locator("[data-comment-card]").first();
    await expect(firstCard).toContainText("Older thread");
    await panel.getByLabel("Sort").selectOption("newest");
    await expect(firstCard).toContainText("Newer thread");
    await clickCard(page, "Older thread");
    const reply = panel
      .locator("[data-comment-card]")
      .filter({ hasText: "Older thread" })
      .getByRole("textbox", { name: "Reply…" });
    await reply.fill("Bumped");
    await reply.press("ControlOrMeta+Enter");
    await expect(firstCard).toContainText("Older thread");
    await panel.getByLabel("Sort").selectOption("document");

    // Resolve moves a thread to Resolved, with who and when; Reopen undoes.
    await expect(
      panel.getByRole("tab", { name: "Resolved (0)" }),
    ).toBeVisible();
    await panel.getByRole("tab", { name: "Resolved (0)" }).click();
    await expect(panel).toContainText("No resolved comments.");
    await panel.getByRole("tab", { name: "Open (2)" }).click();
    await panel
      .locator("[data-comment-card]")
      .filter({ hasText: "Newer thread" })
      .getByRole("button", { name: "Resolve" })
      .click();
    await expect(count).toHaveAccessibleName("Comments (1)");
    await panel.getByRole("tab", { name: "Resolved (1)" }).click();
    const resolved = panel.locator("[data-comment-card]");
    await expect(resolved).toHaveCount(1);
    await expect(resolved).toContainText(/Resolved by .+ · /);
    await resolved.getByRole("button", { name: "Reopen" }).click();
    await expect(panel).toContainText("No resolved comments.");
    await expect(count).toHaveAccessibleName("Comments (2)");
  });

  test("Hide Comments hides the rail and highlights for this window only", async ({
    page,
    browser,
  }) => {
    test.setTimeout(90_000);
    const docId = `comments-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await openWithComments(page, DOC, docId);
    await addComment(page, "desktop app", "Hide me");
    await page.locator("[data-comments-count]").click();
    const hide = page.locator(`${PANEL} [data-comments-hide]`);
    await expect(hide).toHaveText("Hide Comments");
    await hide.click();
    await expect(hide).toHaveText("Show Comments");
    await expect(hide).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".comment-range")).toHaveCount(0);
    await expect(page.locator(RAIL)).toHaveCount(0);
    // The panel still lists the thread, and the count still shows.
    await expect(card(page, "Hide me")).toBeVisible();
    await expect(page.locator("[data-comments-count]")).toBeVisible();

    // Remembered for this tab across a reload…
    await page.reload();
    await page.locator('.document-editor-wrapper[data-comments="on"]').waitFor({
      state: "attached",
    });
    await expect(page.locator("[data-comments-count]")).toBeVisible();
    await expect(page.locator(".comment-range")).toHaveCount(0);
    // A Comment while hidden opens its draft in the panel (no rail), and
    // typing goes into the draft, never over the selection.
    await page.keyboard.press("Escape");
    await selectText(page, "some words");
    await commentCommand(page);
    const draft = page.getByRole("textbox", { name: "Add a comment…" });
    await expect(draft).toBeFocused();
    await expect(page.locator(`${PANEL} [data-comment-draft]`)).toBeVisible();
    await page.keyboard.type("While hidden");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(card(page, "While hidden")).toBeVisible();
    await expect(page.locator(".tiptap p").nth(1)).toHaveText(
      "Second paragraph with some words to discuss.",
    );
    // …but another window still shows them.
    const other = await browser.newContext({
      viewport: { width: 1680, height: 900 },
    });
    const peer = await other.newPage();
    await openWithComments(peer, null, docId);
    await expect(peer.locator(".comment-range")).toHaveText([
      "desktop app",
      "some words",
    ]);
    await other.close();
  });

  test("reading mode blocks text edits but allows comments", async ({
    page,
  }) => {
    await openWithComments(page);
    await page.waitForFunction(() => window.__tinydocyPrefs !== undefined);
    await page.evaluate(() => window.__tinydocyPrefs?.setReadingMode(true));
    await expect(page.locator(".tiptap.ProseMirror")).toHaveAttribute(
      "contenteditable",
      "false",
    );
    await selectText(page, "desktop app");
    // Reading mode hides the row and the bubble: the palette's Comment.
    await paletteComment(page);
    const field = page.getByRole("textbox", { name: "Add a comment…" });
    await expect(field).toBeFocused();
    await field.fill("Noted while reading");
    await field.press("ControlOrMeta+Enter");
    await expect(card(page, "Noted while reading")).toBeVisible();
    await expect(page.locator(".comment-range")).toHaveText("desktop app");
    // The text itself is untouched.
    await expect(page.locator(".tiptap.ProseMirror p").first()).toHaveText(
      "The desktop app keeps every document on this computer.",
    );
  });
});

/** Runs a palette action by its label. */
async function palette(page: Page, label: string) {
  await openPalette(page);
  await page.keyboard.type(label);
  await page
    .locator("[data-command-palette]")
    .getByRole("option", { name: new RegExp(`^${label}`) })
    .first()
    .click();
}

const caretText = (page: Page, length: number) =>
  page.evaluate((n) => {
    const editor = window.__tiptap_editor;
    const from = editor?.state.selection.from ?? 0;
    return editor?.state.doc.textBetween(from, from + n);
  }, length);

test.describe("comments UI: keyboard (§11.5)", () => {
  test.use({ viewport: { width: 1680, height: 900 } });

  test("card keys: J and K, R, E, Enter and Delete", async ({ page }) => {
    await openWithComments(page);
    await addComment(page, "desktop app", "First");
    await addComment(page, "some words", "Second");
    await palette(page, "Comments");
    const panel = page.locator(PANEL);
    const first = panel
      .locator("[data-comment-card]")
      .filter({ hasText: "First" });
    const second = panel
      .locator("[data-comment-card]")
      .filter({ hasText: "Second" });
    await first.focus();
    await page.keyboard.press("j");
    await expect(second).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(first).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("k");
    await expect(first).toBeFocused();

    // R replies, in the thread's own field.
    await page.keyboard.press("r");
    const reply = first.getByRole("textbox", { name: "Reply…" });
    await expect(reply).toBeFocused();
    await page.keyboard.type("By keyboard");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(first).toContainText("By keyboard");

    // Delete asks first.
    await first.focus();
    await page.keyboard.press("Delete");
    const dialog = page.getByRole("dialog", {
      name: "Delete this comment and its reply?",
    });
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(first).toBeVisible();

    // E resolves (with the pill), Enter goes to the text.
    await second.focus();
    await page.keyboard.press("e");
    await expect(page.locator("[data-comment-pill]")).toContainText(
      "Resolved.",
    );
    await expect(second).toHaveCount(0);
    // The resolved card left the list: focus moved to its neighbour, so
    // the keys keep working.
    await expect(first).toBeFocused();
    await page.keyboard.press("Enter");
    await expect
      .poll(() => page.evaluate(() => window.__tiptap_editor?.view.hasFocus()))
      .toBe(true);
    expect(await caretText(page, 11)).toBe("desktop app");
  });

  test("the palette's Next and Previous comment, Comments and Hide Comments", async ({
    page,
  }) => {
    await openWithComments(page);
    await addComment(page, "desktop app", "One");
    await addComment(page, "Third paragraph", "Two");
    await page.evaluate(() => {
      window.__tiptap_editor?.chain().focus().setTextSelection(2).run();
    });
    await palette(page, "Next comment");
    expect(await caretText(page, 11)).toBe("desktop app");
    await expect(page.locator(".comment-range--active")).toHaveText(
      "desktop app",
    );
    await palette(page, "Next comment");
    expect(await caretText(page, 15)).toBe("Third paragraph");
    await palette(page, "Previous comment");
    expect(await caretText(page, 11)).toBe("desktop app");
    await palette(page, "Hide Comments");
    await expect(page.locator(".comment-range")).toHaveCount(0);
    // Hidden, the palette offers Show Comments instead.
    await page.keyboard.press("Alt+/");
    await page.keyboard.type("Comments");
    const options = page
      .locator("[data-command-palette]")
      .getByRole("option", { name: /^(Hide|Show) Comments/ });
    await expect(options).toHaveCount(1);
    await expect(options).toHaveAccessibleName(/^Show Comments/);
    await options.click();
    await expect(page.locator(".comment-range")).toHaveCount(2);
  });

  test("card keys never act inside a field: e and r type in a reply", async ({
    page,
  }) => {
    await openWithComments(page);
    await addComment(page, "desktop app", "Keys");
    await clickCard(page, "Keys");
    const reply = card(page, "Keys").getByRole("textbox", { name: "Reply…" });
    await reply.focus();
    await page.keyboard.type("error");
    await expect(reply).toHaveValue("error");
    await expect(page.locator("[data-comment-pill]")).toHaveCount(0);
    await expect(card(page, "Keys")).toBeVisible();
  });

  test("Delete by keyboard moves focus to the next card", async ({ page }) => {
    await openWithComments(page);
    await addComment(page, "desktop app", "Gone soon");
    await addComment(page, "some words", "Stays");
    await palette(page, "Comments");
    const panel = page.locator(PANEL);
    const gone = panel
      .locator("[data-comment-card]")
      .filter({ hasText: "Gone soon" });
    const stays = panel
      .locator("[data-comment-card]")
      .filter({ hasText: "Stays" });
    await gone.focus();
    await page.keyboard.press("Delete");
    await page
      .getByRole("dialog", { name: "Delete this comment?" })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(gone).toHaveCount(0);
    await expect(stays).toBeFocused();
  });
});

test.describe("comments UI: copy rows (§11.10)", () => {
  test.use({ viewport: { width: 1680, height: 900 } });

  test("length: the count from 1,800 and the limit at 2,000", async ({
    page,
  }) => {
    await openWithComments(page);
    await selectText(page, "desktop app");
    await commentCommand(page);
    const field = page.getByRole("textbox", { name: "Add a comment…" });
    await field.fill("x".repeat(1_800));
    await expect(page.getByText("200 characters left")).toBeVisible();
    await field.fill("x".repeat(2_001));
    await expect(
      page.getByText("Comments can be up to 2,000 characters."),
    ).toBeVisible();
    await expect(
      page
        .locator("[data-comment-draft]")
        .getByRole("button", { name: "Comment" }),
    ).toBeDisabled();
  });

  test("the client rate limit: a seventh thread in a minute waits", async ({
    page,
  }) => {
    await openWithComments(page);
    for (const word of [
      "desktop",
      "every",
      "document",
      "computer",
      "Second",
      "words",
    ]) {
      await addComment(page, word, `On ${word}`);
    }
    await selectText(page, "Third");
    await commentCommand(page);
    const field = page.getByRole("textbox", { name: "Add a comment…" });
    await field.fill("One too many");
    await field.press("ControlOrMeta+Enter");
    await expect(
      page.getByText(
        "You're commenting very fast. Wait a moment and try again.",
      ),
    ).toBeVisible();
    await expect(field).toHaveValue("One too many");
  });

  test("edited and deleted replies", async ({ page }) => {
    await openWithComments(page);
    await addComment(page, "desktop app", "Opening");
    await clickCard(page, "Opening");
    const thread = card(page, "Opening");
    const reply = thread.getByRole("textbox", { name: "Reply…" });
    await reply.fill("A reply");
    await reply.press("ControlOrMeta+Enter");
    const message = thread.locator(".cm-msg").filter({ hasText: "A reply" });
    await message.hover();
    await message.getByRole("button", { name: "Edit" }).click();
    const edit = thread.getByRole("textbox", { name: "Edit" });
    await edit.fill("A better reply");
    await edit.press("ControlOrMeta+Enter");
    await expect(thread).toContainText("A better reply");
    await expect(thread).toContainText("(edited)");
    const edited = thread
      .locator(".cm-msg")
      .filter({ hasText: "A better reply" });
    await edited.hover();
    await edited.getByRole("button", { name: "Delete" }).click();
    await expect(thread).toContainText("Reply deleted");
  });

  test("Detached after the text goes, then Re-attach to selection", async ({
    page,
  }) => {
    await openWithComments(page);
    await addComment(page, "desktop app", "Will detach");
    await page.evaluate(() => {
      const editor = window.__tiptap_editor;
      if (!editor) return;
      let from = -1;
      editor.state.doc.descendants((node, pos) => {
        if (from < 0 && node.isText && node.text?.includes("desktop app ")) {
          from = pos + (node.text?.indexOf("desktop app ") ?? 0);
        }
      });
      editor.commands.deleteRange({ from, to: from + 12 });
    });
    await palette(page, "Comments");
    // The panel's card: once re-attached the rail shows the thread too.
    const thread = page
      .locator(PANEL)
      .locator("[data-comment-card]")
      .filter({ hasText: "Will detach" });
    await expect(thread).toContainText("Detached", { timeout: 5_000 });
    await expect(thread).toContainText(
      "The text this comment was on was deleted or changed.",
    );
    await thread.getByText("Will detach", { exact: true }).click();
    const reattach = thread.getByRole("button", {
      name: "Re-attach to selection",
    });
    await expect(reattach).toBeDisabled();
    await expect(reattach).toHaveAttribute(
      "title",
      "Select text, then re-attach.",
    );
    await selectText(page, "Third paragraph");
    await expect(reattach).toBeEnabled();
    await reattach.click();
    await expect(page.locator(".comment-range")).toHaveText("Third paragraph");
    await expect(thread).not.toContainText("Detached");
  });

  test("a view link reads comments and can't write them", async ({
    page,
    browser,
  }) => {
    const docId = `comments-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await openWithComments(page, DOC, docId);
    await addComment(page, "desktop app", "For readers");
    const other = await browser.newContext({
      viewport: { width: 1680, height: 900 },
    });
    const viewer = await other.newPage();
    await viewer.addInitScript(() => {
      window.__COMMENTS_TEST = "view";
    });
    const viewerEditor = new EditorPage(viewer);
    await viewerEditor.goto(docId);
    await viewerEditor.waitForSync();
    await viewer.waitForFunction(() => window.__comments !== undefined);
    await viewer.evaluate(() => window.__comments?.ready());
    await expect(viewer.locator(".comment-range")).toHaveText("desktop app");
    await palette(viewer, "Comments");
    const panel = viewer.locator(PANEL);
    await expect(panel).toContainText(
      "You can read this document and its comments. Ask for an edit link to comment.",
    );
    const thread = panel
      .locator("[data-comment-card]")
      .filter({ hasText: "For readers" });
    await expect(thread).toBeVisible();
    await expect(thread.getByRole("button", { name: "Resolve" })).toHaveCount(
      0,
    );
    await expect(thread.getByRole("textbox")).toHaveCount(0);
    // The viewer wrote nothing to the comments map (§6.2, §10).
    await clickCard(viewer, "For readers");
    expect(
      await viewer.evaluate(() => window.__comments?.localCommentWrites()),
    ).toBe(0);
    await other.close();
  });

  test("a full document refuses the 301st thread", async ({ page }) => {
    test.setTimeout(90_000);
    const content: JSONContent = {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Full" }],
        },
        ...Array.from({ length: 301 }, (_, n) => paragraph(`Line ${n} words`)),
      ],
    };
    await openWithComments(page, content);
    expect(await page.evaluate(() => window.__comments?.seed(300))).toBe(300);
    await selectText(page, "Line 300 words");
    await paletteComment(page);
    const field = page.getByRole("textbox", { name: "Add a comment…" });
    await field.fill("One more");
    await field.press("ControlOrMeta+Enter");
    await expect(
      page.getByText(
        "This document has 300 comments, the most it can hold. Delete resolved comments to add more.",
      ),
    ).toBeVisible();
  });
});

test.describe("comments UI: highlights near the viewport (P4.10 perf)", () => {
  test.use({ viewport: { width: 1680, height: 900 } });

  const longDoc: JSONContent = {
    type: "doc",
    content: [
      {
        type: "heading",
        attrs: { level: 1 },
        content: [{ type: "text", text: "Long" }],
      },
      ...Array.from({ length: 80 }, (_, n) =>
        paragraph(`Line ${String(n).padStart(2, "0")} with some words in it.`),
      ),
    ],
  };

  test("draws only nearby highlights, follows a scroll jump, and draws a focused thread at once", async ({
    page,
  }) => {
    await openWithComments(page, longDoc);
    expect(await page.evaluate(() => window.__comments?.seed(80))).toBe(80);
    const ranges = page.locator(".comment-range");
    await expect(ranges.first()).toBeVisible();
    const drawn = await ranges.count();
    expect(drawn).toBeGreaterThan(0);
    expect(drawn).toBeLessThan(80);
    await expect(
      page.locator(".comment-range", { hasText: "Line " }).last(),
    ).not.toContainText("79");

    // A jump to the end draws the highlights there.
    await page
      .locator(".document-editor-wrapper")
      .evaluate((pane) => pane.scrollTo({ top: pane.scrollHeight }));
    const lastLine = page.locator(".tiptap p", { hasText: "Line 79" });
    await expect(lastLine.locator(".comment-range")).toHaveCount(1);

    // Back to the top; then a thread far down, focused from the panel,
    // is drawn (active) before anyone scrolls to it.
    await page
      .locator(".document-editor-wrapper")
      .evaluate((pane) => pane.scrollTo({ top: 0 }));
    await expect(lastLine.locator(".comment-range")).toHaveCount(0);
    await page.locator("[data-comments-count]").click();
    const far = page.locator(PANEL).locator("[data-comment-card]").last();
    const tid = await far.getAttribute("data-comment-card");
    await far.focus();
    await expect(
      page.locator(`.comment-range--active[data-comment-thread="${tid}"]`),
    ).toHaveCount(1);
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
      // Post through the hook's store, as another device would.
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

  test("the 💬 cell adds a comment; reply and resolve in the sheet (M26)", async ({
    page,
  }) => {
    await openWithComments(page);
    await selectText(page, "desktop app");
    const cell = page.locator(
      '[data-surface="phone"][data-action-id="comment.add"]',
    );
    await expect(cell).toBeVisible();
    // The row's count button stays off the phone bar.
    await expect(page.locator("[data-comments-count]")).toHaveCount(0);
    // 🖌 gave its cell to 💬 (phones design §5.5).
    await expect(
      page.locator('[data-surface="phone"][data-action-id="repeat.copy"]'),
    ).toHaveCount(0);
    await cell.tap();
    const panel = page.locator(PANEL);
    await expect(panel).toBeVisible();
    const field = page.getByRole("textbox", { name: "Add a comment…" });
    await expect(field).toBeFocused();
    await field.fill("From my phone");
    await panel.getByRole("button", { name: "Comment", exact: true }).tap();
    const thread = card(page, "From my phone");
    await expect(thread).toBeVisible();
    await expect(page.locator(".comment-range")).toHaveText("desktop app");

    await thread.getByText("From my phone", { exact: true }).tap();
    const reply = thread.getByRole("textbox", { name: "Reply…" });
    await reply.fill("And a reply");
    await thread.getByRole("button", { name: "Reply", exact: true }).tap();
    await expect(thread).toContainText("And a reply");
    await thread.getByRole("button", { name: "Resolve" }).tap();
    await expect(page.locator(".comment-range")).toHaveCount(0);
  });

  test("arm Paint format in the Aa sheet, select, and apply from its cell (#365)", async ({
    page,
  }) => {
    await openWithComments(page);
    // Bold "desktop app", the format to copy.
    await page.evaluate(() => {
      const editor = window.__tiptap_editor;
      if (!editor) throw new Error("no editor");
      let from = -1;
      editor.state.doc.descendants((node, pos) => {
        if (from === -1 && node.isText && node.text?.includes("desktop app"))
          from = pos + (node.text?.indexOf("desktop app") ?? 0);
      });
      editor
        .chain()
        .focus()
        .setTextSelection({ from, to: from + 11 })
        .setBold()
        .run();
    });
    await page.getByRole("button", { name: "Back to all tools" }).tap();
    await page.getByRole("button", { name: "Text format" }).tap();
    await page
      .getByRole("region", { name: "Selection" })
      .locator('[data-action-id="repeat.copy"]')
      .tap();
    // Select once the sheet has closed, as a person does: a sheet that
    // unmounted with focus inside once left the bar thinking it held
    // focus, so it never swapped to the selection cells.
    await expect(page.locator("[data-format-sheet]")).toHaveCount(0);
    // Armed: selecting other text keeps the brush in its cell, not 💬.
    await selectText(page, "some words");
    const brush = page.locator(
      '[data-surface="phone"][data-action-id="repeat.copy"]',
    );
    await expect(brush).toBeVisible();
    await expect(
      page.locator('[data-surface="phone"][data-action-id="comment.add"]'),
    ).toHaveCount(0);
    await brush.tap();
    await expect(
      page.locator(".tiptap strong", { hasText: "some words" }),
    ).toHaveCount(1);
    // Disarmed after painting: the next selection shows 💬 again.
    await selectText(page, "Third paragraph");
    await expect(
      page.locator('[data-surface="phone"][data-action-id="comment.add"]'),
    ).toBeVisible();
  });

  test("Paint format moves to the Aa sheet where 💬 took its cell (M26)", async ({
    page,
  }) => {
    await openWithComments(page);
    await selectText(page, "desktop app");
    await page.getByRole("button", { name: "Back to all tools" }).tap();
    await page.getByRole("button", { name: "Text format" }).tap();
    const section = page.getByRole("region", { name: "Selection" });
    await expect(
      section.locator('[data-action-id="repeat.copy"]'),
    ).toBeVisible();
  });
});

test.describe("comments UI: touch tablets (M26)", () => {
  test.use({ viewport: { width: 820, height: 1180 }, hasTouch: true });

  test("the count button becomes Comment with a selection", async ({
    page,
  }) => {
    await openWithComments(page);
    expect(
      await page.evaluate(() => matchMedia("(pointer: coarse)").matches),
    ).toBe(true);
    const button = page.locator("[data-comments-count]");
    // No threads and no selection: no button.
    await expect(button).toHaveCount(0);
    await selectText(page, "some words");
    await expect(button).toHaveText("Comment");
    // A 44 px target on touch.
    const box = await button.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThanOrEqual(44);
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    await button.tap();
    const field = page.getByRole("textbox", { name: "Add a comment…" });
    await expect(field).toBeFocused();
    await field.fill("From a tablet");
    await page.keyboard.press("ControlOrMeta+Enter");
    await expect(card(page, "From a tablet")).toBeVisible();
    // With no selection it is the count again.
    await page.evaluate(() =>
      window.__tiptap_editor?.commands.setTextSelection(3),
    );
    await expect(button).toHaveText("1");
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

    test(`count, tabs, Resolved and hidden (${theme})`, async ({ page }) => {
      test.setTimeout(120_000);
      const dir = "docs/design/feat-comments-rail-and-panel";
      await setTheme(page, theme);
      await page.setViewportSize({ width: 1440, height: 900 });
      await openWithComments(page);
      await addComment(page, "desktop app", "Is this true on Windows too?");
      await addComment(page, "some words", "Which words?");
      await addComment(page, "Third paragraph", "Shorten this.");
      // At 1440 px with the outline docked the drafts open in the panel,
      // which stays open after posting.
      const panel = page.locator(PANEL);
      if (!(await panel.isVisible())) {
        await page.locator("[data-comments-count]").click();
      }
      await panel
        .locator("[data-comment-card]")
        .filter({ hasText: "Shorten this." })
        .getByRole("button", { name: "Resolve" })
        .click();
      await settle(page);
      await page.screenshot({ path: `${dir}/panel-open-tab-${theme}.png` });
      await panel.getByRole("tab", { name: /Resolved/ }).click();
      await settle(page);
      await page.screenshot({ path: `${dir}/panel-resolved-tab-${theme}.png` });
      await page.setViewportSize({ width: 390, height: 844 });
      await settle(page);
      await page.screenshot({ path: `${dir}/phone-resolved-tab-${theme}.png` });
      await page.setViewportSize({ width: 1440, height: 900 });
      await panel.locator("[data-comments-hide]").click();
      await panel.getByRole("button", { name: "Close comments" }).click();
      await settle(page);
      await page.screenshot({ path: `${dir}/hidden-${theme}.png` });
    });
  }
});

test.describe("comments in shares: design screenshots (P4.11)", () => {
  test.skip(
    process.env.COMMENTS_SCREENSHOTS !== "1",
    "design evidence: COMMENTS_SCREENSHOTS=1 writes docs/design screenshots",
  );

  for (const theme of ["light", "dark"] as const) {
    test(`the New dot on the rail and in the phone sheet (${theme})`, async ({
      page,
      browser,
    }) => {
      test.setTimeout(120_000);
      const dir = "docs/design/feat-p4-11-comments-in-shares";
      const docId = `comments-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      await setTheme(page, theme);
      await page.addInitScript(() => {
        window.__COMMENTS_SEEN = true;
      });
      await page.setViewportSize({ width: 390, height: 844 });
      await openWithComments(page, DOC, docId);
      const other = await browser.newContext({
        viewport: { width: 1680, height: 900 },
      });
      const peer = await other.newPage();
      await openWithComments(peer, null, docId);
      await addComment(peer, "desktop app", "Is this true on Windows too?");
      await addComment(peer, "Third paragraph", "Shorten this.");
      await expect(page.locator(".comment-range")).toHaveCount(2);
      await palette(page, "Comments");
      await expect(page.locator(PANEL)).toBeVisible();
      // The panel opens on the first thread, which counts as opened; the
      // second is still New.
      await expect(card(page, "Shorten this.")).toHaveAttribute(
        "data-new",
        "true",
      );
      await page.screenshot({ path: `${dir}/phone-sheet-new-${theme}.png` });
      await page.keyboard.press("Escape");

      await page.setViewportSize({ width: 1680, height: 900 });
      await addComment(peer, "some words", "Which words?");
      const fresh = card(page, "Which words?");
      await expect(fresh).toHaveAttribute("data-new", "true");
      await page.screenshot({ path: `${dir}/rail-new-${theme}.png` });
      await other.close();
    });
  }
});

test.describe("comments on phones and tablets: design screenshots (M26)", () => {
  test.skip(
    process.env.COMMENTS_SCREENSHOTS !== "1",
    "design evidence: COMMENTS_SCREENSHOTS=1 writes docs/design screenshots",
  );
  test.use({ hasTouch: true });
  const dir = "docs/design/feat-m26-phone-comments";

  for (const theme of ["light", "dark"] as const) {
    test(`the 💬 cell and the draft sheet (${theme})`, async ({ page }) => {
      await setTheme(page, theme);
      await page.setViewportSize({ width: 390, height: 844 });
      await openWithComments(page);
      await selectText(page, "desktop app");
      const cell = page.locator(
        '[data-surface="phone"][data-action-id="comment.add"]',
      );
      await expect(cell).toBeVisible();
      await settle(page);
      await page.screenshot({ path: `${dir}/phone-comment-cell-${theme}.png` });
      await cell.tap();
      await expect(
        page.getByRole("textbox", { name: "Add a comment…" }),
      ).toBeFocused();
      await settle(page);
      await page.screenshot({ path: `${dir}/phone-draft-sheet-${theme}.png` });
    });

    test(`Paint format in the Aa sheet (${theme})`, async ({ page }) => {
      await setTheme(page, theme);
      await page.setViewportSize({ width: 390, height: 844 });
      await openWithComments(page);
      await selectText(page, "some words");
      await page.getByRole("button", { name: "Back to all tools" }).tap();
      await page.getByRole("button", { name: "Text format" }).tap();
      const section = page.getByRole("region", { name: "Selection" });
      await section.scrollIntoViewIfNeeded();
      await settle(page);
      await page.screenshot({ path: `${dir}/phone-aa-selection-${theme}.png` });
    });

    test(`the tablet Comment button (${theme})`, async ({ page }) => {
      await setTheme(page, theme);
      await page.setViewportSize({ width: 820, height: 1180 });
      await openWithComments(page);
      await selectText(page, "Third paragraph");
      await expect(page.locator("[data-comments-count]")).toHaveText("Comment");
      await settle(page);
      await page.screenshot({
        path: `${dir}/tablet-comment-button-${theme}.png`,
      });
    });
  }
});
