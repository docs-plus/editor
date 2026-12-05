/**
 * Paste rule budget: Tiptap's paste rules (bold, italic, strike, inline
 * code, highlight, links) convert each match with steps on one
 * transaction, so a plain-text paste cost matches²: 12 KB of `*a ` took
 * 1.8 s and 63 KB could crash the tab. `PasteRuleBudget` converts at most
 * `PASTE_RULE_MAX_MATCHES_PER_BLOCK` matches per textblock and
 * `PASTE_RULE_MAX_MATCHES` per paste; past them the rest stays as typed. Pastes here are plain (Shift held, as ⌘⇧V), so the
 * Markdown rule stays out of it and only the paste rules run.
 */
import { expect, type Page, test } from "@playwright/test";

import {
  PASTE_RULE_MAX_MATCHES,
  PASTE_RULE_MAX_MATCHES_PER_BLOCK,
} from "@/extensions/paste-rule-budget";
import { budget } from "@/tests/helpers/time-budget";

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
      // Gecko's ClipboardEvent constructor drops `clipboardData`
      // (helpers/clipboard-event.ts): attach it as an own property.
      const pasteEvent = new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(pasteEvent, "clipboardData", { value: data });
      editor.view.dom.dispatchEvent(pasteEvent);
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

  test("a block converts its first matches and keeps the rest as typed", async ({
    page,
  }) => {
    await openDoc(page);
    const extra = "`z` `z`";
    const result = await plainPaste(
      page,
      `${"`a` ".repeat(PASTE_RULE_MAX_MATCHES_PER_BLOCK)}${extra}`,
    );
    expect(result.marks.inlineCode).toBe(PASTE_RULE_MAX_MATCHES_PER_BLOCK);
    expect(result.text).toContain(` ${extra}`);
  });

  test("a multi-line paste up to the paste's cap converts every line", async ({
    page,
  }) => {
    await openDoc(page);
    const result = await plainPaste(
      page,
      "see https://example.com/page\n".repeat(PASTE_RULE_MAX_MATCHES),
    );
    expect(result.marks.hyperlink).toBe(PASTE_RULE_MAX_MATCHES);
    expect(result.ms).toBeLessThan(budget(200));
  });

  const shapes: Record<string, string> = {
    "italic after bold": `**b** ${fill("*a ", 64 * KB)}`,
    "inline code": fill("`a` ", 64 * KB),
    "every rule": fill("**b** *i* `c` ~~s~~ ==h== https://x.y/ ", 64 * KB),
  };

  for (const [name, text] of Object.entries(shapes)) {
    test(`64 KB of ${name} in one block lands in under 200 ms`, async ({
      page,
    }) => {
      await openDoc(page);
      const result = await plainPaste(page, text);
      // Converted matches lose their delimiters.
      expect(result.text.length).toBeGreaterThanOrEqual(
        text.length - 4 * PASTE_RULE_MAX_MATCHES_PER_BLOCK,
      );
      expect(result.ms).toBeLessThan(budget(200));
    });
  }

  // About 4,700 paragraphs at 64 KB: the paste alone (no rule converts
  // anything) takes ~280 ms in Chromium, so these measure what the rules
  // add. The paste's cap of conversions costs ~165 ms here on a developer
  // machine and grows linearly with the document's block count (each step
  // rebuilds the top level), where main was quadratic (seconds, or a crashed
  // tab). Shared runners vary several-fold in speed, so the check is the
  // growth from 32 KB to 64 KB (linear doubles it; a lost cap would make it
  // quadratic), plus a generous absolute bound.
  const lineShapes: Record<string, string> = {
    "inline code lines": "run `cmd` now\n",
    "every rule lines": "**b** *i* `c` ~~s~~ ==h== https://x.y/\n",
  };

  /**
   * What the paste rules add to a plain paste of `line` filled to `size`:
   * the fastest of three plain pastes from the fastest of three with the
   * rules. One of each measured noise: on a busy runner the plain paste
   * alone could take as long as the rules' one, and the 1 ms floor then
   * turned the growth ratio into the 64 KB time (#420's merge queue).
   */
  async function ruleCost(page: Page, line: string, size: number) {
    const text = fill(line, size);
    const plainText = text.replace(/[`*~=]|https:\/\//g, "");
    let plain = Number.POSITIVE_INFINITY;
    let result: PasteResult | undefined;
    for (let run = 0; run < 3; run += 1) {
      await openDoc(page);
      plain = Math.min(plain, (await plainPaste(page, plainText)).ms);
      await openDoc(page);
      const next = await plainPaste(page, text);
      if (!result || next.ms < result.ms) result = next;
    }
    if (!result) throw new Error("no paste measured");
    return { ms: Math.max(1, result.ms - plain), marks: result.marks };
  }

  for (const [name, line] of Object.entries(lineShapes)) {
    test(`64 KB of ${name}: the rules' cost grows linearly`, async ({
      page,
    }) => {
      // Twelve documents opened and pasted into (three of each kind, at
      // two sizes).
      test.setTimeout(150_000);
      const half = await ruleCost(page, line, 32 * KB);
      const full = await ruleCost(page, line, 64 * KB);
      expect(
        Object.values(full.marks).reduce((sum, count) => sum + count, 0),
      ).toBe(PASTE_RULE_MAX_MATCHES);
      // Linear in blocks: about 2×. Quadratic would be about 4× or more.
      expect(full.ms / half.ms).toBeLessThan(3);
      expect(full.ms).toBeLessThan(budget(600));
    });
  }
});
