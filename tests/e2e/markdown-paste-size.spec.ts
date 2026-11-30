/**
 * Markdown paste on the main thread (details spec E2, P2.12): Tiptap's
 * Markdown tokenizers are quadratic on runs of unmatched delimiters (on
 * `main`, 24 KB of `"*a "` took the rule 4.6 s in Chromium, and the
 * 256 KiB cap allowed minutes), so the rule declines text that would keep
 * the parser busy (`markdownParseCost`, `MARKDOWN_PASTE_MAX_CHARS`) and it
 * pastes as plain text. Ordinary Markdown still pastes formatted.
 *
 * The rule is timed through `clipboardTextParser`, as ProseMirror calls
 * it. A whole paste is timed only at a small size: the plain-text path's
 * own mark paste rules (Tiptap's, not this rule) are also slow on these
 * inputs, a separate issue.
 */
import { expect, type Page, test } from "@playwright/test";

import { EditorPage } from "./helpers/editor-page";

const DOC = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: "Paste" }],
    },
    { type: "paragraph" },
  ],
};

/** Pastes `text` as plain text; resolves with the paste's duration in ms. */
const pasteText = (page: Page, value: string) =>
  page.evaluate((text) => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("editor missing");
    editor.commands.focus("end");
    const data = new DataTransfer();
    data.setData("text/plain", text);
    const started = performance.now();
    editor.view.dom.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
    return performance.now() - started;
  }, value);

const marksIn = (page: Page) =>
  page.evaluate(() => {
    const names = new Set<string>();
    window.__tiptap_editor?.state.doc.descendants((node) => {
      for (const mark of node.marks) names.add(mark.type.name);
    });
    return [...names].sort();
  });

const reset = (page: Page) =>
  page.evaluate((content) => {
    window.__tiptap_editor
      ?.chain()
      .setMeta("addToHistory", false)
      .setContent(content)
      .run();
  }, DOC);

async function open(page: Page) {
  const editorPage = new EditorPage(page);
  await editorPage.goto();
  await editorPage.waitForSync();
  await reset(page);
  // The rule's chunk loads when the browser is first idle after sync.
  await expect
    .poll(async () => {
      await reset(page);
      await pasteText(page, "**warm**");
      return marksIn(page);
    })
    .toContain("bold");
  await reset(page);
}

/** Calls the editor's `clipboardTextParser` as a paste would. */
const runRule = (page: Page, value: string) =>
  page.evaluate((text) => {
    const editor = window.__tiptap_editor;
    if (!editor) throw new Error("editor missing");
    const parser = editor.view.someProp("clipboardTextParser");
    if (!parser) throw new Error("no clipboardTextParser");
    const started = performance.now();
    const slice = parser(
      text,
      editor.state.selection.$from,
      false,
      editor.view,
    );
    return { ms: performance.now() - started, markdown: Boolean(slice) };
  }, value);

const PATHOLOGICAL: [string, (n: number) => string][] = [
  ["unmatched *", (n) => `**b** ${"*a ".repeat(n)}`],
  ["unmatched **", (n) => `**b** ${"**a ".repeat(n)}`],
  ["unmatched _", (n) => `**b** ${"_a ".repeat(n)}`],
  ["unmatched ~~", (n) => `**b** ${"~~a ".repeat(n)}`],
  ["unmatched `", (n) => `**b** ${"`a ".repeat(n)}`],
  ["unclosed links", (n) => `**b** ${"[a](".repeat(n)}`],
  [
    "quoted lines",
    (n) => `**b**\n\n${"> *a *a *a *a *a *a *a *a *a *a\n".repeat(n)}`,
  ],
  [
    "nested quotes",
    (n) => `**b**\n\n${"> > *a *a *a *a *a *a *a *a *a *a\n".repeat(n)}`,
  ],
  [
    "indented quotes",
    (n) => `**b**\n\n${"  > *a *a *a *a *a *a *a *a *a *a\n".repeat(n)}`,
  ],
  [
    "pipe lines, no table",
    (n) => `**b**\n\n${"| *a *a *a *a *a *a *a *a *a *a\n".repeat(n)}`,
  ],
  ["www.", (n) => `**b** ${"www.a ".repeat(n)}`],
  ["http://", (n) => `**b** ${"http://a ".repeat(n)}`],
  ["heading", (n) => `**b**\n\n# ${"*a ".repeat(n)}`],
];

test.describe("Markdown paste size guard", () => {
  test("the rule declines pathological Markdown at once, up to the size cap", async ({
    page,
  }) => {
    await open(page);
    for (const [name, make] of PATHOLOGICAL) {
      // Just under 64 KiB: the largest text the rule would parse.
      const text = make(15_000).slice(0, 64 * 1024 - 1);
      const { ms, markdown } = await runRule(page, text);
      expect(markdown, name).toBe(false);
      expect(ms, name).toBeLessThan(100);
    }
  });

  test("a small pathological paste goes the plain-text way and finishes", async ({
    page,
  }) => {
    await open(page);
    const text = `**b** ${"*a ".repeat(600)}`;
    expect((await runRule(page, text)).markdown).toBe(false);
    // The plain-text path (with Tiptap's own mark paste rules) runs instead.
    expect(await pasteText(page, text)).toBeLessThan(1_000);
    await expect(page.locator(".tiptap")).toContainText("a a a");
  });

  test("a formatted README still pastes as Markdown", async ({ page }) => {
    await open(page);
    const readme = (
      "## Section\n\nSome *emphasis* and **strong** text with `code` and " +
      "[a link](https://example.com).\n\n- one\n- **two**\n- three\n\n"
    ).repeat(60);
    const ms = await pasteText(page, readme);
    expect(await marksIn(page)).toEqual(
      expect.arrayContaining(["bold", "hyperlink", "inlineCode", "italic"]),
    );
    expect(ms).toBeLessThan(500);
  });
});
