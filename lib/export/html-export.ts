/**
 * HTML export (image store spec §5.4, P2.8+): one self-contained page, the
 * right shape for a mail attachment. The body is the document through the
 * schema's own `toDOM` (the same serializer the snapshot preview uses, no
 * `innerHTML`), then made inert for a page that leaves the app:
 *
 * - a Content-Security-Policy `<meta>` allows no script, no fetch, no
 *   frames and no image from anywhere but the page itself (`data:`: main
 *   writes each stored image as one), so opening the page makes no request
 *   at all; styles are only the inline sheet;
 * - a remote (`https:`) image becomes a link to it, its alt text (else its
 *   address) as the text, as embeds do;
 * - links keep only a web or mail `href` (`isWebLink`), and open nothing
 *   in the page itself;
 * - embeds (video, audio, frames) become a plain link to their address;
 * - editor-only attributes (`contenteditable`, event handlers) go.
 *
 * `asset:` images keep their ref here; main swaps each for a data URL from
 * the library (`dialog.export`), so the renderer never reads image bytes.
 * Deterministic: the same document always gives the same page.
 */
import type { JSONContent } from "@tiptap/core";
import { DOMSerializer } from "@tiptap/pm/model";

import { inertHtmlPage } from "@/lib/export/html-page";
import { getHeadlessSchema } from "@/lib/headless/headless-schema";
import { boundTablesInJSON } from "@/lib/table-span-json";

/**
 * The document in `json` as a complete HTML page titled `title`. `dir` and
 * `lang` are left to each block (`dir="auto"`), as in the editor. The page
 * around it is `html-page.ts`'s. Table spans are bounded first (#397):
 * `json` is stored content, which the editor clamps only on screen.
 */
export function documentToHtml(json: JSONContent, title: string): string {
  const schema = getHeadlessSchema();
  const node = schema.nodeFromJSON(boundTablesInJSON(json));
  const page = document.implementation.createHTMLDocument("");
  const fragment = DOMSerializer.fromSchema(schema).serializeFragment(
    node.content,
    { document: page },
  );
  return inertHtmlPage(fragment, page, title);
}
