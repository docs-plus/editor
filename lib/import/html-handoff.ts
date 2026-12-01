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

import { MAX_DRAFT_HTML_CHARS } from "./manifest";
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

export type HtmlHandoff = { text: string; html: string[] };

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
 * comes back unchanged. A block `marked` can't render stays text; past
 * `MAX_DRAFT_HTML_CHARS` in all it throws {@link DraftTooLargeError}.
 */
export function handOffHtml(body: string): HtmlHandoff {
  if (!/<[A-Za-z!/?]/.test(body)) return { text: body, html: [] };
  const marked = getMarked();
  let tokens: ReturnType<typeof marked.lexer>;
  try {
    tokens = marked.lexer(body);
  } catch {
    return { text: body, html: [] };
  }
  const html: string[] = [];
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
    text = trimNewlines(text + body.slice(cursor, at));
    text += `\n\n${htmlPlaceholder(html.length)}\n\n`;
    html.push(rendered);
    cursor = at + token.raw.length;
    while (body[cursor] === "\n") cursor += 1;
  }
  return { text: text + body.slice(cursor), html };
}
