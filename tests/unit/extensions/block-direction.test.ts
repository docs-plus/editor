import { afterEach, describe, expect, it } from "bun:test";

import {
  type Editor,
  type Extension,
  getSchema,
  type JSONContent,
} from "@tiptap/core";
import { EditorState, TextSelection } from "@tiptap/pm/state";
import {
  initProseMirrorDoc,
  prosemirrorJSONToYXmlFragment,
  updateYFragment,
} from "@tiptap/y-tiptap";
import * as Y from "yjs";

import { BlockDirection } from "@/extensions/block-direction/block-direction";
import { CARET_RTL_CLASS, CaretBlockVisible } from "@/extensions/render-once";
import { editorActions } from "@/lib/editor-actions";
import { alignOf } from "@/lib/editor-actions/core/blocks";
import { availability, runAction } from "@/lib/editor-actions/registry";
import { computeContext } from "@/lib/editor-context/snapshot";
import { textDir } from "@/lib/i18n/dir";
import {
  createTestEditor,
  DEFAULT_EXTENSIONS,
} from "@/tests/helpers/create-test-editor";

const PERSIAN = "سلام دنیا";
const MIXED = "Next.js در ایران";

const t = (text: string): JSONContent => ({ type: "text", text });
const para = (text = "", attrs?: Record<string, unknown>): JSONContent => ({
  type: "paragraph",
  ...(attrs ? { attrs } : {}),
  ...(text ? { content: [t(text)] } : {}),
});
const TITLE: JSONContent = {
  type: "heading",
  attrs: { level: 1 },
  content: [t("Title")],
};
const list = (...items: string[]): JSONContent => ({
  type: "bulletList",
  content: items.map((text) => ({
    type: "listItem",
    content: [para(text)],
  })),
});

let editor: Editor | undefined;
afterEach(() => {
  editor?.destroy();
  editor = undefined;
});

function make(...blocks: JSONContent[]): Editor {
  editor = createTestEditor({
    content: { type: "doc", content: [TITLE, ...blocks] },
    extensions: [...DEFAULT_EXTENSIONS, CaretBlockVisible] as Extension[],
  });
  return editor;
}

/** A caret inside the first text node that contains `text`. */
function caretIn(target: Editor, text: string, offset = 0): void {
  let pos = -1;
  target.state.doc.descendants((node, at) => {
    if (pos < 0 && node.isText && node.text?.includes(text)) {
      pos = at + (node.text?.indexOf(text) ?? 0) + offset;
    }
  });
  if (pos < 0) throw new Error(`no "${text}"`);
  target.view.dispatch(
    target.state.tr.setSelection(TextSelection.create(target.state.doc, pos)),
  );
}

const action = (id: string) => {
  const found = editorActions.get(id);
  if (!found) throw new Error(`no action ${id}`);
  return found;
};
const dirs = (target: Editor) => {
  const found: Array<[string, unknown]> = [];
  target.state.doc.descendants((node) => {
    if (node.attrs.dir !== undefined)
      found.push([node.type.name, node.attrs.dir]);
  });
  return found;
};

describe("textDir", () => {
  it("follows the first letter, as dir=auto does", () => {
    expect(textDir(PERSIAN)).toBe("rtl");
    expect(textDir("שלום")).toBe("rtl");
    expect(textDir("  ۱۲ سلام")).toBe("rtl");
    expect(textDir(MIXED)).toBe("ltr");
    expect(textDir("hello")).toBe("ltr");
    expect(textDir("")).toBeNull();
    expect(textDir("123 – !")).toBeNull();
  });
});

describe("BlockDirection", () => {
  it("is in the editor's extensions", () => {
    expect(
      DEFAULT_EXTENSIONS.some((extension) => extension === BlockDirection),
    ).toBe(true);
  });

  it("renders text blocks dir=auto and containers only when stored", () => {
    const target = make(
      para(PERSIAN),
      para(MIXED, { dir: "rtl" }),
      list("one"),
    );
    const dom = target.view.dom;
    const ps = dom.querySelectorAll(":scope > p");
    expect(ps[0].getAttribute("dir")).toBe("auto");
    expect(ps[1].getAttribute("dir")).toBe("rtl");
    expect(dom.querySelector("h1")?.getAttribute("dir")).toBe("auto");
    expect(dom.querySelector("ul")?.hasAttribute("dir")).toBe(false);
    expect(dom.querySelector("li")?.hasAttribute("dir")).toBe(false);
    expect(dom.querySelector("li p")?.getAttribute("dir")).toBe("auto");
  });

  it("keeps a pasted direction only where it overrides the text", () => {
    const target = make(para());
    target.commands.setContent(
      `<h1>Title</h1>
       <p dir="rtl">${MIXED}</p>
       <p dir="rtl">${PERSIAN}</p>
       <p dir="ltr">Google Docs marks every paragraph</p>
       <p dir="auto">${PERSIAN}</p>
       <ul dir="rtl"><li dir="rtl"><p>${PERSIAN}</p></li></ul>
       <ul><li dir="ltr"><p>one</p></li></ul>`,
    );
    expect(dirs(target)).toEqual([
      ["heading", null],
      ["paragraph", "rtl"],
      ["paragraph", null],
      ["paragraph", null],
      ["paragraph", null],
      ["bulletList", "rtl"],
      ["listItem", "rtl"],
      ["paragraph", null],
      ["bulletList", null],
      ["listItem", null],
      ["paragraph", null],
      // The trailing paragraph.
      ["paragraph", null],
    ]);
  });

  it("stores nothing in Yjs until a direction is set (y-tiptap drops null)", () => {
    const target = make(para(PERSIAN), para(MIXED, { dir: "rtl" }));
    const fragment = prosemirrorJSONToYXmlFragment(
      target.schema,
      target.getJSON(),
      new Y.Doc().getXmlFragment("default"),
    );
    const [, auto, stored] = fragment.toArray() as Y.XmlElement[];
    expect(auto.getAttribute("dir")).toBeUndefined();
    expect(stored.getAttribute("dir")).toBe("rtl");
  });

  it("an older client drops dir along the path it edits, and keeps the text", () => {
    // A quote > list > two items, all right to left, and a paragraph after.
    const rtl = { dir: "rtl" };
    const item = (text: string): JSONContent => ({
      type: "listItem",
      attrs: rtl,
      content: [para(text, rtl)],
    });
    const json: JSONContent = {
      type: "doc",
      content: [
        TITLE,
        {
          type: "blockquote",
          attrs: rtl,
          content: [
            {
              type: "bulletList",
              attrs: rtl,
              content: [item("one"), item("two")],
            },
          ],
        },
        para("after", rtl),
      ],
    };
    const ydoc = new Y.Doc();
    const fragment = ydoc.getXmlFragment("default");
    prosemirrorJSONToYXmlFragment(
      getSchema(DEFAULT_EXTENSIONS),
      json,
      fragment,
    );

    // The older bundle: the same schema without the attribute. It types in
    // "one" and its binding writes the changed path back to Yjs.
    const old = getSchema(
      DEFAULT_EXTENSIONS.filter((extension) => extension !== BlockDirection),
    );
    const { doc, meta } = initProseMirrorDoc(fragment, old);
    let at = -1;
    doc.descendants((node, pos) => {
      if (node.text === "one") at = pos + node.nodeSize;
    });
    const typed = EditorState.create({ doc }).tr.insertText("!", at).doc;
    ydoc.transact(() => updateYFragment(ydoc, fragment, typed, meta));

    // What every client now reads: the text is all there, and `dir` is gone
    // from the edited block and every container above it, but not from the
    // untouched item or paragraph.
    const stored = new Map<string, unknown>();
    const walk = (element: Y.XmlElement, path: string) => {
      const label = `${path}${element.nodeName}`;
      stored.set(label, element.getAttribute("dir") ?? null);
      element.toArray().forEach((child, index) => {
        if (child instanceof Y.XmlElement) walk(child, `${label}[${index}]>`);
      });
    };
    fragment.toArray().forEach((child, index) => {
      if (child instanceof Y.XmlElement) walk(child, `${index}:`);
    });
    expect(fragment.toString()).toContain("one!");
    expect(fragment.toString()).toContain("two");
    expect(fragment.toString()).toContain("after");
    expect(Object.fromEntries(stored)).toEqual({
      "0:heading": null,
      "1:blockquote": null,
      "1:blockquote[0]>bulletList": null,
      "1:blockquote[0]>bulletList[0]>listItem": null,
      "1:blockquote[0]>bulletList[0]>listItem[0]>paragraph": null,
      "1:blockquote[0]>bulletList[1]>listItem": "rtl",
      "1:blockquote[0]>bulletList[1]>listItem[0]>paragraph": "rtl",
      "2:paragraph": "rtl",
    });
  });

  it("keeps a stored direction on Enter", () => {
    const target = make(para(MIXED, { dir: "rtl" }));
    caretIn(target, MIXED, MIXED.length);
    target.commands.splitBlock();
    expect(dirs(target).slice(1)).toEqual([
      ["paragraph", "rtl"],
      ["paragraph", "rtl"],
    ]);
  });
});

describe("direction actions", () => {
  it("set a list, its item and its text, and Automatic clears them", () => {
    const target = make(list("one", "two"), para("after"));
    caretIn(target, "one");
    expect(runAction(target, action("dir.rtl"))).toBe(true);
    expect(dirs(target).slice(1)).toEqual([
      ["bulletList", "rtl"],
      ["listItem", "rtl"],
      ["paragraph", "rtl"],
      ["listItem", null],
      ["paragraph", null],
      ["paragraph", null],
    ]);
    const ctx = computeContext(target);
    expect(action("dir.rtl").isActive?.(ctx)).toBe(true);
    expect(action("dir.rtl").value?.(ctx)).toBe("rtl");
    expect(target.view.dom.querySelector("ul")?.getAttribute("dir")).toBe(
      "rtl",
    );

    expect(runAction(target, action("dir.auto"))).toBe(true);
    expect(dirs(target).every(([, dir]) => dir === null)).toBe(true);
    // Nothing left to change.
    expect(runAction(target, action("dir.auto"))).toBe(false);
  });

  it("is one undo step", () => {
    const target = make(para("one"), para("two"));
    let from = -1;
    let to = -1;
    target.state.doc.descendants((node, at) => {
      if (node.text === "one") from = at + 1;
      if (node.text === "two") to = at + 2;
    });
    target.commands.setTextSelection({ from, to });
    expect(runAction(target, action("dir.rtl"))).toBe(true);
    expect(dirs(target).slice(1)).toEqual([
      ["paragraph", "rtl"],
      ["paragraph", "rtl"],
    ]);
    expect(target.commands.undo()).toBe(true);
    expect(dirs(target).every(([, dir]) => dir === null)).toBe(true);
  });

  it("is unavailable where blocks have no direction (code)", () => {
    const target = make({
      type: "codeBlock",
      content: [t("const x = 1;")],
    });
    caretIn(target, "const");
    const enabled = availability(action("dir.rtl"), computeContext(target));
    expect(enabled).not.toBe(true);
  });

  it("Align shows right for a right-to-left block with no alignment", () => {
    const target = make(
      para(PERSIAN),
      para(MIXED, { dir: "rtl" }),
      para("plain"),
    );
    caretIn(target, PERSIAN);
    expect(alignOf(computeContext(target))).toBe("right");
    caretIn(target, MIXED);
    expect(alignOf(computeContext(target))).toBe("right");
    caretIn(target, "plain");
    expect(alignOf(computeContext(target))).toBe("left");
  });
});

describe("an empty block after right-to-left text", () => {
  const marked = (target: Editor) =>
    Array.from(target.view.dom.querySelectorAll(`.${CARET_RTL_CLASS}`));

  it("takes its direction after Enter, until its first letter", () => {
    const target = make(para(PERSIAN), para("english"));
    caretIn(target, PERSIAN, PERSIAN.length);
    target.commands.splitBlock();
    expect(marked(target)).toHaveLength(1);
    target.commands.splitBlock();
    // Still right to left two empty blocks down.
    expect(marked(target)).toHaveLength(1);
    target.commands.insertContent("س");
    expect(marked(target)).toHaveLength(0);
  });

  it("looks back at most 20 text blocks", () => {
    const caretInLast = (target: Editor) => {
      const end = target.state.doc.content.size - 1;
      target.commands.setTextSelection(end);
    };
    const near = make(
      para(PERSIAN),
      ...Array.from({ length: 19 }, () => para()),
    );
    caretInLast(near);
    expect(marked(near)).toHaveLength(1);
    near.destroy();
    const far = make(
      para(PERSIAN),
      ...Array.from({ length: 21 }, () => para()),
    );
    caretInLast(far);
    expect(marked(far)).toHaveLength(0);
  });

  it("does not after left-to-right text, or with a stored direction", () => {
    const target = make(para("english"), para(PERSIAN, { dir: "ltr" }));
    caretIn(target, "english", "english".length);
    target.commands.splitBlock();
    expect(marked(target)).toHaveLength(0);
    caretIn(target, PERSIAN, PERSIAN.length);
    target.commands.splitBlock();
    // The new block keeps the stored `ltr`, so it needs no class.
    expect(marked(target)).toHaveLength(0);
  });

  it("follows a caret moved into an empty block", () => {
    const target = make(para(PERSIAN), para(), para("english"));
    expect(marked(target)).toHaveLength(0);
    let empty = -1;
    target.state.doc.forEach((node, offset) => {
      if (node.type.name === "paragraph" && !node.content.size) {
        empty = offset + 1;
      }
    });
    target.commands.setTextSelection(empty);
    expect(marked(target)).toHaveLength(1);
    caretIn(target, "english");
    expect(marked(target)).toHaveLength(0);
  });
});
