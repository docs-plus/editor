import { Fragment, Slice } from "@tiptap/pm/model";
import type { EditorProps } from "@tiptap/pm/view";

import type { markdownPasteRule } from "./markdown-paste-rule";

/** Passed to the rule, so its chunk shares no module with the editor's. */
const MODEL = { Fragment, Slice };

/** The rule, once its lazy chunk has loaded; plain text pastes until then. */
let rule: typeof markdownPasteRule | undefined;

/**
 * Fetches the rule (details spec E2) in its own chunk. Its worker starts on
 * the first paste that looks like Markdown.
 */
export function loadMarkdownPaste(): Promise<void> {
  return import("./markdown-paste-rule").then(
    (module) => {
      rule = module.markdownPasteRule;
    },
    () => {},
  );
}

/**
 * Markdown paste (details spec E2, P2.12): plain text that is Markdown
 * pastes as formatting, converted in a worker (`markdown-paste-rule.ts`).
 * ProseMirror asks `clipboardTextParser` and `handlePaste` synchronously,
 * so these two props are eager and the rule comes in a lazy chunk
 * (`loadMarkdownPaste`, when the browser is first idle). Before that, and
 * always for ⌘⇧V (`plain`), the text pastes as plain text: ProseMirror
 * types the prop as always returning a slice, but falls back to plain
 * text when it returns nothing.
 */
export const markdownTextParser = ((text: string, _context, plain, view) =>
  rule ? rule.parse(text, plain, view, MODEL) : null) as NonNullable<
  EditorProps["clipboardTextParser"]
>;

/** Holds back a paste the rule is converting (see `markdownTextParser`). */
export const markdownPasteHandler = ((view) =>
  rule ? rule.handlePaste(view, MODEL) : false) as NonNullable<
  EditorProps["handlePaste"]
>;
