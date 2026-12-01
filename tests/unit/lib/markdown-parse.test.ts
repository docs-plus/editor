import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import type { Editor, Extension, JSONContent } from "@tiptap/core";
import { Markdown } from "@tiptap/markdown";
import { Fragment, Slice } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { Marked, type marked } from "marked";

import {
  hasHtmlBlock,
  hasMarkdownFormatting,
  hasMarkdownSyntax,
  lexBlocks,
  MARKDOWN_PASTE_MAX_CHARS,
  MARKDOWN_PASTE_MAX_COST,
  MARKDOWN_PASTE_MAX_DEPTH,
  MARKDOWN_PASTE_MAX_RUNS,
  MARKDOWN_PASTE_MAX_TABLE_CELLS,
  MARKDOWN_PASTE_TAG_COST,
  markdownParseCost,
  markdownPasteSlice,
  maxNestingDepth,
  parseMarkdownFragment,
  tableCellWork,
} from "@/lib/markdown/parse";

/** What the rule builds slices with (injected, see `MarkdownModel`). */
const MODEL = { Fragment, Slice };

import {
  createTestEditor,
  DEFAULT_EXTENSIONS,
} from "@/tests/helpers/create-test-editor";
import { budget } from "@/tests/helpers/time-budget";

/** The sample the exit criterion pastes: every block and mark Markdown has. */
const SAMPLE = [
  "## Heading two",
  "Some **bold**, *italic*, ~~struck~~ and `code` text with a [link](https://example.com).",
  "- one\n- two\n  - nested",
  "1. first\n2. second",
  "- [ ] todo\n- [x] done",
  "> quoted",
  "```js\nconst a = 1;\n```",
  "---",
  "| a | b |\n| --- | --- |\n| 1 | 2 |",
].join("\n\n");

let editor: Editor;

beforeEach(() => {
  editor = createTestEditor({
    extensions: [
      ...DEFAULT_EXTENSIONS,
      Markdown.configure({ marked: new Marked() as unknown as typeof marked }),
    ] as Extension[],
    content: {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Title" }],
        },
        { type: "paragraph" },
      ],
    },
  });
});

afterEach(() => {
  editor.destroy();
});

const parser = () => {
  if (!editor.markdown) throw new Error("no Markdown extension");
  return editor.markdown;
};

/** Markdown for the body: each top-level block, blank-line separated. */
function bodyMarkdown(): string {
  const blocks: string[] = [];
  editor.state.doc.forEach((node, _offset, index) => {
    if (index === 0 || (node.type.name === "paragraph" && !node.content.size)) {
      return;
    }
    blocks.push(parser().serialize(node.toJSON()).trim());
  });
  return blocks.join("\n\n");
}

/** Pastes `slice` at the caret in the (empty) body paragraph. */
function pasteIntoBody(text: string): boolean {
  const slice = markdownPasteSlice(parser(), editor.schema, text, MODEL);
  if (!slice) return false;
  const end = editor.state.doc.content.size - 1;
  editor.view.dispatch(
    editor.state.tr
      .setSelection(TextSelection.create(editor.state.doc, end))
      .replaceSelection(slice),
  );
  return true;
}

describe("hasMarkdownSyntax", () => {
  it.each([
    "# Title",
    "### Deep",
    "- item",
    "* item",
    "1. first",
    "> quote",
    "```\ncode\n```",
    "~~~\ncode\n~~~",
    "---",
    "some **bold** text",
    "some __bold__ text",
    "an *emphasis* here",
    "inline `code` here",
    "a [link](https://x.y)",
    "![alt](https://x.y/a.png)",
    "~~gone~~",
    "| a | b |\n| --- | --- |",
  ])("finds syntax in %p", (text) => {
    expect(hasMarkdownSyntax(text)).toBe(true);
  });

  it.each([
    "Just a sentence.",
    "Two lines\nof plain text",
    "2 * 3 * 4 = 24",
    "https://example.com/a_b_c",
    "snake_case_name and file_name.txt",
    "    indented by four spaces",
    "#hashtag without a space",
    "",
  ])("finds none in %p", (text) => {
    expect(hasMarkdownSyntax(text)).toBe(false);
  });
});

describe("hasMarkdownFormatting", () => {
  const paragraph = (...content: JSONContent[]): JSONContent => ({
    type: "doc",
    content: [{ type: "paragraph", content }],
  });

  it("is false for plain paragraphs", () => {
    expect(hasMarkdownFormatting(paragraph({ type: "text", text: "a" }))).toBe(
      false,
    );
  });

  it("is false for a bare URL the parser turned into a link", () => {
    for (const [text, href] of [
      ["https://example.com", "https://example.com"],
      ["www.example.com", "http://www.example.com"],
      ["me@example.com", "mailto:me@example.com"],
    ]) {
      const json = paragraph({
        type: "text",
        text,
        marks: [{ type: "hyperlink", attrs: { href } }],
      });
      expect(hasMarkdownFormatting(json)).toBe(false);
    }
  });

  it("is true for a mark, a named link or a block other than a paragraph", () => {
    expect(
      hasMarkdownFormatting(
        paragraph({ type: "text", text: "b", marks: [{ type: "bold" }] }),
      ),
    ).toBe(true);
    expect(
      hasMarkdownFormatting(
        paragraph({
          type: "text",
          text: "site",
          marks: [{ type: "hyperlink", attrs: { href: "https://x.y" } }],
        }),
      ),
    ).toBe(true);
    expect(
      hasMarkdownFormatting({
        type: "doc",
        content: [{ type: "horizontalRule" }],
      }),
    ).toBe(true);
  });
});

describe("markdownPasteSlice (details spec E2)", () => {
  it("round-trips the Markdown sample", () => {
    expect(pasteIntoBody(SAMPLE)).toBe(true);
    expect(bodyMarkdown().replace(/ +\|/g, " |")).toBe(SAMPLE);
  });

  it("keeps the title first and a level-1 title", () => {
    pasteIntoBody("# Pasted H1\n\ntext with **bold**");
    const { doc } = editor.state;
    expect(doc.child(0).type.name).toBe("heading");
    expect(doc.child(0).attrs.level).toBe(1);
    expect(doc.child(0).textContent).toBe("Title");
    expect(doc.child(1).textContent).toBe("Pasted H1");
  });

  it("merges a one-paragraph paste into the paragraph at the caret", () => {
    editor.commands.setContent({
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "T" }],
        },
        { type: "paragraph", content: [{ type: "text", text: "Before " }] },
      ],
    });
    pasteIntoBody("**bold** after");
    expect(editor.state.doc.childCount).toBe(2);
    expect(editor.state.doc.child(1).textContent).toBe("Before bold after");
  });

  it("returns null for plain text, so the editor pastes it as before", () => {
    expect(
      markdownPasteSlice(parser(), editor.schema, "Just text.", MODEL),
    ).toBeNull();
    expect(
      markdownPasteSlice(
        parser(),
        editor.schema,
        "one\n\ntwo paragraphs",
        MODEL,
      ),
    ).toBeNull();
  });

  it("returns null for a bare URL (the link and embed paste rules own it)", () => {
    expect(
      markdownPasteSlice(parser(), editor.schema, "https://example.com", MODEL),
    ).toBeNull();
    expect(
      markdownPasteSlice(
        parser(),
        editor.schema,
        "https://www.youtube.com/watch?v=abc_def",
        MODEL,
      ),
    ).toBeNull();
  });

  it("returns null when the parse does not fit the schema", () => {
    const broken = {
      parse: () => ({
        type: "doc",
        content: [{ type: "noSuchNode", content: [] }],
      }),
      instance: parser().instance,
    };
    expect(
      markdownPasteSlice(broken, editor.schema, "**x**", MODEL),
    ).toBeNull();
  });

  it(`returns null over ${MARKDOWN_PASTE_MAX_CHARS} characters, without parsing`, () => {
    let parsed = false;
    const counting = {
      parse: (text: string) => {
        parsed = true;
        return parser().parse(text);
      },
      instance: parser().instance,
    };
    const long = "**bold** ".repeat(MARKDOWN_PASTE_MAX_CHARS / 9 + 1);
    expect(long.length).toBeGreaterThan(MARKDOWN_PASTE_MAX_CHARS);
    expect(markdownPasteSlice(counting, editor.schema, long, MODEL)).toBeNull();
    expect(parsed).toBe(false);
  });
});

describe("markdownPasteSlice on text that would keep the parser busy", () => {
  // The tokenizers try every unmatched delimiter against the rest of its
  // run: on `main`, 24 KB of `"*a "` after one `**b**` took the rule 4.6 s
  // in Chromium, and 256 KiB was allowed.
  const SHAPES: [string, (n: number) => string][] = [
    ["*", (n) => `**b** ${"*a ".repeat(n)}`],
    ["**", (n) => `**b** ${"**a ".repeat(n)}`],
    ["_", (n) => `**b** ${"_a ".repeat(n)}`],
    ["~~", (n) => `**b** ${"~~a ".repeat(n)}`],
    ["`", (n) => `**b** ${"`a ".repeat(n)}`],
    ["[a](", (n) => `**b** ${"[a](".repeat(n)}`],
    ["![a", (n) => `**b** ${"![a".repeat(n)}`],
    ["<a", (n) => `**b** ${"<a ".repeat(n)}`],
    ["lines of *", (n) => `**b**\n${"*a *a *a\n".repeat(n)}`],
    // The parser joins quoted, nested-quoted and indented-quote lines into
    // one paragraph, and pipe lines too when no delimiter row makes them a
    // table: each was charged per line before, and took 25–35 s here.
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
    // One run of 8,000 characters (length squared alone: 0.26 million),
    // over the cap only through what its delimiters are charged.
    [
      "_, then a plain tail",
      (n) => `**b** ${"_a ".repeat(n / 20)}${"word ".repeat(n / 20)}`,
    ],
    [
      "[, then a plain tail",
      (n) => `**b** ${"[a ".repeat(n / 20)}${"word ".repeat(n / 20)}`,
    ],
    // Inline HTML: each tag is a DOMParser and a ProseMirror parse, on
    // the main thread (145 ms in Chromium here before tags were charged).
    [
      "inline HTML tags in 3,900 list items (under the runs cap)",
      () => `**b**\n\n${"- <b><b><b><b>\n".repeat(3_900)}`,
    ],
    // Comments and declarations are HTML tokens too (177–227 ms here).
    [
      "HTML comments in 3,300 list items",
      () => `<u>x</u>\n\n${"- x<!--><!--><!-->\n".repeat(3_300)}`,
    ],
    // Over the cap only through its local part's charge.
    [
      "an 8,000-character email local part",
      (n) => `**b** ${"a.".repeat(n / 5)}@`,
    ],
  ];

  it.each(SHAPES)(
    "declines a run of unmatched %p without parsing it",
    (_name, make) => {
      let parsed = false;
      const counting = {
        parse: (text: string) => {
          parsed = true;
          return parser().parse(text);
        },
        instance: parser().instance,
      };
      const text = make(20_000).slice(0, MARKDOWN_PASTE_MAX_CHARS - 1);
      expect(
        markdownPasteSlice(counting, editor.schema, text, MODEL),
      ).toBeNull();
      expect(parsed).toBe(false);
    },
  );

  // Short paragraphs, quotes and loose list items: each brings a blank
  // line, and past the runs cap the blank lines alone decline the text,
  // before the block pass (about 80 ms on 64 KiB of `"a\n\n"`).
  it.each(["a\n\n", "> a\n\n", "- a\n\n", "a@b.c\n\n", "\n"])(
    `declines over ${MARKDOWN_PASTE_MAX_RUNS} blank lines of %p before the block pass`,
    (unit) => {
      const { instance } = parser();
      let lexers = 0;
      class CountingLexer extends instance.Lexer {
        constructor(options: never) {
          super(options);
          lexers++;
        }
      }
      const counting = {
        parse: (text: string) => parser().parse(text),
        instance: { ...instance, Lexer: CountingLexer },
      };
      const text = `**b**\n\n${unit.repeat(MARKDOWN_PASTE_MAX_CHARS)}`.slice(
        0,
        MARKDOWN_PASTE_MAX_CHARS - 1,
      );
      expect(
        markdownPasteSlice(counting, editor.schema, text, MODEL),
      ).toBeNull();
      expect(lexers).toBe(0);
      // Under the cap, the same wrapper does run the block pass.
      expect(
        markdownPasteSlice(counting, editor.schema, "**b**\n\na", MODEL),
      ).not.toBeNull();
      expect(lexers).toBe(1);
    },
  );

  // Past either cap the block pass stops at the run that crosses it,
  // instead of reading 64 KiB of headings or costly paragraphs to the end.
  it.each([
    ["the runs cap", "# a\n"],
    ["the cost cap", `${"*a ".repeat(300)}\n\n`],
  ])("stops the block pass at %s", (_cap, unit) => {
    const { instance } = parser();
    /** The top-level block tokens, as the pass builds them. */
    const seen: { blocks: unknown[] | null } = { blocks: null };
    class WatchingLexer extends instance.Lexer {
      constructor(options: never) {
        super(options);
        const original = this.blockTokens.bind(this) as unknown as (
          src: string,
          tokens?: unknown[],
          clipped?: boolean,
        ) => unknown[];
        const watch = (
          src: string,
          tokens: unknown[] = [],
          clipped = false,
        ) => {
          seen.blocks ??= tokens;
          return original(src, tokens, clipped);
        };
        this.blockTokens = watch as unknown as typeof this.blockTokens;
      }
    }
    const watching = {
      parse: (text: string) => parser().parse(text),
      instance: { ...instance, Lexer: WatchingLexer },
    };
    const text = `**b**\n\n${unit.repeat(MARKDOWN_PASTE_MAX_CHARS)}`.slice(
      0,
      MARKDOWN_PASTE_MAX_CHARS - 1,
    );
    const total = text.split(unit).length - 1;
    expect(markdownPasteSlice(watching, editor.schema, text, MODEL)).toBeNull();
    expect(seen.blocks?.length).toBeGreaterThan(0);
    expect(seen.blocks?.length).toBeLessThan(total / 2);
  });

  it("keeps a formatted README of tens of KB as Markdown", () => {
    const readme = (
      "## Section\n\nSome *emphasis* and **strong** text with `code` and " +
      "[a link](https://example.com).\n\n- one\n- **two**\n- three\n\n"
    ).repeat(250);
    expect(markdownParseCost(parser(), readme)).toBeLessThan(
      MARKDOWN_PASTE_MAX_COST,
    );
    expect(
      markdownPasteSlice(parser(), editor.schema, readme, MODEL),
    ).not.toBeNull();
  });

  it("keeps a real table, one run per cell, as Markdown", () => {
    const table = `| a | **b** | \`c\` |\n|---|:---:|---|\n${"| x | *y* | `z` |\n".repeat(1_000)}`;
    expect(markdownParseCost(parser(), table)).toBeLessThan(
      MARKDOWN_PASTE_MAX_COST,
    );
    expect(
      markdownPasteSlice(parser(), editor.schema, table, MODEL),
    ).not.toBeNull();
  });

  it("charges the runs the parser builds, not a model of them", () => {
    // Quoted lines join one paragraph; list items are runs of their own.
    expect(lexBlocks(parser(), "> a *x*\n> b\n\npara").runs).toEqual([
      "a *x*\nb",
      "para",
    ]);
    const list = Array.from(
      { length: 1_000 },
      (_, i) => `- **item ${i}**`,
    ).join("\n");
    expect(markdownParseCost(parser(), list)).toBeLessThan(
      MARKDOWN_PASTE_MAX_COST,
    );
    // The same delimiters in one paragraph are charged together.
    expect(
      markdownParseCost(parser(), list.replaceAll("- ", "")),
    ).toBeGreaterThan(MARKDOWN_PASTE_MAX_COST);
  });

  it("charges a delimiter the rest of its run, a paired one all of it", () => {
    const plain = "word ".repeat(2_000);
    const lengthSquared = (n: number) => n ** 2 / 250;
    const charge = (text: string) =>
      markdownParseCost(parser(), text) - lengthSquared(text.length);
    // `[` scans from where it is: ahead of the plain text, all of it…
    const brackets = "[a ".repeat(100);
    expect(charge(brackets + plain)).toBeGreaterThan(100 * plain.length);
    // …after it, only what follows.
    expect(charge(plain + brackets)).toBeLessThan(100 * brackets.length);
    // A matched `*` pair re-lexes what it holds, so `*` costs the whole
    // run wherever it is.
    const stars = "*a ".repeat(100);
    expect(charge(plain + stars)).toBe(charge(stars + plain));
    expect(charge(plain + stars)).toBe(100 * (plain.length + stars.length));
  });

  it("charges an email local part ending in @ at every character", () => {
    const local = "a.".repeat(1_000);
    const plain = markdownParseCost(parser(), `${local} x`);
    // Read again from each of its 2,000 characters, to the run's end.
    expect(markdownParseCost(parser(), `${local}@x`) - plain).toBeGreaterThan(
      (2_000 * 2_000) / 10,
    );
    // Without an `@` after it, it is read once: no charge of its own.
    expect(plain).toBeLessThan((2_002 * 2_002) / 250 + 1);
    // Ended by any other character, the run before an `@` is a new one.
    expect(markdownParseCost(parser(), `${local} x@x`) - plain).toBeLessThan(
      100,
    );
  });

  it("charges each inline HTML tag, and a bare < nothing of its own", () => {
    const tags = markdownParseCost(parser(), "a <u>b</u> <br> c");
    expect(tags).toBeGreaterThanOrEqual(3 * MARKDOWN_PASTE_TAG_COST);
    expect(tags).toBeLessThan(4 * MARKDOWN_PASTE_TAG_COST);
    expect(markdownParseCost(parser(), "a < b, 1 <2 and c>d")).toBeLessThan(
      MARKDOWN_PASTE_TAG_COST,
    );
    // Comments, declarations and processing instructions too.
    expect(
      markdownParseCost(parser(), "a <!--> b <!a > c <?x?> d"),
    ).toBeGreaterThanOrEqual(3 * MARKDOWN_PASTE_TAG_COST);
  });

  it("keeps long paragraphs with code spans (the specs' shape)", () => {
    // About 1,350 characters and a delimiter every 40 or so a paragraph, as
    // in the architecture spec's longest table cells. Charged per whole run,
    // 20 of them came to just over a million, over the cap.
    const paragraph =
      "Each document keeps its tags in one table, so the sidebar reads `doc_tags` once and never scans the whole library again. "
        .repeat(11)
        .trim();
    const text = Array.from({ length: 20 }, () => paragraph).join("\n\n");
    expect(markdownParseCost(parser(), text)).toBeLessThan(
      MARKDOWN_PASTE_MAX_COST * 0.8,
    );
    expect(
      markdownPasteSlice(parser(), editor.schema, text, MODEL),
    ).not.toBeNull();
  });

  it(`declines more than ${MARKDOWN_PASTE_MAX_RUNS} runs`, () => {
    const many = "a\n\n".repeat(MARKDOWN_PASTE_MAX_RUNS + 1);
    expect(
      markdownPasteSlice(parser(), editor.schema, `**b**\n\n${many}`, MODEL),
    ).toBeNull();
  });

  it("keeps the code mark where bold and inline code overlap", () => {
    const slice = markdownPasteSlice(
      parser(),
      editor.schema,
      "A **`code`** word",
      MODEL,
    );
    expect(slice).not.toBeNull();
    const marks: string[] = [];
    slice?.content.descendants((node) => {
      if (node.text === "code")
        marks.push(...node.marks.map((m) => m.type.name));
    });
    expect(marks).toEqual(["inlineCode"]);
  });
});

describe("markdownPasteSlice stops early but decides exactly", () => {
  /**
   * The rule as written, with a full block pass and no early stop: the
   * early stop may only end the pass sooner, never change a decision.
   */
  function reference(pasted: string): boolean {
    const text = pasted.replace(/\r\n?/g, "\n");
    if (pasted.length > MARKDOWN_PASTE_MAX_CHARS || !hasMarkdownSyntax(text))
      return false;
    if (
      maxNestingDepth(text) > MARKDOWN_PASTE_MAX_DEPTH ||
      tableCellWork(text) > MARKDOWN_PASTE_MAX_TABLE_CELLS
    )
      return false;
    const { tokens, runs } = lexBlocks(parser(), text);
    const blanks = text.match(/\n[ \t]*(?=\n)/g)?.length ?? 0;
    if (
      runs.length + blanks > MARKDOWN_PASTE_MAX_RUNS ||
      markdownParseCost(parser(), text) > MARKDOWN_PASTE_MAX_COST ||
      hasHtmlBlock(tokens)
    )
      return false;
    try {
      const fragment = parseMarkdownFragment(
        parser(),
        editor.schema,
        text,
        MODEL,
      );
      return (
        fragment.size > 0 &&
        hasMarkdownFormatting({ type: "doc", content: fragment.toJSON() })
      );
    } catch {
      return false;
    }
  }

  const converts = (text: string) =>
    markdownPasteSlice(parser(), editor.schema, text, MODEL) !== null;

  // marked appends a lazy continuation line to the last queued run.
  it.each([
    "> a **b**\nlazy",
    "- a **b**\n  b\nlazy",
    "**x**\n\n- a\ntext - a\n",
  ])("converts lazy continuation lines (%p)", (text) => {
    expect(converts(text)).toBe(true);
  });

  it("decides every Markdown file in the repository as the rule does", () => {
    const files = new TextDecoder()
      .decode(Bun.spawnSync(["git", "ls-files", "*.md"]).stdout)
      .split("\n")
      .filter(Boolean);
    expect(files.length).toBeGreaterThan(50);
    const differ = files.filter((file) => {
      const text = readFileSync(file, "utf8").slice(
        0,
        MARKDOWN_PASTE_MAX_CHARS - 1,
      );
      return converts(text) !== reference(text);
    });
    expect(differ).toEqual([]);
  });

  it("decides seeded block mixes as the rule does", () => {
    const pieces = [
      "a",
      "**b**",
      " ",
      "\n",
      "\n\n",
      "> ",
      "- ",
      "  ",
      "1. ",
      "# ",
      "| a |",
      "|---|",
      "```",
      "text - a",
      "*a ",
      "<b>",
    ];
    let seed = 0x5eed305;
    const next = () => {
      seed = (seed * 1_103_515_245 + 12_345) >>> 0;
      return seed / 4_294_967_296;
    };
    const differ: string[] = [];
    for (let i = 0; i < 300; i++) {
      let text = "**b**\n";
      const length = 20 + Math.floor(next() * 2_000);
      while (text.length < length)
        text += pieces[Math.floor(next() * pieces.length)];
      if (converts(text) !== reference(text)) differ.push(text);
    }
    expect(differ).toEqual([]);
  });
});

describe("hasMarkdownSyntax on long single lines", () => {
  // The link alternative used to rescan to the end of the line from every
  // `[` (and every `](`): seconds for 100 KB on the main thread.
  it.each([
    ["[", "[".repeat(200_000)],
    ["[a](", "[a](".repeat(50_000)],
    ["![", "![".repeat(100_000)],
  ])("stays linear on a line of %p", (_name, text) => {
    const started = performance.now();
    expect(hasMarkdownSyntax(text)).toBe(false);
    expect(performance.now() - started).toBeLessThan(budget(500));
  });
});

describe("parseMarkdownFragment (shared with IM1)", () => {
  it("returns schema-checked blocks", () => {
    const fragment = parseMarkdownFragment(
      parser(),
      editor.schema,
      SAMPLE,
      MODEL,
    );
    const types: string[] = [];
    fragment.forEach((node) => {
      types.push(node.type.name);
    });
    expect(types).toEqual([
      "heading",
      "paragraph",
      "bulletList",
      "orderedList",
      "taskList",
      "blockquote",
      "codeBlock",
      "horizontalRule",
      "table",
    ]);
  });

  it("throws on content the schema can't hold", () => {
    const broken = {
      parse: () => ({
        type: "doc",
        content: [{ type: "paragraph", content: [{ type: "heading" }] }],
      }),
    };
    expect(() =>
      parseMarkdownFragment(broken, editor.schema, "x", MODEL),
    ).toThrow();
  });
});
