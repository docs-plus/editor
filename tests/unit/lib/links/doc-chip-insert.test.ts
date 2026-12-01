import { afterEach, describe, expect, it, mock } from "bun:test";

import { Hyperlink } from "@docs.plus/extension-hyperlink";
import { Slice } from "@tiptap/pm/model";

import {
  createDocChip,
  type DocChipDeps,
  insertDocChip,
} from "@/lib/links/doc-chip";
import { isAllowedLinkUri } from "@/lib/links/link-host";
import { chipRefusal, createLinkPicker } from "@/lib/links/link-picker";
import { type LinkIndexSnapshot, resolveDocLink } from "@/lib/links/resolve";
import type { DocumentEntry } from "@/lib/platform/document-index";
import {
  type CollabEditorFixture,
  createCollabEditor,
} from "@/tests/helpers/collab-editor";

/**
 * Inserting smart chips (§4.2a Inserting, C4, C5): the picker's Insert as,
 * a lone pasted document link in two undo steps, Backspace, all over a
 * Collaboration editor so Yjs's undo is the real one.
 */
const KEY = "0123456789abcdef0123456789abcdef";
const HREF = `tinydocy:doc/${KEY}`;
const TOC = "00000000-0000-4000-8000-000000000009";
const DOCS: DocumentEntry[] = [
  { id: "d-budget", title: "Q4 budget", createdAt: 1, linkKey: KEY },
];
let snapshot: LinkIndexSnapshot = { items: DOCS };

let fixtures: CollabEditorFixture[] = [];
afterEach(() => {
  snapshot = { items: DOCS };
  for (const fixture of fixtures) fixture.destroy();
  fixtures = [];
  document.body.replaceChildren();
});

type Announced = { pill?: string; action?: { label: string; run(): void } };

function setup(insert = true, extra: Partial<DocChipDeps> = {}) {
  const announce = mock((_message: string, _options?: Announced) => {});
  const chips = createDocChip({
    resolve: (href) => resolveDocLink(href, { snapshot }),
    follow: () => {},
    openCard: () => {},
    announce,
    insertEnabled: insert,
    ...extra,
  });
  const fixture = createCollabEditor({
    extensions: [
      Hyperlink.configure({ isAllowedUri: (uri) => isAllowedLinkUri(uri) }),
      chips.extension,
    ],
  });
  fixtures.push(fixture);
  const { editor } = fixture;
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  const type = (text: string) => {
    for (const char of text)
      editor.view.dispatch(editor.state.tr.insertText(char));
  };
  const picker = (query: string) => {
    const root = createLinkPicker(
      { editor, extensionName: "hyperlink", attributes: {} },
      {
        getLibrary: () => ({ items: DOCS, folders: [] }),
        currentDocId: () => null,
        announce: () => {},
        chips: insert,
      },
    );
    document.body.append(root);
    const input = root.querySelector("input") as HTMLInputElement;
    input.value = query;
    input.dispatchEvent(new Event("input"));
    return { root, input };
  };
  const last = () => editor.state.doc.lastChild;
  const chipsIn = () => {
    const out: string[] = [];
    editor.state.doc.descendants((node) => {
      if (node.type.name === "docChip") out.push(String(node.attrs.label));
    });
    return out;
  };
  return { editor, type, picker, last, chipsIn, announce };
}

describe("Insert as (C4)", () => {
  it("defaults to a chip with no selection, followed by a space, one undo step", () => {
    const { editor, type, picker, last, chipsIn } = setup();
    type("a");
    const { root } = picker("q4");
    const radios = [
      ...root.querySelectorAll<HTMLInputElement>("[role=radiogroup] input"),
    ];
    expect(radios.map((radio) => [radio.value, radio.checked])).toEqual([
      ["chip", true],
      ["link", false],
    ]);
    root
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { cancelable: true }));
    type("b");
    expect(chipsIn()).toEqual(["Q4 budget"]);
    expect(last()?.textContent).toBe("hello worlda b");
    editor.commands.undo();
    expect(last()?.textContent).toBe("hello worlda ");
    editor.commands.undo();
    expect(chipsIn()).toEqual([]);
    expect(last()?.textContent).toBe("hello worlda");
  });

  it("⇧↵ inserts the other form, link text", () => {
    const { picker, chipsIn, editor } = setup();
    const { input } = picker("q4");
    input.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    expect(chipsIn()).toEqual([]);
    expect(editor.getHTML()).toContain(`href="${HREF}"`);
  });

  it("defaults to link text over a selection", () => {
    const { editor, picker } = setup();
    const end = editor.state.doc.content.size - 1;
    editor.commands.setTextSelection({ from: end - 5, to: end });
    const { root } = picker("q4");
    const [chip, link] = [
      ...root.querySelectorAll<HTMLInputElement>("[role=radiogroup] input"),
    ];
    expect([chip.checked, link.checked]).toEqual([false, true]);
  });

  it("has no Insert as without chips", () => {
    const { picker } = setup(false);
    expect(picker("q4").root.querySelector("[role=radiogroup]")).toBeNull();
  });

  it("says why a row can't be a chip", () => {
    const heading = {
      kind: "heading" as const,
      docId: "d",
      key: KEY,
      title: "Q4 budget",
      tocId: TOC,
      text: "Travel",
      level: 2,
      ranges: [],
    };
    expect(chipRefusal(heading, false)).toBe(
      "Headings in other documents insert as link text.",
    );
    expect(chipRefusal(null, false)).toBe("Web addresses insert as link text.");
    expect(chipRefusal(heading, true)).toBe("Chips can't go in the title.");
    expect(
      chipRefusal(
        { kind: "doc", docId: "d", key: KEY, title: "x", ranges: [], path: [] },
        false,
      ),
    ).toBeNull();
  });
});

describe("paste (C5)", () => {
  const pasteLink = (editor: ReturnType<typeof setup>["editor"]) => {
    const mark = editor.schema.marks.hyperlink.create({ href: HREF });
    const slice = new Slice(
      editor.schema.nodes.paragraph.create(
        null,
        editor.schema.text("whatever", [mark]),
      ).content,
      0,
      0,
    );
    let handled = false;
    editor.view.someProp("handlePaste", (f) => {
      if (!handled)
        handled =
          f(editor.view, new Event("paste") as ClipboardEvent, slice) === true;
      return handled || undefined;
    });
    return handled;
  };

  it("makes a lone document link a chip in two steps: the first undo leaves a link", () => {
    const { editor, chipsIn, announce } = setup();
    expect(pasteLink(editor)).toBe(true);
    expect(chipsIn()).toEqual(["Q4 budget"]);
    expect(announce.mock.calls[0][0]).toBe("Pasted link to Q4 budget.");
    editor.commands.undo();
    expect(chipsIn()).toEqual([]);
    expect(editor.getHTML()).toContain(`href="${HREF}">Q4 budget</a>`);
  });

  it("waits for a loading index, so the label is the title, not “Document”", async () => {
    let ready!: () => void;
    const waits: number[] = [];
    snapshot = { items: [], ready: false };
    const { editor, chipsIn, type } = setup(true, {
      indexPending: (ms) => {
        waits.push(ms);
        return new Promise<void>((settle) => {
          ready = settle;
        });
      },
    });
    type("ab");
    editor.commands.setTextSelection(editor.state.selection.from - 1);
    expect(pasteLink(editor)).toBe(true);
    expect(waits).toEqual([1000]);
    expect(chipsIn()).toEqual([]);
    // Typing while it waits moves the spot along.
    editor.commands.setTextSelection(editor.state.selection.from - 1);
    type("X");
    snapshot = { items: DOCS, ready: true };
    ready();
    await Promise.resolve();
    expect(chipsIn()).toEqual(["Q4 budget"]);
    const text: string[] = [];
    editor.state.doc.lastChild?.forEach((child) => {
      text.push(child.isText ? (child.text ?? "") : "[chip]");
    });
    expect(text.join("")).toBe("hello worldXa[chip]b");
  });

  it("labels it “Document” when the index is still loading after the wait", async () => {
    snapshot = { items: [], ready: false };
    const { editor, chipsIn } = setup(true, {
      indexPending: () => Promise.resolve(),
    });
    expect(pasteLink(editor)).toBe(true);
    await Promise.resolve();
    expect(chipsIn()).toEqual(["Document"]);
  });

  it("shows the Keep as Link pill the first time only", () => {
    let seen = false;
    const { editor, announce } = setup(true, {
      pasteHintSeen: () => seen,
      markPasteHintSeen: () => {
        seen = true;
      },
    });
    pasteLink(editor);
    pasteLink(editor);
    expect(announce.mock.calls[0]).toEqual([
      "Pasted link to Q4 budget. Undo keeps it as a link.",
      {
        pill: "Pasted as a chip. ⌘Z keeps it as a link.",
        action: { label: "Keep as Link", run: expect.any(Function) },
      },
    ]);
    expect(announce.mock.calls[1]).toEqual(["Pasted link to Q4 budget."]);
  });

  it("Keep as Link undoes only the chip step, and nothing once the writer typed", () => {
    const first = setup(true, { pasteHintSeen: () => false });
    pasteLink(first.editor);
    first.announce.mock.calls[0][1]?.action?.run();
    expect(first.chipsIn()).toEqual([]);
    expect(first.editor.getHTML()).toContain(`href="${HREF}">Q4 budget</a>`);

    const later = setup(true, { pasteHintSeen: () => false });
    pasteLink(later.editor);
    later.type(" and more");
    later.announce.mock.calls[0][1]?.action?.run();
    expect(later.chipsIn()).toEqual(["Q4 budget"]);
    expect(later.editor.getText()).toContain(" and more");
  });

  it("leaves pastes over a selection, and every paste when chips are off", () => {
    const off = setup(false);
    expect(pasteLink(off.editor)).toBe(false);
    const on = setup();
    const end = on.editor.state.doc.content.size - 1;
    on.editor.commands.setTextSelection({ from: end - 5, to: end });
    expect(pasteLink(on.editor)).toBe(false);
  });
});

describe("converting a link in place", () => {
  it("adds no space, so a round trip leaves “, ok” as it was", () => {
    const { editor, type, chipsIn } = setup();
    type("see Plans, ok");
    const end = editor.state.selection.from;
    const from = end - ", ok".length - "Plans".length;
    editor.commands.setTextSelection({ from, to: from + "Plans".length });
    expect(insertDocChip(editor, HREF, "Plans", { spaceAfter: false })).toBe(
      true,
    );
    expect(chipsIn()).toEqual(["Plans"]);
    const text: string[] = [];
    editor.state.doc.lastChild?.forEach((child) => {
      text.push(child.isText ? (child.text ?? "") : "[chip]");
    });
    expect(text.join("")).toBe("hello worldsee [chip], ok");
  });
});

describe("Backspace beside a chip", () => {
  it("removes it in one press and says so", () => {
    const { editor, picker, chipsIn, announce } = setup();
    picker("q4")
      .root.querySelector("form")
      ?.dispatchEvent(new Event("submit", { cancelable: true }));
    // Caret after the chip and its space: step back over the space first.
    editor.commands.setTextSelection(editor.state.selection.from - 1);
    const handled = editor.view.someProp("handleKeyDown", (f) =>
      f(editor.view, new KeyboardEvent("keydown", { key: "Backspace" })),
    );
    expect(handled).toBe(true);
    expect(chipsIn()).toEqual([]);
    expect(announce).toHaveBeenCalledWith("Deleted link to Q4 budget.");
  });
});
