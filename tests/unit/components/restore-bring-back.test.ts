/**
 * Version restore with "Also bring back deleted comments" (comments C8),
 * on a real editor bound to a Y.Doc: the text and the comment keys change
 * in one undo step (⌘Z and the pill's Undo take both back), only where
 * the pane says the person may comment, and only within the caps.
 */
import { afterEach, describe, expect, it } from "bun:test";

import { Editor, type JSONContent } from "@tiptap/core";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import {
  applyVersion,
  BRING_BACK_COPY,
  commentsStep,
} from "@/components/desktop/restore-version";
import { buildDocumentEditorExtensions } from "@/components/document-editor/document-editor-config";

const TID = "T".repeat(22);
const HEAD = `t:${TID}`;
const MESSAGE = `m:${TID}:${TID}`;
const author = { id: "A".repeat(22), n: "Ana", k: "#E57373" };
const missing = () =>
  new Map<string, unknown>([
    [HEAD, { v: 1, q: "alpha", c: Date.UTC(2026, 10, 20), au: author }],
    [MESSAGE, { au: author, b: "Brought back", c: Date.UTC(2026, 10, 20) }],
  ]);

const doc = (text: string): JSONContent => ({
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: "Title" }],
    },
    { type: "paragraph", content: [{ type: "text", text }] },
  ],
});

let editor: Editor | undefined;
let pane: HTMLElement | undefined;
afterEach(() => {
  editor?.destroy();
  pane?.remove();
  editor = undefined;
});

function open(canComment: boolean) {
  const ydoc = new Y.Doc();
  pane = document.createElement("div");
  pane.className = "document-editor-wrapper";
  pane.setAttribute("data-can-comment", String(canComment));
  const element = document.createElement("div");
  pane.append(element);
  document.body.append(pane);
  editor = new Editor({
    element,
    extensions: buildDocumentEditorExtensions({
      documentId: "restore",
      ydoc,
      awareness: {} as Awareness,
      getProvider: () => null,
      canWrite: () => true,
      onFoldChange() {},
      onFilterChange() {},
      onTocUpdate() {},
    }).filter((extension) => extension.name !== "collaborationCaret"),
  });
  editor.commands.setContent(doc("alpha beta now"));
  return { editor, comments: ydoc.getMap("comments") };
}

describe("restore with deleted comments", () => {
  it("brings them back in the restore's own undo step", () => {
    const { editor, comments } = open(true);
    const step = commentsStep(editor, missing(), () => {
      throw new Error("over cap");
    });
    expect(typeof step).toBe("function");
    expect(
      applyVersion(editor, doc("alpha beta then"), step as () => void),
    ).toBe(true);
    expect(editor.getText()).toContain("alpha beta then");
    expect(comments.has(HEAD)).toBe(true);
    expect(comments.has(MESSAGE)).toBe(true);

    // One step: undo takes back the text and the comments together.
    editor.commands.undo();
    expect(editor.getText()).toContain("alpha beta now");
    expect(comments.has(HEAD)).toBe(false);
    expect(comments.has(MESSAGE)).toBe(false);
  });

  it("never touches comments where the person can't comment", () => {
    const { editor } = open(false);
    expect(commentsStep(editor, missing(), () => {})).toBe(
      BRING_BACK_COPY.notAllowed,
    );
  });

  it("brings nothing back over a cap, and says so", () => {
    const { editor, comments } = open(true);
    // 300 live threads already: one more is over the client cap.
    comments.doc?.transact(() => {
      for (let i = 0; i < 300; i++)
        comments.set(`t:${String(i).padStart(22, "x")}`, {
          v: 1,
          q: "q",
          c: Date.UTC(2026, 10, 20),
          au: author,
        });
    });
    let over = false;
    const step = commentsStep(editor, missing(), () => {
      over = true;
    });
    applyVersion(editor, doc("alpha beta then"), step as () => void);
    expect(over).toBe(true);
    expect(comments.has(HEAD)).toBe(false);
  });
});
