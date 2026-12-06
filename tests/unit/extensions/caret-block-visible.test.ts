import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import type { Editor, Extension } from "@tiptap/core";
import { ySyncPluginKey } from "@tiptap/y-tiptap";

import {
  CARET_BLOCK_CLASS,
  CaretBlockVisible,
  caretBlockPluginKey,
  HAS_FLOATS_CLASS,
} from "@/extensions/render-once";
import {
  createTestEditor,
  DEFAULT_EXTENSIONS,
} from "@/tests/helpers/create-test-editor";

const paragraph = (text: string) => ({
  type: "paragraph",
  content: [{ type: "text", text }],
});

const DOC = {
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: "Title" }],
    },
    paragraph("one"),
    paragraph("two"),
    paragraph("three"),
  ],
};

let editor: Editor;

afterEach(() => editor?.destroy());

function setup(): Editor {
  editor = createTestEditor({
    content: DOC,
    extensions: [...DEFAULT_EXTENSIONS, CaretBlockVisible as Extension],
  });
  return editor;
}

/** Text of the top-level blocks that carry the caret class. */
function markedBlocks(): string[] {
  return Array.from(editor.view.dom.children)
    .filter((el) => el.classList.contains(CARET_BLOCK_CLASS))
    .map((el) => el.textContent ?? "");
}

/** Position just inside the start of the top-level block at `index`. */
function blockStart(index: number): number {
  let pos = 0;
  for (let i = 0; i < index; i++) pos += editor.state.doc.child(i).nodeSize;
  return pos + 1;
}

describe("CaretBlockVisible", () => {
  it("marks the block that holds the caret", () => {
    setup();
    editor.commands.setTextSelection(blockStart(2) + 1);
    expect(markedBlocks()).toEqual(["two"]);
  });

  it("marks the new block in the same update as Enter", () => {
    setup();
    editor.commands.setTextSelection(blockStart(1) + 3); // end of "one"
    editor.commands.splitBlock();
    const blocks = Array.from(editor.view.dom.children).map(
      (el) => el.textContent,
    );
    expect(blocks).toEqual(["Title", "one", "", "two", "three"]);
    expect(markedBlocks()).toEqual([""]);
  });

  it("marks only the blocks at the two ends of a selection", () => {
    setup();
    editor.commands.setTextSelection({
      from: blockStart(1),
      to: blockStart(3) + 2,
    });
    expect(markedBlocks()).toEqual(["one", "three"]);
  });

  it("keeps its state when a transaction moves nothing", () => {
    setup();
    editor.commands.setTextSelection(blockStart(2));
    const before = caretBlockPluginKey.getState(editor.state);
    editor.view.dispatch(editor.state.tr.setMeta("noop", true));
    editor.commands.setTextSelection(blockStart(2) + 2); // same block
    expect(caretBlockPluginKey.getState(editor.state)).toBe(before);
  });
});

describe("has-floats on the editor root (spike B0, LD1)", () => {
  const image = (float: string | null) => ({
    type: "image",
    attrs: { src: "https://example.com/a.png", float },
  });
  const title = {
    type: "heading",
    attrs: { level: 1 },
    content: [{ type: "text", text: "Title" }],
  };
  const rootHasFloats = () =>
    editor.view.dom.classList.contains(HAS_FLOATS_CLASS);
  const imagePos = () => {
    let at = -1;
    editor.state.doc.forEach((node, offset) => {
      if (node.type.name === "image") at = offset;
    });
    return at;
  };

  function setupWith(...content: object[]): Editor {
    editor = createTestEditor({
      content: { type: "doc", content },
      extensions: [...DEFAULT_EXTENSIONS, CaretBlockVisible as Extension],
    });
    return editor;
  }

  it("is off without a floated block, typing included", () => {
    setupWith(title, image(null), paragraph("after"));
    expect(rootHasFloats()).toBe(false);
    editor.commands.insertContentAt(2, "x");
    expect(rootHasFloats()).toBe(false);
  });

  it("is on while a top-level block floats left or right", () => {
    setupWith(title, image("left"), paragraph("after"));
    expect(rootHasFloats()).toBe(true);
    editor.commands.insertContentAt(2, "x");
    expect(rootHasFloats()).toBe(true);
  });

  it("follows a float set, unset and deleted", () => {
    setupWith(title, image(null), paragraph("after"));
    const setFloat = (float: string) =>
      editor.view.dispatch(
        editor.state.tr.setNodeAttribute(imagePos(), "float", float),
      );
    setFloat("right");
    expect(rootHasFloats()).toBe(true);
    setFloat("none");
    expect(rootHasFloats()).toBe(false);
    setFloat("left");
    expect(rootHasFloats()).toBe(true);
    const at = imagePos();
    editor.view.dispatch(
      editor.state.tr.delete(at, at + editor.state.doc.nodeAt(at)!.nodeSize),
    );
    expect(rootHasFloats()).toBe(false);
  });

  it("sees a floated block that arrives in a paste or a remote change", () => {
    setupWith(title, paragraph("after"));
    editor.commands.insertContentAt(
      editor.state.doc.content.size,
      image("left"),
    );
    expect(rootHasFloats()).toBe(true);
  });
});

describe("settling a scroll to the caret (#481)", () => {
  /** Frames asked for and not cancelled, by id, in order. */
  let queued = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  let offset = 100;
  let scrolls = 0;
  const realRequest = globalThis.requestAnimationFrame;
  const realCancel = globalThis.cancelAnimationFrame;

  beforeEach(() => {
    queued = new Map();
    offset = 100;
    scrolls = 0;
    globalThis.requestAnimationFrame = (callback) => {
      const id = nextId++;
      queued.set(id, callback);
      return id;
    };
    globalThis.cancelAnimationFrame = (id) => {
      queued.delete(id);
    };
  });

  afterEach(() => {
    globalThis.requestAnimationFrame = realRequest;
    globalThis.cancelAnimationFrame = realCancel;
  });

  /** The editor, with the caret's offset from its top under the test's control. */
  function setupMeasured(): Editor {
    setup();
    editor.view.coordsAtPos = () => ({
      top: offset,
      bottom: offset + 20,
      left: 0,
      right: 0,
    });
    editor.on("transaction", ({ transaction }) => {
      if (transaction.scrolledIntoView) scrolls += 1;
    });
    return editor;
  }

  /** Runs the frame the plugin asked for; false when it asked for none. */
  function runFrame(): boolean {
    const [first] = queued;
    if (!first) return false;
    queued.delete(first[0]);
    first[1](performance.now());
    return true;
  }

  /** A scroll that takes the caret to the third paragraph. */
  const scrollToThree = () =>
    editor.chain().setTextSelection(blockStart(3)).scrollIntoView().run();

  it("asks for no frame while typing in the caret's block", () => {
    setupMeasured();
    editor.commands.setTextSelection(blockStart(2) + 3);
    for (const letter of "typing") {
      editor.view.dispatch(editor.state.tr.insertText(letter).scrollIntoView());
    }
    expect(queued.size).toBe(0);
  });

  it("asks for no frame when the caret moves without a scroll", () => {
    setupMeasured();
    editor.commands.setTextSelection(blockStart(3));
    expect(queued.size).toBe(0);
  });

  it("scrolls again when layout moves the caret, until it holds still", () => {
    setupMeasured();
    scrollToThree();
    scrolls = 0;
    expect(runFrame()).toBe(true); // the offset ProseMirror scrolled to
    offset = 430; // the blocks above rendered taller than their estimate
    expect(runFrame()).toBe(true);
    expect(scrolls).toBe(1);
    expect(runFrame()).toBe(true);
    expect(runFrame()).toBe(true);
    expect(runFrame()).toBe(false); // still for two frames: done
    expect(scrolls).toBe(1);
  });

  it("leaves a caret that layout never moves alone", () => {
    setupMeasured();
    editor.commands.splitBlock(); // Enter: a new block, scrolled to
    expect(scrolls).toBe(1);
    scrolls = 0;
    let frames = 0;
    while (runFrame()) frames += 1;
    expect(frames).toBe(3);
    expect(scrolls).toBe(0);
  });

  it("gives up after a dozen frames of a caret that keeps moving", () => {
    setupMeasured();
    scrollToThree();
    let frames = 0;
    while (runFrame()) {
      frames += 1;
      offset += 50;
    }
    expect(frames).toBe(12);
  });

  it("cancels its frame when the editor goes", () => {
    setupMeasured();
    scrollToThree();
    expect(queued.size).toBe(1);
    editor.destroy();
    expect(queued.size).toBe(0);
  });

  it("ends when the user turns the wheel, even if blocks then render", () => {
    setupMeasured();
    scrollToThree();
    scrolls = 0;
    expect(runFrame()).toBe(true); // the offset ProseMirror scrolled to
    editor.view.dom.ownerDocument.dispatchEvent(
      new Event("wheel", { bubbles: true }),
    );
    offset = 430; // blocks above the caret render as the page scrolls up
    expect(runFrame()).toBe(false);
    expect(scrolls).toBe(0);
  });

  it("ends on a touch or a pointer press too", () => {
    setupMeasured();
    for (const type of ["touchstart", "pointerdown"]) {
      scrollToThree();
      expect(queued.size).toBe(1);
      editor.view.dom.ownerDocument.dispatchEvent(new Event(type));
      expect(queued.size).toBe(0);
      editor.commands.setTextSelection(blockStart(1)); // for the next scroll
    }
  });

  it("never starts for a collaborator's change", () => {
    setupMeasured();
    editor.commands.setTextSelection(blockStart(3) + 1);
    // y-tiptap scrolls the caret into view after each remote change; one
    // that adds a block above the caret moves the caret's block start.
    const tr = editor.state.tr
      .insert(blockStart(1) - 1, editor.schema.nodes.paragraph.create())
      .scrollIntoView()
      .setMeta(ySyncPluginKey, { isChangeOrigin: true });
    editor.view.dispatch(tr);
    expect(queued.size).toBe(0);
  });

  it("does not start when its plugin arrives in a reconfigure", () => {
    // ProseMirror rebuilds the plugin views for a new plugin set and never
    // calls `update` across it, so no count can look new.
    setupMeasured();
    const plugins = editor.state.plugins;
    const others = plugins.filter(
      (plugin) =>
        !(plugin as unknown as { key: string }).key.startsWith(
          "caretScrollSettle",
        ),
    );
    expect(others.length).toBe(plugins.length - 1);
    editor.view.updateState(editor.state.reconfigure({ plugins: others }));
    editor.view.updateState(editor.state.reconfigure({ plugins }));
    expect(queued.size).toBe(0);
  });
});
