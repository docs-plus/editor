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

/**
 * How much of `src` a task list starting here can span: leading blank
 * lines, then task items with the blank and indented lines between and
 * under them, up to the first other line. 0 when the first non-blank line
 * isn't a task item. `parseIndentedBlocks` stops at that same line.
 */
export function taskListExtent(src: string): number {
  let at = 0;
  let seen = false;
  while (at >= 0 && at < src.length) {
    const [line, next] = lineAt(src, at);
    if (BLANK.test(line) || (seen && /^\s/.test(line))) {
      // Blank, or nested under an item.
    } else if (TASK_ITEM.test(line)) {
      seen = true;
    } else {
      return seen ? at : 0;
    }
    at = next;
  }
  return seen ? src.length : 0;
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

/** A table can start here: a pipe in the first line, a delimiter row in the second. */
export function tableStartsAt(src: string): boolean {
  const [first, next] = lineAt(src, 0);
  if (next < 0 || !first.includes("|")) return false;
  const [second] = lineAt(src, next);
  return DELIMITER_ROW.test(second) && second.includes("|");
}

const tableTokenizer = Table.config.markdownTokenizer;

export const LinearTable = Table.extend({
  markdownTokenizer: tableTokenizer && {
    ...tableTokenizer,
    start: (src) => (tableStartsAt(src) ? 0 : -1),
    tokenize(src, tokens, lexer) {
      if (!tableStartsAt(src)) return undefined;
      // A table ends at a blank line; the stock code never reads past it.
      const blank = src.indexOf("\n\n");
      return tableTokenizer.tokenize(
        blank < 0 ? src : src.slice(0, blank),
        tokens,
        lexer,
      );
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
const TRIMMED = /[?!.,:;*_'"~]/;
/** Runs up to this long go to marked's own trim. */
const MAX_TRAILING_RUN = 32;

type UrlTokenizer = NonNullable<TokenizerObject["url"]>;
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
  let text = cap[0].slice(0, cap[0].length - run + MAX_TRAILING_RUN);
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
  return new Marked({ tokenizer: { url } }) as unknown as typeof marked;
}
