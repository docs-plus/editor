import { afterEach, describe, expect, it, mock } from "bun:test";

import { Hyperlink } from "@docs.plus/extension-hyperlink";
import { Editor, type JSONContent } from "@tiptap/core";
import { Document } from "@tiptap/extension-document";
import { Heading } from "@tiptap/extension-heading";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Text } from "@tiptap/extension-text";

import { CHIP_SUFFIX, chipDisplay, createDocChip } from "@/lib/links/doc-chip";
import {
  CHIP_LABEL_MAX,
  chipHref,
  clampLabel,
} from "@/lib/links/doc-chip-node";
import { isAllowedLinkUri } from "@/lib/links/link-host";
import { type LinkIndexSnapshot, resolveDocLink } from "@/lib/links/resolve";

/** Smart chips (search-linking §4.2a): the node, its view and its guards. */
const KEY = "0123456789abcdef0123456789abcdef";
const GONE = "fedcba9876543210fedcba9876543210";
const TOC = "00000000-0000-4000-8000-000000000002";
const HREF = `tinydocy:doc/${KEY}`;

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

let snapshot: LinkIndexSnapshot = {
  items: [{ id: "d-budget", title: "Q4 budget", createdAt: 1, linkKey: KEY }],
};
const editors: Editor[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  snapshot = {
    items: [{ id: "d-budget", title: "Q4 budget", createdAt: 1, linkKey: KEY }],
  };
});

const chip = (href: string, label: string): JSONContent => ({
  type: "docChip",
  attrs: { href, label },
});

function setup(
  content: JSONContent[],
  options: { insert?: boolean; editable?: boolean } = {},
) {
  const follow = mock((_href: string, _newTab: boolean) => {});
  const openCard = mock(() => {});
  const handle = createDocChip({
    resolve: (href) => resolveDocLink(href, { snapshot }),
    follow,
    openCard,
    insertEnabled: options.insert ?? true,
  });
  const element = document.createElement("div");
  document.body.append(element);
  const editor = new Editor({
    element,
    editable: options.editable ?? true,
    extensions: [
      Document,
      Paragraph,
      Text,
      TocHeading,
      Hyperlink.configure({ isAllowedUri: (uri) => isAllowedLinkUri(uri) }),
      handle.extension,
    ],
    content: {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1, "data-toc-id": "t" },
          content: [{ type: "text", text: "Notes" }],
        },
        ...content,
      ],
    },
  });
  editors.push(editor);
  const chips = () => [...element.querySelectorAll<HTMLElement>(".doc-chip")];
  return { editor, handle, follow, openCard, chips, element };
}

describe("clampLabel and chipHref", () => {
  it("strips bidi controls, keeps ZWNJ and never splits a grapheme", () => {
    expect(clampLabel("‮Q4‬ budget")).toBe("Q4 budget");
    expect(clampLabel("می‌خواهم")).toBe("می‌خواهم");
    const family = "👨‍👩‍👧";
    const long = family.repeat(CHIP_LABEL_MAX + 5);
    expect(clampLabel(long)).toBe(family.repeat(CHIP_LABEL_MAX));
    expect(clampLabel(42)).toBe("");
  });

  it("refuses hostile hrefs", () => {
    for (const bad of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "\u0001tinydocy:doc/" + KEY,
      "data:text/html,x",
      `"><img onerror=alert(1)>`,
      `tinydocy:doc/${KEY}#${"0".repeat(300)}`,
      "x".repeat(100_000),
    ]) {
      expect(chipHref(bad)).toBeNull();
    }
    expect(chipHref(HREF)).toBe(HREF);
    expect(chipHref(`tinydocy:here#${TOC}`)).toBe(`tinydocy:here#${TOC}`);
  });
});

describe("chipDisplay", () => {
  const heading = () => "Risks";
  it("names every state with its suffix (§4.2a States)", () => {
    const rows: [Parameters<typeof chipDisplay>[0], string, string][] = [
      [
        {
          state: "resolves",
          docId: "d",
          title: "Q4 budget",
          path: [],
          tocId: null,
        },
        "Q4 budget",
        ", document",
      ],
      [
        { state: "in_trash", docId: "d", title: "Old plan", tocId: null },
        "Old plan",
        ", document, in Trash",
      ],
      [{ state: "here", tocId: TOC }, "Risks", ", section"],
      [{ state: "not_in_library" }, "label", ", document, not in your library"],
      [{ state: "deleted" }, "label", ", document, not in your library"],
      [
        { state: "unknown_form" },
        "label",
        ", needs a newer version of TinyDocy",
      ],
      [null, "label", CHIP_SUFFIX.invalid],
    ];
    for (const [state, text, suffix] of rows) {
      const shown = chipDisplay(state, "label", heading);
      expect(`${shown.text}${shown.suffix}`).toBe(`${text}${suffix}`);
    }
    expect(chipDisplay({ state: "not_in_library" }, "", heading).text).toBe(
      "Document",
    );
    expect(chipDisplay(null, "", heading).text).toBe("Link");
    expect(
      chipDisplay({ state: "here", tocId: TOC }, "Old", () => null).text,
    ).toBe("Old");
  });
});

describe("the chip node view", () => {
  it("renders the current title, no href, the state and its name", () => {
    const { chips } = setup([
      {
        type: "paragraph",
        content: [
          chip(HREF, "Old title"),
          { type: "text", text: " and " },
          chip(`tinydocy:doc/${GONE}`, "Gone"),
        ],
      },
    ]);
    const [live, gone] = chips();
    expect(live.getAttribute("role")).toBe("link");
    expect(live.hasAttribute("href")).toBe(false);
    expect(live.querySelector("a")).toBeNull();
    expect(live.dataset.linkState).toBe("resolves");
    expect(live.textContent).toBe("⁠Q4 budget, document");
    expect(live.hasAttribute("tabindex")).toBe(false);
    expect(
      live.querySelector(".doc-chip-icon")?.getAttribute("aria-hidden"),
    ).toBe("true");
    expect(gone.dataset.linkState).toBe("not_available");
    expect(gone.textContent).toBe("⁠Gone, document, not in your library");
    // No key in the DOM.
    expect(live.outerHTML).not.toContain(KEY);
  });

  it("is a Tab stop only when read-only", () => {
    const { chips } = setup(
      [{ type: "paragraph", content: [chip(HREF, "x")] }],
      { editable: false },
    );
    expect(chips()[0].tabIndex).toBe(0);
  });

  it("repaints a rename on refresh, and touches nothing when nothing changed", async () => {
    const { chips, handle } = setup([
      {
        type: "paragraph",
        content: Array.from({ length: 50 }, () => chip(HREF, "x")),
      },
    ]);
    const root = chips()[0].parentElement as HTMLElement;
    let mutations = 0;
    const observer = new MutationObserver((records) => {
      mutations += records.length;
    });
    observer.observe(root, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    for (let n = 0; n < 5; n++) {
      handle.refresh();
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    await Promise.resolve();
    expect(mutations).toBe(0);

    snapshot = {
      items: [
        { id: "d-budget", title: "Q4 forecast", createdAt: 1, linkKey: KEY },
      ],
    };
    handle.refresh();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(chips()[0].textContent).toBe("⁠Q4 forecast, document");
    observer.disconnect();
  });

  it("empties its registry when the editor goes", () => {
    const { editor, handle } = setup([
      { type: "paragraph", content: [chip(HREF, "x"), chip(HREF, "y")] },
    ]);
    expect(handle.size()).toBe(2);
    editor.destroy();
    expect(handle.size()).toBe(0);
  });

  it("reads as its label in text (outline, snippet, tab title)", () => {
    const { editor } = setup([
      {
        type: "paragraph",
        content: [{ type: "text", text: "See " }, chip(HREF, "Q4 budget")],
      },
    ]);
    expect(editor.getText()).toContain("See Q4 budget");
  });

  it("copies as an ordinary link with its label", () => {
    const { editor } = setup([
      { type: "paragraph", content: [chip(HREF, "Q4 budget")] },
    ]);
    expect(editor.getHTML()).toContain(
      `<a data-doc-chip="" href="${HREF}">Q4 budget</a>`,
    );
  });
});

describe("guards", () => {
  it("turns a chip put in the title into linked text", () => {
    const { editor } = setup([{ type: "paragraph" }]);
    editor.commands.insertContentAt(2, chip(HREF, "Q4 budget"));
    const title = editor.state.doc.firstChild;
    let linked = "";
    title?.descendants((node) => {
      if (
        node.marks.some(
          (mark) => mark.type.name === "hyperlink" && mark.attrs.href === HREF,
        )
      ) {
        linked += node.text;
      }
    });
    expect(linked).toBe("Q4 budget");
    let chipsInTitle = 0;
    title?.descendants((node) => {
      if (node.type.name === "docChip") chipsInTitle += 1;
    });
    expect(chipsInTitle).toBe(0);
  });

  it("pastes chip HTML as a chip only when inserting chips is on", () => {
    const html = `<p><a data-doc-chip href="${HREF}">Q4 budget</a></p>`;
    const on = setup([{ type: "paragraph" }], { insert: true });
    on.editor.commands.insertContentAt(
      on.editor.state.doc.content.size - 1,
      html,
    );
    expect(on.chips()).toHaveLength(1);
    const off = setup([{ type: "paragraph" }], { insert: false });
    off.editor.commands.insertContentAt(
      off.editor.state.doc.content.size - 1,
      html,
    );
    expect(off.chips()).toHaveLength(0);
    expect(off.editor.getHTML()).toContain(`href="${HREF}"`);
  });
});
