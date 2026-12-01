/**
 * Markdown tokenizers that stay linear in the text (P2.12 paste, IM1
 * import). The stock ones re-read the whole rest of the document at every
 * block or inline stop, so parsing is quadratic in its length:
 *
 * - **Task list** (`@tiptap/extension-list`): `parseIndentedBlocks` splits
 *   the whole remainder into lines at every top-level block.
 * - **Table** (`@tiptap/extension-table`): `start` splits the whole
 *   remainder at every paragraph, and `tokenize` at every block.
 * - **Underline** (`@tiptap/extension-underline`): `start` lowercases the
 *   whole remainder at every inline stop.
 * - **URL** (`marked`): trailing punctuation is trimmed one character per
 *   pass over the URL.
 *
 * Each replacement decides from the next line or two (or a short window)
 * and hands the stock code only the text the construct can span, so it
 * produces the same tokens. Upstream issues to file: one per item above.
 */
import { TaskList } from "@tiptap/extension-list";
import { Table } from "@tiptap/extension-table";
import { Underline } from "@tiptap/extension-underline";
import { Marked, type marked, type TokenizerObject } from "marked";

/** The line of `src` starting at `from`, and where the next one starts (-1: none). */
function lineAt(src: string, from: number): [string, number] {
  const end = src.indexOf("\n", from);
  return end < 0 ? [src.slice(from), -1] : [src.slice(from, end), end + 1];
}

const BLANK = /^[ \t]*$/;
const TASK_ITEM = /^\s*[-+*]\s+\[[ xX]\]\s/;

/** Leading whitespace width (a tab counts as one, as the stock code does). */
const indentOf = (line: string) => /^\s*/.exec(line)?.[0].length ?? 0;

/**
 * How much of `src` a task list starting here can span, which is where
 * `parseIndentedBlocks` stops: leading blank lines, then task items with
 * the lines indented deeper than the current item, up to a line that is
 * neither, or to a blank run followed by a line no deeper than the item
 * (another item included: the stock parser ends the list there). 0 when
 * the first non-blank line isn't a task item. Each line is read once.
 */
export function taskListExtent(src: string): number {
  let at = 0;
  let indent = -1;
  /** Where the current blank run began (-1: not in one). */
  let blankFrom = -1;
  while (at >= 0 && at < src.length) {
    const [line, next] = lineAt(src, at);
    if (BLANK.test(line)) {
      if (blankFrom < 0) blankFrom = at;
    } else if (indent >= 0 && indentOf(line) > indent) {
      blankFrom = -1;
    } else if (indent >= 0 && blankFrom >= 0) {
      return blankFrom;
    } else if (TASK_ITEM.test(line)) {
      // Nested lines are measured against the current item, which may be
      // shallower than the first (` - [ ] a\n- [ ] b\n\tc` nests `c`).
      indent = indentOf(line);
      blankFrom = -1;
    } else {
      return indent < 0 ? 0 : at;
    }
    at = next;
  }
  return indent < 0 ? 0 : src.length;
}

const taskListTokenizer = TaskList.config.markdownTokenizer;

export const LinearTaskList = TaskList.extend({
  markdownTokenizer: taskListTokenizer && {
    ...taskListTokenizer,
    tokenize(src, tokens, lexer) {
      const extent = taskListExtent(src);
      if (extent === 0) return undefined;
      return taskListTokenizer.tokenize(src.slice(0, extent), tokens, lexer);
    },
  },
});

/** GFM's delimiter row, as `@tiptap/extension-table` reads it. */
const DELIMITER_ROW = /^[ \t|:]*-[ \t|:-]*$/;

/** A line that starts another block, which ends a table (GFM). */
const BLOCK_LINE =
  /^ {0,3}(?:$|#{1,6}(?:[ \t]|$)|>|```|~~~|[-*+][ \t]|\d{1,9}[.)][ \t]|(?:[-*_][ \t]*){3,}$|<)/;

/** Cells in a table row: pipes not escaped, minus the outer ones. */
export function cellCount(row: string): number {
  let line = row.trim();
  if (line.startsWith("|")) line = line.slice(1);
  if (line.endsWith("|") && !line.endsWith("\\|")) line = line.slice(0, -1);
  return line.split(/(?<!\\)\|/).length;
}

/**
 * The table that starts here, as far as it goes: a header row, a
 * delimiter row with a pipe and as many cells, then rows up to a blank line or a
 * line that starts another block. Null when no table starts here. Reads
 * the table's own lines only.
 */
export function tableAt(src: string): string | null {
  const [first, next] = lineAt(src, 0);
  if (next < 0) return null;
  const [second, after] = lineAt(src, next);
  // The stock tokenizer needs a pipe in the delimiter row (not the header:
  // `Name\n---|` is a one-column table), and declines otherwise.
  if (!DELIMITER_ROW.test(second) || !second.includes("|")) return null;
  if (cellCount(first) !== cellCount(second)) return null;
  let at = after;
  while (at >= 0 && at < src.length) {
    const [line, following] = lineAt(src, at);
    if (BLOCK_LINE.test(line)) return src.slice(0, at - 1);
    at = following;
  }
  return src;
}

/** A table starts here (see {@link tableAt}). */
export function tableStartsAt(src: string): boolean {
  return tableAt(src) !== null;
}

const tableTokenizer = Table.config.markdownTokenizer;

export const LinearTable = Table.extend({
  markdownTokenizer: tableTokenizer && {
    ...tableTokenizer,
    // marked calls `start` on the paragraph from its second character, so
    // it can never see a line start; its GFM paragraph rule already ends a
    // paragraph where a table begins, and `tokenize` runs there.
    start: () => -1,
    tokenize(src, tokens, lexer) {
      const table = tableAt(src);
      return table === null
        ? undefined
        : tableTokenizer.tokenize(table, tokens, lexer);
    },
  },
});

/**
 * How far `start` looks for `<u>`. Past it, -1 is safe: marked's text rule
 * stops at every `<`, so the tokenizer still gets its turn there.
 */
const UNDERLINE_WINDOW = 256;
const underlineTokenizer = Underline.config.markdownTokenizer;

export const LinearUnderline = Underline.extend({
  markdownTokenizer: underlineTokenizer && {
    ...underlineTokenizer,
    start: (src) => src.slice(0, UNDERLINE_WINDOW).search(/<u>/i),
  },
});

/** Trailing punctuation marked trims from a URL, one character per pass. */
const TRIMMED = /[?!.,:;*_'"~)]/;
/** Runs up to this long go to marked's own trim. */
const MAX_TRAILING_RUN = 32;

type UrlTokenizer = NonNullable<TokenizerObject["url"]>;
type TableTokenizer = NonNullable<TokenizerObject["table"]>;
type ParagraphTokenizer = NonNullable<TokenizerObject["paragraph"]>;
type BlockRules = { block: { table: RegExp; paragraph: RegExp } };

/** Where a table's optional rows begin, in marked's table rule source. */
const TABLE_ROWS = "(?:\\n((?:(?! *\\n|";

const linearParagraphs = new Map<string, RegExp | null>();

/**
 * marked's GFM paragraph rule with its "a table starts here" lookahead cut
 * after the delimiter row. The rule embeds the whole table pattern, rows
 * included, so at every line of a paragraph it read every following row
 * to the end of the block. The rows are optional, so the lookahead is
 * true or false exactly as before. Null when the rule has no table in it
 * (non-GFM) or its shape changed: then marked's own is used.
 */
function linearParagraph(rules: BlockRules["block"]): RegExp | null {
  const source = rules.paragraph.source;
  let cached = linearParagraphs.get(source);
  if (cached !== undefined) return cached;
  const table = rules.table.source.replace(/^\^/, "");
  const rows = table.indexOf(TABLE_ROWS);
  cached =
    rows > 0 && source.includes(table)
      ? new RegExp(
          source.replace(table, `${table.slice(0, rows)}(?:\\n|$)`),
          rules.paragraph.flags,
        )
      : null;
  linearParagraphs.set(source, cached);
  return cached;
}

/** marked's `paragraph` tokenizer with {@link linearParagraph}'s rule. */
const paragraph = function (
  this: { rules: BlockRules; lexer: { inline(text: string): unknown[] } },
  src: string,
) {
  const rule = linearParagraph(this.rules.block);
  if (!rule) return false;
  const cap = rule.exec(src);
  if (!cap) return undefined;
  const text = cap[1].endsWith("\n") ? cap[1].slice(0, -1) : cap[1];
  return {
    type: "paragraph" as const,
    raw: cap[0],
    text,
    tokens: this.lexer.inline(text),
  };
} as unknown as ParagraphTokenizer;

/**
 * marked's `table` tokenizer, declined at once when the first two lines
 * can't be a table (no pipe, no delimiter row, or different cell counts).
 * marked's own reads every following row before it checks the counts, at
 * each line of a paragraph of such lines. `false` hands real candidates to
 * marked's tokenizer unchanged.
 */
const table = ((src: string) => {
  const [first, next] = lineAt(src, 0);
  if (next < 0) return undefined;
  const [second] = lineAt(src, next);
  // marked's own rule: a header line (pipes optional, `a\n:-` is a table)
  // and a delimiter row with as many cells. It checks the rest.
  return DELIMITER_ROW.test(second) && cellCount(first) === cellCount(second)
    ? false
    : undefined;
}) as unknown as TableTokenizer;
type Rules = { inline: { url: RegExp; _backpedal: RegExp } };

/**
 * marked's `url` tokenizer with the trailing run cut to
 * {@link MAX_TRAILING_RUN} first. marked removes every trailing character
 * of that set anyway, so the link is the same; only the passes go.
 */
const url = function (this: { rules: Rules }, src: string) {
  const cap = this.rules.inline.url.exec(src);
  if (!cap || cap[2] === "@") return false;
  let run = 0;
  while (run < cap[0].length && TRIMMED.test(cap[0][cap[0].length - 1 - run]))
    run++;
  if (run <= MAX_TRAILING_RUN) return false;
  // marked keeps a `(…)` group whole: from a `(` to the first `)` after it.
  // Every `(` comes before the run, so only its first `)` can close one,
  // and does when no `)` comes between the last `(` and the run.
  const from = cap[0].length - run;
  const before = cap[0].slice(0, from);
  const close = cap[0].indexOf(")", from);
  const kept =
    close >= 0 && before.lastIndexOf("(") > before.lastIndexOf(")")
      ? close - from + 1 + MAX_TRAILING_RUN
      : MAX_TRAILING_RUN;
  if (kept >= run) return false;
  let text = cap[0].slice(0, from + kept);
  let previous: string;
  do {
    previous = text;
    text = this.rules.inline._backpedal.exec(text)?.[0] ?? "";
  } while (previous !== text);
  return {
    type: "link" as const,
    raw: text,
    text,
    href: cap[1] === "www." ? `http://${text}` : text,
    tokens: [{ type: "text" as const, raw: text, text }],
  };
} as unknown as UrlTokenizer;

/**
 * A `marked` instance for one `MarkdownManager`, with the linear URL trim.
 * One per editor: with the module-wide default, every editor adds its
 * tokenizers to `marked` and stays reachable after destroy. The option is
 * typed as that default; the manager only uses `Lexer`, `lexer`,
 * `defaults`, `use` and `setOptions`, which a `Marked` instance has.
 */
export function createLinearMarked(): typeof marked {
  return new Marked({
    tokenizer: { url, table, paragraph },
  }) as unknown as typeof marked;
}
