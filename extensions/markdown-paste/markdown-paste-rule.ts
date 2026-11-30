import type { Editor } from "@tiptap/core";
import type { Slice } from "@tiptap/pm/model";

import { type MarkdownModel, markdownPasteSlice } from "@/lib/markdown/parse";

/**
 * The lazy half of `MarkdownPaste`: the paste rule on the editor's parser.
 * It imports nothing the editor's chunk group loads (`MarkdownModel`). The
 * one-time hint is a chunk of its own, fetched on the first formatted
 * paste.
 */
export function markdownPasteRule(
  text: string,
  editor: Editor,
  model: MarkdownModel,
): Slice | null {
  const slice = editor.markdown
    ? markdownPasteSlice(editor.markdown, editor.schema, text, model)
    : null;
  if (slice) {
    import("./paste-hint").then(
      ({ hintMarkdownPaste }) => hintMarkdownPaste(),
      () => undefined,
    );
  }
  return slice;
}
