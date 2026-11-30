/**
 * Paste rule budget: Tiptap's paste rules (bold, italic, strike, inline
 * code, highlight, links) convert each match with steps on one
 * transaction, so a plain-text paste cost matches²: 12 KB of `*a ` took
 * 1.8 s and 63 KB could crash the tab. `PasteRuleBudget` converts at most
 * `PASTE_RULE_MAX_MATCHES` matches per paste; past that a rule keeps its
 * syntax as typed. Pastes here are plain (Shift held, as ⌘⇧V), so the
 * Markdown rule stays out of it and only the paste rules run.
 */
import { expect, type Page, test } from "@playwright/test";

import { PASTE_RULE_MAX_MATCHES } from "@/extensions/paste-rule-budget";

import { EditorPage } from "./helpers/editor-page";

const KB = 1024;

/** `text` repeated up to `size` characters. */
const fill = (text: string, size: number) =>
  text.repeat(Math.ceil(size / text.length)).slice(0, size);

async function openDoc(page: Page): Promise<void> {
  const editorPage = new EditorPage(page);
  await editorPage.goto();
  await editorPage.waitForSync();
  await page.evaluate(() => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("editor missing");
    editor.commands.focus("end");
  });
  await expect(page.locator(".tiptap")).toBeFocused();
}

interface PasteResult {
  ms: number;
  marks: Record<string, number>;
  text: string;
}

/**
 * Pastes `text` as plain text through a real paste event, with Shift held
 * (⌘⇧V), and returns how long the paste took and the marks it left.
 */
async function plainPaste(page: Page, value: string): Promise<PasteResult> {
  await page.keyboard.down("Shift");
  try {
    return await page.evaluate((text) => {
      const editor = window.__tiptap_editor;
      if (!editor) throw new Error("editor missing");
      const data = new DataTransfer();
      data.setData("text/plain", text);
      const start = performance.now();
      editor.view.dom.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        }),
      );
      const ms = performance.now() - start;
      const marks: Record<string, number> = {};
      editor.state.doc.descendants((node) => {
        for (const mark of node.marks) {
          marks[mark.type.name] = (marks[mark.type.name] ?? 0) + 1;
        }
      });
      return { ms, marks, text: editor.state.doc.textContent };
    }, value);
  } finally {
    await page.keyboard.up("Shift");
  }
}

test.describe("paste rule budget", () => {
  test("an ordinary plain paste still converts its formatting", async ({
    page,
  }) => {
    await openDoc(page);
    const result = await plainPaste(
      page,
      "a **bold** b *italic* c `code` d https://example.com",
    );
    expect(result.marks).toMatchObject({
      bold: 1,
      italic: 1,
      inlineCode: 1,
      hyperlink: 1,
    });
    expect(result.text).toContain("a bold b italic c code d");
  });

  test("a paste past the budget keeps its syntax as typed", async ({
    page,
  }) => {
    await openDoc(page);
    const text = "`a` ".repeat(PASTE_RULE_MAX_MATCHES + 1);
    const result = await plainPaste(page, text);
    expect(result.marks.inlineCode ?? 0).toBe(0);
    expect(result.text).toContain(text.trim());
  });

  const shapes: Record<string, string> = {
    "italic after bold": `**b** ${fill("*a ", 64 * KB)}`,
    "inline code": fill("`a` ", 64 * KB),
    "every rule": fill("**b** *i* `c` ~~s~~ ==h== https://x.y/ ", 64 * KB),
  };

  for (const [name, text] of Object.entries(shapes)) {
    test(`64 KB of ${name} lands in under 200 ms`, async ({ page }) => {
      await openDoc(page);
      const result = await plainPaste(page, text);
      expect(result.text.length).toBeGreaterThanOrEqual(text.length - 1000);
      expect(result.ms).toBeLessThan(200);
    });
  }
});
