import { afterEach, describe, expect, it } from "bun:test";

import { Editor, type Extension } from "@tiptap/core";

import { KeydownSelectionSync } from "@/extensions/keydown-selection/keydown-selection";
import { DEFAULT_EXTENSIONS } from "@/tests/helpers/create-test-editor";

const DOC = {
  type: "doc",
  content: [
    { type: "heading", attrs: { level: 1 } },
    { type: "paragraph", content: [{ type: "text", text: "floor check" }] },
  ],
};

let editor: Editor | null = null;
let element: HTMLElement | null = null;

afterEach(() => {
  editor?.destroy();
  element?.remove();
  editor = null;
  element = null;
});

function setup(extensions: Extension[]): Editor {
  element = document.createElement("div");
  document.body.append(element);
  editor = new Editor({ element, content: DOC, extensions });
  editor.commands.focus("end");
  // happy-dom focuses a contenteditable only when asked directly.
  (editor.view.dom as HTMLElement).focus();
  return editor;
}

/**
 * Moves the DOM selection over the paragraph's text the way Shift+Home
 * does, without ProseMirror hearing of it (its `selectionchange` still
 * queued), then sends ⌘B / Ctrl+B to the editor.
 */
function selectLineThenBold(target: Editor) {
  const text = target.view.dom.querySelector("p")?.firstChild;
  if (!text) throw new Error("paragraph text missing");
  const before = target.state.selection;
  const observer = (
    target.view as unknown as {
      domObserver: { onSelectionChange: EventListener };
    }
  ).domObserver;
  // ProseMirror's own (bound) listener: off until after the key, as if its
  // event were still queued behind it.
  document.removeEventListener("selectionchange", observer.onSelectionChange);
  try {
    document.getSelection()?.setBaseAndExtent(text, 11, text, 0);
    expect(target.state.selection.eq(before)).toBe(true);
    const mac = /Mac/.test(navigator.platform);
    target.view.dom.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "b",
        code: "KeyB",
        keyCode: 66,
        metaKey: mac,
        ctrlKey: !mac,
        bubbles: true,
        cancelable: true,
      }),
    );
  } finally {
    document.addEventListener("selectionchange", observer.onSelectionChange);
  }
}

const boldText = (target: Editor) => {
  let bold = "";
  target.state.doc.descendants((node) => {
    if (node.isText && node.marks.some((mark) => mark.type.name === "bold"))
      bold += node.text;
  });
  return bold;
};

describe("KeydownSelectionSync (#387)", () => {
  it("runs a shortcut on the selection the browser moved before ProseMirror read it", () => {
    const target = setup([
      ...DEFAULT_EXTENSIONS,
      KeydownSelectionSync as Extension,
    ]);
    selectLineThenBold(target);
    expect(boldText(target)).toBe("floor check");
    expect(target.state.storedMarks).toBeNull();
  });

  it("without it the shortcut acts on the stale caret (the race it fixes)", () => {
    const target = setup([...DEFAULT_EXTENSIONS]);
    selectLineThenBold(target);
    expect(boldText(target)).toBe("");
  });

  it("leaves a selection ProseMirror already has alone", () => {
    const target = setup([
      ...DEFAULT_EXTENSIONS,
      KeydownSelectionSync as Extension,
    ]);
    target.commands.setTextSelection({ from: 3, to: 8 });
    const before = target.state;
    target.view.dom.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Shift", bubbles: true }),
    );
    expect(target.state).toBe(before);
  });
});
