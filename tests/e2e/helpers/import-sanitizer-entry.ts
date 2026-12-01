/**
 * The bundle `import-sanitizer.spec.ts` loads into a blank page: the
 * import sanitiser and the schema parse, on `window.__import`.
 */
import { fragmentCost, fragmentTooLarge } from "@/lib/import/html-handoff";
import { applyImportMarks } from "@/lib/import/markdown-prepass";
import { htmlToBlocks, sanitizeImportHtml } from "@/lib/import/sanitize-html";

(window as unknown as { __import: unknown }).__import = {
  sanitize: (html: string) => sanitizeImportHtml(html),
  cost: (html: string) => fragmentCost(html),
  tooLarge: (html: string) => fragmentTooLarge(html),
  // As `finishDraft` runs them: the splice, then the marks.
  blocks: (html: string) =>
    JSON.stringify(
      applyImportMarks({ type: "doc", content: htmlToBlocks(html) }).content,
    ),
};
