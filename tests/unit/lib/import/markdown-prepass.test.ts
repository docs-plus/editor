/**
 * The Markdown pre-pass (IM1; onboarding §4.2): footnotes, highlights,
 * callouts, links between notes kept as text, image embeds, inline tags,
 * and nothing touched inside code.
 */
import { describe, expect, test } from "bun:test";

import type { JSONContent } from "@tiptap/core";

import {
  applyImportMarks,
  EMBED_SCHEME,
  HIGHLIGHT_CLOSE,
  HIGHLIGHT_OPEN,
  NOTE_CLOSE,
  NOTE_OPEN,
  prepassMarkdown,
} from "@/lib/import/markdown-prepass";

describe("prepassMarkdown", () => {
  test("footnotes: references become numbers, definitions a Notes section", () => {
    const out = prepassMarkdown(
      "One[^a] and two[^b].\n\n[^b]: Second.\n[^a]: First\n    continued.\n",
    );
    expect(out.footnotes).toBe(2);
    expect(out.text).toContain(`One${NOTE_OPEN}1${NOTE_CLOSE}`);
    expect(out.text).toContain(`two${NOTE_OPEN}2${NOTE_CLOSE}`);
    expect(out.text).toContain("## Notes\n\n1. First continued.\n2. Second.");
    expect(out.text).not.toContain("[^a]:");
  });

  test("a reference without a definition stays as written", () => {
    expect(prepassMarkdown("See [^x].").text).toBe("See [^x].");
  });

  test("highlights become sentinels", () => {
    expect(prepassMarkdown("a ==b c== d").text).toBe(
      `a ${HIGHLIGHT_OPEN}b c${HIGHLIGHT_CLOSE} d`,
    );
  });

  test("callouts: the bold title, then the body", () => {
    const out = prepassMarkdown("> [!warning] Mind the gap\n> Body");
    expect(out.callouts).toBe(1);
    expect(out.text).toBe("> **Warning: Mind the gap**\n>\n> Body");
    expect(prepassMarkdown("> [!note]-\n> x").text).toStartWith("> **Note**");
  });

  test("links between notes stay literal (escaped) and are counted", () => {
    const out = prepassMarkdown(
      "[[Project]], [[Plan|the plan]], ![[Diagram]] and [t](Other.md); [web](https://x.test)",
    );
    expect(out.noteLinks).toBe(4);
    expect(out.noteLinkExample).toBe("[[Project]]");
    expect(out.text).toContain("\\[\\[Project\\]\\]");
    expect(out.text).toContain("\\[t\\]\\(Other\\.md\\)");
    expect(out.text).toContain("[web](https://x.test)");
  });

  test("image embeds become references resolved in the import set", () => {
    expect(prepassMarkdown("![[att/pic one.png|300]]").text).toBe(
      `![](<${EMBED_SCHEME}att%2Fpic%20one.png>)`,
    );
  });

  test("inline tags are collected (not numbers, not headings); the text stays", () => {
    const out = prepassMarkdown("# Heading\n\nSee #work and #a/b, not #123.");
    expect(out.tags).toEqual(["work", "a/b"]);
    expect(out.text).toContain("#work");
  });

  test("code fences and code spans are untouched", () => {
    const text = "```\n==x== [[y]] [^1]\n```\n\n`==z==` [[w]]\n\n[^1]: n";
    const out = prepassMarkdown(text);
    expect(out.text).toContain("```\n==x== [[y]] [^1]\n```");
    expect(out.text).toContain("`==z==` \\[\\[w\\]\\]");
    expect(out.noteLinks).toBe(1);
  });

  test("sentinel characters in the source are removed", () => {
    expect(prepassMarkdown(`a${HIGHLIGHT_OPEN}b`).text).toBe("ab");
  });
});

describe("applyImportMarks", () => {
  const para = (...content: JSONContent[]): JSONContent => ({
    type: "doc",
    content: [{ type: "paragraph", content }],
  });

  test("a highlight spans marked text; a note number is superscript", () => {
    const out = applyImportMarks(
      para(
        { type: "text", text: `${HIGHLIGHT_OPEN}a ` },
        { type: "text", text: "b", marks: [{ type: "bold" }] },
        {
          type: "text",
          text: `${HIGHLIGHT_CLOSE} c${NOTE_OPEN}1${NOTE_CLOSE}`,
        },
      ),
    );
    expect(out.content?.[0].content).toEqual([
      { type: "text", text: "a ", marks: [{ type: "highlight" }] },
      {
        type: "text",
        text: "b",
        marks: [{ type: "bold" }, { type: "highlight" }],
      },
      { type: "text", text: " c" },
      { type: "text", text: "1", marks: [{ type: "superscript" }] },
    ]);
  });

  test("code blocks keep their text", () => {
    const code: JSONContent = {
      type: "doc",
      content: [
        {
          type: "codeBlock",
          content: [{ type: "text", text: HIGHLIGHT_OPEN }],
        },
      ],
    };
    expect(applyImportMarks(code)).toEqual(code);
  });
});
