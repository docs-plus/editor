import { describe, expect, it } from "bun:test";

import type { JSONContent } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";

import { getHeadlessSchema } from "@/lib/headless/headless-schema";
import { getMarkdownManager } from "@/lib/headless/markdown";
import { importMarkdown } from "@/lib/headless/markdown-import";
import { markdownPasteSlice } from "@/lib/markdown/parse";

/**
 * Markdown import keeps relative links as written (search-linking §4.9):
 * `[t](Other.md)` is never promoted to `https://Other.md`, and
 * `[t](./Other.md)` never loses its target. Paste is unchanged.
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

  it("writes a reference link inline, keeping its target", () => {
    const { doc } = importMarkdown(
      "# Title\n\nSee [the plan][p].\n\n[p]: Other.md\n",
    );
    expect(doc.content?.[1]?.content).toEqual([
      { type: "text", text: "See [the plan](Other.md)." },
    ]);
  });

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

describe("Markdown paste is unchanged (the paste worker's manager)", () => {
  const pasted = (text: string) => {
    const slice = markdownPasteSlice(
      getMarkdownManager(),
      getHeadlessSchema(),
      text,
      {
        Fragment,
        Slice,
      },
    );
    const hrefs: string[] = [];
    slice?.content.descendants((node) => {
      for (const mark of node.marks) {
        if (mark.type.name === "hyperlink") hrefs.push(String(mark.attrs.href));
      }
    });
    return hrefs;
  };

  it("still links a bare domain and a relative path as the package does", () => {
    expect(pasted("See [site](example.com) and **bold**")).toEqual([
      "https://example.com",
    ]);
    expect(pasted("See [doc](Other.md) and **bold**")).toEqual([
      "https://Other.md",
    ]);
  });
});
