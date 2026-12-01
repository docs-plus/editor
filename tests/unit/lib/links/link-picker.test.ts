import { afterEach, describe, expect, it, mock } from "bun:test";

import { Hyperlink } from "@docs.plus/extension-hyperlink";
import { Editor } from "@tiptap/core";
import { Document } from "@tiptap/extension-document";
import { Heading } from "@tiptap/extension-heading";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Text } from "@tiptap/extension-text";

import { isAllowedLinkUri } from "@/lib/links/link-host";
import {
  createLinkPicker,
  type LinkPickerDeps,
  PICKER_COPY,
} from "@/lib/links/link-picker";
import type { PickerHeading } from "@/lib/links/link-picker-model";
import type { DocumentEntry } from "@/lib/platform/document-index";

/** The ⌘K picker's DOM, keys and inserts (search-linking §4.2, LK2). */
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
  {
    id: "d-here",
    title: "Planning",
    createdAt: 1,
    linkKey: key(1),
    openedAt: 9,
  },
  {
    id: "d-budget",
    title: "Q4 budget",
    createdAt: 2,
    linkKey: key(2),
    openedAt: 5,
  },
];

const editors: Editor[] = [];
const roots: HTMLElement[] = [];
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy();
  for (const root of roots.splice(0)) root.remove();
});

function setup(
  options: {
    content?: string;
    deps?: Partial<LinkPickerDeps>;
    /** The editor in the document, so it can take focus. */
    attached?: boolean;
  } = {},
) {
  const element = document.createElement("div");
  if (options.attached) {
    document.body.append(element);
    roots.push(element);
  }
  const editor = new Editor({
    element,
    extensions: [
      Document,
      Paragraph,
      Text,
      TocHeading,
      Hyperlink.configure({ isAllowedUri: (uri) => isAllowedLinkUri(uri) }),
    ],
    content:
      options.content ??
      `<h1 data-toc-id="${toc(1)}">Planning</h1><h2 data-toc-id="${toc(2)}">Budget assumptions</h2><p>See </p>`,
  });
  editors.push(editor);
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  const announce = mock((_message: string, _options?: { pill?: string }) => {});
  let seen = false;
  const root = createLinkPicker(
    { editor, extensionName: "hyperlink", attributes: {} },
    {
      getLibrary: () => ({ items: DOCS, folders: [] }),
      currentDocId: () => "d-here",
      announce,
      hintSeen: () => seen,
      markHintSeen: () => {
        seen = true;
      },
      ...options.deps,
    },
  );
  document.body.append(root);
  roots.push(root);
  const input = root.querySelector("input") as HTMLInputElement;
  const type = (text: string) => {
    input.value = text;
    input.dispatchEvent(new Event("input"));
  };
  const press = (name: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent("keydown", {
      key: name,
      bubbles: true,
      cancelable: true,
      ...init,
    });
    input.dispatchEvent(event);
    return event;
  };
  const submit = () =>
    root
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { cancelable: true }));
  const options_ = () =>
    [...root.querySelectorAll<HTMLElement>("[role=option]")].map(
      (node) => node.textContent,
    );
  const activeText = () => {
    const id = input.getAttribute("aria-activedescendant");
    return id ? root.querySelector(`#${id}`)?.textContent : null;
  };
  return {
    editor,
    root,
    input,
    type,
    press,
    submit,
    options: options_,
    activeText,
    announce,
  };
}

const linkMarks = (editor: Editor) => {
  const out: { text: string; href: string }[] = [];
  editor.state.doc.descendants((node) => {
    const mark = node.marks.find((m) => m.type.name === "hyperlink");
    if (node.isText && mark)
      out.push({ text: node.text ?? "", href: mark.attrs.href });
  });
  return out;
};

describe("createLinkPicker", () => {
  it("is a combobox over a grouped listbox, with the keys as its description", () => {
    const { input, root } = setup();
    expect(input.getAttribute("role")).toBe("combobox");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    const list = root.querySelector(`#${input.getAttribute("aria-controls")}`);
    expect(list?.getAttribute("role")).toBe("listbox");
    expect(
      root.querySelector(`#${input.getAttribute("aria-describedby")}`)
        ?.textContent,
    ).toBe(PICKER_COPY.footer);
    const groups = [...root.querySelectorAll("[role=group]")].map(
      (group) =>
        root.querySelector(`#${group.getAttribute("aria-labelledby")}`)
          ?.textContent,
    );
    expect(groups).toEqual(["Documents", "In this document"]);
  });

  it("starts a search on its first row and moves with the arrows", () => {
    const { type, press, activeText, options } = setup();
    type("q4");
    expect(options()).toEqual(["Q4 budget"]);
    expect(activeText()).toBe("Q4 budget");
    type("");
    expect(options()).toEqual(["Q4 budget", "Budget assumptions"]);
    press("ArrowDown");
    expect(activeText()).toBe("Budget assumptions");
    press("ArrowDown");
    expect(activeText()).toBe("Q4 budget");
    press("ArrowUp");
    expect(activeText()).toBe("Budget assumptions");
  });

  it("inserts the title as one link with no selection, and announces the first-time hint once", () => {
    const { editor, type, submit, announce } = setup();
    type("q4");
    submit();
    expect(linkMarks(editor)).toEqual([
      { text: "Q4 budget", href: `tinydocy:doc/${key(2)}` },
    ]);
    expect(announce.mock.calls[0][0]).toBe(
      `${PICKER_COPY.linked("Q4 budget")} ${PICKER_COPY.firstHint}`,
    );
    expect(announce.mock.calls[0][1]).toEqual({ pill: PICKER_COPY.firstHint });
  });

  it("puts the caret back in the text at once after a pick, right after the link", async () => {
    const { editor, root, input, type, submit } = setup({ attached: true });
    // The extension shows the picker in this task; it takes focus after it.
    await Promise.resolve();
    expect(document.activeElement).toBe(input);
    type("q4");
    submit();
    // Now, not on a later frame: keys typed next must reach the text.
    expect(document.activeElement).toBe(editor.view.dom);
    const end = editor.state.doc.content.size - 1;
    expect(editor.state.selection.empty).toBe(true);
    expect(editor.state.selection.from).toBe(end);
    expect(editor.state.doc.textBetween(end - 9, end)).toBe("Q4 budget");
    // Fading out, it is out of the focus order and the accessibility tree.
    expect(root.inert).toBe(true);
    expect(root.getAttribute("aria-hidden")).toBe("true");
    // No frame left pending that would take focus back from a picker
    // opened again in the meantime.
    const next = document.createElement("input");
    document.body.append(next);
    roots.push(next);
    next.focus();
    await new Promise((resolve) => requestAnimationFrame(resolve));
    expect(document.activeElement).toBe(next);
  });

  it("Escape puts the caret back in the text at once", () => {
    const { editor, input, press } = setup({ attached: true });
    input.focus();
    press("Escape");
    expect(document.activeElement).toBe(editor.view.dom);
  });

  it("links the selection without changing its text", () => {
    const { editor, type, submit } = setup({
      content: `<h1 data-toc-id="${toc(1)}">Planning</h1><p>See the numbers</p>`,
    });
    // "numbers"
    const end = editor.state.doc.content.size - 1;
    editor.commands.setTextSelection({ from: end - 7, to: end });
    type("budget");
    submit();
    expect(linkMarks(editor)).toEqual([
      { text: "numbers", href: `tinydocy:doc/${key(2)}` },
    ]);
    expect(editor.state.doc.textContent).toBe("PlanningSee the numbers");
  });

  it("inserts a heading of this document as a here# link", () => {
    const { editor, type, submit } = setup();
    type("assum");
    submit();
    expect(linkMarks(editor)).toEqual([
      { text: "Budget assumptions", href: `tinydocy:here#${toc(2)}` },
    ]);
  });

  it("⇥ lists a closed document's headings, ⇧⇥ goes back", async () => {
    const headings: PickerHeading[] = [
      { tocId: toc(10), text: "Q4 budget", level: 1 },
      { tocId: toc(11), text: "Travel", level: 2 },
    ];
    let answer: (value: PickerHeading[]) => void = () => {};
    const loadHeadings = mock(
      () => new Promise<PickerHeading[]>((resolve) => (answer = resolve)),
    );
    const { editor, root, input, type, press, options, submit } = setup({
      deps: { loadHeadings },
    });
    type("q4");
    expect(press("Tab").defaultPrevented).toBe(true);
    expect(loadHeadings).toHaveBeenCalledWith("d-budget");
    expect(input.value).toBe("");
    expect(options()).toEqual(["Whole document"]);
    expect(root.querySelector(".doc-link-picker-note")?.textContent).toBe(
      PICKER_COPY.loadingHeadings,
    );
    answer(headings);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(options()).toEqual(["Whole document", "Travel"]);
    press("Shift+Tab", { key: "Tab", shiftKey: true });
    expect(input.value).toBe("q4");
    expect(options()).toEqual(["Q4 budget"]);
    press("Tab");
    answer(headings);
    await new Promise((resolve) => setTimeout(resolve, 0));
    press("ArrowDown");
    submit();
    expect(linkMarks(editor)).toEqual([
      { text: "Q4 budget › Travel", href: `tinydocy:doc/${key(2)}#${toc(11)}` },
    ]);
  });

  it("links a typed web address, and refuses one the policy refuses", () => {
    const ok = setup();
    ok.type("example.com");
    expect(ok.options()).toEqual([]);
    ok.submit();
    expect(linkMarks(ok.editor)).toEqual([
      { text: "example.com", href: "https://example.com" },
    ]);
    const bad = setup();
    bad.type("javascript:alert(1)");
    bad.submit();
    expect(linkMarks(bad.editor)).toEqual([]);
    expect(
      bad.root.querySelector(".error-message")?.classList.contains("show"),
    ).toBe(true);
  });

  it("says when no document matches", () => {
    const { type, root } = setup();
    type("zzz nothing");
    expect(root.querySelector(".doc-link-picker-note")?.textContent).toBe(
      PICKER_COPY.noResults,
    );
  });

  it("never shows a link key or href", () => {
    const { root, type } = setup();
    type("");
    expect(root.textContent).not.toMatch(/tinydocy:|[0-9a-f]{32}/);
  });

  it("lists an Untitled document's first section in its heading step (#256 review)", async () => {
    const blank = { id: "d-blank", title: "", createdAt: 3, linkKey: key(3) };
    const { type, press, options } = setup({
      deps: {
        getLibrary: () => ({ items: [...DOCS, blank], folders: [] }),
        // A blank title has no id, so storage has no row for it.
        loadHeadings: async () => [
          { tocId: toc(30), text: "Intro", level: 2 },
          { tocId: toc(31), text: "Plan", level: 2 },
        ],
      },
    });
    type("untitled");
    press("Tab");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(options()).toEqual(["Whole document", "Intro", "Plan"]);
  });
});
