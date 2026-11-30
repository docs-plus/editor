import { afterEach, describe, expect, it } from "bun:test";

import { Editor, type JSONContent } from "@tiptap/core";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { buildDocumentEditorExtensions } from "@/components/document-editor/document-editor-config";
import { liveMarkdown } from "@/lib/download/live-markdown";
import { documentToMarkdown } from "@/lib/headless/markdown-export";

import { ALL_NODES_DOC } from "../../fixtures/all-nodes-document";
import deeplyNested from "../../fixtures/deeply-nested.json";
import emptyDocument from "../../fixtures/empty-document.json";
import mixedContent from "../../fixtures/mixed-content.json";
import realWorldComplex from "../../fixtures/real-world-complex.json";
import titleOnly from "../../fixtures/title-only.json";
import wideDocument from "../../fixtures/wide-document.json";

/**
 * Web Download's `.md` (P2.10) is written by the open editor's own
 * extensions with the export's renderers applied (`live-markdown.ts`);
 * desktop export and backups use the headless serializer. Both must write
 * the same file for the same document, byte for byte.
 */

const text = (value: string, marks?: JSONContent["marks"]) => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});
const p = (...content: JSONContent[]): JSONContent => ({
  type: "paragraph",
  content,
});
const cell = (value: string, attrs: Record<string, unknown> = {}) => ({
  type: "tableCell",
  attrs,
  content: [p(text(value))],
});

/** Each renderer the export replaces, at its edge. */
const EDGE_CASES: JSONContent = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [text("Title ends with #"), { type: "hardBreak" }, text("x")],
    },
    p(text("# not a heading")),
    p(text("1. not a list")),
    p(text("    four spaces")),
    p(text("==not highlighted==")),
    p(text("a `tick`", [{ type: "inlineCode" }])),
    p(text("H"), text("2", [{ type: "subscript" }]), text("O")),
    p(text("x"), text("2", [{ type: "superscript" }])),
    {
      type: "codeBlock",
      attrs: { language: "md" },
      content: [text("```\ninside\n```")],
    },
    {
      type: "orderedList",
      attrs: { start: 1, type: "a" },
      content: [{ type: "listItem", content: [p(text("lettered"))] }],
    },
    p(text("ends with a no-break space\u00a0")),
    {
      type: "table",
      content: [
        {
          type: "tableRow",
          content: [cell("wide", { colspan: 2 }), cell("tall", { rowspan: 2 })],
        },
        { type: "tableRow", content: [cell("a"), cell("b")] },
      ],
    },
    p(text("last\u3000")),
  ],
};

const FIXTURES: Record<string, JSONContent> = {
  "all nodes": ALL_NODES_DOC,
  "deeply nested": deeplyNested as JSONContent,
  empty: emptyDocument as JSONContent,
  "mixed content": mixedContent as JSONContent,
  "real world": realWorldComplex as JSONContent,
  "title only": titleOnly as JSONContent,
  wide: wideDocument as JSONContent,
  "edge cases": EDGE_CASES,
};

let editor: Editor | undefined;

afterEach(() => {
  editor?.destroy();
  editor = undefined;
});

/** The production editor's extensions, without the collaboration ones. */
function openEditor(content: JSONContent): Editor {
  const extensions = buildDocumentEditorExtensions({
    documentId: "parity",
    ydoc: new Y.Doc(),
    awareness: {} as Awareness,
    getProvider: () => null,
    canWrite: () => true,
    onFoldChange() {},
    onFilterChange() {},
    onTocUpdate() {},
  }).filter((extension) => !extension.name.startsWith("collaboration"));
  // Unmounted: the serializers read state only, and media node views
  // need a real layout.
  editor = new Editor({ element: null, extensions, content });
  return editor;
}

describe("web Download's Markdown matches the export", () => {
  for (const [name, fixture] of Object.entries(FIXTURES)) {
    it(name, () => {
      const target = openEditor(fixture);
      const meta = { tags: ["a"], createdAt: 0 };
      const live = liveMarkdown(target, meta);
      expect(live).not.toBeNull();
      expect(live).toBe(documentToMarkdown(target.state.doc, meta));
    });
  }

  it("leaves the editor's own Markdown manager untouched", () => {
    const target = openEditor(EDGE_CASES);
    const manager = (target as Editor & { markdown: unknown }).markdown;
    liveMarkdown(target);
    expect((target as Editor & { markdown: unknown }).markdown).toBe(manager);
    // The editor still pastes Markdown with its own renderers' parser.
    expect(
      (
        target as Editor & {
          markdown: { parse(text: string): JSONContent };
        }
      ).markdown.parse("## Hi").content?.[0]?.type,
    ).toBe("heading");
  });
});
