/**
 * Small builders for the showcase's ProseMirror JSON, so each document
 * reads like its outline. Pure: the same arguments give the same JSON.
 */
import type { JSONContent } from "@tiptap/core";

import type {
  FontSizeToken,
  HighlightToken,
  TextColorToken,
} from "@/lib/text-style-tokens";

export type Mark = NonNullable<JSONContent["marks"]>[number];
/** Inline content: a plain string or an inline node. */
export type Inline = string | JSONContent;
/** Block content: a plain string becomes a paragraph. */
export type Block = string | JSONContent;

type BlockAttrs = {
  textAlign?: "left" | "center" | "right" | "justify";
  dir?: "ltr" | "rtl";
};
type ContainerAttrs = { dir?: "ltr" | "rtl" };

export const bold: Mark = { type: "bold" };
export const italic: Mark = { type: "italic" };
export const underline: Mark = { type: "underline" };
export const strike: Mark = { type: "strike" };
export const code: Mark = { type: "inlineCode" };
export const sup: Mark = { type: "superscript" };
export const sub: Mark = { type: "subscript" };

export const highlight = (color: HighlightToken): Mark => ({
  type: "highlight",
  attrs: { color },
});

export const color = (token: TextColorToken): Mark => ({
  type: "textColor",
  attrs: { color: token },
});

export const size = (token: FontSizeToken): Mark => ({
  type: "fontSize",
  attrs: { size: token },
});

export const link = (href: string): Mark => ({
  type: "hyperlink",
  attrs: { href },
});

export function t(text: string, ...marks: Mark[]): JSONContent {
  return marks.length ? { type: "text", text, marks } : { type: "text", text };
}

const inline = (content: Inline[]): JSONContent[] =>
  content.map((part) => (typeof part === "string" ? t(part) : part));

const block = (content: Block): JSONContent =>
  typeof content === "string" ? p(content) : content;

/** Only the attributes that differ from the schema's null default. */
const withAttrs = (
  node: JSONContent,
  attrs: Record<string, unknown> = {},
): JSONContent => {
  const set = Object.fromEntries(
    Object.entries(attrs).filter(([, value]) => value !== undefined),
  );
  return Object.keys(set).length
    ? { ...node, attrs: { ...node.attrs, ...set } }
    : node;
};

export const br: JSONContent = { type: "hardBreak" };
export const hr: JSONContent = { type: "horizontalRule" };

export const p = (...content: Inline[]): JSONContent => ({
  type: "paragraph",
  content: inline(content),
});

/** A paragraph with alignment or a stored direction. */
export const pWith = (attrs: BlockAttrs, ...content: Inline[]): JSONContent =>
  withAttrs(p(...content), attrs);

/** A heading with its stable id, as the editor's `UniqueID` stores it. */
export const h = (
  level: 1 | 2 | 3 | 4 | 5 | 6,
  id: string,
  ...content: Inline[]
): JSONContent => ({
  type: "heading",
  attrs: { level, id, "data-toc-id": id },
  content: inline(content),
});

export const li = (...content: Block[]): JSONContent => ({
  type: "listItem",
  content: content.map(block),
});

const list = (
  type: "bulletList" | "orderedList" | "taskList",
  items: Block[][] | JSONContent[],
  attrs?: Record<string, unknown>,
) => withAttrs({ type, content: items as JSONContent[] }, attrs);

export const ul = (...items: JSONContent[]): JSONContent =>
  list("bulletList", items);

export const ol = (...items: JSONContent[]): JSONContent =>
  list("orderedList", items);

/** A list with a stored direction, or an ordered list's `start`. */
export const listWith = (
  type: "bulletList" | "orderedList" | "taskList",
  attrs: ContainerAttrs & { start?: number },
  ...items: JSONContent[]
): JSONContent => list(type, items, attrs);

export const task = (checked: boolean, ...content: Block[]): JSONContent => ({
  type: "taskItem",
  attrs: { checked },
  content: content.map(block),
});

export const tasks = (...items: JSONContent[]): JSONContent =>
  list("taskList", items);

export const quote = (...content: Block[]): JSONContent => ({
  type: "blockquote",
  content: content.map(block),
});

export const quoteWith = (
  attrs: ContainerAttrs,
  ...content: Block[]
): JSONContent => withAttrs(quote(...content), attrs);

export const codeBlock = (language: string, source: string): JSONContent => ({
  type: "codeBlock",
  attrs: { language },
  content: [t(source)],
});

/** Mermaid diagrams are code blocks the editor renders (`language: mermaid`). */
export const diagram = (source: string): JSONContent =>
  codeBlock("mermaid", source);

export const image = (
  attrs: {
    src: string;
    alt: string;
    caption?: string;
    width?: number;
    height?: number;
  } & Partial<Record<keyof ReturnType<typeof wrap>, string>>,
): JSONContent => withAttrs({ type: "image" }, attrs);

/**
 * Media layout, as the media toolbar's "Wrap left" and "Wrap right" presets
 * store it: the player floats beside the text that follows.
 */
export const wrap = (side: "left" | "right") =>
  ({ display: "block", float: side, clear: "none", margin: "0.25in" }) as const;

type MediaOptions = {
  caption: string;
  width?: number;
  height?: number;
} & Partial<Record<keyof ReturnType<typeof wrap>, string>>;

/** A third-party player (YouTube, Vimeo, SoundCloud, Spotify, X post). */
export const embed = (
  type: "youtube" | "vimeo" | "soundcloud" | "spotify" | "x",
  src: string,
  options: MediaOptions,
): JSONContent => withAttrs({ type }, { src, ...options });

/** A video file played by the browser's own player. */
export const video = (src: string, options: MediaOptions): JSONContent =>
  withAttrs({ type: "video" }, { src, ...options });

/** An audio file played by the browser's own player. */
export const audio = (src: string, options: MediaOptions): JSONContent =>
  withAttrs({ type: "audio" }, { src, ...options });

type CellOptions = {
  colspan?: number;
  /** A resized column's width in pixels, as the table's resize handle stores it. */
  colwidth?: number[];
  rowspan?: number;
  align?: "left" | "center" | "right";
  dir?: "ltr" | "rtl";
};

type CellContent = Inline | Inline[];

const cellNode = (
  type: "tableCell" | "tableHeader",
  content: CellContent,
  options: CellOptions = {},
): JSONContent =>
  withAttrs(
    {
      type,
      content: [p(...(Array.isArray(content) ? content : [content]))],
    },
    options,
  );

export const th = (content: CellContent, options?: CellOptions) =>
  cellNode("tableHeader", content, options);

export const td = (content: CellContent, options?: CellOptions) =>
  cellNode("tableCell", content, options);

export const tr = (...cells: JSONContent[]): JSONContent => ({
  type: "tableRow",
  content: cells,
});

export const table = (...rows: JSONContent[]): JSONContent => ({
  type: "table",
  content: rows,
});

/** A smart chip (library documents); the sandbox writer turns it into a link. */
export const chip = (href: string, label: string): JSONContent => ({
  type: "docChip",
  attrs: { href, label },
});

export const doc = (...content: JSONContent[]): JSONContent => ({
  type: "doc",
  content,
});
