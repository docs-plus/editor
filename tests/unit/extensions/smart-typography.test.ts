import { afterEach, describe, expect, it } from "bun:test";

import type { Editor } from "@tiptap/core";

import { SmartTypography } from "@/extensions/smart-typography/smart-typography";
import {
  createTestEditor,
  DEFAULT_EXTENSIONS,
} from "@/tests/helpers/create-test-editor";

/** Types one character the way the browser does, through input rules. */
function type(editor: Editor, text: string): void {
  for (const char of text) {
    const { from, to } = editor.state.selection;
    const handled = editor.view.someProp("handleTextInput", (handle) =>
      handle(editor.view, from, to, char, () =>
        editor.state.tr.insertText(char, from, to),
      ),
    );
    if (!handled) editor.view.dispatch(editor.state.tr.insertText(char));
  }
}

function editorWith(content: unknown): Editor {
  const editor = createTestEditor({
    extensions: [...DEFAULT_EXTENSIONS, SmartTypography],
    content: content as never,
  });
  // The end of the second block (a trailing paragraph may follow it).
  const { doc } = editor.state;
  editor.commands.setTextSelection(
    doc.child(0).nodeSize + doc.child(1).nodeSize - 1,
  );
  return editor;
}

const doc = (block: unknown) => ({
  type: "doc",
  content: [
    {
      type: "heading",
      attrs: { level: 1 },
      content: [{ type: "text", text: "T" }],
    },
    block,
  ],
});
const paragraph = (text: string, marks?: unknown[]) => ({
  type: "paragraph",
  content: [{ type: "text", text, ...(marks ? { marks } : {}) }],
});

const block = (e: Editor) => e.state.doc.child(1).textContent;

let editor: Editor | null = null;

afterEach(() => {
  editor?.destroy();
  editor = null;
  delete document.documentElement.dataset.smartQuotes;
});

describe("smart quotes gate (Q2)", () => {
  it("curls quotes and dashes when on (today's behaviour)", () => {
    editor = editorWith(doc(paragraph("a")));
    type(editor, ' "b" --');
    expect(block(editor)).toBe("a “b” —");
  });

  it("types straight quotes and dashes when off, without rebuilding", () => {
    editor = editorWith(doc(paragraph("a")));
    document.documentElement.dataset.smartQuotes = "off";
    type(editor, ' "b" -- ->');
    expect(block(editor)).toBe('a "b" -- ->');
    delete document.documentElement.dataset.smartQuotes;
    type(editor, ' "c"');
    expect(block(editor)).toBe('a "b" -- -> “c”');
  });

  it("never touches a code block, with the setting on", () => {
    editor = editorWith(
      doc({ type: "codeBlock", content: [{ type: "text", text: "x" }] }),
    );
    type(editor, ' "y" -- ->');
    expect(block(editor)).toBe('x "y" -- ->');
  });

  it("never touches inline code, with the setting on", () => {
    editor = editorWith(doc(paragraph("x", [{ type: "inlineCode" }])));
    type(editor, ' "y" --');
    expect(block(editor)).toBe('x "y" --');
  });
});

describe("quotes by script (languages design §6.5)", () => {
  const PERSIAN = "سلام";
  const ARABIC = "مرحبا";
  const HEBREW = "שלום";

  it("types « » after Arabic-script text, Persian and Arabic", () => {
    for (const text of [PERSIAN, ARABIC]) {
      editor?.destroy();
      editor = editorWith(doc(paragraph(text)));
      type(editor, ' "b"');
      expect(block(editor)).toBe(`${text} «b»`);
    }
  });

  it("keeps “ ” in Hebrew and Latin text", () => {
    for (const text of [HEBREW, "a"]) {
      editor?.destroy();
      editor = editorWith(doc(paragraph(text)));
      type(editor, ' "b"');
      expect(block(editor)).toBe(`${text} “b”`);
    }
  });

  it("goes by the block's first letter, not the one before the caret", () => {
    editor = editorWith(doc(paragraph(`a ${PERSIAN}`)));
    type(editor, ' "b"');
    expect(block(editor)).toBe(`a ${PERSIAN} “b”`);
    editor.destroy();
    editor = editorWith(doc(paragraph(`۱۲ ${PERSIAN} a`)));
    type(editor, ' "b"');
    expect(block(editor)).toBe(`۱۲ ${PERSIAN} a «b»`);
  });

  it("leaves single quotes and the other rules as they are", () => {
    editor = editorWith(doc(paragraph(PERSIAN)));
    type(editor, " 'b' --");
    expect(block(editor)).toBe(`${PERSIAN} ‘b’ —`);
  });

  it("takes the earlier block's script in an empty block", () => {
    editor = createTestEditor({
      extensions: [...DEFAULT_EXTENSIONS, SmartTypography],
      content: doc(paragraph(PERSIAN)) as never,
    });
    const end =
      editor.state.doc.child(0).nodeSize +
      editor.state.doc.child(1).nodeSize -
      1;
    editor.commands.setTextSelection(end);
    editor.commands.splitBlock();
    type(editor, '"b"');
    expect(editor.state.doc.child(2).textContent).toBe("«b»");
  });

  it("closes with the mark that opened, in any script", () => {
    // The new line opens with « from the Persian line before it; once
    // "Next.js" is typed its first letter is Latin, so only the pairing
    // makes the closing mark ».
    editor = editorWith(doc(paragraph(PERSIAN)));
    editor.commands.splitBlock();
    type(editor, '"Next.js"');
    expect(editor.state.doc.child(2).textContent).toBe("«Next.js»");
    editor.destroy();
    editor = editorWith(doc(paragraph("a")));
    type(editor, ` "${PERSIAN}" "b"`);
    expect(block(editor)).toBe(`a “${PERSIAN}” “b”`);
  });

  it("keeps straight quotes when the setting is off", () => {
    editor = editorWith(doc(paragraph(PERSIAN)));
    document.documentElement.dataset.smartQuotes = "off";
    type(editor, ' "b"');
    expect(block(editor)).toBe(`${PERSIAN} "b"`);
  });
});
