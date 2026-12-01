/**
 * The Markdown paste worker's answer (P2.12), on the headless schema
 * (`lib/headless`, the editor's schema without a view): the slice as JSON,
 * `null` for plain text, or `main` when the text has inline HTML, which a
 * worker can't read (no `DOMParser`), so the main thread parses it the way
 * the editor does. Its own module so tests can call it without a worker.
 */
import { Fragment, Slice } from "@tiptap/pm/model";

import { getHeadlessSchema } from "@/lib/headless/headless-schema";
import { getMarkdownManager } from "@/lib/headless/markdown";
import {
  htmlTokenCount,
  MARKDOWN_PASTE_MAX_HTML_TOKENS,
  type MarkdownToken,
  markdownPasteSlice,
} from "@/lib/markdown/parse";
import type { PasteWorkerReply } from "@/lib/markdown/paste-worker-client";

export function decidePaste(text: string): PasteWorkerReply["result"] {
  const manager = getMarkdownManager();
  const slice = markdownPasteSlice(manager, getHeadlessSchema(), text, {
    Fragment,
    Slice,
  });
  if (!slice) return null;
  // The guard above has bounded the parse, so this full lex is cheap. The
  // main thread reads every HTML token with a DOMParser, so past the cap
  // the paste is plain text instead.
  const html = htmlTokenCount(manager.instance.lexer(text) as MarkdownToken[]);
  if (html > MARKDOWN_PASTE_MAX_HTML_TOKENS) return null;
  if (html > 0) return "main";
  return slice.toJSON();
}
