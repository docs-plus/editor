/**
 * What the showcase must show: every schema node and mark (unless excluded
 * below, with the reason) plus the notable attributes and kinds of content
 * that make each feature visible. The coverage test
 * (`tests/unit/showcase/`) walks every document and requires each entry to
 * match at least one node.
 *
 * Embeds and media come only from `media.ts`, which records each one's
 * licence. Smart chips and comment threads are content the showcase does
 * use; the sandbox refuses them, so its writer turns chips into links and
 * doesn't write threads (runbook: docs/operations/showcase-seed.md).
 */
import type { Mark, Node as PMNode } from "@tiptap/pm/model";

import {
  FONT_SIZE_TOKENS,
  HIGHLIGHT_TOKENS,
  TEXT_COLOR_TOKENS,
} from "@/lib/text-style-tokens";

/** Schema nodes the showcase leaves out, and why. */
export const SHOWCASE_EXCLUDED_NODES: Readonly<Record<string, string>> = {
  imageUpload:
    "A transient placeholder that exists only while an image uploads.",
  loom: "No openly licensed Loom video could be verified: Loom has no licence field, and its own public videos are product promotion. Every other embed kind is shown with openly licensed media (media.ts).",
};

/** Schema marks the showcase leaves out, and why (none today). */
export const SHOWCASE_EXCLUDED_MARKS: Readonly<Record<string, string>> = {};

export type ShowcaseFeature = {
  feature: string;
  /** True for a node that shows the feature. */
  matches: (node: PMNode) => boolean;
};

const named = (node: PMNode, name: string) => node.type.name === name;

const hasMark = (
  node: PMNode,
  name: string,
  test: (mark: Mark) => boolean = () => true,
) => node.marks.some((mark) => mark.type.name === name && test(mark));

const hasChild = (node: PMNode, name: string) => {
  let found = false;
  node.forEach((child) => {
    found ||= child.type.name === name;
  });
  return found;
};

const markAttr =
  (name: string, attr: string, value: string): ShowcaseFeature["matches"] =>
  (node) =>
    hasMark(node, name, (mark) => mark.attrs[attr] === value);

const href =
  (test: (value: string) => boolean): ShowcaseFeature["matches"] =>
  (node) =>
    hasMark(node, "hyperlink", (mark) => test(String(mark.attrs.href ?? "")));

const textIncludes =
  (characters: string): ShowcaseFeature["matches"] =>
  (node) =>
    node.isText && [...characters].some((c) => node.text?.includes(c));

const diagramKind =
  (kind: string): ShowcaseFeature["matches"] =>
  (node) =>
    named(node, "codeBlock") &&
    node.attrs.language === "mermaid" &&
    node.textContent.trimStart().startsWith(kind);

const HEADING_LEVELS = [1, 2, 3, 4, 5, 6] as const;
const CODE_LANGUAGES = ["typescript", "sql", "json", "bash", "diff", "python"];
const DIAGRAMS = [
  "flowchart",
  "sequenceDiagram",
  "stateDiagram-v2",
  "erDiagram",
  "gantt",
  "pie",
  "quadrantChart",
  "mindmap",
  "timeline",
  "xychart-beta",
  "sankey-beta",
  "radar-beta",
];

export const SHOWCASE_FEATURES: readonly ShowcaseFeature[] = [
  // Structure: outline, fold and filter need every level, nested.
  ...HEADING_LEVELS.map((level) => ({
    feature: `Heading level ${level}`,
    matches: (node: PMNode) =>
      named(node, "heading") && node.attrs.level === level,
  })),
  ...(["center", "right", "justify"] as const).map((align) => ({
    feature: `Text aligned ${align}`,
    matches: (node: PMNode) => node.attrs.textAlign === align,
  })),
  {
    feature: "Indented paragraph (Tab inserts two spaces)",
    matches: (node) =>
      named(node, "paragraph") && node.textContent.startsWith("  "),
  },
  {
    feature: "Right-to-left paragraph with a stored direction",
    matches: (node) => named(node, "paragraph") && node.attrs.dir === "rtl",
  },
  ...(["orderedList", "bulletList", "taskList", "blockquote"] as const).map(
    (name) => ({
      feature: `Right-to-left ${name}`,
      matches: (node: PMNode) => named(node, name) && node.attrs.dir === "rtl",
    }),
  ),
  {
    feature: "Right-to-left table cells",
    matches: (node) =>
      (named(node, "tableCell") || named(node, "tableHeader")) &&
      node.attrs.dir === "rtl",
  },

  // Inline formatting.
  ...[
    "bold",
    "italic",
    "underline",
    "strike",
    "inlineCode",
    "superscript",
    "subscript",
  ].map((name) => ({
    feature: `Mark: ${name}`,
    matches: (node: PMNode) => hasMark(node, name),
  })),
  // Every token the toolbar offers, so a new one fails until it's shown.
  ...HIGHLIGHT_TOKENS.map((token) => ({
    feature: `Highlight: ${token}`,
    matches: markAttr("highlight", "color", token),
  })),
  ...TEXT_COLOR_TOKENS.map((token) => ({
    feature: `Text colour: ${token}`,
    matches: markAttr("textColor", "color", token),
  })),
  ...FONT_SIZE_TOKENS.map((token) => ({
    feature: `Font size: ${token}`,
    matches: markAttr("fontSize", "size", token),
  })),
  {
    feature: "External link (https)",
    matches: href((value) => value.startsWith("https://")),
  },
  {
    feature: "Email link (mailto)",
    matches: href((value) => value.startsWith("mailto:")),
  },
  {
    feature: "Link to another showcase document",
    matches: href((value) => /^showcase:[^#]+$/.test(value)),
  },
  {
    feature: "Link to a heading in another showcase document",
    matches: href((value) => /^showcase:[^#]+#.+$/.test(value)),
  },
  {
    feature: "Doc chip to another showcase document",
    matches: (node) =>
      named(node, "docChip") &&
      String(node.attrs.href).startsWith("showcase:") &&
      Boolean(node.attrs.label),
  },
  {
    feature: "Smart quotes, apostrophes, dashes and ellipses",
    matches: textIncludes("“”’—…"),
  },
  { feature: "Guillemets in Persian text", matches: textIncludes("«»") },
  { feature: "Hard break", matches: (node) => named(node, "hardBreak") },

  // Blocks.
  {
    feature: "Nested bullet list",
    matches: (node) => named(node, "listItem") && hasChild(node, "bulletList"),
  },
  {
    feature: "Ordered list continuing from a later number",
    matches: (node) => named(node, "orderedList") && node.attrs.start > 1,
  },
  {
    feature: "Nested task list",
    matches: (node) => named(node, "taskItem") && hasChild(node, "taskList"),
  },
  {
    feature: "Checked task",
    matches: (node) => named(node, "taskItem") && node.attrs.checked === true,
  },
  {
    feature: "Unchecked task",
    matches: (node) => named(node, "taskItem") && node.attrs.checked === false,
  },
  { feature: "Blockquote", matches: (node) => named(node, "blockquote") },
  {
    feature: "Horizontal rule",
    matches: (node) => named(node, "horizontalRule"),
  },
  ...CODE_LANGUAGES.map((language) => ({
    feature: `Code block: ${language}`,
    matches: (node: PMNode) =>
      named(node, "codeBlock") && node.attrs.language === language,
  })),
  ...DIAGRAMS.map((kind) => ({
    feature: `Mermaid diagram: ${kind}`,
    matches: diagramKind(kind),
  })),
  {
    feature: "Table with a header row",
    matches: (node) => named(node, "tableRow") && hasChild(node, "tableHeader"),
  },
  {
    feature: "Table cell spanning columns",
    matches: (node) => named(node, "tableCell") && node.attrs.colspan > 1,
  },
  {
    feature: "Table cell spanning rows",
    matches: (node) => named(node, "tableCell") && node.attrs.rowspan > 1,
  },
  ...(["center", "right"] as const).map((align) => ({
    feature: `Table column aligned ${align}`,
    matches: (node: PMNode) =>
      (named(node, "tableCell") || named(node, "tableHeader")) &&
      node.attrs.align === align,
  })),
  ...(["youtube", "vimeo", "soundcloud", "spotify", "x"] as const).map(
    (name) => ({
      feature: `Embed with a caption: ${name}`,
      matches: (node: PMNode) =>
        named(node, name) && Boolean(node.attrs.caption),
    }),
  ),
  ...(["video", "audio"] as const).map((name) => ({
    feature: `Bundled ${name} file with a caption`,
    matches: (node: PMNode) =>
      named(node, name) &&
      String(node.attrs.src).startsWith("/showcase/") &&
      Boolean(node.attrs.caption),
  })),
  ...(["left", "right"] as const).map((side) => ({
    feature: `Media wrapped by text (Wrap ${side})`,
    matches: (node: PMNode) => node.attrs.float === side,
  })),
  {
    feature: "Image resized",
    matches: (node) => named(node, "image") && node.attrs.width != null,
  },
  {
    feature: "Table column resized",
    matches: (node) =>
      (named(node, "tableCell") || named(node, "tableHeader")) &&
      Array.isArray(node.attrs.colwidth) &&
      node.attrs.colwidth.some(Boolean),
  },
  {
    feature: "Image with alt text and caption (bundled)",
    matches: (node) =>
      named(node, "image") &&
      Boolean(node.attrs.alt) &&
      Boolean(node.attrs.caption),
  },
];
