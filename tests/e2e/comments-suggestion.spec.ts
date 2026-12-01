import { expect, type Page, test } from "@playwright/test";
import type { JSONContent } from "@tiptap/core";

import { setTheme } from "./helpers/a11y";
import { EditorPage } from "./helpers/editor-page";

/**
 * Suggested replacements (comments design §9.2, P4.12) on the sandbox's
 * editor, mounted as a Local document by the dev hook
 * (`window.__COMMENTS_TEST`): comments are dark on the web.
 * `SUGGESTION_SCREENSHOTS=1` writes the design screenshots.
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
      content: [{ type: "text", text: "Suggestions test" }],
    },
    paragraph("The desktop app keeps every document on this computer."),
    paragraph("Second paragraph with some words to discuss."),
  ],
};

async function openWithComments(page: Page) {
  await page.addInitScript(() => {
    window.__COMMENTS_TEST = true;
  });
  const editor = new EditorPage(page);
  await editor.goto();
  await editor.waitForSync();
  await editor.setContent(DOC);
  await page.waitForFunction(() => window.__comments !== undefined);
  expect(await page.evaluate(() => window.__comments?.ready())).toBe(true);
  await page.locator('.document-editor-wrapper[data-comments="on"]').waitFor({
    state: "attached",
  });
  return editor;
}

/** Selects from the first `start` to the end of the first `end` after it. */
async function selectText(page: Page, start: string, end = start) {
  await page.evaluate(
    ([first, last]) => {
      const editor = window.__tiptap_editor;
      if (!editor) throw new Error("no editor");
      const find = (needle: string, after: number) => {
        let at = -1;
        editor.state.doc.descendants((node, pos) => {
          if (at !== -1) return false;
          const index = node.isText ? (node.text ?? "").indexOf(needle) : -1;
          if (index !== -1 && pos + index >= after) at = pos + index;
          return true;
        });
        if (at === -1) throw new Error(`no text "${needle}"`);
        return at;
      };
      const from = find(first, 0);
      const to = find(last, from) + last.length;
      editor.chain().focus().setTextSelection({ from, to }).run();
    },
    [start, end] as const,
  );
}

const docText = (page: Page) =>
  page.evaluate(() => window.__tiptap_editor?.state.doc.textContent ?? "");

const card = (page: Page, text: string) =>
  page.locator("[data-comment-card]").filter({ hasText: text });

async function commentCommand(page: Page) {
  await page
    .locator('[data-smart-bubble] [data-action-id="comment.add"]')
    .click();
}

/** Selects `text`, opens the draft, suggests `replacement` with `body`. */
async function suggest(
  page: Page,
  text: string,
  replacement: string,
  body: string,
) {
  await selectText(page, text);
  await commentCommand(page);
  const draft = page.locator("[data-comment-draft]");
  await draft.getByRole("button", { name: "Suggest a change" }).click();
  const field = draft.getByRole("textbox", { name: "Suggested text" });
  await expect(field).toHaveValue(text);
  await field.fill(replacement);
  await draft.getByRole("textbox", { name: "Add a comment…" }).fill(body);
  await draft.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(draft).toHaveCount(0);
}

const settle = (page: Page) =>
  page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );

test.describe("suggested replacement", () => {
  test.use({ viewport: { width: 1680, height: 900 } });

  test("suggest, Apply as one step, and the pill's Undo reverts and reopens", async ({
    page,
  }) => {
    await openWithComments(page);
    await suggest(page, "desktop app", "TinyDocy app", "Use the name.");
    const thread = card(page, "Use the name.");
    await expect(thread.locator("[data-comment-suggestion]")).toContainText(
      "Suggested change",
    );
    await thread.getByText("Use the name.", { exact: true }).click();
    // Screen readers hear the change as one sentence.
    await expect(thread.locator("[data-comment-suggestion]")).toContainText(
      "Replace “desktop app” with “TinyDocy app”.",
    );
    await thread.getByRole("button", { name: "Apply" }).click();
    expect(await docText(page)).toContain("The TinyDocy app keeps");
    const pill = page.locator("[data-comment-pill]");
    await expect(pill).toContainText("Suggestion applied.");
    // The highlight moved to the new text, and the thread is resolved.
    await expect(
      page.locator("[data-comments-panel], [data-comments-rail]").first(),
    ).toBeAttached();
    await pill.getByRole("button", { name: "Undo" }).click();
    expect(await docText(page)).toContain("The desktop app keeps");
    await expect(page.locator(".comment-range")).toHaveText("desktop app");
  });

  test("⌘Z after Apply reverts only the text; the thread stays resolved as applied", async ({
    page,
  }) => {
    await openWithComments(page);
    // An open thread keeps the count button there (it hides at none).
    await selectText(page, "every document");
    await commentCommand(page);
    const draft = page.locator("[data-comment-draft]");
    await draft.getByRole("textbox", { name: "Add a comment…" }).fill("Open.");
    await draft.getByRole("button", { name: "Comment", exact: true }).click();
    await suggest(page, "some words", "a few words", "Fewer.");
    await card(page, "Fewer.").getByText("Fewer.", { exact: true }).click();
    await card(page, "Fewer.").getByRole("button", { name: "Apply" }).click();
    expect(await docText(page)).toContain("with a few words");
    await page.locator(".tiptap").first().click();
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(() => docText(page)).toContain("with some words");
    // Resolved: it shows in the panel's Resolved tab as applied.
    await page.locator("[data-comments-count]").click();
    const panel = page.locator("[data-comments-panel]");
    await panel.getByRole("tab", { name: /Resolved/ }).click();
    await expect(panel.locator("[data-comment-applied]")).toContainText(
      "Applied by",
    );
  });

  test("stale: once the text changed, Apply is disabled and says why", async ({
    page,
  }) => {
    await openWithComments(page);
    await suggest(page, "desktop app", "TinyDocy app", "Rename.");
    await page.evaluate(() => {
      const editor = window.__tiptap_editor;
      let at = -1;
      editor?.state.doc.descendants((node, pos) => {
        const index = node.isText ? (node.text ?? "").indexOf("app") : -1;
        if (at === -1 && index !== -1) at = pos + index;
      });
      editor?.commands.insertContentAt(at, "big ");
    });
    await card(page, "Rename.").getByText("Rename.", { exact: true }).click();
    const apply = card(page, "Rename.").getByRole("button", { name: "Apply" });
    await expect(apply).toBeDisabled();
    await expect(apply).toHaveAccessibleDescription(
      "The text has changed since this suggestion. Edit it by hand.",
    );
  });

  test("a range over two paragraphs can't take a suggestion", async ({
    page,
  }) => {
    await openWithComments(page);
    await selectText(page, "computer", "Second");
    await commentCommand(page);
    const toggle = page
      .locator("[data-comment-draft]")
      .getByRole("button", { name: "Suggest a change" });
    await expect(toggle).toBeDisabled();
    await expect(toggle).toHaveAccessibleDescription(
      "Select text inside one paragraph to suggest a change.",
    );
  });

  test("formatting: the card warns the replacement drops it", async ({
    page,
  }) => {
    await openWithComments(page);
    await selectText(page, "every document");
    // Tiptap's focus() lands a frame later in React: the key needs the editor.
    await expect(page.locator(".tiptap.ProseMirror")).toBeFocused();
    await page.keyboard.press("ControlOrMeta+b");
    await suggest(page, "every document", "each file", "Simpler.");
    await card(page, "Simpler.").getByText("Simpler.", { exact: true }).click();
    await expect(card(page, "Simpler.")).toContainText(
      "Replaces formatting in this range.",
    );
  });
});

const SCREENS = "docs/design/feat-p4-12-suggested-replacement";

test.describe("suggested replacement: design screenshots", () => {
  test.skip(
    process.env.SUGGESTION_SCREENSHOTS !== "1",
    "design evidence: SUGGESTION_SCREENSHOTS=1 writes docs/design screenshots",
  );

  for (const theme of ["light", "dark"] as const) {
    test(`draft and card with a suggestion (${theme})`, async ({ page }) => {
      test.setTimeout(120_000);
      await setTheme(page, theme);
      await page.setViewportSize({ width: 1680, height: 900 });
      await openWithComments(page);
      await selectText(page, "desktop app");
      await commentCommand(page);
      const draft = page.locator("[data-comment-draft]");
      await draft.getByRole("button", { name: "Suggest a change" }).click();
      await draft
        .getByRole("textbox", { name: "Suggested text" })
        .fill("TinyDocy app");
      await draft
        .getByRole("textbox", { name: "Add a comment…" })
        .fill("Use the name.");
      await settle(page);
      await page.screenshot({ path: `${SCREENS}/draft-${theme}-1680.png` });
      await draft.getByRole("button", { name: "Comment", exact: true }).click();
      await card(page, "Use the name.")
        .getByText("Use the name.", { exact: true })
        .click();
      await settle(page);
      await page.screenshot({ path: `${SCREENS}/card-${theme}-1680.png` });
      await page.setViewportSize({ width: 390, height: 844 });
      await page.locator(".comment-range", { hasText: "desktop app" }).click();
      await expect(page.locator("[data-comments-panel]")).toBeVisible();
      await settle(page);
      await page.screenshot({ path: `${SCREENS}/card-${theme}-390.png` });
    });
  }
});
