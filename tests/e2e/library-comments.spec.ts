/**
 * Comments in My documents (comments design §6.3, D39): a library document
 * takes comments as a Local desktop document does, its owner managing every
 * thread, and they are kept in the document across a reload. The sandbox
 * and the Playground still offer none.
 *
 * Needs `next dev` with `NEXT_PUBLIC_LIBRARY=1` and `NEXT_PUBLIC_COMMENTS=on`
 * (CI's e2e env sets both; skipped otherwise). `LIBRARY_COMMENTS_SHOTS=<dir>`
 * saves light and dark screenshots.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { expect, type Page, test } from "@playwright/test";

import { EditorPage } from "./helpers/editor-page";
import { openPalette } from "./helpers/palette";

test.skip(
  process.env.NEXT_PUBLIC_COMMENTS !== "on",
  "needs next dev with NEXT_PUBLIC_COMMENTS=on",
);

// Wide enough for the rail beside the docked outline (§11.2).
test.use({ viewport: { width: 1680, height: 900 } });

const sidebar = (page: Page) =>
  page.getByRole("navigation", { name: "My documents" });
const tree = (page: Page) => page.getByRole("tree", { name: "Library" });
const libraryEditor = (page: Page) => page.locator(".lw-doc .ProseMirror");
const card = (page: Page, text: string) =>
  page.locator("[data-comment-card]").filter({ hasText: text });
const PANEL = "[data-comments-panel]";

/** Selects the first occurrence of `text` in the document, focused. */
async function selectText(page: Page, text: string) {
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
    if (from === -1) throw new Error(`no text "${needle}"`);
    editor
      .chain()
      .focus()
      .setTextSelection({ from, to: from + needle.length })
      .run();
  }, text);
}

const bubble = (page: Page) => page.locator("[data-smart-bubble]");
const bubbleComment = (page: Page) =>
  bubble(page).locator('[data-action-id="comment.add"]');

test("a library document takes comments: add, reply, resolve, kept on reload", async ({
  page,
}) => {
  await page.goto("/library");
  await expect(sidebar(page)).toBeVisible({ timeout: 30_000 });
  await sidebar(page)
    .getByRole("button", { name: "New Document", exact: true })
    .click();
  await expect(libraryEditor(page)).toBeVisible({ timeout: 30_000 });
  await libraryEditor(page).locator("h1").first().click();
  await page.keyboard.type("Reading notes");
  await page.keyboard.press("Enter");
  await page.keyboard.type("A sentence worth a comment, and more after it.");
  await expect(
    tree(page).getByRole("treeitem", { name: "Reading notes", exact: true }),
  ).toBeVisible();
  // Mounted once the lineage is read, as the owner.
  await expect(
    page.locator('.lw-doc .document-editor-wrapper[data-can-comment="true"]'),
  ).toBeAttached({ timeout: 15_000 });

  await selectText(page, "worth a comment");
  await bubbleComment(page).click();
  const field = page.getByRole("textbox", { name: "Add a comment…" });
  await expect(field).toBeFocused();
  await field.fill("Is this the right word?");
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(field).toHaveCount(0);
  const thread = card(page, "Is this the right word?");
  await expect(thread).toBeVisible();
  await expect(page.locator(".comment-range")).toHaveText("worth a comment");

  await thread.getByText("Is this the right word?", { exact: true }).click();
  const reply = thread.getByRole("textbox", { name: "Reply…" });
  await reply.fill("Yes, keep it.");
  await reply.press("ControlOrMeta+Enter");
  await expect(thread).toContainText("Yes, keep it.");

  const shots = process.env.LIBRARY_COMMENTS_SHOTS;
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(shots, "library-comments-light.png") });
    await page.getByRole("button", { name: "Switch to dark mode" }).click();
    await page.mouse.move(0, 0);
    await page.screenshot({ path: join(shots, "library-comments-dark.png") });
    await page.getByRole("button", { name: "Switch to light mode" }).click();
  }

  await thread.getByRole("button", { name: "Resolve" }).click();
  await expect(page.locator("[data-comment-pill]")).toContainText("Resolved.");
  await expect(page.locator(".comment-range")).toHaveCount(0);

  // The thread is in the document's own Yjs, saved in this browser.
  await page.reload();
  await expect(sidebar(page)).toBeVisible({ timeout: 30_000 });
  if (!(await libraryEditor(page).isVisible())) {
    await tree(page)
      .getByRole("treeitem", { name: "Reading notes", exact: true })
      .click();
  }
  await expect(libraryEditor(page)).toContainText("worth a comment", {
    timeout: 30_000,
  });
  await expect(
    page.locator('.lw-doc .document-editor-wrapper[data-can-comment="true"]'),
  ).toBeAttached({ timeout: 15_000 });
  // No open thread, so no count button: the palette's Comments opens the
  // panel.
  await libraryEditor(page).locator("p").first().click();
  await openPalette(page);
  await page.keyboard.type("Comments");
  await page
    .locator("[data-command-palette]")
    .getByRole("option", { name: /^Comments/ })
    .first()
    .click();
  const panel = page.locator(PANEL);
  await expect(panel.getByRole("tab", { name: "Resolved (1)" })).toBeVisible();
  await panel.getByRole("tab", { name: "Resolved (1)" }).click();
  const resolved = panel
    .locator("[data-comment-card]")
    .filter({ hasText: "Is this the right word?" });
  await expect(resolved).toContainText("Yes, keep it.");
  // The same author id after the reload: the messages are still this
  // browser's own to edit.
  await expect(resolved.getByRole("button", { name: "Edit" })).toHaveCount(2);
  await resolved.getByRole("button", { name: "Reopen" }).click();
  await expect(page.locator(".comment-range")).toHaveText("worth a comment");
});

for (const docId of [undefined, "playground"] as const) {
  test(`the ${docId ?? "sandbox"} document offers no comments`, async ({
    page,
  }) => {
    const editor = new EditorPage(page);
    await editor.goto(docId);
    if (docId !== "playground") await editor.waitForSync();
    const body = page.locator(".tiptap").first();
    await body.click();
    await page.keyboard.press("ControlOrMeta+End");
    await page.keyboard.press("Enter");
    await page.keyboard.type("Nothing to discuss here.");
    await selectText(page, "Nothing to discuss");
    await expect(bubble(page)).toBeVisible();
    await expect(bubbleComment(page)).toHaveCount(0);
    await expect(page.locator(".document-editor-wrapper")).not.toHaveAttribute(
      "data-can-comment",
      /.*/,
    );
    await expect(page.locator("[data-comments-count]")).toHaveCount(0);
  });
}
