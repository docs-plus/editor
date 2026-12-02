/**
 * The pure half of P2.8a's Markdown export: the `renderMarkdown` overrides
 * that make the stock renderers safe to read back, the document
 * preparation and the file around the body. No runtime import from a
 * package, so two serializers share it:
 *
 * - the headless schema (`schema-extensions.ts`), for desktop export,
 *   backups and IM1's worker;
 * - web Download (P2.10), which applies the same overrides to the open
 *   editor's own extensions (`lib/download/live-markdown.ts`). A lazy chunk
 *   that imported the headless extensions would share them with the
 *   editor's chunk group and split it (+1,991 B gz, measured).
 *
 * `tests/unit/lib/download-markdown-parity.test.ts` keeps the two
 * byte-identical.
 */
import type {
  JSONContent,
  MarkdownRendererHelpers,
  RenderContext,
} from "@tiptap/core";
import type { MarkdownManager } from "@tiptap/markdown";
import type { Node as PMNode } from "@tiptap/pm/model";

import { isOurScheme } from "@/lib/links/scheme";
import { headingSlugs } from "@/lib/links/slugs";
import { boundTableSpans } from "@/lib/table-span";
import { boundTablesInJSON } from "@/lib/table-span-json";

import { documentTitle } from "./document-text";
import { writeFrontMatter } from "./front-matter";

type Render = (
  node: JSONContent,
  helpers: MarkdownRendererHelpers,
  context: RenderContext,
) => string;

/** A `renderMarkdown` that may call the renderer it extends. */
type Override = (
  this: { parent?: Render | null },
  node: JSONContent,
  helpers: MarkdownRendererHelpers,
  context: RenderContext,
) => string;

/** Same gate as `lib/code-language.ts`, which imports the editor's action modules. */
const SAFE_CODE_LANGUAGE = /^[A-Za-z0-9_+#.-]{1,40}$/;

export function sanitizeCodeLanguage(value: unknown): string | null {
  return typeof value === "string" && SAFE_CODE_LANGUAGE.test(value)
    ? value
    : null;
}

/** Block syntax a paragraph line must not start with (CommonMark §4–5). */
const BLOCK_START =
  /^(#{1,6}(?=[ \t]|$)|>|[-+*](?=[ \t]|$)|\d{1,9}[.)](?=[ \t]|$)|=+[ \t]*$|([-*_])(?:[ \t]*\2){2,}[ \t]*$)/;

/**
 * A paragraph's Markdown with each line made safe to parse back as text:
 * leading spaces and tabs become character references (CommonMark strips
 * them, and four make an indented code block), and a leading block marker
 * (`# `, `- `, `1. `, `>`, `---`, `===`) is backslash-escaped.
 */
export function escapeParagraphLines(markdown: string): string {
  return markdown
    .split("\n")
    .map((line) => {
      const indent = /^[ \t]*/.exec(line)?.[0] ?? "";
      const rest = line.slice(indent.length);
      const safeIndent = indent.replace(/ /g, "&#32;").replace(/\t/g, "&#9;");
      if (!BLOCK_START.test(rest)) return safeIndent + rest;
      // An ordered-list marker is escaped at its `.` or `)`.
      const ordered = /^(\d{1,9})([.)])/.exec(rest);
      return ordered
        ? `${safeIndent}${ordered[1]}\\${ordered[2]}${rest.slice(ordered[0].length)}`
        : `${safeIndent}\\${rest}`;
    })
    .join("\n");
}

const emptyCell = (type: string | undefined): JSONContent => ({
  type,
  content: [{ type: "paragraph" }],
});

/**
 * The table on a full grid: every cell spans one row and one column, and
 * the places a merged cell covered hold empty cells. The stock renderer
 * pads short rows at their end, so a cell spanning rows would shift the
 * cells below it left. Spans are read bounded (`boundTableSpans`), so a
 * huge one can't unmerge into millions of cells; `markdownBody` bounds
 * every table from one budget first, which this keeps unchanged.
 */
export function unmergeTable(table: JSONContent): JSONContent {
  const rows = table.content ?? [];
  const spans = boundTableSpans(
    rows.map((row) => (row.content ?? []).map((cell) => cell.attrs ?? {})),
  );
  const covered = rows.map(() => new Map<number, string | undefined>());
  const content = rows.map((row, r) => {
    const cells: JSONContent[] = [];
    let col = 0;
    const fillCovered = () => {
      while (covered[r].has(col)) {
        cells.push(emptyCell(covered[r].get(col)));
        col += 1;
      }
    };
    for (const [i, cell] of (row.content ?? []).entries()) {
      fillCovered();
      const { colspan, rowspan } = spans[r][i];
      cells.push({ ...cell, attrs: { ...cell.attrs, colspan: 1, rowspan: 1 } });
      for (let c = 1; c < colspan; c += 1) cells.push(emptyCell(cell.type));
      for (
        let below = 1;
        below < rowspan && r + below < rows.length;
        below += 1
      ) {
        for (let c = 0; c < colspan; c += 1) {
          covered[r + below].set(col + c, cell.type);
        }
      }
      col += colspan;
    }
    fillCovered();
    return { ...row, content: cells };
  });
  return { ...table, content };
}

/** The shortest run of backticks `text` doesn't contain (Tiptap's code mark). */
function unusedBacktickRun(text: string): number {
  const runs = new Set((text.match(/`+/g) ?? []).map((run) => run.length));
  let length = 1;
  while (runs.has(length)) length += 1;
  return length;
}

/**
 * The renderers the export replaces, by node or mark name, each with why.
 * Applied with `.extend(...)` to the headless extensions and to the open
 * editor's, so both write the same Markdown.
 */
export const MARKDOWN_RENDER_OVERRIDES: Readonly<
  Record<string, { renderMarkdown: Override }>
> = {
  // Each line safe to read back as text (`escapeParagraphLines`).
  paragraph: {
    renderMarkdown(node, helpers, context) {
      return escapeParagraphLines(this.parent?.(node, helpers, context) ?? "");
    },
  },
  // A heading is one line: a hard break becomes a space. A heading ending
  // in ` #` would lose those characters to the optional closing sequence.
  heading: {
    renderMarkdown(node, helpers, context) {
      const content = node.content?.map((child) =>
        child.type === "hardBreak"
          ? { type: "text", text: " ", marks: child.marks }
          : child,
      );
      return (
        this.parent?.({ ...node, content }, helpers, context) ?? ""
      ).replace(/([ \t])(#+)([ \t]*)$/, "$1\\$2$3");
    },
  },
  // The stock renderer always fences with three backticks, so code holding
  // a ``` line ends the block early: the fence is longer than any run.
  codeBlock: {
    renderMarkdown(node, helpers) {
      const language = sanitizeCodeLanguage(node.attrs?.language) ?? "";
      const code = node.content ? helpers.renderChildren(node.content) : "";
      const longest = Math.max(
        0,
        ...(code.match(/`+/g) ?? []).map((run) => run.length),
      );
      const fence = "`".repeat(Math.max(3, longest + 1));
      return `${fence}${language}\n${code}\n${fence}`;
    },
  },
  // A full grid (`unmergeTable`), without the stock renderer's leading and
  // trailing newline, which at the end reads back as an empty paragraph.
  table: {
    renderMarkdown(node, helpers, context) {
      return (
        this.parent?.(unmergeTable(node), helpers, context) ?? ""
      ).replace(/^\n+|\n+$/g, "");
    },
  },
  // `@docs.plus` inline code wraps its text in single backticks, so a
  // backtick inside ends the span: Tiptap's code mark picks a fence the
  // text does not contain.
  inlineCode: {
    renderMarkdown(node, helpers, context) {
      if (!node.content) return "";
      const meta = context?.meta as { markText?: unknown } | undefined;
      const markText = typeof meta?.markText === "string" ? meta.markText : "";
      const fence = "`".repeat(unusedBacktickRun(markText));
      const padding =
        markText.startsWith("`") || markText.endsWith("`") ? " " : "";
      return `${fence}${padding}${helpers.renderChildren(node.content)}${padding}${fence}`;
    },
  },
  // The upload placeholder exists only while an image uploads.
  imageUpload: { renderMarkdown: () => "" },
  // The title-first root: the stock `Document` renderer joins the blocks.
  doc: {
    renderMarkdown: (node, helpers) =>
      node.content ? helpers.renderChildren(node.content, "\n\n") : "",
  },
  // No Markdown form; HTML keeps them in GFM renderers, and the import
  // path's HTML step parses them back.
  superscript: {
    renderMarkdown: (node, helpers) =>
      `<sup>${helpers.renderChildren(node.content ?? [])}</sup>`,
  },
  subscript: {
    renderMarkdown: (node, helpers) =>
      `<sub>${helpers.renderChildren(node.content ?? [])}</sub>`,
  },
};

/** The manager's text escaper: a private method of @tiptap/markdown 3.x. */
interface TextEscaper {
  escapeMarkdownSyntax(text: string): string;
}

/**
 * Adds `=` runs to the characters the manager escapes in text: `==x==` is
 * the highlight syntax, so literal text would come back highlighted. The
 * round-trip tests fail if an upgrade renames the method.
 */
export function escapeHighlightSyntax(target: MarkdownManager): void {
  const escaper = target as unknown as TextEscaper;
  const escapeText = escaper.escapeMarkdownSyntax.bind(target);
  escaper.escapeMarkdownSyntax = (text) =>
    escapeText(text).replace(/={2,}/g, (run) => run.replace(/=/g, "\\="));
}

/** Nodes Markdown leaves out (docs/design/2026-11-22-markdown-mapping.md). */
const DROPPED_NODES = new Set(["imageUpload"]);

/** A `here#` link's heading id (`tinydocy:here#<id>`), else null. */
const HERE_LINK = /^tinydocy:here#([0-9a-f-]{36})$/;

/**
 * Document links in a single-document export (search-linking §4.7): a
 * `here#` link becomes `#slug` of its heading in this document (GitHub's
 * slug, as Markdown viewers anchor headings); any other `tinydocy:` link
 * means nothing outside the app, so it keeps its text and drops the link.
 * Export all relinks to files first (`lib/links/export-links.ts`).
 */
function withDocLinksOut(
  node: JSONContent,
  slugs: ReadonlyMap<string, string>,
): JSONContent {
  if (!node.marks?.some((mark) => isOurDocLink(mark))) return node;
  const marks: NonNullable<JSONContent["marks"]> = [];
  for (const mark of node.marks) {
    if (!isOurDocLink(mark)) {
      marks.push(mark);
      continue;
    }
    const id = HERE_LINK.exec(String(mark.attrs?.href))?.[1];
    const slug = id ? slugs.get(id) : undefined;
    if (slug)
      marks.push({ ...mark, attrs: { ...mark.attrs, href: `#${slug}` } });
  }
  const { marks: _old, ...rest } = node;
  return marks.length > 0 ? { ...rest, marks } : rest;
}

function isOurDocLink(
  mark: NonNullable<JSONContent["marks"]>[number],
): boolean {
  return (
    mark.type === "hyperlink" &&
    typeof mark.attrs?.href === "string" &&
    isOurScheme(mark.attrs.href)
  );
}

const textOf = (node: JSONContent): string =>
  node.text ?? (node.content ?? []).map(textOf).join("");

/** The document's top-level headings' slugs, by `data-toc-id`. */
function documentSlugs(doc: JSONContent): Map<string, string> {
  return headingSlugs(
    (doc.content ?? [])
      .filter((block) => block.type === "heading")
      .map((block) => ({
        tocId: String(block.attrs?.["data-toc-id"] ?? ""),
        text: textOf(block),
      })),
  );
}

/**
 * The document as Markdown writes it: dropped nodes removed, document
 * links as their text (`here#` links as `#slug`), and ordered lists numbered with digits. Letter and
 * roman markers (`c.`) are ambiguous in Markdown: `c` reads back as the
 * roman numeral 100.
 */
export function prepareForMarkdown(
  node: JSONContent,
  slugs: ReadonlyMap<string, string> = node.type === "doc"
    ? documentSlugs(node)
    : new Map(),
): JSONContent {
  if (node.type === "text") return withDocLinksOut(node, slugs);
  const prepared =
    node.type === "orderedList"
      ? { ...node, attrs: { ...node.attrs, type: null } }
      : node;
  if (!prepared.content) return prepared;
  return {
    ...prepared,
    content: prepared.content
      .filter((child) => !DROPPED_NODES.has(child.type ?? ""))
      .map((child) => prepareForMarkdown(child, slugs)),
  };
}

/** Library metadata for the front matter; none of it lives in the Y.Doc. */
export interface MarkdownExportMeta {
  tags: readonly string[];
  /** Epoch milliseconds or a Date; left out when unknown. */
  createdAt?: number | Date | null;
  modifiedAt?: number | Date | null;
}

/**
 * A document's Markdown body, without front matter. The editor keeps an
 * empty paragraph after a final list or table (the trailing node); it
 * would only add blank lines at the end. Only newlines go: `trimEnd()`
 * would also take content such as a trailing no-break or ideographic
 * space.
 */
export function markdownBody(
  doc: PMNode,
  serialize: (json: JSONContent) => string,
): string {
  // Every table's spans from one budget (#397); `unmergeTable` then reads
  // them unchanged.
  const json = boundTablesInJSON(doc.toJSON() as JSONContent);
  return serialize(prepareForMarkdown(json)).replace(/\n+$/, "");
}

/** Front matter (title, tags, created and modified dates), then `body`. */
export function withFrontMatter(
  title: string,
  meta: MarkdownExportMeta,
  body: string,
): string {
  const frontMatter = writeFrontMatter({
    title,
    tags: meta.tags,
    createdAt: meta.createdAt,
    modifiedAt: meta.modifiedAt,
  });
  return body ? `${frontMatter}\n${body}\n` : frontMatter;
}

/**
 * A document as a Markdown file: front matter (title, tags, created and
 * modified dates), then the body `serialize` writes. Reads only the node
 * and `meta`: comments, share secrets and other shared types never reach
 * the file.
 */
export function markdownFile(
  doc: PMNode,
  meta: MarkdownExportMeta,
  serialize: (json: JSONContent) => string,
): string {
  return withFrontMatter(
    documentTitle(doc),
    meta,
    markdownBody(doc, serialize),
  );
}
