/**
 * The page around an HTML export (image store spec §5.4, P2.8+): the
 * inert, self-contained page `documentToHtml` writes, split out so a
 * caller with the document's markup already (the web library's Send a
 * copy, M24: `editor.getHTML()`) gets the same page without loading a
 * schema. This module imports no schema and no editor code, so a lazy
 * chunk that loads it never shares a module with the editor's group.
 *
 * - a Content-Security-Policy `<meta>` allows no script, no fetch, no
 *   frames and no image from anywhere but the page itself (`data:`), so
 *   opening the page makes no request at all; styles are only the inline
 *   sheet;
 * - a remote (`https:`) image becomes a link to it, its alt text (else its
 *   address) as the text, as embeds do;
 * - links keep only a web or mail `href` (`isWebLink`), and open nothing
 *   in the page itself;
 * - embeds (video, audio, frames) become a plain link to their address;
 * - editor-only attributes (`contenteditable`, event handlers) go.
 */
import { isWebLink } from "@/lib/web-link";

const CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";

/**
 * A readable page in light and dark, and on paper. On screen, tables draw
 * separated borders (cells their right and bottom edge, the table its top
 * and left), the model editor tables use (#437): Gecko lays out collapsed
 * borders in time quadratic in a rowspan's length (#438). Printed, they
 * collapse again, so a table split across pages keeps its edges on each.
 */
const STYLE = `
:root { color-scheme: light dark; }
body { margin: 0; font: 16px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; }
main { max-width: 42rem; margin: 0 auto; padding: 2rem 1rem; }
img { max-width: 100%; height: auto; }
pre { overflow-x: auto; padding: 0.75rem; border-radius: 6px; background: rgba(127, 127, 127, 0.12); }
code { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 0.9em; }
blockquote { margin-inline: 0; padding-inline-start: 1rem; border-inline-start: 3px solid rgba(127, 127, 127, 0.4); }
table { border-collapse: separate; border-spacing: 0; border-top: 1px solid rgba(127, 127, 127, 0.4); border-left: 1px solid rgba(127, 127, 127, 0.4); }
td, th { border: 0 solid rgba(127, 127, 127, 0.4); border-right-width: 1px; border-bottom-width: 1px; padding: 0.25rem 0.5rem; vertical-align: top; }
@media print { main { max-width: none; padding: 0; } table { border-collapse: collapse; border: 0; } td, th { border-width: 1px; } }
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
 * `fragment` (made in `page`) as a complete HTML page titled `title`.
 * `dir` and `lang` are left to each block (`dir="auto"`), as in the editor.
 */
export function inertHtmlPage(
  fragment: DocumentFragment | HTMLElement,
  page: Document,
  title: string,
): string {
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

/**
 * The page for a document's own markup (`editor.getHTML()`, the schema's
 * `toDOM`), each image in `images` (its `src` → a data URL) swapped first.
 * Parsed into an inert document, which loads and runs nothing.
 */
export function markupToHtmlPage(
  markup: string,
  title: string,
  images: ReadonlyMap<string, string> = new Map(),
): string {
  const page = document.implementation.createHTMLDocument("");
  const holder = page.createElement("template");
  holder.innerHTML = markup;
  for (const img of holder.content.querySelectorAll("img")) {
    const swap = images.get(img.getAttribute("src") ?? "");
    if (swap) img.setAttribute("src", swap);
  }
  return inertHtmlPage(holder.content, page, title);
}
