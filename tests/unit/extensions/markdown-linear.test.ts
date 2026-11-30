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

describe("taskListExtent", () => {
  it("covers the list and stops at the first other line", () => {
    const src = "\n- [ ] a\n  nested\n\n- [x] b\nPara\n- [ ] c";
    expect(src.slice(0, taskListExtent(src))).toBe(
      "\n- [ ] a\n  nested\n\n- [x] b\n",
    );
  });
  it("is 0 unless the first non-blank line is a task", () => {
    expect(taskListExtent("- a\n- [ ] b")).toBe(0);
    expect(taskListExtent(`text\n${"- [ ] x\n".repeat(10)}`)).toBe(0);
  });
});

describe("tableStartsAt", () => {
  it("needs a pipe in line 1 and a delimiter row in line 2", () => {
    expect(tableStartsAt("| a |\n|---|\n| b |")).toBe(true);
    expect(tableStartsAt("| a |\n| b |")).toBe(false);
    expect(tableStartsAt("a\n|---|")).toBe(false);
    expect(tableStartsAt("| a |")).toBe(false);
  });
});

describe("the URL trim", () => {
  it("drops a long trailing run in one step, keeping the link", () => {
    const text = `Go https://a.b/c${".".repeat(50_000)} now`;
    const started = performance.now();
    const json = linear.parse(text);
    expect(performance.now() - started).toBeLessThan(500);
    expect(JSON.stringify(json)).toContain('"href":"https://a.b/c"');
  });
});
