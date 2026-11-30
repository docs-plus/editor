import { afterEach, beforeAll, describe, expect, it, vi } from "bun:test";

import type { Editor, JSONContent } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";

import { headingFoldPluginKey } from "@/extensions/heading-fold";
import { editorActions } from "@/lib/editor-actions";
import type * as DocumentActions from "@/lib/editor-actions/document-actions";
import { documentActions } from "@/lib/editor-actions/document-actions";
import { availability, runAction } from "@/lib/editor-actions/registry";
import { computeContext } from "@/lib/editor-context/snapshot";
import { createTestEditor } from "@/tests/helpers/create-test-editor";
import { importFresh, resetModules } from "@/tests/helpers/import-fresh";

/**
 * P2.12's registry actions (contract A23): stubs in the editor chunk, with
 * their checks and runs from `document-actions-body.ts`, which the lazy
 * surfaces import. Block move and duplicate run the E4 engine with the
 * fold state; word count and print open over the page.
 */

const text = (value: string) => [{ type: "text", text: value }];
const p = (value: string): JSONContent => ({
  type: "paragraph",
  content: text(value),
});
const h = (level: number, value: string, id?: string): JSONContent => ({
  type: "heading",
  attrs: { level, ...(id ? { "data-toc-id": id, id } : {}) },
  content: text(value),
});
const doc = (...blocks: JSONContent[]): JSONContent => ({
  type: "doc",
  content: [h(1, "Title"), ...blocks],
});

function blocks(node: PMNode): string[] {
  const out: string[] = [];
  node.forEach((child) => {
    if (child.textContent) out.push(child.textContent);
  });
  return out;
}

function caretIn(editor: Editor, value: string): void {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found >= 0 || !node.isText) return;
    const index = node.text?.indexOf(value) ?? -1;
    if (index >= 0) found = pos + index + 1;
  });
  editor.view.dispatch(
    editor.state.tr.setSelection(TextSelection.create(editor.state.doc, found)),
  );
}

const action = (id: string) => {
  const found = editorActions.get(id);
  if (!found) throw new Error(`missing ${id}`);
  return found;
};

let editor: Editor | undefined;

afterEach(() => {
  editor?.destroy();
  editor = undefined;
  vi.restoreAllMocks();
});

describe("with the body installed", () => {
  beforeAll(async () => {
    await import("@/lib/editor-actions/document-actions-body");
  });

  it("offers every action with an icon", () => {
    editor = createTestEditor({ content: doc(p("One")) });
    const ctx = computeContext(editor);
    for (const stub of documentActions) {
      // Library hosts only: the web sandbox has no Linked from (LK4).
      if (stub.id === "document.linksToThis") {
        expect(stub.offered?.(ctx)).toBe(false);
        continue;
      }
      expect(stub.offered?.(ctx)).toBe(true);
      expect(stub.icon).toBeDefined();
    }
  });

  it("moves the caret's block down and up, one undoable step each", () => {
    editor = createTestEditor({ content: doc(p("One"), p("Two"), p("Three")) });
    caretIn(editor, "One");
    expect(runAction(editor, action("block.moveDown"))).toBe(true);
    expect(blocks(editor.state.doc)).toEqual(["Title", "Two", "One", "Three"]);
    expect(runAction(editor, action("block.moveUp"))).toBe(true);
    expect(blocks(editor.state.doc)).toEqual(["Title", "One", "Two", "Three"]);
  });

  it("gives the engine's reasons: the title, and the edges", () => {
    editor = createTestEditor({ content: doc(p("One"), p("Two")) });
    caretIn(editor, "Title");
    let ctx = computeContext(editor);
    expect(availability(action("block.moveUp"), ctx)).toEqual({
      reason: "The title stays first.",
    });
    expect(availability(action("block.duplicate"), ctx)).toEqual({
      reason: "The title can't be duplicated.",
    });
    caretIn(editor, "One");
    ctx = computeContext(editor);
    expect(availability(action("block.moveUp"), ctx)).toEqual({
      reason: "Already the first block.",
    });
    caretIn(editor, "Two");
    ctx = computeContext(editor);
    expect(availability(action("block.moveDown"), ctx)).toEqual({
      reason: "Already the last block.",
    });
  });

  it("refuses to move or duplicate in a read-only document", () => {
    editor = createTestEditor({ content: doc(p("One"), p("Two")) });
    caretIn(editor, "One");
    editor.setEditable(false);
    const before = editor.state.doc;
    expect(runAction(editor, action("block.moveDown"))).toBe(false);
    expect(runAction(editor, action("block.duplicate"))).toBe(false);
    expect(editor.state.doc).toBe(before);
    // Word count and print change nothing, so they stay available.
    const ctx = computeContext(editor);
    expect(availability(action("document.wordCount"), ctx)).toBe(true);
    expect(availability(action("document.print"), ctx)).toBe(true);
  });

  it("duplicates the caret's block below it", () => {
    editor = createTestEditor({ content: doc(p("One"), p("Two")) });
    caretIn(editor, "One");
    expect(runAction(editor, action("block.duplicate"))).toBe(true);
    expect(blocks(editor.state.doc)).toEqual(["Title", "One", "One", "Two"]);
  });

  it("moves past a folded section whole, reading the fold plugin", () => {
    editor = createTestEditor({
      content: doc(p("X"), h(2, "Folded", "s1"), p("hidden"), h(2, "Open")),
    });
    editor.view.dispatch(
      editor.state.tr.setMeta(headingFoldPluginKey, {
        type: "set",
        ids: new Set(["s1"]),
        persist: false,
      }),
    );
    caretIn(editor, "X");
    expect(runAction(editor, action("block.moveDown"))).toBe(true);
    expect(blocks(editor.state.doc)).toEqual([
      "Title",
      "Folded",
      "hidden",
      "X",
      "Open",
    ]);
  });

  it("prints through the browser once nothing is closing", async () => {
    editor = createTestEditor({ content: doc(p("One")) });
    const print = vi.fn();
    const original = window.print;
    window.print = print;
    try {
      expect(runAction(editor, action("document.print"))).toBe(true);
      expect(print).not.toHaveBeenCalled();
      // Frames, and at most 1 s if another file left a surface focused.
      for (let waited = 0; waited < 1500 && !print.mock.calls.length; ) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        waited += 50;
      }
      expect(print).toHaveBeenCalledTimes(1);
    } finally {
      window.print = original;
    }
  });
});

describe("before a lazy surface installs the body", () => {
  it("offers none of them anywhere", async () => {
    // A fresh copy: this file and others in the process installed it.
    const fresh = await importFresh<typeof DocumentActions>(
      "@/lib/editor-actions/document-actions",
    );
    resetModules();
    editor = createTestEditor({ content: doc(p("One")) });
    const ctx = computeContext(editor);
    for (const stub of fresh.documentActions) {
      expect(stub.offered?.(ctx)).toBe(false);
      expect(stub.icon).toBeUndefined();
      expect(availability(stub, ctx)).not.toBe(true);
      expect(stub.run(editor, undefined)).toBe(false);
    }
  });
});
