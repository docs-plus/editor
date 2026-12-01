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

import { getHeadlessSchema } from "@/lib/headless/headless-schema";
import { isWebLink } from "@/lib/web-link";

const CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";

/** A readable page in light and dark, and on paper. */
const STYLE = `
:root { color-scheme: light dark; }
body { margin: 0; font: 16px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 42rem; margin: 0 auto; padding: 2rem 1rem; }
img { max-width: 100%; height: auto; }
pre { overflow-x: auto; padding: 0.75rem; border-radius: 6px; background: rgba(127, 127, 127, 0.12); }
code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.9em; }
blockquote { margin-inline: 0; padding-inline-start: 1rem; border-inline-start: 3px solid rgba(127, 127, 127, 0.4); }
table { border-collapse: collapse; }
td, th { border: 1px solid rgba(127, 127, 127, 0.4); padding: 0.25rem 0.5rem; vertical-align: top; }
@media print { main { max-width: none; padding: 0; } }
`.trim();

const EMBEDS = "iframe, video, audio, embed, object, source";

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** A remote image as a link to it: no request when the page opens. */
function remoteImageLink(img: Element, src: string, doc: Document): Element {
  const link = doc.createElement("a");
  link.setAttribute("href", src.trim());
  link.setAttribute("rel", "noopener noreferrer");
  link.textContent = img.getAttribute("alt")?.trim() || src.trim();
  return link;
}

/** Leaves only what a static page needs, in place. */
function makeInert(root: Element | DocumentFragment, doc: Document): void {
  for (const element of root.querySelectorAll(EMBEDS)) {
    const src = element.getAttribute("src") ?? "";
    if (element.tagName === "SOURCE") {
      element.remove();
      continue;
    }
    const replacement = doc.createElement("p");
    if (/^\s*https:/i.test(src)) {
      const link = doc.createElement("a");
      link.setAttribute("href", src);
      link.textContent = src;
      replacement.append(link);
    } else replacement.textContent = "[Embedded media]";
    element.replaceWith(replacement);
  }
  for (const element of root.querySelectorAll("*")) {
    for (const { name } of [...element.attributes]) {
      if (
        name.startsWith("on") ||
        name === "contenteditable" ||
        name === "draggable" ||
        name === "srcset"
      )
        element.removeAttribute(name);
    }
    const href = element.getAttribute("href");
    if (href !== null) {
      if (isWebLink(href)) element.setAttribute("rel", "noopener noreferrer");
      else element.removeAttribute("href");
      element.removeAttribute("target");
    }
    if (element.tagName === "IMG") {
      const src = element.getAttribute("src") ?? "";
      if (/^\s*https:/i.test(src)) {
        element.replaceWith(remoteImageLink(element, src, doc));
        continue;
      }
      if (!/^(asset:|data:image\/(png|jpeg|gif|webp)[;,])/i.test(src))
        element.removeAttribute("src");
    }
  }
}

/**
 * The document in `json` as a complete HTML page titled `title`. `dir` and
 * `lang` are left to each block (`dir="auto"`), as in the editor.
 */
export function documentToHtml(json: JSONContent, title: string): string {
  const schema = getHeadlessSchema();
  const node = schema.nodeFromJSON(json);
  const page = document.implementation.createHTMLDocument("");
  const fragment = DOMSerializer.fromSchema(schema).serializeFragment(
    node.content,
    { document: page },
  );
  makeInert(fragment, page);
  const main = page.createElement("main");
  main.append(fragment);
  return [
    "<!doctype html>",
    "<html>",
    "<head>",
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${CSP}">`,
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(title || "Untitled")}</title>`,
    `<style>${STYLE}</style>`,
    "</head>",
    "<body>",
    main.outerHTML,
    "</body>",
    "</html>",
    "",
  ].join("\n");
}
