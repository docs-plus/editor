import { afterEach, describe, expect, it, mock } from "bun:test";

import { Hyperlink } from "@docs.plus/extension-hyperlink";
import { Editor } from "@tiptap/core";
import { Document } from "@tiptap/extension-document";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Text } from "@tiptap/extension-text";

import { sheetGroups } from "@/lib/links/link-card";
import { docLinkPreview } from "@/lib/links/link-preview";
import type { LinkState } from "@/lib/links/resolve";

/**
 * Turn into Chip / Turn into Link in the link card (search-linking §4.2a,
 * §4.5a): ⋯'s and the sheet's edits group, before Use Current Title; a
 * chip's card has no Use Current Title and removes the chip, not a mark.
 */
const resolves: LinkState = {
  state: "resolves",
  docId: "d",
  title: "Q4 budget",
  path: [],
  tocId: null,
};

describe("the edits group", () => {
  it("puts Turn into … before Use Current Title", () => {
    const groups = sheetGroups(
      { state: resolves, linkText: "the budget", details: { path: [] } },
      {
        open() {},
        copy() {},
        turnInto: { label: "Turn into Chip", run() {} },
        useCurrentTitle() {},
        removeLink() {},
      },
      true,
    ).map((group) => group.map((action) => action.label));
    expect(groups).toEqual([
      ["Open", "Copy Link", "Open in New Tab"],
      ["Turn into Chip", "Use Current Title"],
      ["Remove Link"],
    ]);
  });
});

const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  document.body.replaceChildren();
});

describe("a chip's card", () => {
  it("offers Turn into Link and Remove Link, never Use Current Title", () => {
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: [Document, Paragraph, Text, Hyperlink],
      content: "<p>x</p>",
    });
    editors.push(editor);
    const remove = mock(() => {});
    const turn = mock(() => {});
    const card = docLinkPreview(
      {
        editor,
        attrs: {
          href: "tinydocy:doc/0123456789abcdef0123456789abcdef",
        } as never,
        chip: {
          label: "Q4 budget",
          remove,
          turnInto: { label: "Turn into Link", run: turn },
        },
      },
      { resolve: () => resolves, follow() {} },
    );
    document.body.append(card);
    // ⋯ opens the menu of the card's secondary actions.
    const more = card.querySelector<HTMLButtonElement>(
      'button[aria-label="More link actions"]',
    );
    more?.click();
    const items = [...document.querySelectorAll('[role="menuitem"]')].map(
      (node) => node.textContent?.trim(),
    );
    expect(items).toContain("Turn into Link");
    expect(items).toContain("Remove Link");
    expect(items).not.toContain("Use Current Title");
  });

  it("is named by the chip's label when the card has no title of its own", () => {
    const editor = new Editor({
      element: document.createElement("div"),
      extensions: [Document, Paragraph, Text, Hyperlink],
      content: "<p>x</p>",
    });
    editors.push(editor);
    // A here# chip whose heading isn't in this document.
    const card = docLinkPreview(
      {
        editor,
        attrs: { href: "tinydocy:here#gone" } as never,
        chip: { label: "Second section", remove() {} },
      },
      { resolve: () => ({ state: "here", tocId: "gone" }), follow() {} },
    );
    document.body.append(card);
    const named = card.querySelector(".doc-link-card");
    const id = (named ?? card).getAttribute("aria-labelledby");
    expect(id).toBeTruthy();
    expect(document.getElementById(id ?? "")?.textContent).toBe(
      "Second section",
    );
  });
});
