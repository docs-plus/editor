import { describe, expect, it } from "bun:test";

import { jsonToYDoc } from "@/lib/headless/headless-schema";
import { exportMarkdown } from "@/lib/headless/markdown-export";

/** Single-document export keeps a document link's text, never its URL (§4.7, LK5). */
describe("Markdown export of document links", () => {
  it("writes document links as their text and keeps web links", () => {
    const ydoc = jsonToYDoc({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Notes" }],
        },
        {
          type: "paragraph",
          content: [
            {
              type: "text",
              text: "Q4 budget",
              marks: [
                { type: "bold" },
                {
                  type: "hyperlink",
                  attrs: {
                    href: "tinydocy:doc/0123456789abcdef0123456789abcdef",
                  },
                },
              ],
            },
            { type: "text", text: ", " },
            {
              type: "text",
              text: "Risks",
              marks: [
                {
                  type: "hyperlink",
                  attrs: {
                    href: "tinydocy:here#00000000-0000-4000-8000-000000000001",
                  },
                },
              ],
            },
            { type: "text", text: " and " },
            {
              type: "text",
              text: "the site",
              marks: [
                { type: "hyperlink", attrs: { href: "https://example.com" } },
              ],
            },
          ],
        },
      ],
    });
    const markdown = exportMarkdown(ydoc, { tags: [] });
    expect(markdown).not.toContain("tinydocy:");
    expect(markdown).toContain(
      "**Q4 budget**, Risks and [the site](https://example.com)",
    );
  });
});
