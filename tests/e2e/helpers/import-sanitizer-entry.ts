/**
 * The bundle `import-sanitizer.spec.ts` loads into a blank page: the
 * import sanitiser and the schema parse, on `window.__import`.
 */
import {
  fragmentCost,
  fragmentTooLarge,
  handOffHtml,
  sliceTable,
} from "@/lib/import/html-handoff";
import {
  MAX_HTML_ELEMENT_ATTRIBUTES,
  MAX_HTML_FRAGMENT_CHARS,
  MAX_HTML_FRAGMENT_DEPTH,
  MAX_HTML_FRAGMENT_ITEMS,
  MAX_HTML_PARSED_ITEMS,
} from "@/lib/import/manifest";
import { applyImportMarks } from "@/lib/import/markdown-prepass";
import { htmlToBlocks, sanitizeImportHtml } from "@/lib/import/sanitize-html";

(window as unknown as { __import: unknown }).__import = {
  caps: {
    chars: MAX_HTML_FRAGMENT_CHARS,
    items: MAX_HTML_FRAGMENT_ITEMS,
    attributes: MAX_HTML_ELEMENT_ATTRIBUTES,
    depth: MAX_HTML_FRAGMENT_DEPTH,
    parsed: MAX_HTML_PARSED_ITEMS,
  },
  sanitize: (html: string) => sanitizeImportHtml(html),
  cost: (html: string) => fragmentCost(html),
  tooLarge: (html: string) => fragmentTooLarge(html),
  slice: (html: string) => sliceTable(html),
  // The fragments a Markdown file hands over, or null when it is refused.
  handOff: (markdown: string) => {
    try {
      return handOffHtml(markdown).html;
    } catch {
      return null;
    }
  },
  // As `finishDraft` runs them: the splice, then the marks.
  blocks: (html: string) =>
    JSON.stringify(
      applyImportMarks({ type: "doc", content: htmlToBlocks(html) }).content,
    ),
};
