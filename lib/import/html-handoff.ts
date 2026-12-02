/**
 * Raw HTML inside Markdown (onboarding design §4.6, v7). The import worker
 * has no `DOMParser`, so it never parses HTML: each top-level Markdown
 * block that holds raw HTML (an HTML block, or a paragraph, list or table
 * with inline tags) is rendered to an HTML string by `marked` and replaced
 * in the text by a placeholder paragraph. The renderer thread runs each
 * string through the sanitiser and the schema parse
 * (`sanitize-html.ts`) and splices the blocks back in place of their
 * placeholders.
 *
 * Without this, `@tiptap/markdown` would parse the HTML itself with the
 * page's `DOMParser` on the renderer, unsanitised, and leave it as literal
 * text in the worker.
 */
import type { Token } from "marked";

import { createLinearMarked } from "@/extensions/markdown-linear";

import {
  MAX_DRAFT_HTML_CHARS,
  MAX_HTML_ELEMENT_ATTRIBUTES,
  MAX_HTML_FRAGMENT_CHARS,
  MAX_HTML_FRAGMENT_DEPTH,
  MAX_HTML_FRAGMENT_ITEMS,
} from "./manifest";
import { HTML_CLOSE, HTML_OPEN } from "./markdown-prepass";

/** Fragments one document may hand over; past it, HTML stays text. */
export const MAX_HTML_FRAGMENTS = 2000;

function containsHtml(token: Token): boolean {
  if (token.type === "html") return true;
  type Cell = { tokens: Token[] };
  const nested = token as unknown as {
    tokens?: Token[];
    items?: Token[];
    header?: Cell[];
    rows?: Cell[][];
  };
  if (nested.tokens?.some(containsHtml)) return true;
  if (nested.items?.some(containsHtml)) return true;
  if (nested.header?.some((cell) => cell.tokens.some(containsHtml)))
    return true;
  return (
    nested.rows?.some((row) =>
      row.some((cell) => cell.tokens.some(containsHtml)),
    ) ?? false
  );
}

export type HtmlHandoff = {
  text: string;
  html: string[];
  /** Tables sliced by rows to fit one task each ({@link sliceTable}). */
  splitTables: number;
};

/** A draft past `MAX_DRAFT_HTML_CHARS` or `MAX_DRAFT_JSON_CHARS`. */
export class DraftTooLargeError extends Error {
  constructor() {
    super("draft too large");
  }
}

/** Trailing newlines off, without a regex scanning the whole text. */
function trimNewlines(text: string): string {
  let end = text.length;
  while (end > 0 && text.charCodeAt(end - 1) === 10) end -= 1;
  return text.slice(0, end);
}

let marked: ReturnType<typeof createLinearMarked> | null = null;

/**
 * Plain GFM with the linear tokenizers (no quadratic paths), and none of
 * the editor's own tokens, so every token it makes it can also render.
 */
function getMarked() {
  marked ??= createLinearMarked();
  return marked;
}

const isLetter = (c: number) => (c | 32) >= 97 && (c | 32) <= 122;
const isSpace = (c: number) =>
  c === 32 || c === 9 || c === 10 || c === 12 || c === 13;

// The HTML tokenizer's states inside a start tag (WHATWG §13.2.5.8–.40).
const TAG_NAME = 0;
const BEFORE_NAME = 1;
const NAME = 2;
const AFTER_NAME = 3;
const BEFORE_VALUE = 4;
const QUOTED = 5;
const UNQUOTED = 6;
const AFTER_QUOTED = 7;
const SELF_CLOSING = 8;

/**
 * A start tag's attributes as the HTML tokenizer makes them (duplicates
 * included), from `from` (just past `<x`). Returns the count and the index
 * of the closing `>` (or the end).
 */
function scanStartTag(html: string, from: number): [number, number] {
  let attributes = 0;
  let state = TAG_NAME;
  let quote = 0;
  let i = from;
  for (; i < html.length; i += 1) {
    const c = html.charCodeAt(i);
    if (state === QUOTED) {
      if (c === quote) state = AFTER_QUOTED;
      continue;
    }
    if (c === 62) break; // >
    switch (state) {
      case TAG_NAME:
        if (isSpace(c)) state = BEFORE_NAME;
        else if (c === 47) state = SELF_CLOSING;
        break;
      case BEFORE_NAME:
      case AFTER_NAME:
        if (isSpace(c)) break;
        if (c === 47) state = SELF_CLOSING;
        else if (c === 61 && state === AFTER_NAME) state = BEFORE_VALUE;
        else {
          attributes += 1;
          state = NAME;
        }
        break;
      case NAME:
        if (c === 47) state = SELF_CLOSING;
        else if (isSpace(c)) state = AFTER_NAME;
        else if (c === 61) state = BEFORE_VALUE;
        break;
      case BEFORE_VALUE:
        if (isSpace(c)) break;
        if (c === 34 || c === 39) {
          quote = c;
          state = QUOTED;
        } else state = UNQUOTED;
        break;
      case UNQUOTED:
        if (isSpace(c)) state = BEFORE_NAME;
        break;
      case AFTER_QUOTED:
      case SELF_CLOSING:
        if (isSpace(c)) state = BEFORE_NAME;
        else if (c === 47) state = SELF_CLOSING;
        else {
          attributes += 1;
          state = NAME;
        }
        break;
    }
  }
  return [attributes, i];
}

/** Elements with no end tag: they never stay open. */
const VOID = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "keygen",
  "link",
  "meta",
  "param",
  "source",
  "track",
  "wbr",
]);

/** A tag's name, lowercased, from just past `<` or `</`. */
function tagName(html: string, from: number): string {
  let end = from;
  while (end < html.length) {
    const c = html.charCodeAt(end);
    if (isSpace(c) || c === 47 || c === 62) break;
    end += 1;
  }
  // HTML lowercases ASCII only; `toLowerCase()` would also fold U+212A
  // (Kelvin) into `k` and close an element the parser keeps open.
  return html
    .slice(from, end)
    .replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) | 32));
}

/**
 * Where markup the parser never makes an element of ends: a comment
 * (`<!-- … -->`, or `--!>`), a declaration (`<!…>`), a processing
 * instruction or a bogus end tag (`<?…>`, `</3…>`), each skipped whole so
 * a tag inside it is never counted. -1: it runs to the end.
 *
 * A comment ends as the HTML tokenizer ends it (WHATWG §13.2.5.43–.52):
 * `<!-->` and `<!--->` at once, else at the first `--` followed by `>`
 * or `!>`. One forward scan, so each comment costs only its own length
 * (searching for `-->` and `--!>` separately ran to the end of the input
 * for every comment).
 */
function skipMarkup(html: string, at: number): number {
  if (html.startsWith("<!--", at)) {
    if (html.startsWith(">", at + 4)) return at + 5;
    if (html.startsWith("->", at + 4)) return at + 6;
    for (
      let dashes = html.indexOf("--", at + 4);
      dashes !== -1;
      dashes = html.indexOf("--", dashes + 1)
    ) {
      if (html.charCodeAt(dashes + 2) === 62) return dashes + 3; // -->
      if (html.startsWith("!>", dashes + 2)) return dashes + 4; // --!>
    }
    return -1;
  }
  const end = html.indexOf(">", at + 2);
  return end === -1 ? -1 : end + 1;
}

/** Just past the `]]>` ending a CDATA section at `at`; -1: never. */
function cdataEnd(html: string, at: number): number {
  const end = html.indexOf("]]>", at + 9);
  return end === -1 ? -1 : end + 3;
}

export type FragmentCost = {
  /** Start tags plus their attributes. */
  items: number;
  /** The most attributes on one element. */
  maxAttributes: number;
  /**
   * How deep elements can nest: each name's start tags less its end tags
   * (an end tag with none of its name open is ignored, as the parser
   * does), summed. The parser's implied elements (`tbody`, a rebuilt
   * `<b>`) can add a few per level, not more.
   */
  maxDepth: number;
};

/**
 * What parsing `html` costs, estimated in one pass without a DOM: start
 * tags and their attributes as the HTML tokenizer makes them, and how
 * deep they can nest (the parser and the schema parse both do work per
 * open element for every tag, so depth × tags is the cost of a deep
 * fragment). A pre-filter in the worker: the parser's own rules (raw-text
 * elements, implied and rebuilt elements) can differ, so `htmlToBlocks`
 * measures the parsed fragment itself before the schema parse.
 */
export function fragmentCost(html: string): FragmentCost {
  let items = 0;
  let maxAttributes = 0;
  let depth = 0;
  let maxDepth = 0;
  const open = new Map<string, number>();
  let i = html.indexOf("<");
  while (i !== -1) {
    const next = html.charCodeAt(i + 1);
    if (next === 47 && isLetter(html.charCodeAt(i + 2))) {
      // An end tag closes one open element of its name, if any.
      const name = tagName(html, i + 2);
      const count = open.get(name) ?? 0;
      if (count > 0) {
        open.set(name, count - 1);
        depth -= 1;
      }
      const [, end] = scanStartTag(html, i + 2);
      i = html.indexOf("<", end);
      continue;
    }
    if (next === 33 || next === 63 || next === 47) {
      // `<!`, `<?` and `</` + not a letter: no element.
      const end = skipMarkup(html, i);
      if (end === -1) break;
      i = html.indexOf("<", end);
      continue;
    }
    if (!isLetter(next)) {
      i = html.indexOf("<", i + 1);
      continue;
    }
    const name = tagName(html, i + 1);
    const [attributes, end] = scanStartTag(html, i + 2);
    items += 1 + attributes;
    maxAttributes = Math.max(maxAttributes, attributes);
    if (!VOID.has(name)) {
      open.set(name, (open.get(name) ?? 0) + 1);
      depth += 1;
      maxDepth = Math.max(maxDepth, depth);
    }
    i = html.indexOf("<", end);
  }
  return { items, maxAttributes, maxDepth };
}

/**
 * Whether one fragment is more than the window's thread may parse in one
 * task (the `MAX_HTML_FRAGMENT_*` caps).
 */
export function fragmentTooLarge(html: string): boolean {
  if (html.length > MAX_HTML_FRAGMENT_CHARS) return true;
  const cost = fragmentCost(html);
  return (
    cost.items > MAX_HTML_FRAGMENT_ITEMS ||
    cost.maxAttributes > MAX_HTML_ELEMENT_ATTRIBUTES ||
    cost.maxDepth > MAX_HTML_FRAGMENT_DEPTH
  );
}

/**
 * Well-formed HTML (mammoth's: every element closed, no raw `<` in text)
 * split at its top-level elements, each with the text before it. Tags
 * end as the tokenizer ends them (a `>` in a quoted value doesn't end an
 * end tag either), comments and other markup are skipped whole, and an
 * end tag closes the innermost open element of its name (and those inside
 * it), or nothing when none is open: a stray `</tr>` never ends a table.
 */
function topLevelPieces(html: string): string[] {
  const pieces: string[] = [];
  const stack: string[] = [];
  const counts = new Map<string, number>();
  let start = 0;
  let i = html.indexOf("<");
  while (i !== -1) {
    const next = html.charCodeAt(i + 1);
    let end: number;
    if (next === 47 && isLetter(html.charCodeAt(i + 2))) {
      const name = tagName(html, i + 2);
      [, end] = scanStartTag(html, i + 2);
      if ((counts.get(name) ?? 0) === 0) {
        i = html.indexOf("<", end + 1);
        continue;
      }
      let top: string | undefined;
      do {
        top = stack.pop() as string;
        counts.set(top, (counts.get(top) ?? 1) - 1);
      } while (top !== name);
    } else if (next === 33 || next === 63 || next === 47) {
      const after = skipMarkup(html, i);
      if (after === -1) break;
      i = html.indexOf("<", after);
      continue;
    } else if (isLetter(next)) {
      const name = tagName(html, i + 1);
      [, end] = scanStartTag(html, i + 2);
      if (!VOID.has(name) && html.charCodeAt(end - 1) !== 47) {
        stack.push(name);
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    } else {
      i = html.indexOf("<", i + 1);
      continue;
    }
    if (stack.length === 0) {
      pieces.push(html.slice(start, end + 1));
      start = end + 1;
    }
    i = html.indexOf("<", end + 1);
  }
  if (start < html.length) pieces.push(html.slice(start));
  return pieces;
}

/**
 * One element: its name, where it starts and ends, and where its content
 * ends (its end tag's `<`, or `end` when the parser closes it without
 * one).
 */
type Span = { name: string; start: number; end: number; inner: number };

const ROW_GROUP_ENDS = [
  "tbody",
  "thead",
  "tfoot",
  "caption",
  "col",
  "colgroup",
];
/**
 * Start tags that close an open cell, row or row group without its end
 * tag, as the parser's "in cell", "in row" and "in table body" modes do
 * (outside a table nested in it).
 */
const ENDED_BY = new Map<string, Set<string>>([
  ["td", new Set(["td", "th", "tr", ...ROW_GROUP_ENDS])],
  ["th", new Set(["td", "th", "tr", ...ROW_GROUP_ENDS])],
  ["tr", new Set(["tr", ...ROW_GROUP_ENDS])],
  ["tbody", new Set(ROW_GROUP_ENDS)],
  ["thead", new Set(ROW_GROUP_ENDS)],
  ["tfoot", new Set(ROW_GROUP_ENDS)],
]);

/**
 * Elements whose content the tokenizer reads as text up to their own end
 * tag (or, for `plaintext`, to the end; `noscript` too while scripting
 * is on). A table holding one is never sliced: a slice that cut through
 * it would read the slices after it as text.
 */
const RAW_TEXT = new Set([
  "iframe",
  "noembed",
  "noframes",
  "noscript",
  "plaintext",
  "script",
  "style",
  "textarea",
  "title",
  "xmp",
]);

/**
 * Markup {@link childElements} can't end inside its parent (a comment,
 * tag or raw-text element that runs past it): the table is never sliced,
 * since a slice would end inside it and the parser would read the next
 * slices into it.
 */
class Unterminated extends Error {}

/**
 * The elements directly inside `html[from, to)`, in order; text between
 * them is skipped. Close to the parser for the HTML mammoth and `marked`
 * write, and for the table markup people write by hand: an end tag closes
 * the innermost open element of its name (and those inside it) and is
 * ignored when none is open; a `/>` closes only void elements and SVG or
 * MathML ones (`<td/>` opens a cell, as HTML reads it); a cell, row or
 * row group ends at the next one's start tag, and at `to`. Throws
 * {@link Unterminated} when markup runs past `to` (a comment, a tag, a
 * CDATA section in SVG or MathML) or it meets a raw-text element: those
 * are never closed at `to`.
 */
function childElements(html: string, from: number, to: number): Span[] {
  const spans: Span[] = [];
  // Elements open inside the current child, and how many of each name.
  const stack: string[] = [];
  const counts = new Map<string, number>();
  const isOpen = (name: string) => (counts.get(name) ?? 0) > 0;
  let open: Span | null = null;
  const close = (end: number, inner: number) => {
    if (open) spans.push({ ...open, end, inner });
    open = null;
    stack.length = 0;
    counts.clear();
  };
  let i = html.indexOf("<", from);
  while (i !== -1 && i < to) {
    const next = html.charCodeAt(i + 1);
    let end: number;
    if (
      next === 33 ||
      next === 63 ||
      (next === 47 && !isLetter(html.charCodeAt(i + 2)))
    ) {
      // A comment or other markup the parser makes no element of; in SVG
      // and MathML, `<![CDATA[` ends at `]]>`.
      const foreign = isOpen("svg") || isOpen("math");
      const after =
        foreign && html.startsWith("<![CDATA[", i)
          ? cdataEnd(html, i)
          : skipMarkup(html, i);
      if (after === -1 || after > to) throw new Unterminated();
      i = html.indexOf("<", after);
      continue;
    }
    if (next === 47) {
      const name = tagName(html, i + 2);
      [, end] = scanStartTag(html, i + 2);
      if (end >= to) throw new Unterminated();
      if (isOpen(name)) {
        let top: string | undefined;
        do {
          top = stack.pop() as string;
          counts.set(top, (counts.get(top) ?? 1) - 1);
        } while (top !== name);
        if (stack.length === 0) close(end + 1, i);
      }
    } else if (isLetter(next)) {
      const name = tagName(html, i + 1);
      [, end] = scanStartTag(html, i + 2);
      if (end >= to || RAW_TEXT.has(name)) throw new Unterminated();
      if (
        open &&
        ENDED_BY.get(open.name)?.has(name) &&
        !isOpen("table") &&
        !isOpen("svg") &&
        !isOpen("math")
      )
        close(i, i);
      const foreign =
        name === "svg" || name === "math" || isOpen("svg") || isOpen("math");
      const empty =
        VOID.has(name) || (foreign && html.charCodeAt(end - 1) === 47);
      if (stack.length === 0) {
        if (empty) spans.push({ name, start: i, end: end + 1, inner: end + 1 });
        else open = { name, start: i, end: -1, inner: -1 };
      }
      if (!empty) {
        stack.push(name);
        counts.set(name, (counts.get(name) ?? 0) + 1);
      }
    } else {
      i = html.indexOf("<", i + 1);
      continue;
    }
    i = html.indexOf("<", end + 1);
  }
  // The parent's end closes the elements still open in it (a cell
  // without `</td>`), never markup (thrown above).
  close(to, to);
  return spans;
}

/** Just past an element's start tag (a `>` in a quoted value included). */
function startTagEnd(html: string, span: Span): number {
  return scanStartTag(html, span.start + 2)[1] + 1;
}

/** Where an element's content starts and ends (inside its tags). */
function contentOf(html: string, span: Span): [number, number] {
  return [startTagEnd(html, span), span.inner];
}

/**
 * The value of a start tag's first attribute named `name` (lowercase), as
 * the HTML tokenizer reads it (the states {@link scanStartTag} follows; a
 * later duplicate is ignored, as the tokenizer does), or null when it has
 * none. `from` is just past `<x`. Numeric character references are
 * decoded; named ones are not.
 */
function attributeValue(
  html: string,
  from: number,
  name: string,
): string | null {
  let state = TAG_NAME;
  let quote = 0;
  let nameStart = 0;
  let valueStart = 0;
  let match = false;
  const value = (end: number) =>
    html
      .slice(valueStart, end)
      .replace(/&#(x[0-9a-f]+|[0-9]+);?/gi, (_, n: string) =>
        String.fromCodePoint(
          Math.min(
            n[0] === "x" || n[0] === "X"
              ? Number.parseInt(n.slice(1), 16)
              : Number(n),
            0x10ffff,
          ),
        ),
      );
  const named = (end: number) =>
    end - nameStart === name.length &&
    html
      .slice(nameStart, end)
      .replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) | 32)) ===
      name;
  let i = from;
  for (; i < html.length; i += 1) {
    const c = html.charCodeAt(i);
    if (state === QUOTED) {
      if (c === quote) {
        if (match) return value(i);
        state = AFTER_QUOTED;
      }
      continue;
    }
    if (c === 62) break; // >
    switch (state) {
      case TAG_NAME:
        if (isSpace(c)) state = BEFORE_NAME;
        else if (c === 47) state = SELF_CLOSING;
        break;
      case BEFORE_NAME:
      case AFTER_NAME:
        if (isSpace(c)) break;
        if (c === 61 && state === AFTER_NAME) state = BEFORE_VALUE;
        else if (match) return "";
        else if (c === 47) state = SELF_CLOSING;
        else {
          nameStart = i;
          state = NAME;
        }
        break;
      case NAME:
        if (c !== 47 && c !== 61 && !isSpace(c)) break;
        match = named(i);
        if (c === 61) state = BEFORE_VALUE;
        else if (match) return "";
        else state = c === 47 ? SELF_CLOSING : AFTER_NAME;
        break;
      case BEFORE_VALUE:
        if (isSpace(c)) break;
        if (c === 34 || c === 39) {
          quote = c;
          valueStart = i + 1;
          state = QUOTED;
        } else {
          valueStart = i;
          state = UNQUOTED;
        }
        break;
      case UNQUOTED:
        if (!isSpace(c)) break;
        if (match) return value(i);
        state = BEFORE_NAME;
        break;
      case AFTER_QUOTED:
      case SELF_CLOSING:
        if (isSpace(c)) state = BEFORE_NAME;
        else if (c === 47) state = SELF_CLOSING;
        else {
          nameStart = i;
          state = NAME;
        }
        break;
    }
  }
  if (i >= html.length) return null; // the tokenizer drops an unclosed tag
  if (state === NAME) return named(i) ? "" : null;
  if (!match) return null;
  return state === UNQUOTED ? value(i) : "";
}

/**
 * The HTML rules for parsing non-negative integers: leading ASCII
 * whitespace, an optional `+`, then digits (anything after them is
 * ignored). Null when it fails.
 */
function nonNegativeInteger(text: string): number | null {
  let i = 0;
  while (i < text.length && isSpace(text.charCodeAt(i))) i += 1;
  let negative = false;
  if (text[i] === "-") {
    negative = true;
    i += 1;
  } else if (text[i] === "+") i += 1;
  const start = i;
  while (
    i < text.length &&
    text.charCodeAt(i) >= 48 &&
    text.charCodeAt(i) <= 57
  )
    i += 1;
  if (i === start) return null;
  const n = Number(text.slice(start, i));
  return negative && n !== 0 ? null : n;
}

/** The HTML table model's largest `rowspan`. */
const MAX_ROWSPAN = 65534;

/**
 * How many rows a cell's `rowspan` joins, as the HTML table model reads
 * it: 1 when it is absent or isn't a number, every row to the end of its
 * row group for 0 (Infinity), at most 65,534. `from` is just past `<td`.
 */
function rowSpan(html: string, from: number): number {
  const value = attributeValue(html, from, "rowspan");
  const n = value === null ? null : nonNegativeInteger(value);
  if (n === null) return 1;
  return n === 0 ? Number.POSITIVE_INFINITY : Math.min(n, MAX_ROWSPAN);
}

type TableRow = {
  html: string;
  items: number;
  /** Every cell is a `th`. */
  headerCells: boolean;
  /** The most rows one of its cells spans (1 without `rowspan`). */
  span: number;
};

const isCell = (name: string) => name === "td" || name === "th";

/**
 * A row as `row` (its HTML, end tag included) with its `cells` (spans in
 * `html`): its cost, whether it is a header row, its span.
 */
function tableRow(html: string, row: string, cells: Span[]): TableRow {
  let span = 1;
  for (const cell of cells)
    span = Math.max(span, rowSpan(html, cell.start + 2));
  return {
    html: row,
    items: fragmentCost(row).items,
    headerCells: cells.length > 0 && cells.every((cell) => cell.name === "th"),
    span,
  };
}

/** A `<tr>` element of `html`, closed with `</tr>` if the parser closed it. */
function trRow(html: string, tr: Span): TableRow {
  const cells = childElements(html, startTagEnd(html, tr), tr.inner).filter(
    (cell) => isCell(cell.name),
  );
  const row = html.slice(tr.start, tr.end);
  return tableRow(html, tr.inner === tr.end ? `${row}</tr>` : row, cells);
}

/** Cells outside a row, in one row as the parser wraps them. */
function looseRow(html: string, cells: Span[]): TableRow {
  const row = `<tr>${cells.map((cell) => html.slice(cell.start, cell.end)).join("")}</tr>`;
  return tableRow(html, row, cells);
}

/** Whether `html[from, to)` holds only whitespace and comments. */
function blank(html: string, from: number, to: number): boolean {
  let i = from;
  while (i < to) {
    if (isSpace(html.charCodeAt(i))) i += 1;
    else if (html.startsWith("<!--", i)) {
      const end = skipMarkup(html, i);
      if (end === -1 || end > to) return false;
      i = end;
    } else return false;
  }
  return true;
}

/**
 * The rows of one row group's content, `html[from, to)`. Cells outside a
 * row become one row, as the parser wraps them; anything else (text, a
 * paragraph) is added to `foster`, which goes before the table, where the
 * parser puts it: nothing is left out, and nothing is kept twice (text
 * between loose cells is fostered, never also put in their row).
 */
function rowsIn(
  html: string,
  from: number,
  to: number,
  foster: string[],
): TableRow[] {
  const rows: TableRow[] = [];
  let cells: Span[] = [];
  const endCells = () => {
    if (cells.length > 0) rows.push(looseRow(html, cells));
    cells = [];
  };
  let at = from;
  for (const child of childElements(html, from, to)) {
    if (!blank(html, at, child.start)) foster.push(html.slice(at, child.start));
    at = child.end;
    if (isCell(child.name)) {
      cells.push(child);
      continue;
    }
    endCells();
    if (child.name === "tr") rows.push(trRow(html, child));
    else foster.push(html.slice(child.start, child.end));
  }
  endCells();
  if (!blank(html, at, to)) foster.push(html.slice(at, to));
  return rows;
}

/** A table's `thead`, `tbody` or `tfoot`, or rows directly in it. */
type RowGroup = {
  name: string;
  /** Its start tag (`<tbody>` for rows directly in the table). */
  open: string;
  close: string;
  openItems: number;
  rows: TableRow[];
};

const ROW_GROUPS = new Set(["thead", "tbody", "tfoot"]);
/** Elements that stay with the first slice (Tiptap ignores them). */
const TABLE_EXTRAS = new Set(["caption", "colgroup", "col"]);

/** A table's row groups in order, and what the parser keeps beside them. */
function tableModel(piece: string, from: number, to: number) {
  const groups: RowGroup[] = [];
  const foster: string[] = [];
  let extra = "";
  const group = (name: string, open: string, rows: TableRow[]) => {
    if (rows.length > 0)
      groups.push({
        name,
        open,
        close: `</${name}>`,
        openItems: fragmentCost(open).items,
        rows,
      });
  };
  // Rows and cells directly in the table share one implied `tbody` until
  // the next row group, caption or column group, as the parser does.
  let run: Span | null = null;
  const endRun = () => {
    if (run)
      group("tbody", "<tbody>", rowsIn(piece, run.start, run.end, foster));
    run = null;
  };
  let at = from;
  for (const child of childElements(piece, from, to)) {
    // Text before this child is the open run's (`rowsIn` keeps it), else
    // the table's.
    if (run) run.end = child.start;
    else if (!blank(piece, at, child.start))
      foster.push(piece.slice(at, child.start));
    at = child.end;
    if (ROW_GROUPS.has(child.name)) {
      endRun();
      const [a, b] = contentOf(piece, child);
      group(
        child.name,
        piece.slice(child.start, a),
        rowsIn(piece, a, b, foster),
      );
    } else if (TABLE_EXTRAS.has(child.name)) {
      endRun();
      extra += piece.slice(child.start, child.end);
    } else if (run) run.end = child.end;
    else if (child.name === "tr" || isCell(child.name)) run = { ...child };
    else foster.push(piece.slice(child.start, child.end));
  }
  if (run) {
    run.end = to;
    endRun();
  } else if (!blank(piece, at, to)) foster.push(piece.slice(at, to));
  return { groups, foster: foster.join(""), extra };
}

/** Rows a `rowspan` joins, which one table must hold together. */
type RowUnit = { group: number; html: string; items: number };

function rowUnits(groups: RowGroup[]): RowUnit[] {
  const units: RowUnit[] = [];
  groups.forEach(({ rows }, group) => {
    for (let i = 0; i < rows.length; ) {
      // A rowspan never reaches past its own row group.
      let reach = i + rows[i].span - 1;
      let html = "";
      let items = 0;
      let j = i;
      for (; j < rows.length && j <= reach; j += 1) {
        reach = Math.max(reach, j + rows[j].span - 1);
        html += rows[j].html;
        items += rows[j].items;
      }
      units.push({ group, html, items });
      i = j;
    }
  });
  return units;
}

/** Whether `html` is at most 1/`share` of each one-fragment cap. */
function withinShare(html: string, share: number): boolean {
  return (
    html.length <= MAX_HTML_FRAGMENT_CHARS / share &&
    fragmentCost(html).items <= MAX_HTML_FRAGMENT_ITEMS / share
  );
}

const OVER_BUDGET = "over budget";
/** A later slice can't hold one group of joined rows with the header. */
const HEADER_MISFIT = "header misfit";
/** Results that slice once more without repeating headers. */
type RetryWithoutHeaders = typeof OVER_BUDGET | typeof HEADER_MISFIT;
const retriesWithoutHeaders = (
  result: unknown,
): result is RetryWithoutHeaders =>
  result === OVER_BUDGET || result === HEADER_MISFIT;

/**
 * A table too large for one task, as tables of consecutive rows that each
 * fit the `MAX_HTML_FRAGMENT_*` caps. `piece` is one top-level element
 * with the text before it (`topLevelPieces`).
 *
 * - Its header rows (its first `thead`, else a first row of `th` cells)
 *   head the first table, and are repeated at the top of each other one
 *   only while they are at most a quarter of each cap; the table's start
 *   tag is repeated only while it is at most a sixteenth (else a bare
 *   `<table>`). If repeating the header would pass `budget`, or a later
 *   table can't hold one group of joined rows with it (#405), it is
 *   sliced again without it ({@link packFragments} decides that once for
 *   all its tables instead).
 * - Each row group keeps its own `thead`, `tbody` or `tfoot` (rows
 *   directly in the table get a `tbody`), and rows a `rowspan` joins stay
 *   in one table; a rowspan never reaches past its row group (0: to its
 *   end, as the HTML table model reads it).
 * - Text and elements the parser moves out of a table come first, as
 *   their own piece; a caption and column groups stay with the first
 *   table. Nothing is left out.
 *
 * Null when it isn't a table, when one group of joined rows is past the
 * caps with its table's tags (and the header, in the first table), or
 * when the slices pass `budget` characters in all (it stops there, before
 * building more): the file is too large.
 * Every piece it returns is checked against the caps.
 */
export function sliceTable(
  piece: string,
  budget: number = MAX_DRAFT_HTML_CHARS,
): string[] | null {
  let parts = cutTable(piece, budget, true);
  if (retriesWithoutHeaders(parts)) parts = cutTable(piece, budget, false);
  return retriesWithoutHeaders(parts) ? null : parts;
}

/**
 * `piece` as one table (its element, start tag and {@link tableModel}),
 * or null when it is anything else or holds {@link Unterminated} markup.
 */
function readTable(piece: string) {
  try {
    const top = childElements(piece, 0, piece.length);
    const table = top[0];
    if (
      top.length !== 1 ||
      table.name !== "table" ||
      table.end !== piece.length
    )
      return null;
    const [from, to] = contentOf(piece, table);
    return {
      table,
      open: piece.slice(table.start, from),
      ...tableModel(piece, from, to),
    };
  } catch (error) {
    if (error instanceof Unterminated) return null;
    throw error;
  }
}

/**
 * {@link sliceTable}'s slices, the header repeated only when
 * `repeatHeader` (and small enough); `OVER_BUDGET` when they pass
 * `budget`, `HEADER_MISFIT` when a table after the first can't hold one
 * group of joined rows with the repeated header (it may fit without).
 */
function cutTable(
  piece: string,
  budget: number,
  repeatHeader: boolean,
): string[] | null | RetryWithoutHeaders {
  const model = readTable(piece);
  if (!model) return null;
  const { table, open, groups, foster, extra } = model;

  let head = "";
  const theadAt = groups.findIndex((group) => group.name === "thead");
  if (theadAt >= 0) {
    const [thead] = groups.splice(theadAt, 1);
    head = `${thead.open}${thead.rows.map((row) => row.html).join("")}</thead>`;
  } else if (groups[0]?.rows[0]?.headerCells && groups[0].rows[0].span === 1) {
    head = `<thead>${groups[0].rows[0].html}</thead>`;
    groups[0].rows.shift();
    if (groups[0].rows.length === 0) groups.shift();
  }
  if (groups.length === 0) return null;
  const units = rowUnits(groups);
  const before = piece.slice(0, table.start) + foster;
  const firstPrefix = `${open}${extra}${head}`;
  const restOpen = withinShare(open, 16) ? open : "<table>";

  const restHead = repeatHeader && withinShare(head, 4) ? head : "";

  // Slices with `restPrefix` heading each table after the first; null,
  // `HEADER_MISFIT` or `OVER_BUDGET` otherwise (see `cutTable`).
  const cut = (restPrefix: string): string[] | null | RetryWithoutHeaders => {
    const parts: string[] = before ? [before] : [];
    let first = true;
    let total = before.length;
    let prefix = firstPrefix;
    let body = "";
    let group = -1;
    // The open table's size: its prefix, rows so far, `</table>` and the
    // open row group's end tag.
    let chars = 0;
    let items = 0;
    const start = (next: string) => {
      prefix = next;
      body = "";
      group = -1;
      chars = next.length + "</table>".length;
      items = fragmentCost(next).items;
    };
    const flush = () => {
      const part = `${prefix}${body}${groups[group].close}</table>`;
      parts.push(part);
      total += part.length;
    };
    start(firstPrefix);
    for (const unit of units) {
      const own = groups[unit.group];
      const cost = () =>
        unit.group === group
          ? [unit.html.length, unit.items]
          : [
              unit.html.length + own.open.length + own.close.length,
              unit.items + own.openItems,
            ];
      let [c, n] = cost();
      if (
        body &&
        (chars + c > MAX_HTML_FRAGMENT_CHARS ||
          items + n > MAX_HTML_FRAGMENT_ITEMS)
      ) {
        flush();
        start(restPrefix);
        first = false;
        [c, n] = cost();
      }
      if (
        chars + c > MAX_HTML_FRAGMENT_CHARS ||
        items + n > MAX_HTML_FRAGMENT_ITEMS
      )
        return !first && restHead ? HEADER_MISFIT : null;
      if (total + chars + c > budget) return OVER_BUDGET;
      if (unit.group !== group) {
        body += `${group >= 0 ? groups[group].close : ""}${own.open}`;
        group = unit.group;
      }
      body += unit.html;
      chars += c;
      items += n;
    }
    flush();
    return parts;
  };
  const parts = cut(restOpen + restHead);
  if (!Array.isArray(parts)) return parts;
  // Depth and attributes per element are not counted above.
  return parts.some(fragmentTooLarge) ? null : parts;
}

/** Where {@link packFragments} stops: characters and fragments in all. */
export type PackLimits = { chars: number; fragments: number };

export type PackedFragments =
  | {
      ok: true;
      fragments: string[];
      /** Tables too large for one task, sliced by rows ({@link sliceTable}). */
      splitTables: number;
    }
  /**
   * `too_large`: one element other than a table is past the one-task
   * caps, a table can't be sliced to fit them even without repeated
   * headers, or the fragments pass `limits.chars`. `too_many`: they pass
   * `limits.fragments`.
   */
  | { ok: false; reason: "too_large" | "too_many" };

const DRAFT_LIMITS: PackLimits = {
  chars: MAX_DRAFT_HTML_CHARS,
  fragments: MAX_HTML_FRAGMENTS,
};

/**
 * Well-formed HTML as fragments the window's thread may each parse in one
 * task: top-level elements in order, neighbours joined while they stay
 * within the `MAX_HTML_FRAGMENT_*` caps. A table past them is sliced by
 * rows ({@link sliceTable}), each slice a fragment of its own. It stops
 * as soon as the fragments pass `limits` (2 MiB and
 * {@link MAX_HTML_FRAGMENTS} unless given), before building more; when
 * they pass either limit, or a slice can't hold a group of joined rows
 * with its table's header repeated, it packs once more (once) with no
 * table's header repeated.
 */
export function packFragments(
  html: string,
  limits: PackLimits = DRAFT_LIMITS,
): PackedFragments {
  const pieces = topLevelPieces(html);
  // Header repeats are dropped for the whole pack at once, never table by
  // table: a first table that spent the budget on them would refuse
  // later ones that fit without. Without them there are fewer slices
  // too, so a pack past `limits.fragments` is tried again the same way,
  // and so is a slice too small for its rows with the header (#405).
  let packed = pack(pieces, limits, true);
  if (
    retriesWithoutHeaders(packed) ||
    (!packed.ok && packed.reason === "too_many")
  )
    packed = pack(pieces, limits, false);
  return retriesWithoutHeaders(packed)
    ? { ok: false, reason: "too_large" }
    : packed;
}

/**
 * {@link packFragments} with long tables' headers repeated or not
 * (`repeatHeaders`); `OVER_BUDGET` when the fragments pass `limits.chars`,
 * `HEADER_MISFIT` when a slice can't hold its rows with the header.
 */
function pack(
  pieces: string[],
  limits: PackLimits,
  repeatHeaders: boolean,
): PackedFragments | RetryWithoutHeaders {
  const tooMany = { ok: false, reason: "too_many" } as const;
  const fragments: string[] = [];
  let splitTables = 0;
  let total = 0;
  let current = "";
  let items = 0;
  // The fragment being filled goes out (whitespace alone is dropped).
  const flush = () => {
    if (current.trim()) fragments.push(current);
    current = "";
    items = 0;
    return fragments.length <= limits.fragments;
  };
  for (const piece of pieces) {
    if (!fragmentTooLarge(piece)) {
      total += piece.length;
      if (total > limits.chars) return OVER_BUDGET;
      const cost = fragmentCost(piece).items;
      if (
        current.length + piece.length > MAX_HTML_FRAGMENT_CHARS ||
        items + cost > MAX_HTML_FRAGMENT_ITEMS
      ) {
        if (!flush()) return tooMany;
      }
      current += piece;
      items += cost;
      continue;
    }
    const parts = cutTable(piece, limits.chars - total, repeatHeaders);
    if (parts === null) return { ok: false, reason: "too_large" };
    if (retriesWithoutHeaders(parts)) return parts;
    splitTables += 1;
    // Each slice, and what the parser fosters out of the table, is a
    // fragment of its own: markup before a slice (an open comment, a
    // `<select>`) never changes how the slice parses.
    if (!flush()) return tooMany;
    for (const part of parts) {
      total += part.length;
      current = part;
      if (!flush()) return tooMany;
    }
  }
  if (!flush()) return tooMany;
  return { ok: true, fragments, splitTables };
}

/** The placeholder paragraph for fragment `i`. */
export function htmlPlaceholder(i: number): string {
  return `${HTML_OPEN}${i}${HTML_CLOSE}`;
}

/** The fragment index a paragraph's text stands for, or null. */
export function placeholderIndex(text: string): number | null {
  if (!text.startsWith(HTML_OPEN) || !text.endsWith(HTML_CLOSE)) return null;
  const n = Number(text.slice(1, -1));
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

/**
 * Replaces each top-level block with raw HTML by a placeholder and
 * returns the blocks as HTML strings, in order. A body without raw HTML
 * comes back unchanged. A block `marked` can't render stays text. A
 * block past the one-fragment caps ({@link fragmentTooLarge}) is split
 * between its top-level elements, a table by rows ({@link packFragments}).
 * When the fragments handed over (slices included) would pass
 * `MAX_DRAFT_HTML_CHARS` in all, or one element alone is past the caps
 * and can't be sliced, it throws {@link DraftTooLargeError}; a block
 * that would pass {@link MAX_HTML_FRAGMENTS} stays text.
 */
export function handOffHtml(body: string): HtmlHandoff {
  if (!/<[A-Za-z!/?]/.test(body))
    return { text: body, html: [], splitTables: 0 };
  const marked = getMarked();
  let tokens: ReturnType<typeof marked.lexer>;
  try {
    tokens = marked.lexer(body);
  } catch {
    return { text: body, html: [], splitTables: 0 };
  }
  const html: string[] = [];
  let splitTables = 0;
  let text = "";
  let cursor = 0;
  let total = 0;
  for (const token of tokens) {
    if (!containsHtml(token) || html.length >= MAX_HTML_FRAGMENTS) continue;
    const at = body.indexOf(token.raw, cursor);
    if (at === -1) continue;
    let rendered: string;
    try {
      const list = Object.assign([token], { links: tokens.links });
      rendered = marked.parser(list);
    } catch {
      continue;
    }
    if (total + rendered.length > MAX_DRAFT_HTML_CHARS)
      throw new DraftTooLargeError();
    // A block past the one-task caps is split between its top-level
    // elements, a table by rows, within what is left of both limits; one
    // other element past the caps alone makes the file too large.
    let parts = [rendered];
    if (fragmentTooLarge(rendered)) {
      const packed = packFragments(rendered, {
        chars: MAX_DRAFT_HTML_CHARS - total,
        fragments: MAX_HTML_FRAGMENTS - html.length,
      });
      if (!packed.ok) {
        if (packed.reason === "too_many") continue;
        throw new DraftTooLargeError();
      }
      parts = packed.fragments;
      splitTables += packed.splitTables;
    }
    for (const part of parts) total += part.length;
    text = trimNewlines(text + body.slice(cursor, at));
    for (const part of parts) {
      text += `\n\n${htmlPlaceholder(html.length)}\n\n`;
      html.push(part);
    }
    cursor = at + token.raw.length;
    while (body[cursor] === "\n") cursor += 1;
  }
  return { text: text + body.slice(cursor), html, splitTables };
}
