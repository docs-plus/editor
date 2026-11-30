import { describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";

import { importMarkdown } from "@/lib/headless/markdown-import";

/**
 * Markdown import keeps relative links as written (search-linking §4.9):
 * `[t](Other.md)` is never promoted to `https://Other.md`.
 */
function paragraphOf(markdown: string): JSONContent[] {
  const { doc } = importMarkdown(`# Title\n\n${markdown}\n`);
  return doc.content?.[1]?.content ?? [];
}

describe("importMarkdown and relative links", () => {
  const relative = [
    "[budget](Other.md)",
    "[budget](Work/Q4%20budget.md#travel)",
    "[up](../Home.md)",
    "[here](./Notes.md)",
    "[section](#later)",
    "[site](example.com)",
  ];
  for (const source of relative) {
    it(`keeps ${source} as written`, () => {
      expect(paragraphOf(`See ${source}.`)).toEqual([
        { type: "text", text: `See ${source}.` },
      ]);
    });
  }

  it("still links absolute addresses", () => {
    expect(
      paragraphOf("[site](https://example.com) [mail](mailto:a@b.co)"),
    ).toEqual([
      {
        type: "text",
        text: "site",
        marks: [{ type: "hyperlink", attrs: { href: "https://example.com" } }],
      },
      { type: "text", text: " " },
      {
        type: "text",
        text: "mail",
        marks: [{ type: "hyperlink", attrs: { href: "mailto:a@b.co" } }],
      },
    ]);
  });

  it("keeps blanking unsafe schemes", () => {
    const [node] = paragraphOf("[x](javascript:alert(1))");
    expect(node.marks?.[0]?.attrs?.href ?? "").toBe("");
  });
});
