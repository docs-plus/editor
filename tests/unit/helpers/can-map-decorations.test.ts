import { describe, expect, it } from "bun:test";

import type { Transaction } from "@tiptap/pm/state";

import { canMapDecorations } from "@/extensions/shared";
import { createTestEditor } from "@/tests/helpers/create-test-editor";

describe("canMapDecorations", () => {
  it("content-only edit (insert text in paragraph) → returns true", () => {
    const editor = createTestEditor({
      content: {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [{ type: "text", text: "Title" }],
          },
          { type: "paragraph", content: [{ type: "text", text: "Hi" }] },
        ],
      },
    });
    const oldDoc = editor.state.doc;
    let lastTr: Transaction | undefined;
    editor.on("transaction", ({ transaction }) => {
      lastTr = transaction;
    });
    editor.commands.insertContent("hello");
    expect(lastTr).toBeDefined();
    const tr = lastTr;
    if (!tr) {
      throw new Error("expected transaction");
    }
    expect(canMapDecorations(tr, oldDoc)).toBe(true);
    editor.destroy();
  });

  it("insert new heading → returns false", () => {
    const editor = createTestEditor({
      content: {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [{ type: "text", text: "Title" }],
          },
          { type: "paragraph", content: [{ type: "text", text: "Body" }] },
        ],
      },
    });
    const oldDoc = editor.state.doc;
    let lastTr: Transaction | undefined;
    editor.on("transaction", ({ transaction }) => {
      lastTr = transaction;
    });
    editor.commands.insertContent({
      type: "heading",
      attrs: { level: 2 },
      content: [{ type: "text", text: "New Section" }],
    });
    expect(lastTr).toBeDefined();
    const trInsert = lastTr;
    if (!trInsert) {
      throw new Error("expected transaction");
    }
    expect(canMapDecorations(trInsert, oldDoc)).toBe(false);
    editor.destroy();
  });

  it("delete heading → returns false", () => {
    const editor = createTestEditor({
      content: {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [{ type: "text", text: "Title" }],
          },
          {
            type: "heading",
            attrs: { level: 2 },
            content: [{ type: "text", text: "Section" }],
          },
          { type: "paragraph", content: [{ type: "text", text: "Body" }] },
        ],
      },
    });
    const oldDoc = editor.state.doc;
    let lastTr: Transaction | undefined;
    editor.on("transaction", ({ transaction }) => {
      lastTr = transaction;
    });
    editor.chain().focus().setTextSelection(1).deleteSelection().run();
    expect(lastTr).toBeDefined();
    const trDelete = lastTr;
    if (!trDelete) {
      throw new Error("expected transaction");
    }
    expect(canMapDecorations(trDelete, oldDoc)).toBe(false);
    editor.destroy();
  });

  it("empty transaction (no steps) → returns false", () => {
    const editor = createTestEditor({
      content: {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [{ type: "text", text: "Title" }],
          },
          { type: "paragraph", content: [{ type: "text", text: "Body" }] },
        ],
      },
    });
    const oldDoc = editor.state.doc;
    const tr = editor.state.tr;
    expect(tr.steps.length).toBe(0);
    expect(canMapDecorations(tr, oldDoc)).toBe(false);
    editor.destroy();
  });

  it("whole top-level blocks deleted in one step → returns false", () => {
    const editor = createTestEditor({
      content: {
        type: "doc",
        content: [
          {
            type: "heading",
            attrs: { level: 1 },
            content: [{ type: "text", text: "Title" }],
          },
          { type: "paragraph", content: [{ type: "text", text: "One" }] },
          { type: "paragraph", content: [{ type: "text", text: "Two" }] },
        ],
      },
    });
    const oldDoc = editor.state.doc;
    const from = oldDoc.child(0).nodeSize;
    const tr = editor.state.tr.delete(from, from + oldDoc.child(1).nodeSize);
    expect(tr.steps).toHaveLength(1);
    expect(canMapDecorations(tr, oldDoc)).toBe(false);
    editor.destroy();
  });
});
