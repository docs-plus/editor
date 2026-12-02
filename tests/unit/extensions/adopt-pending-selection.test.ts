import { afterEach, describe, expect, it } from "bun:test";

import { Editor, type Extension, generateJSON, getSchema } from "@tiptap/core";
import { CollaborationCaret } from "@tiptap/extension-collaboration-caret";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { StarterKit } from "@tiptap/starter-kit";
import {
  absolutePositionToRelativePosition,
  prosemirrorJSONToYDoc,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
} from "y-protocols/awareness";
import * as Y from "yjs";

import { DecorationHost } from "@/extensions/decoration-host/decoration-host";
import { AdoptPendingSelection } from "@/extensions/pending-selection/adopt-pending-selection";
import { CollaborationRenderOnce } from "@/extensions/render-once";

const CONTENT = "<p>hello world</p><p>last</p>";
/** "he|llo": the click target, inside the first paragraph. */
const CLICKED = 3;

let editor: Editor | undefined;
let release: (() => void) | undefined;
const cleanups: (() => void)[] = [];

afterEach(() => {
  release?.();
  release = undefined;
  editor?.destroy();
  editor = undefined;
  for (const cleanup of cleanups.splice(0)) cleanup();
});

/**
 * A mounted, focused editor with the caret at the end of the document,
 * where the bug left it. A collaborative one takes its content from Yjs.
 */
function create(
  adopt: boolean,
  {
    extensions = [DecorationHost.configure({ layers: [{ name: "remote" }] })],
    content = CONTENT,
  }: { extensions?: Extension[]; content?: string } = {},
): Editor {
  const element = document.createElement("div");
  document.body.append(element);
  cleanups.push(() => element.remove());
  editor = new Editor({
    element,
    extensions: [
      StarterKit.configure({ undoRedo: false }),
      ...extensions,
      ...(adopt ? [AdoptPendingSelection] : []),
    ] as Extension[],
    content,
  });
  editor.view.dom.focus();
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  return editor;
}

/**
 * Holds `selectionchange` back, as a busy page does between a click's
 * mouseup and the event (happy-dom fires it synchronously); the returned
 * function lets the late event through.
 */
function holdSelectionChange(): () => void {
  const stop = (event: Event) => event.stopImmediatePropagation();
  window.addEventListener("selectionchange", stop, true);
  return () => {
    window.removeEventListener("selectionchange", stop, true);
    document.dispatchEvent(new Event("selectionchange"));
  };
}

/** The browser moves the DOM selection for a click ProseMirror hasn't read. */
function click(e: Editor): void {
  const text = e.view.dom.querySelector("p")?.firstChild;
  if (!text) throw new Error("no paragraph text");
  window.getSelection()?.collapse(text, CLICKED - 1);
}

/** A redraw that changes neither the document nor the selection. */
function redrawRemoteLayer(e: Editor): void {
  const { size } = e.state.doc.content;
  e.commands.setDecorationLayer(
    "remote",
    DecorationSet.create(e.state.doc, [
      Decoration.inline(size - 5, size - 1, { class: "remote-caret" }),
    ]),
  );
}

describe("AdoptPendingSelection (#382)", () => {
  it("without it, a redraw in the gap drops the click (the bug)", async () => {
    const e = create(false);
    release = holdSelectionChange();
    click(e);
    redrawRemoteLayer(e);
    release();
    release = undefined;
    // ProseMirror wrote the old selection back over the click.
    expect(e.state.selection.from).toBe(e.state.doc.content.size - 1);
  });

  it("keeps a click made just before a decoration-only redraw", async () => {
    const e = create(true);
    release = holdSelectionChange();
    click(e);
    redrawRemoteLayer(e);
    // Read before the redraw, not by the late event.
    expect(e.state.selection.from).toBe(CLICKED);
    release();
    release = undefined;
    expect(e.state.selection.from).toBe(CLICKED);
    expect(window.getSelection()?.anchorOffset).toBe(CLICKED - 1);
    // The redraw itself still landed.
    expect(e.view.dom.querySelector(".remote-caret")?.textContent).toBe("last");
  });

  it("reads nothing for typing or selection moves", async () => {
    const e = create(true);
    const view = e.view as unknown as { domObserver: { flush(): void } };
    let flushes = 0;
    const flush = view.domObserver.flush.bind(view.domObserver);
    view.domObserver.flush = () => {
      flushes++;
      flush();
    };
    e.commands.insertContent("x");
    e.commands.setTextSelection(2);
    expect(flushes).toBe(0);
    redrawRemoteLayer(e);
    expect(flushes).toBe(1);
  });

  it("doesn't read the caret the browser places on focus", () => {
    const e = create(true);
    const end = e.state.doc.content.size - 1;
    e.view.dom.blur();
    // Focused long ago: ProseMirror's own guard against the browser's focus
    // caret only covers 200 ms after its last focus.
    (e.view as unknown as { input: { lastFocus: number } }).input.lastFocus = 0;
    // Focusing puts the DOM caret at the start; Tiptap's focus transaction
    // runs before ProseMirror writes the editor's own caret back.
    const text = e.view.dom.querySelector("p")?.firstChild;
    if (!text) throw new Error("no paragraph text");
    window.getSelection()?.collapse(text, 0);
    // What Tiptap's `focus()` command runs on the next frame.
    e.view.focus();
    expect(e.state.selection.from).toBe(end);
  });

  it("keeps the stored marks a transaction in the gap sets (⌘B at the click)", () => {
    const e = create(true);
    release = holdSelectionChange();
    click(e);
    e.view.dispatch(e.state.tr.setStoredMarks([e.schema.marks.bold.create()]));
    expect(e.state.selection.from).toBe(CLICKED);
    expect(e.state.storedMarks?.map((mark) => mark.type.name)).toEqual([
      "bold",
    ]);
  });

  it("reads nothing while an IME is composing", () => {
    const e = create(true);
    release = holdSelectionChange();
    click(e);
    const input = (e.view as unknown as { input: { composing: boolean } })
      .input;
    input.composing = true;
    try {
      redrawRemoteLayer(e);
      expect(e.state.selection.from).toBe(e.state.doc.content.size - 1);
    } finally {
      input.composing = false;
    }
  });

  it("leaves a blurred editor's selection alone", async () => {
    const e = create(true);
    e.view.dom.blur();
    const before = e.state.selection;
    redrawRemoteLayer(e);
    expect(e.state.selection.eq(before)).toBe(true);
  });
});

describe("AdoptPendingSelection with a collaborator's caret (#382)", () => {
  /**
   * An editor on a shared Y.Doc whose caret plugin draws one collaborator;
   * `moveCaret` moves that collaborator, as an awareness message does;
   * y-tiptap batches the redraw into the next task.
   */
  function collaborate(adopt: boolean) {
    const starter = [StarterKit.configure({ undoRedo: false })];
    const ydoc = prosemirrorJSONToYDoc(
      getSchema(starter),
      generateJSON(CONTENT, starter),
      "default",
    );
    const awareness = new Awareness(ydoc);
    const peer = new Awareness(new Y.Doc());
    cleanups.push(() => {
      awareness.destroy();
      peer.destroy();
      ydoc.destroy();
    });
    const e = create(adopt, {
      extensions: [
        CollaborationRenderOnce.configure({ document: ydoc }),
        CollaborationCaret.configure({
          provider: { awareness },
          user: { name: "Me", color: "#0000ff" },
        }),
      ] as Extension[],
      content: "",
    });
    const moveCaret = (pos: number) => {
      const binding = ySyncPluginKey.getState(e.state)?.binding;
      if (!binding) throw new Error("no y-sync binding");
      const at = Y.relativePositionToJSON(
        absolutePositionToRelativePosition(pos, binding.type, binding.mapping),
      );
      peer.setLocalState({
        user: { name: "Ada", color: "#ff0000" },
        cursor: { anchor: at, head: at },
      });
      applyAwarenessUpdate(
        awareness,
        encodeAwarenessUpdate(peer, [peer.clientID]),
        "remote",
      );
      return new Promise((resolve) => setTimeout(resolve, 0));
    };
    return { e, moveCaret };
  }

  const caretsDrawn = (e: Editor) =>
    e.view.dom.querySelectorAll(".collaboration-carets__caret").length;

  it("without it, the caret's redraw drops the click (the bug)", async () => {
    const { e, moveCaret } = collaborate(false);
    const end = e.state.doc.content.size - 1;
    e.commands.setTextSelection(end);
    release = holdSelectionChange();
    click(e);
    await moveCaret(end - 2);
    expect(caretsDrawn(e)).toBe(1);
    release();
    release = undefined;
    expect(e.state.selection.from).toBe(end);
  });

  it("keeps the click and still draws the caret", async () => {
    const { e, moveCaret } = collaborate(true);
    const end = e.state.doc.content.size - 1;
    e.commands.setTextSelection(end);
    release = holdSelectionChange();
    click(e);
    await moveCaret(end - 2);
    expect(caretsDrawn(e)).toBe(1);
    release();
    release = undefined;
    expect(e.state.selection.from).toBe(CLICKED);
  });
});

describe("AdoptPendingSelection on a key (#387)", () => {
  const LINE = "<p>floor check</p>";
  const mac = /Mac/.test(navigator.platform);

  /**
   * Shift+Home: the browser selects the line, and ProseMirror hasn't read
   * it (its `selectionchange` is still queued behind the next key).
   */
  function selectLine(e: Editor): void {
    const text = e.view.dom.querySelector("p")?.firstChild;
    if (!text) throw new Error("no paragraph text");
    const before = e.state.selection;
    window.getSelection()?.setBaseAndExtent(text, 11, text, 0);
    expect(e.state.selection.eq(before)).toBe(true);
  }

  function press(e: Editor, init: KeyboardEventInit): void {
    e.view.dom.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        ...init,
      }),
    );
  }

  const modB = {
    key: "b",
    code: "KeyB",
    keyCode: 66,
    metaKey: mac,
    ctrlKey: !mac,
  };

  const boldText = (e: Editor) => {
    let bold = "";
    e.state.doc.descendants((node) => {
      if (node.isText && node.marks.some((mark) => mark.type.name === "bold"))
        bold += node.text;
    });
    return bold;
  };

  it("without it, the shortcut acts on the stale caret (the race)", () => {
    const e = create(false, { extensions: [], content: LINE });
    release = holdSelectionChange();
    selectLine(e);
    press(e, modB);
    expect(boldText(e)).toBe("");
  });

  it("runs a shortcut on the selection the browser moved before ProseMirror read it", () => {
    const e = create(true, { extensions: [], content: LINE });
    release = holdSelectionChange();
    selectLine(e);
    press(e, modB);
    expect(boldText(e)).toBe("floor check");
    expect(e.state.storedMarks).toBeNull();
  });

  it("leaves a selection ProseMirror already has alone", () => {
    const e = create(true, { extensions: [], content: LINE });
    e.commands.setTextSelection({ from: 3, to: 8 });
    const before = e.state;
    press(e, { key: "Shift", keyCode: 16 });
    expect(e.state).toBe(before);
  });

  it("doesn't read during an IME's key (229)", () => {
    const e = create(true, { extensions: [], content: LINE });
    release = holdSelectionChange();
    const before = e.state.selection;
    selectLine(e);
    press(e, { key: "Process", keyCode: 229 });
    expect(e.state.selection.eq(before)).toBe(true);
  });
});
