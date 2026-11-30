import { afterEach, describe, expect, it } from "bun:test";

import { Editor, type JSONContent } from "@tiptap/core";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { buildDocumentEditorExtensions } from "@/components/document-editor/document-editor-config";
import type * as MarkdownPaste from "@/extensions/markdown-paste/markdown-paste";

import { importFresh, resetModules } from "../../helpers/import-fresh";

/**
 * The eager half of the Markdown paste (details spec E2): the
 * `clipboardTextParser` prop the editor's `EDITOR_PROPS` carries, with the
 * rule in a lazy chunk. Pasted through ProseMirror's own paste handler, as
 * the browser delivers a clipboard with only plain text.
 */
let editor: Editor | undefined;

afterEach(() => {
  editor?.destroy();
  editor = undefined;
  resetModules();
});

async function setup() {
  const paste = await importFresh<typeof MarkdownPaste>(
    "@/extensions/markdown-paste/markdown-paste",
  );
  const extensions = buildDocumentEditorExtensions({
    documentId: "markdown-paste-hook-test",
    ydoc: new Y.Doc(),
    awareness: {} as Awareness,
    getProvider: () => null,
    canWrite: () => true,
    onFoldChange() {},
    onFilterChange() {},
    onTocUpdate() {},
  }).filter((ext) => !ext.name.startsWith("collaboration"));
  editor = new Editor({
    element: document.createElement("div"),
    extensions,
    editorProps: { clipboardTextParser: paste.markdownTextParser },
    content: {
      type: "doc",
      content: [
        {
          type: "heading",
          attrs: { level: 1 },
          content: [{ type: "text", text: "Title" }],
        },
        { type: "paragraph" },
      ],
    },
  });
  editor.commands.setTextSelection(editor.state.doc.content.size - 1);
  return { paste, editor };
}

/** A paste event whose clipboard holds only `text/plain`. */
function pastePlainText(target: Editor, text: string, shift = false) {
  const dom = target.view.dom;
  // ProseMirror reads ⌘⇧V from the Shift key held at the paste.
  dom.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Shift", shiftKey: shift }),
  );
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      types: ["text/plain"],
      getData: (type: string) => (type === "text/plain" ? text : ""),
    },
  });
  dom.dispatchEvent(event);
  dom.dispatchEvent(new KeyboardEvent("keyup", { key: "Shift" }));
}

const body = (target: Editor): JSONContent[] =>
  (target.getJSON().content ?? []).slice(1);

/** Block types in the body, other than paragraphs. */
const formattedBlocks = (target: Editor): string[] =>
  body(target)
    .map((block) => block.type ?? "")
    .filter((type) => type !== "paragraph");

// Block syntax: Tiptap's own paste rules already turn inline `**bold**`
// into bold on any text paste, so only blocks show the hook at work.
const MARKDOWN = "## Section\n\n- one\n- two";

describe("Markdown paste hook", () => {
  it("pastes plain text until the rule's chunk has loaded", async () => {
    const { editor: e } = await setup();
    pastePlainText(e, MARKDOWN);
    expect(formattedBlocks(e)).toEqual([]);
    expect(e.state.doc.textContent).toContain("## Section");
  });

  it("pastes Markdown as formatting once the rule has loaded", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    pastePlainText(e, MARKDOWN);
    expect(formattedBlocks(e)).toEqual(["heading", "bulletList"]);
    expect(e.state.doc.textContent).not.toContain("##");
  });

  it("keeps ⌘⇧V plain text with the rule loaded", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    pastePlainText(e, MARKDOWN, true);
    expect(formattedBlocks(e)).toEqual([]);
    expect(e.state.doc.textContent).toContain("## Section");
  });

  it("leaves text without Markdown syntax as plain text", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    pastePlainText(e, "just words\n\nand more");
    expect(formattedBlocks(e)).toEqual([]);
    expect(e.state.doc.textContent).toContain("just words");
  });
});

describe("the one-time Markdown paste hint (E2)", () => {
  const hintText =
    /^Pasted as formatted text\. (⌘⇧V|Ctrl\+Shift\+V) pastes plain text\.$/;

  /** The pill's notice once the hint's own chunk has had time to load. */
  async function noticeAfter(run: () => void) {
    const { dismissNotice, getNotice } = await import("@/lib/announce");
    dismissNotice();
    run();
    await new Promise((resolve) => setTimeout(resolve, 50));
    return getNotice()?.text ?? null;
  }

  afterEach(() => {
    localStorage.clear();
  });

  it("says so on the first formatted paste, and never again", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    expect(await noticeAfter(() => pastePlainText(e, MARKDOWN))).toMatch(
      hintText,
    );
    expect(await noticeAfter(() => pastePlainText(e, MARKDOWN))).toBeNull();
    expect(localStorage.getItem("tinydocy-ui")).toContain(
      '"markdownPasteHint":{"last":true',
    );
  });

  it("stays quiet for plain text and for ⌘⇧V", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    expect(await noticeAfter(() => pastePlainText(e, "just words"))).toBeNull();
    expect(
      await noticeAfter(() => pastePlainText(e, MARKDOWN, true)),
    ).toBeNull();
  });

  it("is not shown again after a reload once it was", async () => {
    localStorage.setItem(
      "tinydocy-ui",
      JSON.stringify({ v: 1, slots: { markdownPasteHint: { last: true } } }),
    );
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    expect(await noticeAfter(() => pastePlainText(e, MARKDOWN))).toBeNull();
    expect(formattedBlocks(e)).toEqual(["heading", "bulletList"]);
  });
});

describe("plainPasteCombo", () => {
  it("is ⌥⇧⌘V in Safari, ⌘⇧V / Ctrl+Shift+V elsewhere", async () => {
    const { plainPasteCombo } = await import(
      "@/extensions/markdown-paste/paste-hint"
    );
    const { formatKeyCombo } = await import("@/lib/editor-actions/key-combo");
    const safari =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Safari/605.1.15";
    const chrome =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
    const firefox =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0";
    expect(formatKeyCombo(plainPasteCombo(safari), true)).toBe("⌥⇧⌘V");
    expect(formatKeyCombo(plainPasteCombo(chrome), true)).toBe("⌘⇧V");
    expect(formatKeyCombo(plainPasteCombo(firefox), false)).toBe(
      "Ctrl+Shift+V",
    );
  });
});
