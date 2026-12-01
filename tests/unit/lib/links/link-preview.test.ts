import { afterEach, describe, expect, it, mock } from "bun:test";

import { Hyperlink } from "@docs.plus/extension-hyperlink";
import { Editor } from "@tiptap/core";
import { Document } from "@tiptap/extension-document";
import { Heading } from "@tiptap/extension-heading";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Text } from "@tiptap/extension-text";

import { createLinkPopovers, docLinkPreview } from "@/lib/links/link-preview";
import type { LinkState } from "@/lib/links/resolve";

/**
 * The document-link preview dialog (search-linking §4.3 amended, §4.5a):
 * the link card with Open, Copy Link and ⋯; never the href or the key.
 */
const KEY = "0123456789abcdef0123456789abcdef";
const HREF = `tinydocy:doc/${KEY}`;
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
});

function makeEditor(editable = true): Editor {
  const editor = new Editor({
    element: document.createElement("div"),
    editable,
    extensions: [Document, Paragraph, Text, Heading, Hyperlink],
    content: `<p>See <a href='${HREF}'>budget</a> here</p>`,
  });
  editors.push(editor);
  return editor;
}

const resolves: LinkState = {
  state: "resolves",
  docId: "d-budget",
  title: "Q4 budget",
  path: ["Work"],
  tocId: null,
};

function card(state: LinkState | null, editable = true) {
  const follow = mock((_href: string, _newTab: boolean) => {});
  const restore = mock((_id: string) => {});
  const editor = makeEditor(editable);
  const link = editor.view.dom.querySelector("a") ?? undefined;
  const node = docLinkPreview(
    { editor, link, attrs: { href: HREF } as never },
    { resolve: () => state, follow, restore },
  );
  document.body.append(node);
  const labels = [...node.querySelectorAll("button")].map(
    (b) => b.getAttribute("aria-label") ?? b.textContent,
  );
  const items = [...node.querySelectorAll("[role=menuitem]")].map(
    (item) => item.textContent,
  );
  return { node, follow, restore, labels, items, editor };
}

const leaks = (node: HTMLElement) =>
  /tinydocy:|[0-9a-f]{32}/.test(node.outerHTML.replace(/class="[^"]*"/g, ""));

describe("docLinkPreview", () => {
  it("shows the title and path, never the href or key", () => {
    const { node, labels, items } = card(resolves);
    expect(node.textContent).toContain("Q4 budget");
    expect(node.textContent).toContain("Work");
    // No "Library ›" root (§4.5a Content rules).
    expect(node.textContent).not.toContain("Library");
    expect(leaks(node)).toBe(false);
    expect(labels).toEqual(["Open", "Copy Link", "More link actions"]);
    expect(items).toEqual([
      "Open in New Tab",
      "Use Current Title",
      "Remove Link",
    ]);
  });

  const broken: [LinkState, string, string][] = [
    [
      { state: "deleted" },
      "not_available",
      "This document isn't on this device.",
    ],
    [
      { state: "not_in_library" },
      "not_available",
      "This document isn't on this device.",
    ],
    [{ state: "invalid" }, "invalid", "This link isn't valid."],
    [
      { state: "unknown_form" },
      "unknown_form",
      "This link needs a newer version of TinyDocy.",
    ],
  ];
  for (const [state, shown, copy] of broken) {
    it(`shows ${state.state} as ${shown}, with no Open or Copy Link`, () => {
      const { node, labels } = card(state);
      expect(node.dataset.linkState).toBe(shown);
      expect(node.querySelector(".doc-link-card-msg")?.textContent).toBe(copy);
      expect(leaks(node)).toBe(false);
      expect(labels).toEqual(
        state.state === "unknown_form" ? [] : ["More link actions"],
      );
    });
  }

  it("says where a not-available document may have gone", () => {
    const { node } = card({ state: "not_in_library" });
    expect(node.querySelector(".doc-link-card-sub")?.textContent).toBe(
      "It may have been deleted.",
    );
  });

  it("reads an href the host can't resolve as invalid", () => {
    expect(card(null).node.dataset.linkState).toBe("invalid");
  });

  /**
   * The extension focuses `[data-popover-autofocus]`, else the first
   * focusable element (`focusPreviewFromKeyboard`): Open, or the card
   * itself when nothing opens; never Remove Link or ⋯.
   */
  const everyState: LinkState[] = [
    resolves,
    { state: "in_trash", docId: "d", title: "Old", tocId: null },
    { state: "here", tocId: "6f1c2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b" },
    ...broken.map(([state]) => state),
  ];
  for (const state of everyState) {
    it(`never puts default focus on Remove Link (${state.state})`, () => {
      const { node } = card(state);
      const autofocus = [
        node,
        ...node.querySelectorAll<HTMLElement>("[data-popover-autofocus]"),
      ].filter((el) => el.hasAttribute("data-popover-autofocus"));
      expect(autofocus).toHaveLength(1);
      const target = autofocus[0];
      expect(target?.textContent).not.toBe("Remove Link");
      expect(target?.getAttribute("aria-label")).not.toBe("More link actions");
      const opens = ["resolves", "in_trash", "here"].includes(state.state);
      expect(target === node).toBe(!opens);
    });
  }

  it("keeps only Open in New Tab in ⋯ when read-only", () => {
    const { labels, items } = card(resolves, false);
    expect(labels).toEqual(["Open", "Copy Link", "More link actions"]);
    expect(items).toEqual(["Open in New Tab"]);
  });

  it("offers nothing on a not-available link when read-only", () => {
    expect(card({ state: "not_in_library" }, false).labels).toEqual([]);
  });

  it("puts Restore in ⋯ for a document in Trash", () => {
    const { items, node, restore } = card({
      state: "in_trash",
      docId: "d-old",
      title: "budget",
      tocId: null,
    });
    expect(node.textContent).toContain("In Trash");
    expect(items).toEqual(["Open in New Tab", "Restore", "Remove Link"]);
    const item = [
      ...node.querySelectorAll<HTMLElement>("[role=menuitem]"),
    ].find((el) => el.textContent === "Restore");
    item?.click();
    expect(restore).toHaveBeenCalledWith("d-old");
  });

  it("Open follows in this tab, Open in New Tab in a new one", () => {
    const { node, follow } = card(resolves);
    node.querySelector<HTMLElement>(".is-primary")?.click();
    expect(follow).toHaveBeenLastCalledWith(HREF, false);
    node.querySelector<HTMLElement>("[role=menuitem]")?.click();
    expect(follow).toHaveBeenLastCalledWith(HREF, true);
  });

  it("Use Current Title replaces the link's text in one step", () => {
    const { node, editor } = card(resolves);
    const item = [
      ...node.querySelectorAll<HTMLElement>("[role=menuitem]"),
    ].find((el) => el.textContent === "Use Current Title");
    item?.click();
    expect(editor.getText()).toBe("See Q4 budget here");
    expect(editor.getHTML()).toContain(">Q4 budget</a>");
    editor.commands.undo?.();
  });

  it("Remove Link keeps the text and drops the link", () => {
    const { node, editor } = card(resolves);
    const item = [
      ...node.querySelectorAll<HTMLElement>("[role=menuitem]"),
    ].find((el) => el.textContent === "Remove Link");
    item?.click();
    expect(editor.getText()).toBe("See budget here");
    expect(editor.getHTML()).not.toContain("<a");
  });
});

describe("createLinkPopovers", () => {
  it("keeps the package's preview for web links", () => {
    const popovers = createLinkPopovers({ resolve: () => null, follow() {} });
    const editor = makeEditor();
    const link = document.createElement("a");
    link.href = "https://example.com/";
    const node = popovers.previewHyperlink?.({
      editor,
      link,
      nodePos: 1,
      attrs: { href: "https://example.com/" } as never,
    });
    expect(node?.classList.contains("doc-link-preview")).toBe(false);
    expect(node?.textContent).toContain("https://example.com/");
  });

  it("uses the document card for preview and edit of document links", () => {
    const popovers = createLinkPopovers({
      resolve: () => resolves,
      follow() {},
    });
    const editor = makeEditor();
    const link = document.createElement("a");
    link.setAttribute("href", HREF);
    const preview = popovers.previewHyperlink?.({
      editor,
      link,
      nodePos: 1,
      attrs: { href: HREF } as never,
    });
    const edit = popovers.editHyperlink?.({ editor, link });
    for (const node of [preview, edit]) {
      expect(node?.classList.contains("doc-link-preview")).toBe(true);
      expect(node && leaks(node)).toBe(false);
    }
  });

  it("fills the snippet once the host's details arrive", async () => {
    let answer: (value: { path: string[]; snippet: string }) => void = () => {};
    const popovers = createLinkPopovers({
      resolve: () => resolves,
      follow() {},
      details: () => ({ path: ["Work"] }),
      moreDetails: () =>
        new Promise((resolve) => {
          answer = resolve;
        }),
    });
    const editor = makeEditor();
    const link = editor.view.dom.querySelector("a");
    if (!link) throw new Error("no link");
    const node = popovers.previewHyperlink?.({
      editor,
      link,
      nodePos: 1,
      attrs: { href: HREF } as never,
    });
    if (!node) throw new Error("no card");
    document.body.append(node);
    expect(node.querySelector(".doc-link-card-snippet")).toBeNull();
    answer({ path: ["Work"], snippet: "Travel and hiring." });
    await Promise.resolve();
    await Promise.resolve();
    expect(node.querySelector(".doc-link-card-snippet")?.textContent).toBe(
      "Travel and hiring.",
    );
    node.remove();
  });
});
