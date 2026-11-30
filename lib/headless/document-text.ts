/**
 * A document's title and snippet (details spec §6.3), read from its
 * ProseMirror node. Markdown export, the headless derive (`derive.ts`) and,
 * later, an open editor's `describe` share these, so a document gets the
 * same title and snippet whether it was derived open or closed.
 */
import type { Node as PMNode } from "@tiptap/pm/model";

import { cleanText } from "@/lib/clean-text";

/** `docs.title` and `docs.snippet` caps (desktop `content.ts`, web `idb-doc-store.ts`). */
export const TITLE_MAX = 200;
export const SNIPPET_MAX = 300;

/** A block's text: hard breaks and other leaves as spaces, cleaned. */
function blockText(block: PMNode): string {
  return cleanText(block.textBetween(0, block.content.size, " ", " "));
}

/** At most `max` UTF-16 units, never ending inside a surrogate pair. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  const code = text.charCodeAt(max - 1);
  const end = code >= 0xd800 && code <= 0xdbff ? max - 1 : max;
  return text.slice(0, end).trimEnd();
}

/** The document's title: its first heading, hard breaks as spaces, cleaned. */
export function documentTitle(doc: PMNode): string {
  const title = doc.firstChild;
  return title ? blockText(title) : "";
}

/**
 * The document's opening lines: the text of the blocks after the title,
 * one space between blocks, at most `SNIPPET_MAX` characters. It stops at
 * the first blocks that fill it, so a long document costs no more than a
 * short one.
 */
export function documentSnippet(doc: PMNode): string {
  let snippet = "";
  for (let index = 1; index < doc.childCount; index += 1) {
    const text = blockText(doc.child(index));
    if (!text) continue;
    snippet = snippet ? `${snippet} ${text}` : text;
    if (snippet.length >= SNIPPET_MAX) break;
  }
  return cutText(snippet, SNIPPET_MAX);
}
