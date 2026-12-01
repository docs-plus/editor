/**
 * The paste worker's answer (`decidePaste`, P2.12) on the headless
 * schema: a slice, plain text (`null`), or `main` for inline HTML, which
 * only the main thread's DOMParser reads as the editor does.
 */
import { describe, expect, it } from "bun:test";

import { getMarkdownManager } from "@/lib/headless/markdown";
import {
  MARKDOWN_PASTE_MAX_COST,
  MARKDOWN_PASTE_MAX_HTML_TOKENS,
  markdownParseCost,
} from "@/lib/markdown/parse";
import { decidePaste } from "@/lib/markdown/paste-decision";

/** `n` list items of three `<!-->` comments. */
const comments = (items: number) =>
  `<u>x</u>\n\n${"- x<!--><!--><!-->\n".repeat(items)}`;

describe("decidePaste", () => {
  it("converts Markdown without HTML in the worker", () => {
    const result = decidePaste("Some **bold** and `code`.");
    expect(result).toEqual(
      expect.objectContaining({ content: expect.any(Array) }),
    );
  });

  it("hands inline HTML to the main thread", () => {
    // `<u>` is the underline mark's own token; other tags are HTML.
    expect(decidePaste("Some <u>underlined</u> **bold** text.")).not.toBe(
      "main",
    );
    expect(decidePaste("Some <sup>1</sup> **bold** text.")).toBe("main");
  });

  it("finds inline HTML in table cells, header and body", () => {
    expect(decidePaste("| <sup>a</sup> | b |\n|---|---|\n| c | d |")).toBe(
      "main",
    );
    expect(decidePaste("| a | b |\n|---|---|\n| <sup>c</sup> | d |")).toBe(
      "main",
    );
  });

  it(`pastes more than ${MARKDOWN_PASTE_MAX_HTML_TOKENS} HTML tokens as plain text`, () => {
    // Under the cost cap, so only the exact count declines it: the main
    // thread reads each HTML token with a DOMParser (9,900 `<!-->` took
    // 177–227 ms there).
    const over = comments(400);
    expect(markdownParseCost(getMarkdownManager() as never, over)).toBeLessThan(
      MARKDOWN_PASTE_MAX_COST,
    );
    expect(decidePaste(over)).toBeNull();
    expect(decidePaste(comments(300))).toBe("main");
  });
});
