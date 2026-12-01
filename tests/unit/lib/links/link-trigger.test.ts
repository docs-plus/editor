import { afterEach, describe, expect, it, mock } from "bun:test";

import { Hyperlink } from "@docs.plus/extension-hyperlink";
import { Editor } from "@tiptap/core";
import { Bold } from "@tiptap/extension-bold";
import { Document } from "@tiptap/extension-document";
import { Heading } from "@tiptap/extension-heading";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Text } from "@tiptap/extension-text";

import { SlashTrigger } from "@/extensions/slash-trigger/slash-trigger";
import { isAllowedLinkUri } from "@/lib/links/link-host";
import type { PickerHeading } from "@/lib/links/link-picker-model";
import {
  installLinkTrigger,
  type LinkTrigger,
  parseTriggerQuery,
} from "@/lib/links/link-trigger";
import type { DocumentEntry } from "@/lib/platform/document-index";

/** The `[[` menu (LK3, search-linking §4.2). */
const key = (n: number) => n.toString(16).padStart(32, "0");
const toc = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const TocHeading = Heading.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      "data-toc-id": {
        default: null,
        parseHTML: (element) => element.getAttribute("data-toc-id"),
        renderHTML: (attrs) =>
          attrs["data-toc-id"] ? { "data-toc-id": attrs["data-toc-id"] } : {},
      },
    };
  },
});

const DOCS: DocumentEntry[] = [
  { id: "d-here", title: "Planning", createdAt: 1, linkKey: key(1) },
  { id: "d-budget", title: "Q4 budget", createdAt: 2, linkKey: key(2) },
];
const BUDGET_HEADINGS: PickerHeading[] = [
  { tocId: toc(10), text: "Q4 budget", level: 1 },
  { tocId: toc(11), text: "Travel", level: 2 },
];

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function setup() {
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({
    element,
    extensions: [
      Document,
      Paragraph,
      Text,
      Bold,
      TocHeading,
      SlashTrigger,
      Hyperlink.configure({ isAllowedUri: (uri) => isAllowedLinkUri(uri) }),
    ],
    content: `<h1 data-toc-id="${toc(1)}">Planning</h1><h2 data-toc-id="${toc(2)}">Risks</h2><p>See </p>`,
  });
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  const announce = mock((_message: string) => {});
  const loadHeadings = mock(async () => BUDGET_HEADINGS);
  const trigger: LinkTrigger = installLinkTrigger(editor, {
    docId: "d-here",
    getLibrary: () => ({ items: DOCS, folders: [] }),
    loadHeadings,
    announce,
  });
  cleanups.push(() => {
    trigger.dispose();
    editor.destroy();
    element.remove();
  });
  const type = (text: string) => {
    for (const char of text)
      editor.view.dispatch(editor.state.tr.insertText(char));
  };
  const press = (name: string) => {
    const event = new KeyboardEvent("keydown", {
      key: name,
      bubbles: true,
      cancelable: true,
    });
    editor.view.dom.dispatchEvent(event);
    return event;
  };
  const options = () =>
    [
      ...document.querySelectorAll<HTMLElement>(
        ".doc-link-trigger [role=option]",
      ),
    ].map((node) => node.textContent);
  const links = () => {
    const out: { text: string; href: string }[] = [];
    editor.state.doc.descendants((node) => {
      const mark = node.marks.find((m) => m.type.name === "hyperlink");
      if (node.isText && mark)
        out.push({ text: node.text ?? "", href: mark.attrs.href });
    });
    return out;
  };
  return { editor, type, press, options, links, announce, loadHeadings };
}

describe("parseTriggerQuery", () => {
  it("reads a search, this document's headings and another document's", () => {
    expect(parseTriggerQuery("q4 bu")).toEqual({
      kind: "search",
      query: "q4 bu",
    });
    expect(parseTriggerQuery("#risk")).toEqual({
      kind: "here",
      heading: "risk",
    });
    expect(parseTriggerQuery("q4 #trav")).toEqual({
      kind: "headings",
      doc: "q4",
      heading: "trav",
    });
  });
});

describe("installLinkTrigger", () => {
  it("lists documents under the caret and puts the combobox attributes on the editor", () => {
    const { editor, type, options } = setup();
    type(" [[q4");
    expect(options()).toEqual(["Q4 budget"]);
    const dom = editor.view.dom;
    expect(dom.getAttribute("aria-controls")).toMatch(/-list$/);
    expect(dom.getAttribute("aria-activedescendant")).toMatch(/-opt-0$/);
    expect(dom.hasAttribute("aria-expanded")).toBe(false);
  });

  it("Enter replaces [[query with the link, one step, and the next text is plain", () => {
    const { editor, type, press, links, announce } = setup();
    type(" [[q4");
    expect(press("Enter").defaultPrevented).toBe(true);
    expect(links()).toEqual([
      { text: "Q4 budget", href: `tinydocy:doc/${key(2)}` },
    ]);
    expect(editor.state.doc.textContent).toBe("PlanningRisksSee Q4 budget");
    type(" ok");
    expect(links()).toEqual([
      { text: "Q4 budget", href: `tinydocy:doc/${key(2)}` },
    ]);
    expect(announce).toHaveBeenCalledWith("Linked to Q4 budget.", undefined);
    expect(document.querySelector(".doc-link-trigger")).toBeNull();
  });

  it("[[# lists this document's headings as here# links", () => {
    const { type, press, options, links } = setup();
    type(" [[#ris");
    expect(options()).toEqual(["Risks"]);
    press("Enter");
    expect(links()).toEqual([
      { text: "Risks", href: `tinydocy:here#${toc(2)}` },
    ]);
  });

  it("[[doc#heading lists that document's headings once they load", async () => {
    const { type, press, options, links, loadHeadings } = setup();
    type(" [[q4#tra");
    expect(loadHeadings).toHaveBeenCalledWith("d-budget");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(options()).toEqual(["Whole document", "Travel"]);
    press("ArrowDown");
    press("Enter");
    expect(links()).toEqual([
      { text: "Q4 budget › Travel", href: `tinydocy:doc/${key(2)}#${toc(11)}` },
    ]);
  });

  it("Esc closes and leaves the text; ']' closes too", () => {
    const { editor, type, press, links } = setup();
    type(" [[q4");
    expect(press("Escape").defaultPrevented).toBe(true);
    expect(document.querySelector(".doc-link-trigger")).toBeNull();
    expect(editor.state.doc.textContent).toBe("PlanningRisksSee [[q4");
    type(" [[x]");
    expect(document.querySelector(".doc-link-trigger")).toBeNull();
    expect(links()).toEqual([]);
  });

  it("leaves Enter to the editor while closed", () => {
    const { editor, press } = setup();
    press("Enter");
    // ProseMirror split the paragraph; nothing was linked.
    expect(editor.state.doc.childCount).toBe(4);
  });

  it("keeps the typed text's marks (bold) on the link", () => {
    const { editor, press } = setup();
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.view.dispatch(
      editor.state.tr
        .insertText(" ")
        .setStoredMarks([editor.schema.marks.bold.create()]),
    );
    for (const char of "[[q4") {
      editor.view.dispatch(
        editor.state.tr
          .insertText(char)
          .setStoredMarks([editor.schema.marks.bold.create()]),
      );
    }
    press("Enter");
    let marks: string[] = [];
    editor.state.doc.descendants((node) => {
      if (node.text === "Q4 budget")
        marks = node.marks.map((m) => m.type.name).sort();
    });
    expect(marks).toEqual(["bold", "hyperlink"]);
  });
});
