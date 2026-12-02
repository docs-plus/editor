import { Hyperlink } from "@docs.plus/extension-hyperlink";
import { HyperMultimediaKit } from "@docs.plus/extension-hypermultimedia";
import { InlineCode } from "@docs.plus/extension-inline-code";
import { type AnyExtension, Node } from "@tiptap/core";
import { CodeBlock } from "@tiptap/extension-code-block";
import { Heading } from "@tiptap/extension-heading";
import { HorizontalRule } from "@tiptap/extension-horizontal-rule";
import { TaskItem } from "@tiptap/extension-list";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Subscript } from "@tiptap/extension-subscript";
import { Superscript } from "@tiptap/extension-superscript";
import { TableKit } from "@tiptap/extension-table";
import { TextAlign } from "@tiptap/extension-text-align";
import { UniqueID } from "@tiptap/extension-unique-id";
import { StarterKit } from "@tiptap/starter-kit";

import { BlockDirection } from "@/extensions/block-direction/block-direction";
import {
  LinearTable,
  LinearTaskList,
  LinearUnderline,
} from "@/extensions/markdown-linear";
import { FastTableOfContents } from "@/extensions/table-of-contents/fast-table-of-contents";
import {
  SpanSafeTableCell,
  SpanSafeTableHeader,
} from "@/extensions/table-span/span-safe-cells";
import { FontSize, TextColor } from "@/extensions/text-style-marks";
import { TitleDocument } from "@/extensions/title-document";
import { TokenHighlight } from "@/extensions/token-highlight";
import { DocChipNode } from "@/lib/links/doc-chip-node";

import {
  MARKDOWN_RENDER_OVERRIDES,
  sanitizeCodeLanguage,
} from "./markdown-render";

// Kept importable from here, where they were first defined.
export { escapeParagraphLines, unmergeTable } from "./markdown-render";

/** First word of a fence info string (```` ```ts title="a.ts" ````). */
function languageFromInfoString(info: unknown): string | null {
  if (typeof info !== "string") return null;
  return sanitizeCodeLanguage(info.trim().split(/\s+/, 1)[0]);
}

/**
 * The editor's `SafeCodeBlock` (components/document-editor/safe-code-block.ts)
 * without lowlight: the same `language` attribute and the same gate on
 * Markdown parse and render. The editor's version adds only highlighting
 * plugins and `renderHTML`, which need a view.
 */
const HeadlessCodeBlock = CodeBlock.extend({
  addAttributes() {
    return {
      language: {
        default: sanitizeCodeLanguage(this.options.defaultLanguage),
        parseHTML: (element: HTMLElement) => {
          const { languageClassPrefix } = this.options;
          if (!languageClassPrefix) return null;
          const className = Array.from(
            element.firstElementChild?.classList ?? [],
          ).find((name) => name.startsWith(languageClassPrefix));
          return sanitizeCodeLanguage(
            className?.slice(languageClassPrefix.length),
          );
        },
        rendered: false,
      },
    };
  },

  parseMarkdown(token, helpers) {
    return (
      this.parent?.(
        { ...token, lang: languageFromInfoString(token.lang) },
        helpers,
      ) ?? []
    );
  },

  ...MARKDOWN_RENDER_OVERRIDES.codeBlock,
});

// The renderers the export makes safe to read back, shared with web
// Download's live serializer (`markdown-render.ts`).
const HeadlessParagraph = Paragraph.extend(MARKDOWN_RENDER_OVERRIDES.paragraph);

const HeadlessHeading = Heading.extend(MARKDOWN_RENDER_OVERRIDES.heading);

const HeadlessTable = LinearTable.extend(MARKDOWN_RENDER_OVERRIDES.table);

/**
 * `@docs.plus` inline code wraps its text in single backticks, so a
 * backtick inside ends the span. Tiptap's own code mark picks a fence the
 * text does not contain.
 */
const HeadlessInlineCode = InlineCode.extend(
  MARKDOWN_RENDER_OVERRIDES.inlineCode,
);

/** A scheme (`https:`, `mailto:`) or a protocol-relative `//host`. */
const ABSOLUTE_HREF = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

/**
 * Markdown import only (`buildHeadlessSchemaExtensions({ importing:
 * true })`): a relative link stays the text it was written as
 * (search-linking §4.9), `[t](Other.md)`, for Link Imported Notes to
 * resolve, instead of the package's bare-domain promotion to
 * `https://Other.md` (or a dropped link, for `./Other.md`). A reference
 * link is written inline, so its target is kept. Links with a scheme parse
 * as before. Paste never uses this: it keeps the package's behaviour.
 */
const ImportHyperlink = Hyperlink.extend({
  parseMarkdown(token, helpers) {
    const href = String(token.href ?? "").trim();
    if (href && !ABSOLUTE_HREF.test(href)) {
      const title = token.title ? ` "${String(token.title)}"` : "";
      return {
        type: "text",
        text: `[${String(token.text ?? "")}](${href}${title})`,
      };
    }
    return this.parent?.(token, helpers) ?? [];
  },
});

/**
 * The editor's upload placeholder without its React node view. It exists
 * only while an image uploads, but a document saved meanwhile holds it, so
 * the schema must know it. Markdown drops it.
 */
const HeadlessImageUpload = Node.create({
  name: "imageUpload",
  group: "block",
  draggable: true,
  selectable: true,
  atom: true,

  addAttributes() {
    return {
      accept: { default: "image/*" },
      limit: { default: 1 },
      maxSize: { default: 0 },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-type="image-upload"]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ["div", { "data-type": "image-upload", ...HTMLAttributes }];
  },

  ...MARKDOWN_RENDER_OVERRIDES.imageUpload,
});

/**
 * Title-first root (`heading block*`). `TitleDocument` replaces StarterKit's
 * `Document`, whose Markdown renderer joins the blocks; without it the
 * blocks run together.
 */
const HeadlessTitleDocument = TitleDocument.extend(
  MARKDOWN_RENDER_OVERRIDES.doc,
);

/**
 * Superscript and subscript have no Markdown form; HTML keeps them in GFM
 * renderers, and the import path's HTML step parses them back.
 */
const HeadlessSuperscript = Superscript.extend(
  MARKDOWN_RENDER_OVERRIDES.superscript,
);

const HeadlessSubscript = Subscript.extend(MARKDOWN_RENDER_OVERRIDES.subscript);

/**
 * The editor's schema, from the extensions in
 * `buildDocumentEditorExtensions` that define nodes, marks or attributes,
 * with no view, DOM, React or collaboration plugins. Order matches the
 * editor's, so mark ranks (and Markdown mark nesting) match too. The
 * headless schema test compares the result with the editor's schema.
 */
export function buildHeadlessSchemaExtensions({
  importing = false,
}: {
  /** Markdown import: relative links are kept as written (§4.9). */
  importing?: boolean;
} = {}): AnyExtension[] {
  return [
    StarterKit.configure({
      document: false,
      horizontalRule: false,
      undoRedo: false,
      codeBlock: false,
      link: false,
      code: false,
      trailingNode: false,
      dropcursor: false,
      gapcursor: false,
      // Replaced below by versions that escape their Markdown.
      paragraph: false,
      heading: false,
      // Replaced right below (same mark rank, as in the editor).
      underline: false,
    }),
    LinearUnderline,
    HeadlessParagraph,
    HeadlessHeading,
    (importing ? ImportHyperlink : Hyperlink).configure({
      HTMLAttributes: {
        target: null,
        rel: "noopener noreferrer nofollow ugc",
        class: null,
      },
    }),
    HeadlessInlineCode,
    HeadlessCodeBlock,
    HeadlessTitleDocument,
    HorizontalRule,
    TextAlign.configure({ types: ["heading", "paragraph"] }),
    BlockDirection,
    LinearTaskList,
    TaskItem.configure({ nested: true }),
    TokenHighlight.configure({ multicolor: true }),
    HyperMultimediaKit,
    HeadlessSuperscript,
    HeadlessSubscript,
    UniqueID.configure({ types: ["heading"] }),
    FastTableOfContents,
    HeadlessImageUpload,
    HeadlessTable,
    TableKit.configure({ table: false, tableCell: false, tableHeader: false }),
    SpanSafeTableCell,
    SpanSafeTableHeader,
    TextColor,
    FontSize,
    // Library documents' smart chips (search-linking §4.2a): the host
    // editor's schema, so export, derive and IM1 read documents with chips.
    DocChipNode,
  ];
}
