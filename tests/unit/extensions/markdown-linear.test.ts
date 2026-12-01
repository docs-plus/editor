/**
 * The linear Markdown tokenizers (`extensions/markdown-linear`) give the
 * same documents as the stock ones: a corpus parsed by two managers, one
 * with the stock task list, table, underline and URL trim, one with the
 * linear versions, must agree. The helpers decide from a line or two.
 */
import { describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

import type { AnyExtension } from "@tiptap/core";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { MarkdownManager } from "@tiptap/markdown";
import { StarterKit } from "@tiptap/starter-kit";
import { Marked, type marked } from "marked";

import {
  createLinearMarked,
  LinearTable,
  LinearTaskList,
  LinearUnderline,
  tableStartsAt,
  taskListExtent,
} from "@/extensions/markdown-linear";
import { budget } from "@/tests/helpers/time-budget";

const stock = new MarkdownManager({
  marked: new Marked() as unknown as typeof marked,
  extensions: [
    StarterKit,
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit,
  ] as AnyExtension[],
});

const linear = new MarkdownManager({
  marked: createLinearMarked(),
  extensions: [
    StarterKit.configure({ underline: false }),
    LinearUnderline,
    LinearTaskList,
    TaskItem.configure({ nested: true }),
    LinearTable,
    TableKit.configure({ table: false }),
  ] as AnyExtension[],
});

const SAMPLES = [
  "Para\n| a | b |\n|---|---|\n| 1 | 2 |",
  "| a |\n|---|\n# h\n| b |\n|---|\n- item",
  "- [ ] a\n\n- [ ] b\n\n\n  nested\n\nPara",
  "- [ ] a\n\n\n\n  b\n",
  "- [ ] one\n- [x] two\n  - [ ] nested\n\nAfter the list.",
  "Para\n\n- [ ] task\nlazy line\n\n- [ ] second list",
  "  - [ ] indented task\n\n- plain item",
  "| a | b |\n|---|:-:|\n| 1 | **2** |\n| 3 | 4 |\n\nAfter the table.",
  "| a | b |\n|---|---|\n| 1 | 2 |\nno blank line\n\n| x |\n|---|\n| y |",
  "| not | a table |\n| still | not |",
  "Some <u>under</u> and <U>upper</U> and <u>open",
  `${"long text ".repeat(60)}<u>far</u> away`,
  "See https://example.com/path... and www.example.com!!!",
  `Link https://a.b/${".".repeat(40)} then more`,
  `Link https://a.b/c${"?!".repeat(30)}`,
  "Mail a@b.co, and (https://x.y/(z)).",
  // Closing parentheses: marked trims them one a pass, but keeps `(…)`.
  `Go https://a.b/c${")".repeat(40)} now`,
  `(see https://a.b/(x)${")".repeat(40)}`,
  `(https://a.b/(x${".".repeat(40)})${")".repeat(40)})`,
  `https://a.b/(x)y${")".repeat(40)}`,
  `https://a.b/((x${")".repeat(40)}`,
  `https://a.b/(x${"?!)".repeat(20)}`,
  `https://a.b/(x${".".repeat(31)})${")".repeat(2)}`,
  `https://a.b/c&amp;${")".repeat(40)}`,
];

const corpus = [
  ...SAMPLES,
  readFileSync("tests/TESTING.md", "utf8").slice(0, 64 * 1024),
  ...readdirSync("docs/superpowers/specs")
    .filter((file) => file.endsWith(".md"))
    .slice(0, 6)
    .map((file) =>
      readFileSync(`docs/superpowers/specs/${file}`, "utf8").slice(
        0,
        32 * 1024,
      ),
    ),
];

describe("linear tokenizers parse like the stock ones", () => {
  it.each(corpus.map((text, i) => [i, text]))("sample %p", (_i, text) => {
    expect(linear.parse(text as string)).toEqual(stock.parse(text as string));
  });
});

describe("the linear marked instance", () => {
  const stockMarked = new Marked();
  const linearMarked = createLinearMarked() as unknown as Marked;
  it.each(corpus.map((text, i) => [i, text]))(
    "lexes sample %p to the same tokens",
    (_i, text) => {
      expect(linearMarked.lexer(text as string)).toEqual(
        stockMarked.lexer(text as string),
      );
    },
  );
  it("keeps paragraphs of non-table pipe rows linear", () => {
    const text = `**b**\n\n${"a|b\n-|-|-\n".repeat(3_600)}`;
    const started = performance.now();
    linearMarked.lexer(text);
    expect(performance.now() - started).toBeLessThan(budget(200));
  });
});

/** mulberry32, so a failure reproduces from its seed. */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PIECES = [
  "\r",
  "\r\n",
  "a",
  "b",
  "Name",
  " ",
  "  ",
  "\t",
  "\n",
  "\n\n",
  "|",
  "-",
  "---",
  ":-",
  "-|-",
  "- ",
  "* ",
  "1. ",
  "- [ ] ",
  " - [x] ",
  "> ",
  "#",
  "# ",
  "*",
  "_",
  "`",
  "<u>",
  "</u>",
  "http://a.b",
  "...",
  "\\",
];

/**
 * The one documented difference: a line with a pipe over a delimiter row
 * with a pipe that doesn't become a table (different cell counts, say).
 * The stock `start` (called mid-line) cut such a paragraph after one
 * character; GFM keeps it whole.
 */
function hasPipeRowPair(text: string): boolean {
  // Line breaks as marked reads them.
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  return lines.some(
    (line, i) =>
      i + 1 < lines.length &&
      line.includes("|") &&
      /^[ \t|:]*-[ \t|:-]*$/.test(lines[i + 1]) &&
      lines[i + 1].includes("|"),
  );
}

const outcome = (parse: () => unknown) => {
  try {
    return JSON.stringify(parse());
  } catch {
    return "throws";
  }
};

describe("random inputs parse like the stock tokenizers", () => {
  it("agrees on 12,000 seeded inputs, but for the documented case", () => {
    const next = random(0x217);
    const differences: string[] = [];
    for (let i = 0; i < 12_000; i++) {
      let text = "";
      const pieces = 1 + Math.floor(next() * 14);
      for (let k = 0; k < pieces; k++)
        text += PIECES[Math.floor(next() * PIECES.length)];
      // marked itself throws on a few inputs (a list continuing a quote):
      // both must then throw.
      const a = outcome(() => stock.parse(text));
      const b = outcome(() => linear.parse(text));
      if (a === b) continue;
      if (hasPipeRowPair(text) && !b.includes('"type":"table"')) continue;
      differences.push(JSON.stringify(text));
    }
    expect(differences).toEqual([]);
  }, 120_000);

  it.each([
    "Name\n---|\nAda",
    "a\n:-\nb",
    " - [ ] \n- [ ] \n\t;",
    " - [ ] x\n- [ ] y\n \tz",
  ])("agrees on %p", (text) => {
    expect(linear.parse(text)).toEqual(stock.parse(text));
  });
});

describe("where the stock table tokenizer was wrong", () => {
  it("keeps a header and a delimiter row with different cell counts as one paragraph", () => {
    // The stock `start` saw the paragraph from its second character and
    // cut "a" off into a paragraph of its own (GFM: not a table, one
    // paragraph).
    const json = linear.parse("a|b\n-|-|-");
    expect(json.content?.map((node) => node.type)).toEqual(["paragraph"]);
    expect(JSON.stringify(json)).toContain("a|b");
  });
});

describe("taskListExtent", () => {
  it("covers the list and stops at the first other line", () => {
    const src = "\n- [ ] a\n  nested\n\n- [x] b\nPara\n- [ ] c";
    // A blank run followed by a line no deeper than the item ends the
    // list, as in `parseIndentedBlocks` (the corpus test checks the result).
    expect(src.slice(0, taskListExtent(src))).toBe("\n- [ ] a\n  nested\n");
    const tight = "- [ ] a\n- [x] b\n  nested\nPara";
    expect(tight.slice(0, taskListExtent(tight))).toBe(
      "- [ ] a\n- [x] b\n  nested\n",
    );
  });
  it("is 0 unless the first non-blank line is a task", () => {
    expect(taskListExtent("- a\n- [ ] b")).toBe(0);
    expect(taskListExtent(`text\n${"- [ ] x\n".repeat(10)}`)).toBe(0);
  });
});

describe("tableStartsAt", () => {
  it("needs a delimiter row with a pipe and as many cells in line 2", () => {
    expect(tableStartsAt("| a |\n|---|\n| b |")).toBe(true);
    // One column, no pipe in the header: still a table (as in marked).
    expect(tableStartsAt("a\n|---|")).toBe(true);
    expect(tableStartsAt("| a |\n| b |")).toBe(false);
    expect(tableStartsAt("a | b\n|---|")).toBe(false);
    expect(tableStartsAt("| a |")).toBe(false);
  });
});

describe("the URL trim", () => {
  it("drops a long trailing run in one step, keeping the link", () => {
    const text = `Go https://a.b/c${".".repeat(50_000)} now`;
    const started = performance.now();
    const json = linear.parse(text);
    expect(performance.now() - started).toBeLessThan(budget(500));
    expect(JSON.stringify(json)).toContain('"href":"https://a.b/c"');
  });

  it("drops a long run of closing parentheses in one step", () => {
    // marked's trim takes one `)` a pass: 60,000 took 773 ms here (20 ms
    // in one step), and 15,000 took 55 ms in Chromium.
    for (const [text, href] of [
      [`Go http://a.b/a${")".repeat(60_000)}`, "http://a.b/a"],
      [`Go http://a.b/(a${".".repeat(30_000)})${")".repeat(30_000)}`, null],
    ] as const) {
      const started = performance.now();
      const json = JSON.stringify(linear.parse(text));
      expect(performance.now() - started).toBeLessThan(budget(100));
      if (href) expect(json).toContain(`"href":"${href}"`);
    }
  });
});
