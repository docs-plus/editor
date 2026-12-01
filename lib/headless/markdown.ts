import type { JSONContent } from "@tiptap/core";
import { MarkdownManager } from "@tiptap/markdown";
import type { Node as PMNode } from "@tiptap/pm/model";

import { createLinearMarked } from "@/extensions/markdown-linear";

import { escapeHighlightSyntax } from "./markdown-render";
import { buildHeadlessSchemaExtensions } from "./schema-extensions";

let manager: MarkdownManager | null = null;
let importManager: MarkdownManager | null = null;

/**
 * One Markdown manager over the headless extensions, with its own `marked`
 * instance (the module-wide default would collect every caller's
 * tokenizers). The manager keeps no per-call state between `parse` calls.
 */
export function getMarkdownManager(): MarkdownManager {
  if (!manager) {
    manager = new MarkdownManager({
      marked: createLinearMarked(),
      extensions: buildHeadlessSchemaExtensions(),
    });
    escapeHighlightSyntax(manager);
  }
  return manager;
}

/**
 * The manager Markdown import parses with: the same schema, but relative
 * links stay the text they were written as (search-linking §4.9). Paste
 * (`lib/markdown/paste-worker.ts`) keeps `getMarkdownManager`.
 */
function getImportMarkdownManager(): MarkdownManager {
  if (!importManager) {
    importManager = new MarkdownManager({
      marked: createLinearMarked(),
      extensions: buildHeadlessSchemaExtensions({ importing: true }),
    });
    escapeHighlightSyntax(importManager);
  }
  return importManager;
}

/** Markdown for a document, with no front matter. */
export function serializeMarkdownBody(doc: PMNode | JSONContent): string {
  const json = "toJSON" in doc ? (doc.toJSON() as JSONContent) : doc;
  return getMarkdownManager().serialize(json);
}

/**
 * ProseMirror JSON for a Markdown body. Raw HTML (`<u>`, `<sup>`, `<sub>`)
 * becomes formatting only where a `DOMParser` exists (the renderer); in a
 * worker it stays literal text, and the import path hands it to the
 * renderer (onboarding design §4.6).
 */
export function parseMarkdownBody(markdown: string): JSONContent {
  return getMarkdownManager().parse(markdown);
}

/** `parseMarkdownBody` for an imported file: relative links kept (§4.9). */
export function parseImportedMarkdownBody(markdown: string): JSONContent {
  return getImportMarkdownManager().parse(markdown);
}
