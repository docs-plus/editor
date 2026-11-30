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
  // Each delimiter is charged the rest of its run, so unmatched ones ahead
  // of a long plain tail are charged (and scan) the whole tail.
  [
    "unmatched delimiters, then a long tail",
    (size) =>
      `${"_a *a ".repeat(Math.floor(size / 48))}${"word ".repeat(size)}`,
  ],
  [
    "unmatched delimiters, then hard breaks",
    (size) => `${"*a ".repeat(Math.floor(size / 24))}${"a  \n".repeat(size)}`,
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
