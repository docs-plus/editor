/**
 * The import sanitiser (onboarding design §4.7 "Malicious HTML"): HTML from
 * any import (raw HTML in Markdown, and later HTML files, Notion HTML and
 * `.docx` output) becomes schema blocks on the renderer thread.
 *
 * 1. DOMPurify with an allowlist profile: no `script`, `style`, `iframe`,
 *    `object`, `embed`, `form`, `svg`, `math`, event handlers, or `style`
 *    attributes other than `text-align`. Links keep `http`, `https` and
 *    `mailto` only; images keep `https`, raster `data:` and relative
 *    sources (resolved inside the import set later). An `<iframe>` with an
 *    https address becomes a link to it, so nothing is fetched and the
 *    address isn't lost.
 * 2. ProseMirror's schema parse of the inert result, which drops anything
 *    the schema doesn't know.
 *
 * DOMPurify parses with `DOMParser`: an inert document, where no script
 * runs and nothing loads. Renderer only (a worker has no `DOMParser`).
 */
import type { JSONContent } from "@tiptap/core";
import { DOMParser as PMDOMParser } from "@tiptap/pm/model";
import createDOMPurify, { type DOMPurify } from "dompurify";

import { getHeadlessSchema } from "@/lib/headless/headless-schema";

import { HIGHLIGHT_CLOSE, HIGHLIGHT_OPEN } from "./markdown-prepass";

const ALLOWED_TAGS = [
  "p",
  "br",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
  "code",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "strike",
  "del",
  "sub",
  "sup",
  "mark",
  "a",
  "img",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "th",
  "td",
  "hr",
  "span",
  "div",
  "section",
  "article",
  "aside",
  "figure",
  "figcaption",
];

const ALLOWED_ATTR = [
  "href",
  "src",
  "alt",
  "title",
  "colspan",
  "rowspan",
  "class",
  "style",
  "start",
];

const WEB_LINK = /^(https?:|mailto:)/i;
const IMAGE_SRC = /^(https:|data:image\/(png|jpeg|gif|webp);base64,)/i;
const SCHEME = /^[A-Za-z][A-Za-z0-9+.-]*:/;
const TEXT_ALIGN = /(?:^|;)\s*text-align\s*:\s*(left|right|center|justify)\b/i;
const LANGUAGE_CLASS = /^language-[\w+#-]{1,40}$/;

let purifier: DOMPurify | null = null;

function getPurifier(): DOMPurify {
  if (purifier) return purifier;
  const instance = createDOMPurify(window);
  instance.addHook("uponSanitizeAttribute", (_node, data) => {
    if (data.attrName === "style") {
      const align = TEXT_ALIGN.exec(data.attrValue)?.[1];
      if (align) data.attrValue = `text-align: ${align.toLowerCase()}`;
      else data.keepAttr = false;
    } else if (data.attrName === "class") {
      const language = data.attrValue
        .split(/\s+/)
        .find((name) => LANGUAGE_CLASS.test(name));
      if (language) data.attrValue = language;
      else data.keepAttr = false;
    }
  });
  instance.addHook("afterSanitizeAttributes", (node) => {
    const element = node as Element;
    if (element.tagName === "A") {
      const href = element.getAttribute("href");
      if (href !== null && !WEB_LINK.test(href.trim()))
        element.removeAttribute("href");
    } else if (element.tagName === "IMG") {
      const src = element.getAttribute("src")?.trim() ?? "";
      // Relative sources are resolved inside the import set later.
      // Not https or a raster data URL, and not a relative path in the
      // import set: `http:`, other schemes and `//host` (remote) go.
      if (
        !IMAGE_SRC.test(src) &&
        (src === "" || SCHEME.test(src) || src.startsWith("//"))
      )
        element.setAttribute("src", "");
    }
  });
  purifier = instance;
  return instance;
}

/** An inert document for `html` (no script runs, nothing loads). */
function inert(html: string): Document {
  return new DOMParser().parseFromString(
    `<!doctype html><body>${html}</body>`,
    "text/html",
  );
}

/** Each `<iframe>` with an https address becomes a link to it. */
function framesToLinks(html: string): string {
  if (!/<iframe/i.test(html)) return html;
  const doc = inert(html);
  for (const frame of doc.querySelectorAll("iframe")) {
    const src = frame.getAttribute("src") ?? "";
    if (!/^https:/i.test(src)) {
      frame.remove();
      continue;
    }
    const link = doc.createElement("a");
    link.setAttribute("href", src);
    link.textContent = src;
    const paragraph = doc.createElement("p");
    paragraph.append(link);
    frame.replaceWith(paragraph);
  }
  return doc.body.innerHTML;
}

const PROFILE = {
  ALLOWED_TAGS,
  ALLOWED_ATTR,
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
};

/** The sanitised HTML string (exported for the security corpus tests). */
export function sanitizeImportHtml(html: string): string {
  return getPurifier().sanitize(framesToLinks(html), PROFILE);
}

/**
 * The sanitised nodes, without serialising and parsing them again. They
 * stay in DOMPurify's own inert document (it imports them into the page
 * only for shadow-root attributes, which the profile never allows), so
 * no image loads.
 */
function sanitizeToFragment(html: string): DocumentFragment {
  return getPurifier().sanitize(framesToLinks(html), {
    ...PROFILE,
    RETURN_DOM_FRAGMENT: true,
  });
}

/**
 * HTML as schema blocks: sanitised, parsed inert, run through the schema.
 * Inline content at the top is wrapped in paragraphs. `<mark>` comes back
 * as highlight sentinels, for `applyImportMarks`.
 */
export function htmlToBlocks(html: string): JSONContent[] {
  const container = sanitizeToFragment(html);
  // `<mark>` carries no colour token, which the highlight mark requires;
  // the pre-pass's sentinels make it the default highlight instead
  // (`applyImportMarks`, which runs after the splice).
  for (const mark of container.querySelectorAll("mark")) {
    mark.before(HIGHLIGHT_OPEN);
    mark.after(HIGHLIGHT_CLOSE);
    mark.replaceWith(...mark.childNodes);
  }
  const slice = PMDOMParser.fromSchema(getHeadlessSchema()).parseSlice(
    container,
  );
  const blocks: JSONContent[] = [];
  let run: JSONContent[] = [];
  const flush = () => {
    if (run.length > 0) blocks.push({ type: "paragraph", content: run });
    run = [];
  };
  slice.content.forEach((node) => {
    if (node.isInline) {
      run.push(node.toJSON() as JSONContent);
    } else {
      flush();
      blocks.push(node.toJSON() as JSONContent);
    }
  });
  flush();
  return blocks;
}
