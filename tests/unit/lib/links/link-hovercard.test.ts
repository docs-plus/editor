import { afterEach, describe, expect, it, mock, spyOn } from "bun:test";

import { Hyperlink } from "@docs.plus/extension-hyperlink";
import { Editor } from "@tiptap/core";
import { Document } from "@tiptap/extension-document";
import { Heading } from "@tiptap/extension-heading";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Text } from "@tiptap/extension-text";

import { linkDetails, snapshotDetails } from "@/lib/links/link-details";
import {
  createDocLinkHovercard,
  type DocLinkCardData,
} from "@/lib/links/link-hovercard";
import type { LinkIndexSnapshot, LinkState } from "@/lib/links/resolve";

/**
 * The document-link hover card (search-linking §4.5): document links only,
 * hover in reading mode, Mod-hover while editing, details from the local
 * index and never the network.
 */
/** Headings with their `data-toc-id`, as the app's schema keeps them. */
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

const KEY = "a".repeat(32);
const HREF = `tinydocy:doc/${KEY}`;
const resolves: LinkState = {
  state: "resolves",
  docId: "d",
  title: "Q4 budget",
  path: ["Work"],
  tocId: null,
};

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function setup(state: LinkState | null = resolves) {
  const deps = {
    resolve: mock((_href: string) => state),
    details: mock(async (_state: LinkState) => ({
      path: ["Work"],
      snippet: "Numbers.",
    })),
    follow: mock((_href: string, _newTab: boolean) => {}),
    restore: mock((_id: string) => {}),
  };
  const hovercard = createDocLinkHovercard(deps);
  cleanups.push(hovercard.dispose);
  return { deps, hovercard };
}

function editorWith(html: string, editable: boolean): Editor {
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({
    element,
    editable,
    extensions: [Document, Paragraph, Text, Heading, Hyperlink],
    content: html,
  });
  cleanups.push(() => {
    editor.destroy();
    element.remove();
  });
  return editor;
}

const keyEvent = (type: "keydown" | "keyup", key: string, init = {}) =>
  window.dispatchEvent(
    new KeyboardEvent(type, { key, bubbles: true, ...init }),
  );
const mac = /Mac|iP(hone|ad|od)/.test(navigator.platform);
const MOD = mac ? "Meta" : "Control";
const modInit = mac ? { metaKey: true } : { ctrlKey: true };

describe("shouldShow", () => {
  it("refuses every web link", () => {
    const { hovercard } = setup();
    const editor = editorWith(
      "<p><a href='https://example.com/'>web</a></p>",
      false,
    );
    const link = editor.view.dom.querySelector("a");
    if (!link) throw new Error("no link");
    expect(
      hovercard.options.shouldShow?.({ href: "https://example.com/", link }),
    ).toBe(false);
  });

  it("shows on hover when reading, and only with Mod held while editing", () => {
    const { hovercard } = setup();
    const reading = editorWith(`<p><a href='${HREF}'>x</a></p>`, false);
    const editing = editorWith(`<p><a href='${HREF}'>x</a></p>`, true);
    const readLink = reading.view.dom.querySelector("a");
    const editLink = editing.view.dom.querySelector("a");
    if (!readLink || !editLink) throw new Error("no link");
    const show = (link: HTMLAnchorElement) =>
      hovercard.options.shouldShow?.({ href: HREF, link });
    expect(show(readLink)).toBe(true);
    expect(show(editLink)).toBe(false);
    keyEvent("keydown", MOD, modInit);
    expect(hovercard.modHeld()).toBe(true);
    expect(show(editLink)).toBe(true);
    keyEvent("keyup", MOD);
    expect(show(editLink)).toBe(false);
    keyEvent("keydown", MOD, modInit);
    window.dispatchEvent(new Event("blur"));
    expect(hovercard.modHeld()).toBe(false);
  });

  it("re-arms a link already under the pointer when Mod goes down", () => {
    setup();
    const editing = editorWith(`<p><a href='${HREF}'>x</a></p>`, true);
    const link = editing.view.dom.querySelector("a");
    if (!link) throw new Error("no link");
    const seen: string[] = [];
    const record = (event: Event) => seen.push(event.type);
    link.addEventListener("pointerout", record);
    link.addEventListener("pointerover", record);
    cleanups.push(() => {
      link.removeEventListener("pointerout", record);
      link.removeEventListener("pointerover", record);
    });
    keyEvent("keydown", MOD, modInit);
    link.dispatchEvent(
      new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }),
    );
    expect(seen).toEqual(["pointerout", "pointerover"]);
    // Once per press.
    link.dispatchEvent(
      new PointerEvent("pointermove", { bubbles: true, pointerType: "mouse" }),
    );
    expect(seen).toHaveLength(2);
    keyEvent("keyup", MOD);
  });

  it("stops listening once disposed", () => {
    const { hovercard } = setup();
    hovercard.dispose();
    keyEvent("keydown", MOD, modInit);
    expect(hovercard.modHeld()).toBe(false);
  });
});

describe("fetchMetadata and render", () => {
  it("answers from the index with no network request", async () => {
    const fetchSpy = spyOn(globalThis, "fetch");
    try {
      const { hovercard, deps } = setup();
      const editor = editorWith(`<p><a href='${HREF}'>budget</a></p>`, false);
      const data = await hovercard.options.fetchMetadata({
        href: HREF,
        editor,
      });
      expect(data?.title).toBe("Q4 budget");
      expect(data?.details?.snippet).toBe("Numbers.");
      expect(deps.details).toHaveBeenCalledTimes(1);
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("names a here# link's heading from the open document", async () => {
    const toc = "6f1c2a3b-4d5e-4f60-8a9b-0c1d2e3f4a5b";
    const { hovercard } = setup({ state: "here", tocId: toc });
    const element = document.createElement("div");
    const editor = new Editor({
      element,
      editable: false,
      extensions: [Document, Paragraph, Text, TocHeading, Hyperlink],
      content: {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 2, "data-toc-id": toc },
            content: [{ type: "text", text: "Budget assumptions" }],
          },
        ],
      },
    });
    cleanups.push(() => editor.destroy());
    const data = await hovercard.options.fetchMetadata({
      href: `tinydocy:here#${toc}`,
      editor,
    });
    expect(data?.state.state).toBe("here");
    expect(data?.details?.heading).toBe("Budget assumptions");
  });

  it("draws the hover card, out of the tab order", async () => {
    const { hovercard, deps } = setup();
    const editor = editorWith(`<p><a href='${HREF}'>budget</a></p>`, true);
    const link = editor.view.dom.querySelector("a");
    if (!link) throw new Error("no link");
    const data = (await hovercard.options.fetchMetadata({
      href: HREF,
      editor,
    })) as DocLinkCardData;
    const open = mock((_newTab: boolean) => {});
    const view = hovercard.options.render?.({
      href: HREF,
      link,
      editor,
      open,
      copy: async () => true,
      state: "data",
      data,
    });
    const element = view && "element" in view ? view.element : view;
    if (!(element instanceof HTMLElement)) throw new Error("no card");
    expect(element.dataset.mode).toBe("hover");
    expect(element.getAttribute("role")).toBe("group");
    for (const button of element.querySelectorAll("button")) {
      expect(button.tabIndex).toBe(-1);
    }
    element.querySelector<HTMLElement>(".is-primary")?.click();
    expect(open).toHaveBeenCalledWith(false);
    // Open in New Tab goes through the host's exact follow.
    element.querySelector<HTMLElement>("[role=menuitem]")?.click();
    expect(deps.follow).toHaveBeenCalledWith(HREF, true);
  });

  it("removes the hovered link, not the one at the caret", async () => {
    const { hovercard } = setup();
    const editor = editorWith(
      `<p><a href='${HREF}'>first</a> and <a href='${HREF}'>second</a></p>`,
      true,
    );
    editor.commands.setTextSelection(2);
    const second = editor.view.dom.querySelectorAll("a")[1];
    if (!second) throw new Error("no link");
    const data = (await hovercard.options.fetchMetadata({
      href: HREF,
      editor,
    })) as DocLinkCardData;
    const view = hovercard.options.render?.({
      href: HREF,
      link: second,
      editor,
      open() {},
      copy: async () => true,
      state: "data",
      data,
    });
    const element = view && "element" in view ? view.element : view;
    if (!(element instanceof HTMLElement)) throw new Error("no card");
    [...element.querySelectorAll<HTMLElement>("[role=menuitem]")]
      .find((item) => item.textContent === "Remove Link")
      ?.click();
    const links = editor.view.dom.querySelectorAll("a");
    expect(links).toHaveLength(1);
    expect(links[0]?.textContent).toBe("first");
    expect(editor.getText()).toBe("first and second");
  });
});

describe("Turn into Chip (§4.2a)", () => {
  it("is in the hover card's ⋯ while editing, and runs the host's action", async () => {
    const run = mock(() => {});
    const turnIntoChip = mock((_editor: Editor, _link: HTMLAnchorElement) => ({
      label: "Turn into Chip",
      run,
    }));
    const hovercard = createDocLinkHovercard({
      resolve: () => resolves,
      details: async () => ({ path: [] }),
      follow: () => {},
      turnIntoChip,
    });
    cleanups.push(hovercard.dispose);
    const editor = editorWith(`<p><a href='${HREF}'>plans</a></p>`, true);
    const link = editor.view.dom.querySelector("a");
    if (!link) throw new Error("no link");
    const data = (await hovercard.options.fetchMetadata({
      href: HREF,
      editor,
    })) as DocLinkCardData;
    const view = hovercard.options.render?.({
      href: HREF,
      link,
      editor,
      open() {},
      copy: async () => true,
      state: "data",
      data,
    });
    const element = view && "element" in view ? view.element : view;
    if (!(element instanceof HTMLElement)) throw new Error("no card");
    document.body.append(element);
    cleanups.push(() => element.remove());
    expect(turnIntoChip).toHaveBeenCalledWith(editor, link);
    element
      .querySelector<HTMLButtonElement>(
        'button[aria-label="More link actions"]',
      )
      ?.click();
    const item = [
      ...document.querySelectorAll<HTMLElement>("[role=menuitem]"),
    ].find((node) => node.textContent === "Turn into Chip");
    expect(item).toBeDefined();
    item?.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("link details", () => {
  const snapshot: LinkIndexSnapshot = {
    items: [
      {
        id: "d",
        title: "Q4 budget",
        createdAt: 1,
        folderId: "f",
        modifiedAt: 5,
        snippet: "Numbers.",
      },
    ],
    trashed: [{ id: "t", title: "Old", createdAt: 1, folderId: "f" }],
    folders: [{ id: "f", name: "Work", parentId: null, createdAt: 1 }],
  };

  it("reads path, date and snippet from the snapshot", () => {
    expect(snapshotDetails(snapshot, resolves)).toEqual({
      path: ["Work"],
      modifiedAt: 5,
      snippet: "Numbers.",
      heading: null,
    });
    expect(
      snapshotDetails(snapshot, {
        state: "in_trash",
        docId: "t",
        title: "Old",
        tocId: null,
      })?.path,
    ).toEqual(["Work"]);
    expect(snapshotDetails(snapshot, { state: "not_in_library" })).toBeNull();
  });

  it("asks peek only for what the snapshot lacks", async () => {
    const peek = mock(async () => ({
      snippet: "From disk.",
      heading: "Travel",
    }));
    const whole = await linkDetails(snapshot, resolves, peek);
    expect(peek).not.toHaveBeenCalled();
    expect(whole?.snippet).toBe("Numbers.");
    const withHeading = await linkDetails(
      snapshot,
      { ...resolves, tocId: "t1" },
      peek,
    );
    expect(peek).toHaveBeenCalledWith("d", "t1");
    expect(withHeading?.heading).toBe("Travel");
    expect(withHeading?.snippet).toBe("Numbers.");
  });

  it("keeps the snapshot's details when peek fails", async () => {
    const peek = mock(async () => {
      throw new Error("worker gone");
    });
    const details = await linkDetails(
      snapshot,
      { ...resolves, tocId: "t1" },
      peek,
    );
    expect(details?.path).toEqual(["Work"]);
  });
});

describe("hover card actions and focus (#237 review)", () => {
  async function hoverCardFor(announce = mock((_m: string) => {})) {
    const deps = {
      resolve: () => resolves,
      details: async () => ({ path: ["Work"] }),
      follow: mock((_href: string, _newTab: boolean) => {}),
      announce,
    };
    const hovercard = createDocLinkHovercard(deps);
    cleanups.push(hovercard.dispose);
    const editor = editorWith(`<p>See <a href='${HREF}'>budget</a></p>`, true);
    const link = editor.view.dom.querySelector("a");
    if (!link) throw new Error("no link");
    const data = (await hovercard.options.fetchMetadata({
      href: HREF,
      editor,
    })) as DocLinkCardData;
    const view = hovercard.options.render?.({
      href: HREF,
      link,
      editor,
      open() {},
      copy: async () => true,
      state: "data",
      data,
    });
    const element = view && "element" in view ? view.element : view;
    if (!(element instanceof HTMLElement)) throw new Error("no card");
    document.body.append(element);
    cleanups.push(() => element.remove());
    const item = (name: string) =>
      [...element.querySelectorAll<HTMLElement>("[role=menuitem]")].find(
        (el) => el.textContent === name,
      );
    return { editor, element, item, announce };
  }

  it("Use Current Title from ⋯ gives focus back to the editor", async () => {
    const { editor, element, item } = await hoverCardFor();
    const more = element.querySelector<HTMLElement>(".is-more");
    more?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 0 }));
    expect(element.contains(document.activeElement)).toBe(true);
    item("Use Current Title")?.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(editor.getText()).toBe("See Q4 budget");
    expect(document.activeElement).toBe(editor.view.dom);
  });

  it("says so when the link went away while the card was open", async () => {
    const { editor, item, announce } = await hoverCardFor();
    editor.commands.setContent("<p>Rewritten</p>");
    item("Remove Link")?.click();
    await Promise.resolve();
    expect(announce).toHaveBeenCalledWith(
      "That link is no longer in the document.",
    );
    expect(editor.getText()).toBe("Rewritten");
  });
});
