/**
 * The two HTML export paths can't drift apart (image store spec §5.4,
 * P2.8+, phones and tablets M24): the web library's Send a copy writes
 * the open editor's markup into the export page (`markupToHtmlPage`),
 * desktop and headless exports write the document through the headless
 * schema (`documentToHtml`). For a hostile document both must give the
 * same bytes, and those bytes must be inert.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { Editor, type JSONContent } from "@tiptap/core";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { buildDocumentEditorExtensions } from "@/components/document-editor/document-editor-config";
import { documentToHtml } from "@/lib/export/html-export";
import { markupToHtmlPage } from "@/lib/export/html-page";

let editor: Editor | undefined;
afterEach(() => {
  editor?.destroy();
  editor = undefined;
});

const text = (value: string, marks?: JSONContent["marks"]): JSONContent => ({
  type: "text",
  text: value,
  ...(marks ? { marks } : {}),
});

/** Everything a page leaving the app must defuse, in one document. */
const HOSTILE: JSONContent = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [text('Title <script>alert(1)</script> "quoted"')],
    },
    {
      type: "paragraph",
      content: [
        text("script link", [
          { type: "hyperlink", attrs: { href: "javascript:alert(1)" } },
        ]),
        text(" data link", [
          {
            type: "hyperlink",
            attrs: { href: "data:text/html,<script>alert(1)</script>" },
          },
        ]),
        text(" web link", [
          {
            type: "hyperlink",
            attrs: { href: "https://example.com/?q=1", target: "_top" },
          },
        ]),
        text(" mail", [
          { type: "hyperlink", attrs: { href: "mailto:a@example.com" } },
        ]),
      ],
    },
    {
      type: "paragraph",
      content: [
        text("colour", [
          {
            type: "textColor",
            attrs: { color: "red; background:url(https://evil.example/x)" },
          },
        ]),
        text(" size", [
          {
            type: "fontSize",
            attrs: { size: "20px; position:fixed; inset:0" },
          },
        ]),
        text(" highlight", [
          {
            type: "highlight",
            attrs: { color: 'yellow" onmouseover="alert(1)' },
          },
        ]),
        text(" <img src=x onerror=alert(1)>"),
      ],
    },
    {
      type: "image",
      attrs: { src: "https://evil.example/track.png", alt: "remote" },
    },
    {
      type: "image",
      attrs: {
        src: "data:image/svg+xml,<svg onload=alert(1)></svg>",
        alt: "svg",
      },
    },
    { type: "image", attrs: { src: `asset:sha256-${"a".repeat(64)}` } },
    { type: "image", attrs: { src: "javascript:alert(1)", alt: "js" } },
    {
      type: "youtube",
      attrs: { src: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" },
    },
    { type: "video", attrs: { src: "https://evil.example/v.mp4" } },
    { type: "audio", attrs: { src: "javascript:alert(1)" } },
    {
      type: "codeBlock",
      attrs: { language: "mermaid" },
      content: [text("graph TD; A-->B; click A callback")],
    },
    {
      type: "codeBlock",
      attrs: { language: "html" },
      content: [text("<script>alert(1)</script>")],
    },
  ],
};

function openEditor(content: JSONContent): Editor {
  editor = new Editor({
    element: document.createElement("div"),
    extensions: buildDocumentEditorExtensions({
      documentId: "parity",
      ydoc: new Y.Doc(),
      awareness: {} as Awareness,
      getProvider: () => null,
      canWrite: () => true,
      onFoldChange() {},
      onFilterChange() {},
      onTocUpdate() {},
    }).filter((extension) => extension.name !== "collaborationCaret"),
  });
  editor.commands.setContent(content);
  return editor;
}

describe("HTML export parity (M24)", () => {
  it("Send a copy's page equals documentToHtml for a hostile document", () => {
    const target = openEditor(HOSTILE);
    // The hostile parts reach the markup, so the page has work to do.
    const markup = target.getHTML();
    for (const part of [
      "javascript:alert(1)",
      "https://evil.example/track.png",
      "data:image/svg+xml",
      "asset:sha256-",
    ])
      expect(markup).toContain(part);
    const title = 'Hostile </title><script>alert(1)</script> "doc"';
    const fromMarkup = markupToHtmlPage(target.getHTML(), title);
    const fromJson = documentToHtml(target.getJSON(), title);
    expect(fromMarkup).toBe(fromJson);
  });

  it("and that page is inert", () => {
    const target = openEditor(HOSTILE);
    const page = markupToHtmlPage(target.getHTML(), "Hostile");
    const parsed = new DOMParser().parseFromString(page, "text/html");
    // No script element, no handler attribute, no script or data link.
    expect(parsed.querySelectorAll("script").length).toBe(0);
    for (const element of parsed.querySelectorAll("*")) {
      for (const { name } of element.attributes)
        expect(name.startsWith("on")).toBe(false);
    }
    for (const link of parsed.querySelectorAll("a[href]")) {
      expect(link.getAttribute("href")).toMatch(/^(https:|mailto:)/);
      expect(link.hasAttribute("target")).toBe(false);
    }
    // Images: only data: rasters or asset refs keep a src; remote ones
    // became links; embeds became plain links or text.
    for (const img of parsed.querySelectorAll("img[src]")) {
      expect(img.getAttribute("src")).toMatch(
        /^(asset:|data:image\/(png|jpeg|gif|webp)[;,])/,
      );
    }
    expect(
      parsed.querySelectorAll("iframe, video, audio, embed, object").length,
    ).toBe(0);
    // The policy allows no script, fetch or frame.
    expect(page).toContain("default-src 'none'; img-src data:");
    expect(parsed.title).toBe("Hostile");
  });
});
