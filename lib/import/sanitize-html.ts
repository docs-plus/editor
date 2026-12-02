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

import { FinishError } from "./finish";
import { MAX_HTML_FRAGMENT_DEPTH, MAX_HTML_PARSED_ITEMS } from "./manifest";
import { HIGHLIGHT_CLOSE, HIGHLIGHT_OPEN } from "./markdown-prepass";
import { randomToken } from "./random-token";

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
  const fragment: DocumentFragment | null = getPurifier().sanitize(
    framesToLinks(html),
    { ...PROFILE, RETURN_DOM_FRAGMENT: true },
  );
  // Chromium parses markup that opens with `<frameset>` into a document
  // without a body, and DOMPurify then returns null: refuse it as a bad
  // file instead of failing on the null (#395 re-check).
  if (!fragment) throw new FinishError("corrupt");
  return fragment;
}

/**
 * HTML as schema blocks: sanitised, parsed inert, run through the schema.
 * Inline content at the top is wrapped in paragraphs. `<mark>` comes back
 * as highlight sentinels, for `applyImportMarks`.
 */
export function htmlToBlocks(html: string): JSONContent[] {
  const container = sanitizeToFragment(html);
  if (tooMuchToParse(container)) throw new FinishError("import_too_large");
  // `<mark>` carries no colour token, which the highlight mark requires;
  // the pre-pass's sentinels make it the default highlight instead
  // (`applyImportMarks`, which runs after the splice).
  for (const mark of container.querySelectorAll("mark")) {
    mark.before(HIGHLIGHT_OPEN);
    mark.after(HIGHLIGHT_CLOSE);
    mark.replaceWith(...mark.childNodes);
  }
  // The image node parses only https sources (a paste must not inline
  // data or point at local files); an import keeps raster data URLs and
  // relative paths for the image pipeline, so they cross the parse under
  // a placeholder on a reserved domain (never fetched) and come back in
  // the JSON.
  const inline: string[] = [];
  // Random per call, so no source can name another image's address.
  const prefix = `https://${randomToken()}.invalid/`;
  for (const image of container.querySelectorAll("img")) {
    // Images are blocks in the schema; one inside a paragraph (as Word's
    // are) would be dropped by the parse, so it moves out: in place of a
    // paragraph it is alone in, else after it.
    const parent = image.parentElement;
    // A top-level image's parent is the fragment (no parentElement).
    if (parent && /^(P|SPAN)$/.test(parent.tagName)) {
      const holder = image.closest("p") ?? parent;
      const alone = (holder.textContent ?? "").trim() === "";
      if (alone && holder.querySelectorAll("img").length === 1)
        holder.replaceWith(image);
      else holder.after(image);
    }
    const src = image.getAttribute("src") ?? "";
    if (src === "" || /^https:/i.test(src)) continue;
    image.setAttribute("src", `${prefix}${inline.length}`);
    inline.push(src);
  }
  unwrapRepeatedMarks(container);
  // Tiptap reads each cell's width from its table's `<colgroup>` with a
  // query over the whole table (quadratic: a 512 KiB table took 4.5 s).
  // The sanitiser keeps no colgroup and no width, so a marker width skips
  // the query and `clearWidths` drops it again.
  const cells = container.querySelectorAll("td, th");
  for (const cell of cells) cell.setAttribute("colwidth", "0");
  // A typed top that takes any block and no marks: with an untyped one,
  // ProseMirror asks the whole schema where each open mark may apply, for
  // every block below it (`markMayApply`, most of the parse time when
  // formatting wraps blocks).
  const schema = getHeadlessSchema();
  const slice = PMDOMParser.fromSchema(schema).parseSlice(container, {
    topNode: schema.nodes.blockquote.create(),
  });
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
  if (cells.length > 0) for (const block of blocks) clearWidths(block);
  return inline.length
    ? blocks.map((block) => restoreInline(block, inline, prefix))
    : blocks;
}

function restoreInline(
  node: JSONContent,
  inline: readonly string[],
  /** RFC 2606's `.invalid`: never resolves, and is replaced before storing. */
  prefix: string,
): JSONContent {
  const src = node.attrs?.src;
  if (typeof src === "string" && src.startsWith(prefix)) {
    const original = inline[Number(src.slice(prefix.length))] ?? "";
    return { ...node, attrs: { ...node.attrs, src: original } };
  }
  return node.content
    ? {
        ...node,
        content: node.content.map((child) =>
          restoreInline(child, inline, prefix),
        ),
      }
    : node;
}

/**
 * The parsed fragment past the one-task caps (`MAX_HTML_FRAGMENT_DEPTH`,
 * `MAX_HTML_PARSED_ITEMS`):
 * its real depth and its elements and attributes, in one walk, before
 * the schema parse pays depth × elements. The worker's string scan
 * (`fragmentCost`) is only a pre-filter: markup it can't see as the
 * parser does (a `</x>` inside a comment, a non-ASCII tag name) nests
 * deeper than it counts, and the parser adds elements of its own
 * (reviews of #359).
 */
function tooMuchToParse(root: DocumentFragment): boolean {
  let items = 0;
  const stack: Array<{ el: Element; depth: number }> = [];
  for (let el = root.firstElementChild; el; el = el.nextElementSibling)
    stack.push({ el, depth: 1 });
  while (stack.length > 0) {
    const { el, depth } = stack.pop() as { el: Element; depth: number };
    items += 1 + el.attributes.length;
    if (depth > MAX_HTML_FRAGMENT_DEPTH || items > MAX_HTML_PARSED_ITEMS)
      return true;
    for (
      let child = el.firstElementChild;
      child;
      child = child.nextElementSibling
    )
      stack.push({ el: child, depth: depth + 1 });
  }
  return false;
}

/** The mark each allowed formatting element stands for. */
const MARK_OF: Record<string, string> = {
  B: "bold",
  STRONG: "bold",
  I: "italic",
  EM: "italic",
  U: "underline",
  S: "strike",
  STRIKE: "strike",
  DEL: "strike",
  CODE: "code",
  SUB: "sub",
  SUP: "sup",
};

/**
 * A formatting element inside another of the same mark adds nothing, but
 * the schema parse pays for every open one on each node below it (64
 * nested `<b>` over 10,000 paragraphs took 290 ms). Unwrapping them keeps
 * formatting at most one deep per mark. One pass, no recursion.
 */
function unwrapRepeatedMarks(root: DocumentFragment): void {
  const open = new Map<string, number>();
  const repeated: Element[] = [];
  const stack: Array<{ el: Element; leaving: boolean }> = [];
  for (
    let child = root.lastElementChild;
    child;
    child = child.previousElementSibling
  )
    stack.push({ el: child, leaving: false });
  while (stack.length > 0) {
    const { el, leaving } = stack.pop() as { el: Element; leaving: boolean };
    const mark = MARK_OF[el.tagName];
    if (leaving) {
      if (mark) open.set(mark, (open.get(mark) ?? 1) - 1);
      continue;
    }
    if (mark) {
      if ((open.get(mark) ?? 0) > 0) repeated.push(el);
      open.set(mark, (open.get(mark) ?? 0) + 1);
    }
    stack.push({ el, leaving: true });
    for (
      let child = el.lastElementChild;
      child;
      child = child.previousElementSibling
    )
      stack.push({ el: child, leaving: false });
  }
  for (const el of repeated) el.replaceWith(...el.childNodes);
}

/** Table cells get no width from import (see the marker above). */
function clearWidths(node: JSONContent): void {
  if (node.attrs && "colwidth" in node.attrs) node.attrs.colwidth = null;
  for (const child of node.content ?? []) clearWidths(child);
}
