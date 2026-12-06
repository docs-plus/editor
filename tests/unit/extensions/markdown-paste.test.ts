import { afterEach, describe, expect, it, mock } from "bun:test";

import { Editor, type JSONContent } from "@tiptap/core";
import type { Slice } from "@tiptap/pm/model";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import { buildDocumentEditorExtensions } from "@/components/document-editor/document-editor-config";
import type * as MarkdownPaste from "@/extensions/markdown-paste/markdown-paste";

import { importFresh, resetModules } from "../../helpers/import-fresh";

// The app loads the separately built worker by URL; tests run its source.
// `corruptNextReply` makes the next answer a slice that doesn't fit the
// schema (a heading inside a paragraph), as a stale or hostile worker could.
let corruptNextReply = false;
const client = await import("@/lib/markdown/paste-worker-client");
mock.module("@/lib/markdown/paste-worker-client", () => ({
  ...client,
  createAppPasteConverter: () => {
    const real = client.createPasteConverter({
      createWorker: () =>
        new Worker(
          new URL("../../../lib/markdown/paste-worker.ts", import.meta.url),
          { type: "module" },
        ),
    });
    return {
      ...real,
      convert: async (text: string) => {
        const result = await real.convert(text);
        if (!corruptNextReply) return result;
        corruptNextReply = false;
        return {
          kind: "slice" as const,
          json: {
            content: [
              {
                type: "paragraph",
                content: [{ type: "heading", attrs: { level: 2 } }],
              },
            ],
          },
        };
      },
    };
  },
}));

/**
 * The eager half of the Markdown paste (details spec E2): the
 * `clipboardTextParser` and `handlePaste` props the editor's `EDITOR_PROPS`
 * carries, with the rule in a lazy chunk that converts in a worker. Pasted
 * through ProseMirror's own paste handler, as the browser delivers a
 * clipboard with only plain text.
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
    editorProps: {
      clipboardTextParser: paste.markdownTextParser,
      handlePaste: paste.markdownPasteHandler,
    },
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

/** The rule's worker is up (the first paste would otherwise wait for it). */
async function warm() {
  const rule = await import("@/extensions/markdown-paste/markdown-paste-rule");
  await rule.warmMarkdownPaste();
}

async function waitFor(check: () => boolean, ms = 5_000) {
  const until = Date.now() + ms;
  while (!check()) {
    if (Date.now() > until) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

/**
 * Dispatches `event` as a browser does, with `window.event` set to it
 * while its listeners run (happy-dom leaves it unset): the rule reads it to
 * tell a paste from a drop.
 */
function dispatchAsBrowser(target: EventTarget, event: Event) {
  const own = Object.getOwnPropertyDescriptor(window, "event");
  Object.defineProperty(window, "event", {
    configurable: true,
    get: () => event,
  });
  try {
    target.dispatchEvent(event);
  } finally {
    if (own) Object.defineProperty(window, "event", own);
    else Reflect.deleteProperty(window, "event");
  }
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
  dispatchAsBrowser(dom, event);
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

  it("pastes Markdown as formatting once the worker answers", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    await warm();
    pastePlainText(e, MARKDOWN);
    // Nothing lands until the worker's slice does.
    expect(e.state.doc.textContent).not.toContain("Section");
    await waitFor(() => formattedBlocks(e).length > 0);
    expect(formattedBlocks(e)).toEqual(["heading", "bulletList"]);
    expect(e.state.doc.textContent).not.toContain("##");
  });

  it("lands at the original place after edits made while converting", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    await warm();
    pastePlainText(e, MARKDOWN);
    // A collaborator's (or the writer's) edit before the caret.
    e.chain().setMeta("addToHistory", false).insertContentAt(1, "New ").run();
    await waitFor(() => formattedBlocks(e).length > 0);
    expect(e.state.doc.firstChild?.textContent).toBe("New Title");
    expect(formattedBlocks(e)).toEqual(["heading", "bulletList"]);
  });

  // Phones §5.8 (M19): an answer that lands mid-composition waits for it.
  it("waits for an IME composition to end before it pastes", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    await warm();
    const input = (e.view as unknown as { input: { composing: boolean } })
      .input;
    pastePlainText(e, MARKDOWN);
    // The writer starts composing before the worker answers.
    input.composing = true;
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(formattedBlocks(e)).toEqual([]);
    input.composing = false;
    e.view.dom.dispatchEvent(new Event("compositionend"));
    await waitFor(() => formattedBlocks(e).length > 0);
    expect(formattedBlocks(e)).toEqual(["heading", "bulletList"]);
  });

  it("pastes plain text when the worker's slice doesn't fit the schema", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    await warm();
    corruptNextReply = true;
    pastePlainText(e, MARKDOWN);
    await waitFor(() => e.state.doc.textContent.includes("Section"));
    expect(formattedBlocks(e)).toEqual([]);
    expect(e.state.doc.textContent).toContain("## Section");
  });

  it("parses Markdown with inline HTML on the main thread", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    await warm();
    // A worker has no DOMParser, so it answers "main" for inline HTML.
    pastePlainText(e, "## Section\n\nE = mc<sup>2</sup>");
    expect(e.state.doc.textContent).not.toContain("Section");
    await waitFor(() => formattedBlocks(e).length > 0);
    expect(formattedBlocks(e)).toEqual(["heading"]);
    expect(e.state.doc.textContent).not.toContain("<sup>");
  });

  it("inserts nothing when the editor became read-only meanwhile", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    await warm();
    const before = JSON.stringify(e.getJSON());
    pastePlainText(e, MARKDOWN);
    e.setEditable(false);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(JSON.stringify(e.getJSON())).toBe(before);
  });

  it("keeps a collaborator's insert at either edge of the selection", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    await warm();
    e.chain()
      .setMeta("addToHistory", false)
      .insertContent("keep XYZ keep")
      .run();
    const end = e.state.doc.content.size - 1;
    // Select "XYZ" (before " keep").
    e.commands.setTextSelection({ from: end - 8, to: end - 5 });
    expect(e.state.doc.textBetween(end - 8, end - 5)).toBe("XYZ");
    pastePlainText(e, MARKDOWN);
    e.chain()
      .setMeta("addToHistory", false)
      .insertContentAt(end - 5, "R")
      .run();
    e.chain()
      .setMeta("addToHistory", false)
      .insertContentAt(end - 8, "L")
      .run();
    await waitFor(() => formattedBlocks(e).length > 0);
    const text = e.state.doc.textContent;
    expect(text).toContain("L");
    expect(text).toContain("R");
    expect(text).not.toContain("XYZ");
  });

  it("pastes before what is typed while it converts", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    await warm();
    pastePlainText(e, MARKDOWN);
    e.commands.insertContent("z");
    await waitFor(() => formattedBlocks(e).length > 0);
    const text = e.state.doc.textContent;
    expect(text.indexOf("two")).toBeLessThan(text.indexOf("z"));
  });

  it("leaves the caret after text typed while it converts", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    await warm();
    e.chain().setMeta("addToHistory", false).insertContent("ab").run();
    pastePlainText(e, MARKDOWN);
    e.commands.insertContent("xy");
    await waitFor(() => formattedBlocks(e).length > 0);
    // Typing goes on where the writer was, after "xy", not after the paste.
    e.commands.insertContent("z");
    const text = e.state.doc.textContent;
    expect(text).toContain("xyz");
    expect(text.indexOf("two")).toBeLessThan(text.indexOf("xyz"));
    const { $head } = e.state.selection;
    expect($head.parent.textContent.slice(0, $head.parentOffset)).toMatch(
      /xyz$/,
    );
  });

  it("pastes before a paragraph split while it converts", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    await warm();
    e.chain().setMeta("addToHistory", false).insertContent("ab").run();
    pastePlainText(e, MARKDOWN);
    e.commands.splitBlock();
    await waitFor(() => formattedBlocks(e).length > 0);
    // The split's new (empty) paragraph stays after the pasted blocks.
    const blocks = body(e);
    expect(blocks.at(-1)?.type).toBe("paragraph");
    expect(blocks.at(-1)?.content ?? []).toEqual([]);
    expect(e.state.doc.textContent.indexOf("ab")).toBeLessThan(
      e.state.doc.textContent.indexOf("Section"),
    );
  });

  it("pastes plain text for Markdown the guard declines", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    await warm();
    // Over the guard's cost limit, small enough for the plain-text path.
    const hostile = `**b** ${"*a ".repeat(1_000)}`;
    pastePlainText(e, hostile);
    // Lands as plain text (Tiptap's own mark paste rules may still turn
    // `*a *` into italics there, as on any plain-text paste).
    await waitFor(() => e.state.doc.textContent.length > 1_500);
    expect(formattedBlocks(e)).toEqual([]);
  });

  // Nightly Firefox (run 47574036583): ProseMirror made a paragraph per
  // line of a held-back paste before `handlePaste` dropped them, 184 and
  // 223 ms of the paste event for 64 KiB of table rows.
  it("gives ProseMirror nothing to build for a paste it holds back", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    await warm();
    const handed: Slice[] = [];
    e.view.setProps({
      handlePaste: (view, event, slice) => {
        handed.push(slice);
        return paste.markdownPasteHandler(view, event, slice);
      },
    });
    pastePlainText(e, `${MARKDOWN}\n\n${"a|b\n-|-|-\n".repeat(500)}`);
    expect(handed.map((slice) => slice.size)).toEqual([0]);
    expect(e.state.doc.textContent).not.toContain("Section");
    await waitFor(() => formattedBlocks(e).length > 0);
    expect(formattedBlocks(e)).toEqual(["heading", "bulletList"]);
    expect(e.state.doc.textContent).toContain("a|b");
  });

  it("leaves a drop's plain-text slice to ProseMirror", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    // A drop asks the same parser and inserts what it gets back, so it
    // never gets the empty slice a held-back paste does.
    const parseDuring = (type: string) => {
      let result: Slice | null | undefined;
      const target = new EventTarget();
      target.addEventListener(type, () => {
        result = paste.markdownTextParser(
          MARKDOWN,
          e.state.selection.$from,
          false,
          e.view,
        );
      });
      dispatchAsBrowser(target, new Event(type));
      return result;
    };
    expect(parseDuring("drop")).toBeNull();
    expect(parseDuring("paste")?.size).toBe(0);
    // Without an editor `handlePaste` lets the paste through, and
    // ProseMirror would insert an empty slice over the selection.
    const dom = e.view.dom as HTMLElement & { editor?: unknown };
    const editor = dom.editor;
    dom.editor = undefined;
    try {
      expect(parseDuring("paste")).toBeNull();
    } finally {
      dom.editor = editor;
    }
  });

  // A drop asks the parser too (ProseMirror's drop handler calls
  // parseFromClipboard), but no `handlePaste` follows it, so a held drop
  // would leave its text for the next paste that skips the parser (an
  // HTML paste, a paste into a code block).
  it("never pastes a dropped text in place of a later HTML paste", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    await warm();
    const target = new EventTarget();
    target.addEventListener("drop", () => {
      paste.markdownTextParser(
        "## Dropped\n\n- stale",
        e.state.selection.$from,
        false,
        e.view,
      );
    });
    dispatchAsBrowser(target, new Event("drop"));

    const event = new Event("paste", { bubbles: true, cancelable: true });
    Object.defineProperty(event, "clipboardData", {
      value: {
        types: ["text/html"],
        getData: (type: string) =>
          type === "text/html" ? "<p>From the web</p>" : "",
      },
    });
    dispatchAsBrowser(e.view.dom, event);
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(e.state.doc.textContent).toContain("From the web");
    expect(e.state.doc.textContent).not.toContain("Dropped");
  });

  it("keeps ⌘⇧V plain text with the rule loaded, at once", async () => {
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

  /**
   * The pill's notice after a paste. The paste lands asynchronously (the
   * worker's reply, then the hint's own chunk), so wait for the document to
   * change, then give the hint up to a second to appear.
   */
  async function noticeAfter(target: Editor, run: () => void) {
    const { dismissNotice, getNotice } = await import("@/lib/announce");
    dismissNotice();
    const before = target.state.doc;
    run();
    await waitFor(() => target.state.doc !== before);
    try {
      await waitFor(() => getNotice() !== null, 1_000);
    } catch {
      // No notice: the paste was plain, or the hint was already shown.
    }
    return getNotice()?.text ?? null;
  }

  afterEach(() => {
    localStorage.clear();
  });

  it("says so on the first formatted paste, and never again", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    expect(await noticeAfter(e, () => pastePlainText(e, MARKDOWN))).toMatch(
      hintText,
    );
    expect(await noticeAfter(e, () => pastePlainText(e, MARKDOWN))).toBeNull();
    expect(localStorage.getItem("tinydocy-ui")).toContain(
      '"markdownPasteHint":{"last":true',
    );
  });

  it("stays quiet for plain text and for ⌘⇧V", async () => {
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    expect(
      await noticeAfter(e, () => pastePlainText(e, "just words")),
    ).toBeNull();
    expect(
      await noticeAfter(e, () => pastePlainText(e, MARKDOWN, true)),
    ).toBeNull();
  });

  it("is not shown again after a reload once it was", async () => {
    localStorage.setItem(
      "tinydocy-ui",
      JSON.stringify({ v: 1, slots: { markdownPasteHint: { last: true } } }),
    );
    const { paste, editor: e } = await setup();
    await paste.loadMarkdownPaste();
    expect(await noticeAfter(e, () => pastePlainText(e, MARKDOWN))).toBeNull();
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
