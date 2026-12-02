/**
 * #382: a collaborator's caret moving between a click and its
 * `selectionchange` must not drop the click. Two browsers on one document:
 * A's caret sits at the end, A clicks into the second paragraph, and B's
 * caret moves before A's page gets round to `selectionchange`.
 *
 * The busy page is made deterministic: A holds `selectionchange` back
 * (a capture listener on `window`, which sees the event before
 * ProseMirror's listener on `document`) until B's caret has been redrawn
 * in A, then lets it through. Before the fix the redraw wrote A's old
 * selection back over the click and the typing went to the end.
 */
import { type Browser, expect, type Page, test } from "@playwright/test";

import { EditorPage } from "./helpers/editor-page";

test.describe.configure({ retries: 1 });
test.setTimeout(120_000);

async function open(browser: Browser, docId: string, who: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.addInitScript(
    ({ token, user }) => {
      (window as { __HOCUS_TOKEN?: string }).__HOCUS_TOKEN = token;
      localStorage.setItem("tinydocy-user", JSON.stringify(user));
    },
    {
      token: `${who}-${docId}`,
      user: { name: who === "a" ? "Ana" : "Bea", color: "#64B5F6" },
    },
  );
  const editor = new EditorPage(page);
  await editor.goto(docId);
  await editor.waitForSync();
  return { context, page };
}

/** Puts this page's caret into paragraph `index`, `offset` characters in. */
const caretInParagraph = (page: Page, index: number, offset: number) =>
  page.evaluate(
    ({ index, offset }) => {
      const editor = window.__tiptap_editor;
      if (!editor) throw new Error("no editor");
      let seen = 0;
      let at = -1;
      editor.state.doc.descendants((node, pos) => {
        if (at >= 0) return false;
        if (node.type.name !== "paragraph") return true;
        if (seen++ === index) at = pos + 1 + offset;
        return false;
      });
      editor.chain().focus().setTextSelection(at).run();
    },
    { index, offset },
  );

/** The paragraph text (and offset) ProseMirror's selection head is in. */
const stateCaret = (page: Page) =>
  page.evaluate(() => {
    const $head = window.__tiptap_editor?.state.selection.$head;
    return { text: $head?.parent.textContent, offset: $head?.parentOffset };
  });

/** Index of the paragraph that holds a collaborator's caret, or -1. */
const remoteCaretParagraph = (page: Page) =>
  page.evaluate(() => {
    const caret = document.querySelector(".collaboration-carets__caret");
    const paragraph = caret?.closest(".tiptap p");
    return paragraph
      ? [...document.querySelectorAll(".tiptap p")].indexOf(paragraph)
      : -1;
  });

test("a collaborator's caret moving right after a click keeps the click", async ({
  browser,
}) => {
  const docId = `caret-click-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const a = await open(browser, docId, "a");
  const b = await open(browser, docId, "b");
  try {
    await a.page.evaluate(() => {
      const editor = window.__tiptap_editor;
      if (!editor) throw new Error("no editor");
      editor
        .chain()
        .focus("end")
        .insertContent("<p>first paragraph</p><p>second paragraph</p>")
        .insertContent("<p>third paragraph</p><p>last paragraph</p>")
        .run();
    });
    const paragraphsInB = b.page.locator(".tiptap p");
    await expect(
      paragraphsInB.filter({ hasText: "last paragraph" }),
    ).toHaveCount(1, { timeout: 15_000 });

    // B's caret in the first paragraph, drawn in A.
    await caretInParagraph(b.page, 0, 2);
    await expect.poll(() => remoteCaretParagraph(a.page)).toBe(0);

    // A's caret at the end of the document.
    await a.page.evaluate(() => window.__tiptap_editor?.commands.focus("end"));
    expect(await stateCaret(a.page)).toEqual({
      text: "last paragraph",
      offset: "last paragraph".length,
    });

    // A's page is busy: `selectionchange` waits.
    await a.page.evaluate(() => {
      const hold = (event: Event) => event.stopImmediatePropagation();
      window.addEventListener("selectionchange", hold, true);
      (
        window as { __releaseSelectionChange?: () => void }
      ).__releaseSelectionChange = () => {
        window.removeEventListener("selectionchange", hold, true);
        document.dispatchEvent(new Event("selectionchange"));
      };
    });

    // A clicks at the start of "second paragraph": the browser moves the
    // DOM selection there at once.
    await a.page
      .locator(".tiptap p", { hasText: "second paragraph" })
      .click({ position: { x: 2, y: 8 } });
    expect(
      await a.page.evaluate(
        () => window.getSelection()?.anchorNode?.parentElement?.textContent,
      ),
    ).toBe("second paragraph");

    // B's caret moves to the third paragraph; A redraws it.
    await caretInParagraph(b.page, 2, 3);
    await expect.poll(() => remoteCaretParagraph(a.page)).toBe(2);

    // The late `selectionchange`, then A types.
    await a.page.evaluate(() =>
      (
        window as { __releaseSelectionChange?: () => void }
      ).__releaseSelectionChange?.(),
    );
    expect((await stateCaret(a.page)).text).toBe("second paragraph");
    await a.page.keyboard.type("X");
    await expect(
      a.page.locator(".tiptap p", { hasText: "second paragraph" }),
    ).toHaveText("Xsecond paragraph");
    await expect(
      a.page.locator(".tiptap p", { hasText: "last paragraph" }),
    ).toHaveText("last paragraph");
  } finally {
    await a.context.close();
    await b.context.close();
  }
});
