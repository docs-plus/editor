/**
 * Markdown to editor content: the Markdown paste rule (details spec E2,
 * P2.12) and the import engine (IM1) share it. Pure: no DOM, no editor,
 * no schema of its own. The caller passes the parser (the editor's
 * `editor.markdown`, or a headless `MarkdownManager` built from the
 * headless schema's extensions), the schema to check against and the
 * ProseMirror model classes (`MarkdownModel`).
 */
import type { JSONContent } from "@tiptap/core";
import type { Fragment, Mark as PMMark, Schema, Slice } from "@tiptap/pm/model";

/**
 * `Fragment` and `Slice` from `@tiptap/pm/model`, passed in rather than
 * imported: the paste rule is a lazy chunk of the editor, and a lazy chunk
 * that imports a module the editor's chunk group also loads splits that
 * group (about +1 KB gz, measured). Headless callers pass the same two.
 */
export interface MarkdownModel {
  Fragment: typeof Fragment;
  Slice: typeof Slice;
}

/** `editor.markdown`, or `new MarkdownManager({ extensions })` headless. */
export interface MarkdownParser {
  parse(markdown: string): JSONContent;
}

/** A marked token, as far as the raw HTML check reads it. */
export interface MarkdownToken {
  type: string;
  block?: boolean;
  tokens?: MarkdownToken[];
  items?: MarkdownToken[];
  /** A table's header cells and body rows. */
  header?: { tokens?: MarkdownToken[] }[];
  rows?: { tokens?: MarkdownToken[] }[][];
}

/** The tokens inside `token`: its own, a list's items, a table's cells. */
export function childTokens(token: MarkdownToken): MarkdownToken[] {
  const children = [...(token.tokens ?? []), ...(token.items ?? [])];
  for (const cell of token.header ?? []) children.push(...(cell.tokens ?? []));
  for (const row of token.rows ?? [])
    for (const cell of row) children.push(...(cell.tokens ?? []));
  return children;
}

/**
 * Most HTML tokens a paste may hold (tags, comments, declarations). The
 * worker hands a paste with any of them to the main thread, which reads
 * each with a `DOMParser`: 9,900 `<!-->` comments in list items took
 * 177–227 ms there. Past this the paste is plain text.
 */
export const MARKDOWN_PASTE_MAX_HTML_TOKENS = 1_000;

/** HTML tokens in `tokens`, at any depth, counting stops past `limit`. */
export function htmlTokenCount(
  tokens: readonly MarkdownToken[],
  limit = MARKDOWN_PASTE_MAX_HTML_TOKENS,
): number {
  let count = 0;
  const stack = [...tokens];
  while (stack.length > 0 && count <= limit) {
    const token = stack.pop() as MarkdownToken;
    if (token.type === "html") count++;
    stack.push(...childTokens(token));
  }
  return count;
}

/**
 * The paste rule's parser: `editor.markdown` (or a headless
 * `MarkdownManager`), whose `instance` is the marked instance it parses
 * with, so the rule can look for raw HTML blocks first.
 */
export interface MarkdownPasteParser extends MarkdownParser {
  instance: {
    lexer(markdown: string): MarkdownToken[];
    /** marked's lexer class and the instance's options (extensions included). */
    Lexer: new (
      options: never,
    ) => InlineRunLexer;
    defaults: unknown;
  };
}

/** The part of marked's `Lexer` the cost estimate drives. */
interface InlineRunLexer {
  lex(markdown: string): unknown;
  /** Queues a run for inline lexing after the block pass. */
  inline(src: string, tokens?: unknown[]): unknown[];
  inlineTokens(src: string, tokens?: unknown[]): unknown[];
}

/**
 * Longest plain text the paste rule parses (64 KiB). It runs on the main
 * thread during the paste, so anything longer pastes as plain text: a
 * 64 KiB list of formatted items still takes about 80 ms in Chromium.
 */
export const MARKDOWN_PASTE_MAX_CHARS = 64 * 1024;

/**
 * Most inline work the paste rule allows on the main thread, in
 * {@link markdownParseCost} units: at most about 25 ns each in Chromium in
 * the shapes measured, so about 25 ms on a desktop and under ~100 ms on a
 * slower phone. Worst measured at the cap in Chromium (2026-12-01, Apple
 * M5 Max, best of 5): inline `<span>` tags in list items, 22 ms to parse
 * (the whole main-thread replay, inserting the 339 items too, 30–74 ms);
 * nested emphasis pairs (`*a ` … ` a*`), 15–18 ms (61 ms in Bun);
 * unmatched `_` or `*` spread through one paragraph, 12–13 ms; hard breaks
 * and a long email local part, about 10 ms; closing parentheses after a
 * URL, 0.3 ms (55 ms before `extensions/markdown-linear` trimmed them in
 * one step). The specs' first 64 KiB cost at most 69% of it and parse in
 * under 5 ms.
 */
export const MARKDOWN_PASTE_MAX_COST = 1_000_000;

/**
 * What an inline tokenizer may scan ahead from: emphasis, strike and
 * highlight delimiters, code spans, links and images, HTML, escapes, table
 * pipes, emails, and the start of an autolink (`://`, `www.`).
 */
const DELIMITER = /[*_~=`<>[\]!|\\@]|:\/\/|www\./g;

/**
 * Most blocks the rule converts: inline runs (paragraphs, list items,
 * cells…) plus blank lines, which inside a list item each become an empty
 * paragraph. Each costs a few µs to tens of µs to parse and turn into
 * nodes; the longest design docs here have about 2,500 in their first
 * 64 KiB.
 */
export const MARKDOWN_PASTE_MAX_RUNS = 4_000;

/** Blank lines in `text` (linear). */
function blankLines(text: string): number {
  return text.match(/\n[ \t]*(?=\n)/g)?.length ?? 0;
}

/**
 * Deepest container nesting the rule parses: `>` markers, list markers and
 * indentation (two columns a level) before a line's text. marked recurses
 * once per level (`">".repeat(65000)` overflows the stack) and re-reads
 * the nested text at each, so deeper text pastes as plain text.
 */
export const MARKDOWN_PASTE_MAX_DEPTH = 32;

/** One container level: a quote marker, a list marker, or two columns. */
const CONTAINER_LEVEL =
  /(?: {0,3}>| {0,3}(?:[-*+]|\d{1,9}[.)])(?=[ \t]|$)| {2}|\t)/y;

/** The deepest container prefix of any line (linear, stops past the limit). */
export function maxNestingDepth(
  text: string,
  limit = MARKDOWN_PASTE_MAX_DEPTH,
): number {
  let deepest = 0;
  let at = 0;
  while (at <= text.length) {
    let depth = 0;
    CONTAINER_LEVEL.lastIndex = at;
    while (CONTAINER_LEVEL.exec(text)) {
      depth++;
      if (depth > limit) return depth;
      // A marker may be followed by its space; it belongs to the level.
      if (text[CONTAINER_LEVEL.lastIndex] === " ") CONTAINER_LEVEL.lastIndex++;
    }
    deepest = Math.max(deepest, depth);
    const end = text.indexOf("\n", at);
    if (end < 0) break;
    at = end + 1;
  }
  return deepest;
}

/**
 * Most table cells (header cells times table lines) the rule converts:
 * marked pads every body row to the header's width, so a wide header over
 * many rows is quadratic (8,000 columns over 16,000 lines took 23 s).
 * 100,000 is a 50-column table of 2,000 rows.
 */
export const MARKDOWN_PASTE_MAX_TABLE_CELLS = 100_000;

/** A table's delimiter row (marked: dashes, with a pipe or a colon). */
const DELIMITER_ROW = /^[ \t|:]*-[ \t|:-]*$/;
/** Blockquote markers and indentation before a line's text. */
const QUOTE_PREFIX = /^(?:[ \t]*>)*[ \t]*/;

/**
 * Cells in a table row: unescaped pipes, minus the outer ones. The same
 * rule as `cellCount` in `extensions/markdown-linear`, kept here because
 * this lazy chunk must not share a module with the editor's chunk group.
 */
function rowCells(row: string): number {
  let line = row.trim();
  if (line.startsWith("|")) line = line.slice(1);
  if (line.endsWith("|") && !line.endsWith("\\|")) line = line.slice(0, -1);
  return line.split(/(?<!\\)\|/).length;
}

/**
 * The cells marked would build for the tables in `text`: for each header
 * line followed by a delimiter row, the header's cells times the table's
 * lines (to the next blank line). Linear: each line is read once.
 */
export function tableCellWork(
  text: string,
  limit = MARKDOWN_PASTE_MAX_TABLE_CELLS,
): number {
  const lines = text.split("\n");
  const body = (line: string) =>
    line.slice(QUOTE_PREFIX.exec(line)?.[0].length ?? 0);
  let work = 0;
  for (let i = 0; i + 1 < lines.length; i++) {
    const delimiter = body(lines[i + 1]);
    if (!DELIMITER_ROW.test(delimiter) || !/[|:]/.test(delimiter)) continue;
    const header = body(lines[i]);
    if (header.trim() === "") continue;
    let end = i + 2;
    while (end < lines.length && body(lines[end]).trim() !== "") end++;
    work += rowCells(header) * (end - i);
    if (work > limit) return work;
    i = end - 1;
  }
  return work;
}

/** A run's length squared, in delimiter units (calibrated, see below). */
const LENGTH_SQUARED_DIVISOR = 250;

/**
 * The block pass with inline lexing stubbed out: marked's block tokens
 * (enough for the raw HTML check) and, exactly, the inline runs it would
 * tokenize (`inlineTokens`, whether a tokenizer calls it at once or marked
 * drains its queue after the pass). `watch` sees each run marked queues
 * (`inline`) while the pass is still running: the queue only grows, and a
 * lazy continuation line only lengthens its last run, so what `watch` sees
 * is a lower bound, and a `watch` that throws stops the pass there. The
 * block tokenizers are linear (`extensions/markdown-linear`).
 */
export function lexBlocks(
  parser: MarkdownPasteParser,
  text: string,
  watch: (queued: string) => void = () => {},
): { tokens: MarkdownToken[]; runs: string[] } {
  const runs: string[] = [];
  const lexer = new parser.instance.Lexer(parser.instance.defaults as never);
  const queue = lexer.inline.bind(lexer);
  lexer.inline = (src, tokens) => {
    const queued = queue(src, tokens);
    watch(src);
    return queued;
  };
  lexer.inlineTokens = (src, tokens = []) => {
    runs.push(src);
    return tokens;
  };
  return { tokens: lexer.lex(text) as MarkdownToken[], runs };
}

/**
 * Emphasis, strike and highlight delimiters: a matched pair re-lexes the
 * text between them, so nested pairs read the run again at each level.
 */
const PAIRED = new Set(["*", "_", "~", "="]);

/**
 * What the delimiters in `run` can scan: the whole run for a paired one,
 * the run from it to its end for any other.
 */
function delimiterReach(run: string): number {
  let reach = 0;
  for (const match of run.matchAll(DELIMITER))
    reach += PAIRED.has(match[0]) ? run.length : run.length - match.index;
  return reach;
}

/**
 * Characters marked's GFM text rule reads as an email's local part, in
 * maximal runs (greedy and global, so finding them is linear).
 */
const LOCAL_PART_RUN = /[\w.!#$%&'*+/=?`{|}~-]+/g;

/** A local part's charge, in delimiter units (calibrated, see below). */
const LOCAL_PART_DIVISOR = 10;

/**
 * What the local parts ending in `@` in `run` cost: marked's text rule
 * stops after every character of one, and at each stop its lookahead (and
 * the URL rule's email branch) reads on to the `@` and the start hooks
 * read the rest of the run. So each costs its length times the rest of
 * the run from it. A run without an `@` after it is read once.
 */
function localPartRescan(run: string): number {
  let work = 0;
  for (const match of run.matchAll(LOCAL_PART_RUN))
    if (run[match.index + match[0].length] === "@")
      work += match[0].length * (run.length - match.index);
  return work;
}

/**
 * What may start an inline HTML token: `<` and a letter (`<b>`), `/`
 * (`</b>`), `!` (`<!-->`, `<!a >`) or `?` (`<?x?>`).
 */
const INLINE_TAG = /<[A-Za-z!?/]/g;

/**
 * What one inline HTML token costs, in delimiter units: `@tiptap/markdown`
 * reads each with a `DOMParser` and ProseMirror's DOM parser, about 18 µs
 * in Chromium (`<span>`; about 20 µs for `<!-->`), and inline HTML makes
 * the paste worker hand the parse to the main thread. 700 a token admits
 * about 1,430 at the cap; the worker also answers plain text past
 * {@link MARKDOWN_PASTE_MAX_HTML_TOKENS} exact tokens. The main-thread
 * replay of `<span>` list items at the cap, parse and insertion, took
 * 30–74 ms on an Apple M5 Max.
 */
export const MARKDOWN_PASTE_TAG_COST = 700;

/** Inline HTML tags (or what could start one) in `run`. */
function inlineTags(run: string): number {
  return run.match(INLINE_TAG)?.length ?? 0;
}

/** {@link markdownParseCost} of one inline run. */
function runCost(run: string): number {
  return (
    delimiterReach(run) +
    (run.length * run.length) / LENGTH_SQUARED_DIVISOR +
    localPartRescan(run) / LOCAL_PART_DIVISOR +
    inlineTags(run) * MARKDOWN_PASTE_TAG_COST
  );
}

/** {@link markdownParseCost} of a set of inline runs. */
function runsCost(runs: readonly string[]): number {
  let cost = 0;
  for (const run of runs) cost += runCost(run);
  return cost;
}

/**
 * An upper bound on marked's inline work, from the runs the block pass
 * finds (never from a model of Markdown's block rules):
 * - its emphasis, strike and link tokenizers try each delimiter against
 *   the rest of its run, so many unmatched delimiters (`"*a "` repeated)
 *   are quadratic: 20 KB after one `**b**` takes about 3 s. A delimiter is
 *   charged the rest of its run, what the tokenizer scans from it, except
 *   `*`, `_`, `~` and `=`: a matched pair of those re-lexes the text it
 *   holds, so nested pairs (`*a _` … `_ a*`) read the run again at every
 *   level, and each is charged the whole run. (Charging every delimiter
 *   the whole run made a long table cell full of `code` and links cost as
 *   much as an attack.)
 * - at every inline stop marked copies the rest of the run for the start
 *   hooks (`src.slice(1)`), so a long run is quadratic even without
 *   delimiters (hard breaks, `Http ` repeated). Charged as the run's
 *   length squared over {@link LENGTH_SQUARED_DIVISOR};
 * - a run of email local-part characters ending in `@` (`"a."` repeated,
 *   then `@`) is read again from every character in it: 15 KB took 195 ms
 *   in Chromium. Charged as its length times the rest of the run from
 *   it, over {@link LOCAL_PART_DIVISOR};
 * - each inline HTML tag is parsed on its own (a `DOMParser` and a
 *   ProseMirror parse), on the main thread: 15,600 `<b>` in list items
 *   took 145 ms in Chromium. Charged {@link MARKDOWN_PASTE_TAG_COST} each.
 */
export function markdownParseCost(
  parser: MarkdownPasteParser,
  text: string,
): number {
  return runsCost(lexBlocks(parser, text).runs);
}

/**
 * Explicit Markdown syntax: a block marker at a line start, or paired
 * inline markers. Indentation alone is not syntax, so text pasted from a
 * terminal or an email never turns into a code block by itself. Linear in
 * the text: a link's text stops at the next bracket and its URL at the
 * next parenthesis, so a long line of `[` or `[a](` is read once.
 */
const BLOCK_SYNTAX =
  /^ {0,3}(?:#{1,6}[ \t]+\S|[-*+][ \t]+\S|\d{1,9}[.)][ \t]+\S|>|```|~~~|(?:[-*_][ \t]*){3,}$|\|.*\|[ \t]*$)/m;
const INLINE_SYNTAX =
  /\*\*[^*\n]+\*\*|__[^_\n]+__|(?:^|[^\w*])\*[^*\s][^*\n]*\*(?![\w*])|(?:^|[^\w_])_[^_\s][^_\n]*_(?!\w)|`[^`\n]+`|!?\[[^[\]\n]+\]\([^()\s]+\)|~~[^~\n]+~~/;

/** Cheap check before parsing: does the text use any Markdown syntax? */
export function hasMarkdownSyntax(text: string): boolean {
  return BLOCK_SYNTAX.test(text) || INLINE_SYNTAX.test(text);
}

/** Link marks, whatever the schema calls them (`hyperlink` here). */
const isLinkMark = (type: string) => /link$/i.test(type);

/** A link the parser made from a bare URL or address (GFM autolink). */
function isAutolink(text: string, href: unknown): boolean {
  if (typeof href !== "string") return false;
  return (
    href === text ||
    href === `http://${text}` ||
    href === `https://${text}` ||
    href === `mailto:${text}`
  );
}

const PLAIN_TYPES: ReadonlySet<string> = new Set([
  "doc",
  "paragraph",
  "text",
  "hardBreak",
]);

/**
 * Whether parsed content carries any formatting: a block other than a
 * paragraph, or a mark. A bare URL is not formatting: the link and embed
 * paste rules already handle it.
 */
export function hasMarkdownFormatting(content: JSONContent): boolean {
  if (content.type && !PLAIN_TYPES.has(content.type)) return true;
  for (const mark of content.marks ?? []) {
    if (
      !isLinkMark(mark.type) ||
      !isAutolink(content.text ?? "", mark.attrs?.href)
    ) {
      return true;
    }
  }
  return (content.content ?? []).some(hasMarkdownFormatting);
}

/**
 * `content` without link marks that have no target. The link extension
 * empties an unsafe href (`javascript:`, `data:`) where an HTML paste
 * drops the link: either way the text stays, unlinked.
 */
/** A mark as ProseMirror JSON. */
type JSONMark = NonNullable<JSONContent["marks"]>[number];

/**
 * Links without an `href` lose their mark, and each node's marks are
 * resolved as the schema allows (`addToSet`): ``**`code`**`` gives bold
 * and inline code, which exclude each other, so the code mark wins, as in
 * an HTML paste. Without this the whole paste fell back to plain text.
 */
function withAllowedMarks(schema: Schema, content: JSONContent): JSONContent {
  const result: JSONContent = { ...content };
  if (content.marks) {
    let set: readonly PMMark[] = [];
    for (const mark of content.marks) {
      const type = schema.marks[mark.type];
      if (!type || (isLinkMark(mark.type) && !mark.attrs?.href)) continue;
      set = type.create(mark.attrs).addToSet(set);
    }
    result.marks = set.map((mark) => mark.toJSON() as JSONMark);
  }
  if (content.content)
    result.content = content.content.map((child) =>
      withAllowedMarks(schema, child),
    );
  return result;
}

/** The blocks of `json` as a fragment of `schema`, each one checked. */
function checkedFragment(
  schema: Schema,
  json: JSONContent,
  model: MarkdownModel,
): Fragment {
  const fragment = model.Fragment.fromJSON(schema, json.content ?? []);
  fragment.forEach((node) => {
    node.check();
  });
  return fragment;
}

/**
 * The blocks `markdown` parses to, checked against `schema`. Throws when
 * the result does not fit it (an unknown node, or content a node can't
 * hold). Never adds a title: the caller decides where the blocks go.
 */
export function parseMarkdownFragment(
  parser: MarkdownParser,
  schema: Schema,
  markdown: string,
  model: MarkdownModel,
): Fragment {
  return checkedFragment(
    schema,
    withAllowedMarks(schema, parser.parse(markdown)),
    model,
  );
}

/**
 * Whether the Markdown has a raw HTML block (`<div>`, `<p>` or `<img>` on
 * lines of its own, at any depth). The parser reads one against the
 * title-first schema, so its first block becomes a level-1 heading (an
 * empty one for `<img>`), where an HTML paste fits it to the caret.
 * Inline HTML keeps only its inline content and is fine.
 */
export function hasHtmlBlock(tokens: readonly MarkdownToken[]): boolean {
  return tokens.some(
    (token) =>
      (token.type === "html" && token.block === true) ||
      hasHtmlBlock(childTokens(token)),
  );
}

/**
 * The paste rule (E2): when the clipboard holds only plain text and it
 * parses as Markdown with formatting, the slice to paste; otherwise null,
 * and the editor pastes plain text as it always has. Also null for text
 * over `MARKDOWN_PASTE_MAX_CHARS`, for text whose parse would be slow
 * (`markdownParseCost` over `MARKDOWN_PASTE_MAX_COST`) and for Markdown
 * with a raw HTML block.
 * The slice is opened as deep as it goes, as ProseMirror opens a parsed
 * HTML paste, so one formatted line joins the paragraph at the caret.
 * Returned from `clipboardTextParser`, it then goes through the same
 * `transformPasted` and `handlePaste` props as an HTML paste.
 */
export function markdownPasteSlice(
  parser: MarkdownPasteParser,
  schema: Schema,
  pasted: string,
  model: MarkdownModel,
): Slice | null {
  if (pasted.length > MARKDOWN_PASTE_MAX_CHARS) return null;
  // Line breaks as marked reads them, so every check below sees the lines
  // the parser builds (a CRLF or CR-only table was invisible to them).
  const text = pasted.replace(/\r\n?/g, "\n");
  if (!hasMarkdownSyntax(text)) return null;
  let fragment: Fragment;
  try {
    // Blank lines count towards the runs cap on their own, so past it the
    // text is declined before the block pass, which on 64 KiB of short
    // paragraphs takes most of the paste's time budget.
    const blanks = blankLines(text);
    if (blanks > MARKDOWN_PASTE_MAX_RUNS) return null;
    if (maxNestingDepth(text) > MARKDOWN_PASTE_MAX_DEPTH) return null;
    if (tableCellWork(text) > MARKDOWN_PASTE_MAX_TABLE_CELLS) return null;
    // Text that would keep the parser busy pastes as plain text instead.
    // The queued runs are a lower bound, so the pass stops as soon as they
    // cross a cap (the throw lands in the catch below): 64 KiB of headings
    // is never read to its end. The exact check follows the pass.
    let queued = blanks;
    let queuedCost = 0;
    const { tokens, runs } = lexBlocks(parser, text, (run) => {
      queued++;
      queuedCost += runCost(run);
      if (
        queued > MARKDOWN_PASTE_MAX_RUNS ||
        queuedCost > MARKDOWN_PASTE_MAX_COST
      )
        throw new Error("over the paste caps");
    });
    if (
      runs.length + blanks > MARKDOWN_PASTE_MAX_RUNS ||
      runsCost(runs) > MARKDOWN_PASTE_MAX_COST
    )
      return null;
    if (hasHtmlBlock(tokens)) return null;
    const json = withAllowedMarks(schema, parser.parse(text));
    if (!hasMarkdownFormatting(json)) return null;
    fragment = checkedFragment(schema, json, model);
  } catch {
    return null;
  }
  return fragment.size > 0 ? model.Slice.maxOpen(fragment) : null;
}
