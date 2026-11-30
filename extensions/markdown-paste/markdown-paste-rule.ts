import type { Editor, TiptapEditorHTMLElement } from "@tiptap/core";
import type { Slice } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";

import {
  hasMarkdownSyntax,
  MARKDOWN_PASTE_MAX_CHARS,
  type MarkdownModel,
  markdownPasteSlice,
} from "@/lib/markdown/parse";
import {
  createAppPasteConverter,
  type PasteConverter,
} from "@/lib/markdown/paste-worker-client";

/**
 * The lazy half of `MarkdownPaste` (P2.12): Markdown converts off the main
 * thread, so no pasted text can freeze the tab.
 *
 * 1. `parse` (ProseMirror's `clipboardTextParser`) answers null for a text
 *    paste that looks like Markdown and marks it pending; `handlePaste`
 *    then swallows that paste, so nothing is inserted yet.
 * 2. The text goes to the paste worker (`lib/markdown/paste-worker`).
 * 3. Within `PASTE_WORKER_DEADLINE_MS` (150 ms) the answer replays the paste
 *    through `view.pasteText` at the original selection, mapped through
 *    every transaction since (collaborators included); `parse` hands back
 *    the converted slice, so `transformPasted`, the title handler and the
 *    other `handlePaste` props run as for any paste, and it is one undo
 *    step. Late, failed or declined, the same replay pastes plain text.
 *
 * ⌘⇧V (`plain`) never waits. It imports nothing the editor's chunk group
 * loads (`MarkdownModel`).
 */

type Replay = { text: string; slice: Slice | null | "main" };

/** The text of a paste this module swallowed, until `handlePaste` sees it. */
const pending = new WeakMap<EditorView, string>();
/** What the replayed paste of a text inserts. */
const replays = new WeakMap<EditorView, Replay>();

let converter: PasteConverter | null = null;
const getConverter = () => {
  converter ??= createAppPasteConverter();
  return converter;
};

/** Starts the worker ahead of the first paste; resolves once it is up. */
export function warmMarkdownPaste(): Promise<void> {
  return getConverter().warm();
}

function editorOf(view: EditorView): Editor | undefined {
  return (view.dom as TiptapEditorHTMLElement).editor;
}

export const markdownPasteRule = {
  parse(
    text: string,
    plain: boolean,
    view: EditorView,
    model: MarkdownModel,
  ): Slice | null {
    // Only the paste this call belongs to may be held back.
    pending.delete(view);
    // Our own `pasteText` asks synchronously: whatever ProseMirror's
    // `transformPastedText` hooks made of the text, this is the replay.
    const replay = replays.get(view);
    if (replay) {
      replays.delete(view);
      if (replay.slice !== "main") return replay.slice;
      // Inline HTML: only the main thread's DOMParser reads it as the
      // editor does; the parse is bounded by the same guard.
      const editor = editorOf(view);
      return editor?.markdown
        ? markdownPasteSlice(editor.markdown, editor.schema, text, model)
        : null;
    }
    if (
      plain ||
      text.length > MARKDOWN_PASTE_MAX_CHARS ||
      !hasMarkdownSyntax(text)
    )
      return null;
    pending.set(view, text);
    return null;
  },

  handlePaste(view: EditorView, model: MarkdownModel): boolean {
    const text = pending.get(view);
    if (text === undefined) return false;
    pending.delete(view);
    const editor = editorOf(view);
    if (!editor) return false;

    let { from, to } = view.state.selection;
    const collapsed = from === to;
    const track = ({
      transaction,
    }: {
      transaction: { mapping: { map(pos: number, assoc?: number): number } };
    }) => {
      from = transaction.mapping.map(from, collapsed ? 1 : -1);
      to = transaction.mapping.map(to, 1);
    };
    editor.on("transaction", track);

    void getConverter()
      .convert(text)
      .then((result) => {
        editor.off("transaction", track);
        if (editor.isDestroyed) return;
        let slice: Replay["slice"] = null;
        if (result.kind === "main") slice = "main";
        else if (result.kind === "slice") {
          try {
            slice = model.Slice.fromJSON(editor.schema, result.json);
          } catch {
            slice = null;
          }
        }
        const size = editor.state.doc.content.size;
        editor
          .chain()
          .setMeta("addToHistory", false)
          .setTextSelection({
            from: Math.min(from, size),
            to: Math.min(Math.max(from, to), size),
          })
          .run();
        replays.set(view, { text, slice });
        try {
          view.pasteText(text);
        } finally {
          // Never left behind for an unrelated paste.
          replays.delete(view);
        }
      });
    return true;
  },
};
