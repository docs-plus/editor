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
 */
function skipMarkup(html: string, at: number): number {
  if (html.startsWith("<!--", at)) {
    if (html.startsWith(">", at + 4)) return at + 5;
    if (html.startsWith("->", at + 4)) return at + 6;
    const plain = html.indexOf("-->", at + 4);
    const bang = html.indexOf("--!>", at + 4);
    if (plain === -1) return bang === -1 ? -1 : bang + 4;
    return bang === -1 || plain < bang ? plain + 3 : bang + 4;
  }
  const end = html.indexOf(">", at + 2);
  return end === -1 ? -1 : end + 1;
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
 * split at its top-level elements, each with the text before it.
 */
function topLevelPieces(html: string): string[] {
  const pieces: string[] = [];
  let depth = 0;
  let start = 0;
  let i = html.indexOf("<");
  while (i !== -1) {
    const next = html.charCodeAt(i + 1);
    let end: number;
    if (next === 47) {
      end = html.indexOf(">", i);
      if (end === -1) break;
      depth = Math.max(0, depth - 1);
    } else if (isLetter(next)) {
      const name = tagName(html, i + 1);
      [, end] = scanStartTag(html, i + 2);
      if (!VOID.has(name) && html.charCodeAt(end - 1) !== 47) depth += 1;
    } else {
      i = html.indexOf("<", i + 1);
      continue;
    }
    if (depth === 0) {
      pieces.push(html.slice(start, end + 1));
      start = end + 1;
    }
    i = html.indexOf("<", end + 1);
  }
  if (start < html.length) pieces.push(html.slice(start));
  return pieces;
}

/** One element of well-formed HTML: its name and where it starts and ends. */
type Span = { name: string; start: number; end: number };

/**
 * The elements directly inside `html[from, to)` (well-formed, as
 * mammoth and `marked` write it), in order; text between them is
 * skipped. `end` is just past each element's end tag.
 */
function childElements(html: string, from: number, to: number): Span[] {
  const spans: Span[] = [];
  let depth = 0;
  let open: Span | null = null;
  let i = html.indexOf("<", from);
  while (i !== -1 && i < to) {
    const next = html.charCodeAt(i + 1);
    let end: number;
    if (next === 47) {
      end = html.indexOf(">", i);
      if (end === -1 || end >= to) break;
      depth = Math.max(0, depth - 1);
      if (depth === 0 && open) {
        open.end = end + 1;
        spans.push(open);
        open = null;
      }
    } else if (isLetter(next)) {
      const name = tagName(html, i + 1);
      [, end] = scanStartTag(html, i + 2);
      const empty = VOID.has(name) || html.charCodeAt(end - 1) === 47;
      if (depth === 0) {
        if (empty) spans.push({ name, start: i, end: end + 1 });
        else open = { name, start: i, end: -1 };
      }
      if (!empty) depth += 1;
    } else {
      i = html.indexOf("<", i + 1);
      continue;
    }
    i = html.indexOf("<", end + 1);
  }
  return spans;
}

/** Just past an element's start tag (a `>` in a quoted value included). */
function startTagEnd(html: string, span: Span): number {
  return scanStartTag(html, span.start + 2)[1] + 1;
}

/** Where an element's content starts and ends (inside its tags). */
function contentOf(html: string, span: Span): [number, number] {
  return [startTagEnd(html, span), html.lastIndexOf("<", span.end - 1)];
}

const ROWSPAN = /\srowspan\s*=\s*["']?(\d+)/i;

type TableRow = {
  html: string;
  items: number;
  /** Every cell is a `th`. */
  headerCells: boolean;
  /** The most rows one of its cells spans (1 without `rowspan`). */
  span: number;
};

function tableRow(html: string, span: Span): TableRow {
  const [from, to] = contentOf(html, span);
  const cells = childElements(html, from, to);
  let rowSpan = 1;
  for (const cell of cells) {
    const tag = html.slice(cell.start, startTagEnd(html, cell));
    const n = Number(ROWSPAN.exec(tag)?.[1] ?? 1);
    if (n > rowSpan) rowSpan = n;
  }
  const row = html.slice(span.start, span.end);
  return {
    html: row,
    items: fragmentCost(row).items,
    headerCells: cells.length > 0 && cells.every((cell) => cell.name === "th"),
    span: rowSpan,
  };
}

/**
 * A table too large for one task, as tables of consecutive rows that each
 * fit the `MAX_HTML_FRAGMENT_*` caps, with its header rows (its `thead`,
 * else a first row of `th` cells) repeated at the top of each. Rows that
 * a `rowspan` joins stay in one table. `piece` is one top-level element
 * with the text before it (`topLevelPieces`). Null when it isn't a table,
 * or when its header and one group of joined rows are past the caps
 * alone: the file is too large. Every table it returns is checked
 * against the caps, so it never hands over a fragment past them.
 */
export function sliceTable(piece: string): string[] | null {
  const top = childElements(piece, 0, piece.length);
  const table = top[0];
  if (top.length !== 1 || table.name !== "table" || table.end !== piece.length)
    return null;
  const [from, to] = contentOf(piece, table);
  const lead = piece.slice(0, table.start);
  const open = piece.slice(table.start, from);

  let head: TableRow[] = [];
  const body: TableRow[] = [];
  // Anything else directly in the table (a caption, column groups) stays
  // with the first part.
  let extra = "";
  for (const child of childElements(piece, from, to)) {
    if (child.name === "tr") body.push(tableRow(piece, child));
    else if (
      child.name === "thead" ||
      child.name === "tbody" ||
      child.name === "tfoot"
    ) {
      const [a, b] = contentOf(piece, child);
      const rows = childElements(piece, a, b)
        .filter((row) => row.name === "tr")
        .map((row) => tableRow(piece, row));
      if (child.name === "thead") head.push(...rows);
      else body.push(...rows);
    } else extra += piece.slice(child.start, child.end);
  }
  if (head.length === 0 && body[0]?.headerCells) head = body.splice(0, 1);
  if (body.length === 0) return null;

  const thead = head.length
    ? `<thead>${head.map((row) => row.html).join("")}</thead>`
    : "";
  const shell = (rows: string, first: boolean) =>
    `${first ? lead : ""}${open}${first ? extra : ""}${thead}<tbody>${rows}</tbody></table>`;
  const base = shell("", true);
  const baseItems = fragmentCost(base).items;

  // Rows joined by a rowspan form one group; a table ends only between
  // groups.
  const parts: string[] = [];
  let rows = "";
  let chars = base.length;
  let items = baseItems;
  const flush = () => {
    parts.push(shell(rows, parts.length === 0));
    rows = "";
    chars = base.length;
    items = baseItems;
  };
  for (let i = 0; i < body.length; ) {
    let reach = i + body[i].span - 1;
    let group = "";
    let groupItems = 0;
    let j = i;
    for (; j < body.length && j <= reach; j += 1) {
      reach = Math.max(reach, j + body[j].span - 1);
      group += body[j].html;
      groupItems += body[j].items;
    }
    i = j;
    if (
      base.length + group.length > MAX_HTML_FRAGMENT_CHARS ||
      baseItems + groupItems > MAX_HTML_FRAGMENT_ITEMS
    )
      return null;
    if (
      rows &&
      (chars + group.length > MAX_HTML_FRAGMENT_CHARS ||
        items + groupItems > MAX_HTML_FRAGMENT_ITEMS)
    )
      flush();
    rows += group;
    chars += group.length;
    items += groupItems;
  }
  flush();
  // Depth and attributes per element are not counted above.
  return parts.some(fragmentTooLarge) ? null : parts;
}

export type PackedFragments = {
  fragments: string[];
  /** Tables too large for one task, sliced by rows ({@link sliceTable}). */
  splitTables: number;
};

/**
 * Well-formed HTML as fragments the window's thread may each parse in one
 * task: top-level elements in order, neighbours joined while they stay
 * within the `MAX_HTML_FRAGMENT_*` caps. A table past them is sliced by
 * rows ({@link sliceTable}). Null when another element alone is past
 * them, or a table whose rows can't be sliced to fit (the file is too
 * large).
 */
export function packFragments(html: string): PackedFragments | null {
  const fragments: string[] = [];
  let splitTables = 0;
  let current = "";
  let items = 0;
  for (const whole of topLevelPieces(html)) {
    let pieces = [whole];
    if (fragmentTooLarge(whole)) {
      const sliced = sliceTable(whole);
      if (!sliced) return null;
      pieces = sliced;
      splitTables += 1;
    }
    for (const piece of pieces) {
      const cost = fragmentCost(piece).items;
      if (
        current &&
        (current.length + piece.length > MAX_HTML_FRAGMENT_CHARS ||
          items + cost > MAX_HTML_FRAGMENT_ITEMS)
      ) {
        fragments.push(current);
        current = "";
        items = 0;
      }
      current += piece;
      items += cost;
    }
  }
  if (current.trim()) fragments.push(current);
  return { fragments, splitTables };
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
 * between its top-level elements, a table by rows ({@link packFragments});
 * past `MAX_DRAFT_HTML_CHARS` in all, or when one element alone is past
 * the caps and can't be sliced, it throws {@link DraftTooLargeError}.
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
    total += rendered.length;
    if (total > MAX_DRAFT_HTML_CHARS) throw new DraftTooLargeError();
    // A block past the one-task caps is split between its top-level
    // elements, a table by rows; one other element past them alone makes
    // the file too large.
    const packed = fragmentTooLarge(rendered)
      ? packFragments(rendered)
      : { fragments: [rendered], splitTables: 0 };
    if (!packed) throw new DraftTooLargeError();
    const parts = packed.fragments;
    if (html.length + parts.length > MAX_HTML_FRAGMENTS) continue;
    splitTables += packed.splitTables;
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
