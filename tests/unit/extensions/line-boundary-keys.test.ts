import { afterEach, describe, expect, it } from "bun:test";

import { Editor, type Extension } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { StarterKit } from "@tiptap/starter-kit";
import { ySyncPluginKey } from "@tiptap/y-tiptap";

import { LineBoundaryKeys } from "@/extensions/line-boundary-keys/line-boundary-keys";
import { AdoptPendingSelection } from "@/extensions/pending-selection/adopt-pending-selection";

/**
 * Home and End (#401). happy-dom has no layout, so `Selection.modify` is
 * stubbed: it records its arguments and puts the focus at the start or end
 * of the paragraph's text, standing in for the visual line's boundary.
 */
type Call = [alter: string, direction: string, granularity: string];

let editor: Editor | undefined;
const cleanups: (() => void)[] = [];

afterEach(() => {
  editor?.destroy();
  editor = undefined;
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/** Installs (or with `null`, removes) `Selection.prototype.modify`. */
function stubModify(modify: Selection["modify"] | null): void {
  const proto: object = Object.getPrototypeOf(document.getSelection());
  const own = Object.getOwnPropertyDescriptor(proto, "modify");
  if (modify) {
    Object.defineProperty(proto, "modify", {
      value: modify,
      configurable: true,
    });
  } else {
    Reflect.deleteProperty(proto, "modify");
  }
  cleanups.push(() => {
    if (own) Object.defineProperty(proto, "modify", own);
    else Reflect.deleteProperty(proto, "modify");
  });
}

/** Records each call and moves the DOM focus to the paragraph text's edge. */
function stubLineBoundary(e: Editor): Call[] {
  const calls: Call[] = [];
  stubModify(function (
    this: Selection,
    alter = "",
    direction = "",
    granularity = "",
  ) {
    calls.push([alter, direction, granularity]);
    const text = e.view.dom.querySelector("p")?.firstChild;
    if (!text) throw new Error("no paragraph text");
    const offset =
      direction === "backward" ? 0 : (text.textContent ?? "").length;
    if (alter === "extend") this.extend(text, offset);
    else this.collapse(text, offset);
  });
  return calls;
}

/** "Title" (1–6), then "floor check" (8–19); caret at 13, "floor| check". */
function create(): Editor {
  const element = document.createElement("div");
  document.body.append(element);
  cleanups.push(() => element.remove());
  editor = new Editor({
    element,
    extensions: [
      StarterKit.configure({ undoRedo: false }),
      AdoptPendingSelection,
      LineBoundaryKeys.configure({ macOS: true }),
    ] as Extension[],
    content: "<h1>Title</h1><p>floor check</p>",
  });
  editor.view.dom.focus();
  editor.commands.setTextSelection(13);
  return editor;
}

/** Presses `key` in the editor; true when the editor took it. */
function press(e: Editor, key: string, shiftKey = false): boolean {
  const event = new KeyboardEvent("keydown", {
    key,
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  e.view.dom.dispatchEvent(event);
  return event.defaultPrevented;
}

describe("LineBoundaryKeys (#401)", () => {
  it("Shift+Home extends to the line's start, read at once", () => {
    const e = create();
    const calls = stubLineBoundary(e);
    expect(press(e, "Home", true)).toBe(true);
    expect(calls).toEqual([["extend", "backward", "lineboundary"]]);
    // ProseMirror has the moved selection before the key's handler returns.
    expect(e.state.selection.anchor).toBe(13);
    expect(e.state.selection.head).toBe(8);
  });

  it("Shift+End extends to the line's end", () => {
    const e = create();
    const calls = stubLineBoundary(e);
    expect(press(e, "End", true)).toBe(true);
    expect(calls).toEqual([["extend", "forward", "lineboundary"]]);
    expect(e.state.selection.anchor).toBe(13);
    expect(e.state.selection.head).toBe(19);
  });

  it("Shift+Home then Shift+End keeps the anchor", () => {
    const e = create();
    stubLineBoundary(e);
    expect(press(e, "Home", true)).toBe(true);
    expect(press(e, "End", true)).toBe(true);
    expect(e.state.selection.anchor).toBe(13);
    expect(e.state.selection.head).toBe(19);
  });

  it("steps back a character before Shift+Home from a line end", () => {
    const e = create();
    const calls = stubLineBoundary(e);
    press(e, "End", true);
    press(e, "Home", true);
    expect(calls).toEqual([
      ["extend", "forward", "lineboundary"],
      ["move", "backward", "character"],
      ["move", "backward", "lineboundary"],
    ]);
    expect(e.state.selection.anchor).toBe(13);
    expect(e.state.selection.head).toBe(8);
  });

  it("still steps back after a collaborator's edit moved the selection", () => {
    const e = create();
    const calls = stubLineBoundary(e);
    press(e, "End", true);
    const { anchor, head } = e.state.selection;
    // B types two characters earlier in the line; y-tiptap restores the
    // shifted selection in the same transaction.
    const tr = e.state.tr.insertText("QQ", 9);
    tr.setSelection(TextSelection.create(tr.doc, anchor + 2, head + 2));
    e.view.dispatch(tr.setMeta(ySyncPluginKey, { isChangeOrigin: true }));
    expect(e.state.selection.head).toBe(head + 2);
    press(e, "Home", true);
    expect(calls).toContainEqual(["move", "backward", "character"]);
  });

  it("forgets the line end once the selection moves (a click, an arrow key)", () => {
    const e = create();
    const calls = stubLineBoundary(e);
    press(e, "End");
    // ⌘← or a click puts the caret at the line's start, then Shift+↓
    // extends the selection; neither goes through this extension.
    e.commands.setTextSelection(8);
    e.commands.setTextSelection({ from: 8, to: 19 });
    press(e, "Home", true);
    expect(calls).not.toContainEqual(["move", "backward", "character"]);
  });

  it("forgets the line end on a local edit", () => {
    const e = create();
    const calls = stubLineBoundary(e);
    press(e, "End", true);
    e.commands.insertContentAt(8, "x");
    press(e, "Home", true);
    expect(calls).not.toContainEqual(["move", "backward", "character"]);
  });

  it("doesn't step back once the selection moved elsewhere", () => {
    const e = create();
    const calls = stubLineBoundary(e);
    press(e, "End", true);
    e.commands.setTextSelection({ from: 13, to: 18 });
    press(e, "Home", true);
    expect(calls).not.toContainEqual(["move", "backward", "character"]);
  });

  it("leaves the keys native outside macOS", () => {
    const element = document.createElement("div");
    document.body.append(element);
    cleanups.push(() => element.remove());
    editor = new Editor({
      element,
      extensions: [
        StarterKit.configure({ undoRedo: false }),
        LineBoundaryKeys.configure({ macOS: false }),
      ] as Extension[],
      content: "<p>floor check</p>",
    });
    editor.view.dom.focus();
    const calls = stubLineBoundary(editor);
    expect(press(editor, "Home", true)).toBe(false);
    expect(calls).toEqual([]);
  });

  it("scrolls the moved selection into view", () => {
    const e = create();
    stubLineBoundary(e);
    const scrolled: boolean[] = [];
    e.on("transaction", ({ transaction }) => {
      scrolled.push(transaction.scrolledIntoView);
    });
    expect(press(e, "End")).toBe(true);
    expect(scrolled).toContain(true);
  });

  it("Home and End move the caret", () => {
    const e = create();
    const calls = stubLineBoundary(e);
    expect(press(e, "Home")).toBe(true);
    expect(e.state.selection.empty).toBe(true);
    expect(e.state.selection.head).toBe(8);
    expect(press(e, "End")).toBe(true);
    expect(e.state.selection.head).toBe(19);
    expect(calls).toEqual([
      ["move", "backward", "lineboundary"],
      ["move", "forward", "lineboundary"],
    ]);
  });

  it("leaves a node selection to the browser", () => {
    const e = create();
    const calls = stubLineBoundary(e);
    e.view.dispatch(
      e.state.tr.setSelection(NodeSelection.create(e.state.doc, 7)),
    );
    expect(press(e, "Home", true)).toBe(false);
    expect(calls).toEqual([]);
  });

  it("leaves the key to the browser without Selection.modify", () => {
    const e = create();
    stubModify(null);
    expect(press(e, "Home", true)).toBe(false);
    expect(e.state.selection.head).toBe(13);
  });

  it("leaves the key to the browser while an IME is composing", () => {
    const e = create();
    const calls = stubLineBoundary(e);
    const input = (e.view as unknown as { input: { composing: boolean } })
      .input;
    input.composing = true;
    try {
      expect(press(e, "Home", true)).toBe(false);
    } finally {
      input.composing = false;
    }
    expect(calls).toEqual([]);
  });
});
