/**
 * The Markdown paste decision under adversarial input (P2.12, #217): the
 * rule runs on the main thread during a paste, so no input up to the
 * size cap may keep it busy. Every shape the reviews found, at three
 * sizes, plus seeded random mixes, through the real editor extensions:
 * the decision (and the parse, when it converts) must finish within
 * {@link BUDGET_MS}. Ordinary documents must still convert.
 *
 * Timed, so it runs serially (`SERIAL_FILES` in `scripts/unit-tests.ts`).
 * The budget is scaled for CI runners and a slow run is timed again
 * (`tests/helpers/time-budget.ts`).
 */
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

import { Editor } from "@tiptap/core";
import { Fragment, Slice } from "@tiptap/pm/model";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { buildDocumentEditorExtensions } from "@/components/document-editor/document-editor-config";
import {
  MARKDOWN_PASTE_MAX_CHARS,
  MARKDOWN_PASTE_MAX_COST,
  markdownParseCost,
  markdownPasteSlice,
} from "@/lib/markdown/parse";
import { budget, fastestOf } from "@/tests/helpers/time-budget";

const MODEL = { Fragment, Slice };
const BUDGET_MS = budget(100);
const MAX = MARKDOWN_PASTE_MAX_CHARS - 1;

let editor: Editor;

function buildEditor(): Editor {
  const extensions = buildDocumentEditorExtensions({
    documentId: "markdown-paste-test",
    ydoc: new Y.Doc(),
    awareness: {} as Awareness,
    getProvider: () => null,
    canWrite: () => true,
    onFoldChange() {},
    onFilterChange() {},
    onTocUpdate() {},
    // The Yjs binding and carets need a provider; the schema does not.
  }).filter((ext) => !ext.name.startsWith("collaboration"));
  return new Editor({
    element: document.createElement("div"),
    extensions,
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
}

beforeEach(() => {
  editor = buildEditor();
});

afterEach(() => {
  editor.destroy();
});

const parser = () => {
  if (!editor.markdown) throw new Error("no Markdown extension");
  return editor.markdown;
};

function timeOnce(text: string): { ms: number; markdown: boolean } {
  const started = performance.now();
  const slice = markdownPasteSlice(parser(), editor.schema, text, MODEL);
  return { ms: performance.now() - started, markdown: slice !== null };
}

/** The decision, timed: the best of up to three runs when one is slow. */
function paste(text: string): { ms: number; markdown: boolean } {
  const { markdown } = timeOnce(text);
  return { ms: fastestOf(() => timeOnce(text).ms, BUDGET_MS), markdown };
}

/** Repeated units the reviews timed in seconds before the fix. */
const UNITS: [string, string][] = [
  ["paragraphs", "a\n\n"],
  ["rules", "---\n"],
  ["email paragraphs", "a@b.c\n\n"],
  ["quoted paragraphs", "> a\n\n"],
  ["fences", "```\na\n```\n\n"],
  ["headings", "# a\n"],
  ["setext", "a\n-\n\n"],
  ["word paragraphs", "ab cd ef\n\n"],
  ["at signs", "a@ "],
  ["HTTP lines", "HTTP\n"],
  ["Http words", "Http "],
  ["hard breaks", "a  \n"],
  ["words", "word "],
  ["unmatched *", "*a "],
  ["unmatched **", "**a "],
  ["unmatched _", "_a "],
  ["unmatched ~~", "~~a "],
  ["unmatched ==", "==a "],
  ["unmatched `", "`a "],
  ["unmatched <", "<a "],
  ["unmatched <u>", "<u>a "],
  ["unclosed links", "[a]("],
  ["images", "![a"],
  ["quoted *", "> *a *a *a *a\n"],
  ["nested quoted *", "> > *a *a *a\n"],
  ["indented quoted *", "  > *a *a *a\n"],
  ["pipes, no table", "| *a *a\n"],
  ["table rows", "| a | *b* |\n"],
  ["task items", "- [ ] a\n"],
  ["task paragraphs", "- [ ] a\n\nb\n\n"],
  ["tables", "| a |\n|---|\n| b |\n\n"],
  ["bullets", "- a\n"],
  ["ordered", "1. a\n"],
  ["late ordered", "x\n2. *a *a\n"],
  ["www", "www.a "],
  ["http", "http://a "],
  ["escapes", "\\*a "],
  // Review round 3.
  ["header and delimiter cell counts differ", "a|b\n-|-|-\n"],
  ["two-line tables between headings", "|a|\n|-|\n# h\n"],
  ["loose task items", "- [ ] a\n\n"],
  ["deep list markers", `${"- ".repeat(400)}a\n`],
  ["deep quotes", `${">".repeat(400)} a\n`],
];

/** A table with a header as wide as a quarter of `size`, then rows. */
function wideTable(size: number, row: string): string {
  const cells = Math.floor(size / 8);
  const head = `${"|a".repeat(cells)}|\n${"|-".repeat(cells)}|\n`;
  return (
    head +
    row.repeat(Math.max(0, Math.floor((size - head.length) / row.length)))
  );
}

/** Whole inputs of a given size that aren't one repeated unit. */
const BUILT: [string, (size: number) => string][] = [
  [
    "a pipe row, then a table",
    (size) => `${"|a".repeat(Math.floor((size - 8) / 2))}|\n|-|\n`,
  ],
  [
    "a task, blank lines, a nested line",
    (size) => `- [ ] a\n${"\n".repeat(size - 14)}  b\n`,
  ],
  ["one deep quote", (size) => `${">".repeat(size - 2)} a`],
  ["one deep list", (size) => `${"- ".repeat(Math.floor((size - 1) / 2))}a`],
  // Review round 4: marked pads every body row to the header's width.
  ["a wide table, many rows", (size) => wideTable(size, "a\n")],
  ["a wide table, pipe rows", (size) => wideTable(size, "|\n")],
  // Review round 4: marked normalises line endings; every check must too.
  [
    "a wide table, CRLF",
    (size) => wideTable(size, "a\n").replaceAll("\n", "\r\n"),
  ],
  [
    "a wide table, CR only",
    (size) => wideTable(size, "a\n").replaceAll("\n", "\r"),
  ],
  // marked trims closing parentheses after a URL one a pass (55 ms in
  // Chromium at the cost cap); `extensions/markdown-linear` in one step.
  [
    "a URL, then closing parentheses",
    (size) => `http://a.b/a${")".repeat(size)}`,
  ],
];

const SIZES = [8 * 1024, 16 * 1024, 32 * 1024, MAX];

/** mulberry32: a small seeded generator, so a failure reproduces. */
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
  "a",
  "word",
  " ",
  "  ",
  "\n",
  "\n\n",
  "*",
  "**",
  "_",
  "__",
  "~~",
  "==",
  "`",
  "```",
  "<",
  "<u>",
  "</u>",
  ">",
  "> ",
  "[",
  "](",
  ")",
  "!",
  "|",
  "\\",
  "@",
  "http://",
  "www.",
  ".",
  "#",
  "# ",
  "- ",
  "1. ",
  "- [ ] ",
  "---",
  "  > ",
  "-",
  ":",
  "&amp;",
  "$",
];

function mix(next: () => number, length: number): string {
  let text = "**b** ";
  // A few pieces dominate each mix, as in a real attack.
  const favourites = Array.from(
    { length: 3 },
    () => PIECES[Math.floor(next() * PIECES.length)],
  );
  while (text.length < length) {
    const pool = next() < 0.8 ? favourites : PIECES;
    text += pool[Math.floor(next() * pool.length)];
  }
  return text.slice(0, length);
}

describe("Markdown paste stays within its time budget", () => {
  it.each(UNITS)("repeated %p", (_name, unit) => {
    for (const size of SIZES) {
      for (const prefix of ["**b**\n\n", "**b** "]) {
        const text = (
          prefix + unit.repeat(Math.ceil(size / unit.length))
        ).slice(0, size);
        const { ms } = paste(text);
        expect(ms, `${size} chars`).toBeLessThan(BUDGET_MS);
      }
    }
  });

  it.each(BUILT)("%s", (_name, build) => {
    for (const size of SIZES) {
      for (const prefix of ["**b**\n\n", ""]) {
        const text = (prefix + build(size)).slice(0, MAX);
        const { ms } = paste(text);
        expect(ms, `${size} chars`).toBeLessThan(BUDGET_MS);
      }
    }
  });

  it("seeded random mixes up to the size cap", () => {
    const next = random(0x5eed217);
    for (let i = 0; i < 150; i++) {
      const length = 1_024 + Math.floor(next() * (MAX - 1_024));
      const text = mix(next, length);
      const { ms } = paste(text);
      if (ms >= BUDGET_MS) {
        throw new Error(
          `mix ${i} (${length} chars) took ${Math.round(ms)} ms: ${JSON.stringify(text.slice(0, 120))}`,
        );
      }
    }
  });
});

/**
 * Shapes the cost charge must price, each one run kept under 8,000
 * characters so its length squared alone (under 0.26 million) can't
 * decline it: the delimiter count is searched up to just under the cap,
 * so the input is admitted and its parse is what gets timed.
 */
const AT_CAP: [string, (n: number) => string][] = [
  ["unmatched _ spread through a run", (n) => `**b** ${"_a ".repeat(n)}`],
  ["unmatched <u> spread through a run", (n) => `**b** ${"<u>a ".repeat(n)}`],
  // A matched pair re-lexes its content, so nested pairs are charged
  // the whole run: here in the wrong order, `*a _` … `_ a*`.
  [
    "nested pairs, wrong order",
    (n) => `**b** ${"*a _".repeat(n)}x${"_ a*".repeat(n)}`,
  ],
  // Charged as the rest of the run: ahead of a tail, each scans all of it.
  [
    "unmatched <u> ahead of a plain tail",
    (n) => `**b** ${"<u>a ".repeat(n)}${"word ".repeat(1_000)}`,
  ],
  [
    "unmatched ![a ahead of a plain tail",
    (n) => `**b** ${"![a".repeat(n)}${"word ".repeat(1_000)}`,
  ],
  // marked stops at every character of an email local part that ends in
  // `@` and reads on from each: 15 KB of it took 195 ms in Chromium.
  ["an email local part", (n) => `**b** ${"a.".repeat(n)}@`],
  // Inline HTML makes the worker answer `main`: the main thread parses it.
  [
    "an email local part after inline HTML",
    (n) => `<u>x</u> **b** ${"a.".repeat(n)}@`,
  ],
  [
    "email local parts through one run",
    (n) => `**b** ${`${"a.".repeat(200)}@ `.repeat(n)}`,
  ],
];

/** The largest `n` whose text costs no more than the cap. */
function largestUnderCap(make: (n: number) => string): string {
  const cost = (n: number) => markdownParseCost(parser(), make(n));
  let low = 0;
  let high = 1;
  while (cost(high) <= MARKDOWN_PASTE_MAX_COST) high *= 2;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (cost(mid) <= MARKDOWN_PASTE_MAX_COST) low = mid;
    else high = mid;
  }
  return make(low);
}

describe("Markdown paste admitted just under the cost cap", () => {
  it.each(AT_CAP)("%s", (_name, make) => {
    const text = largestUnderCap(make);
    expect(text.length).toBeLessThan(8_000);
    const { ms, markdown } = paste(text);
    expect(markdown, "admitted").toBe(true);
    expect(ms, `${text.length} chars`).toBeLessThan(BUDGET_MS);
  });
});

/**
 * Block shapes that fill the runs cap (`MARKDOWN_PASTE_MAX_RUNS`: inline
 * runs plus blank lines) rather than the cost cap: the largest text the
 * rule still converts, timed. Past the cap their blank lines decline them
 * before the block pass.
 */
const AT_RUNS_CAP: [string, (n: number) => string][] = [
  ["short paragraphs", (n) => `**b**\n\n${"a\n\n".repeat(n)}`],
  ["quoted paragraphs", (n) => `**b**\n\n${"> a\n\n".repeat(n)}`],
  ["loose list items", (n) => `**b**\n\n${"- a\n\n".repeat(n)}`],
  ["loose task items", (n) => `**b**\n\n${"- [ ] a\n\n".repeat(n)}`],
  ["email paragraphs", (n) => `**b**\n\n${"a@b.c\n\n".repeat(n)}`],
  ["blank lines", (n) => `**b**\n${"\n".repeat(n)}a`],
  // One run a line, no blank lines: past the cap the block pass stops at
  // the run that crosses it.
  ["headings", (n) => `**b**\n\n${"# a\n".repeat(n)}`],
  ["list items", (n) => `**b**\n\n${"- a\n".repeat(n)}`],
  [
    "table rows",
    (n) => `**b**\n\n| a | b |\n|---|---|\n${"| a | b |\n".repeat(n)}`,
  ],
];

/** The largest `n` whose text the rule converts. */
function largestConverted(make: (n: number) => string): string {
  const converts = (n: number) =>
    markdownPasteSlice(parser(), editor.schema, make(n), MODEL) !== null;
  let low = 0;
  let high = 1;
  while (converts(high)) high *= 2;
  while (high - low > 1) {
    const mid = (low + high) >> 1;
    if (converts(mid)) low = mid;
    else high = mid;
  }
  return make(low);
}

describe("Markdown paste admitted just under the runs cap", () => {
  it.each(AT_RUNS_CAP)("%s", (_name, make) => {
    const text = largestConverted(make);
    expect(text.length).toBeGreaterThan(1_000);
    const { ms } = paste(text);
    expect(ms, `${text.length} chars`).toBeLessThan(BUDGET_MS);
  });
});

describe("ordinary documents still paste as Markdown", () => {
  const docs = [
    "tests/TESTING.md",
    ...readdirSync("docs/superpowers/specs")
      .filter((file) => file.endsWith(".md"))
      .map((file) => `docs/superpowers/specs/${file}`),
  ];
  it.each(docs)("%s (first 64 KiB)", (file) => {
    const text = readFileSync(file, "utf8").slice(0, MAX);
    // Long runs dense with delimiters (a table cell or a paragraph full of
    // `code` and **bold**) are what fills the budget: say which file and
    // by how much, rather than only that it pasted as plain text.
    const cost = Math.round(markdownParseCost(parser(), text));
    const share = Math.round((cost / MARKDOWN_PASTE_MAX_COST) * 100);
    expect(
      cost,
      `${file}: Markdown paste cost ${cost} is ${share}% of MARKDOWN_PASTE_MAX_COST; split its longest paragraphs or table cells (tests/TESTING.md, "Markdown paste cost")`,
    ).toBeLessThanOrEqual(MARKDOWN_PASTE_MAX_COST);
    const { markdown } = paste(text);
    expect(markdown).toBe(true);
  });
});
