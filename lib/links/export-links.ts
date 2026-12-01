/**
 * Document links in exports (search-linking §4.7, LK5). Pure functions over
 * the document's JSON, so the desktop and web exports share them:
 *
 * - **Single document** (Markdown, HTML, print, Copy as Markdown):
 *   `prepareForMarkdown` (`lib/headless/markdown-render.ts`) keeps each
 *   document link's text, and makes `here#` links `#slug`.
 * - **Export all** (desktop Export All…, web W7): `relinkForExportAll`
 *   points each document link at the exported file, with a GitHub-style
 *   slug of the target heading (`#travel`, `-1`, `-2` for duplicates);
 *   targets not in the export (trashed, templates) become plain text, and
 *   `here#` links become `#slug`.
 * - `.tinydoc` and the backup mirror keep hrefs unchanged (no call here).
 */
import type { JSONContent } from "@tiptap/core";

import { parseDocLink } from "@/lib/links/doc-link";
import { isOurScheme } from "@/lib/links/scheme";
import { headingSlugs } from "@/lib/links/slugs";

/** A heading as the outline or `doc_headings` has it. */
export interface ExportHeading {
  readonly tocId: string;
  readonly text: string;
}

/** One exported document: its file and its headings, for slugs. */
export interface ExportedFile {
  /** Relative to the export's root, with "/" separators: `Finance/Q4.md`. */
  readonly path: string;
  readonly headings: readonly ExportHeading[];
}

export interface ExportAllContext {
  /** Every exported document by `link_key`. */
  readonly files: ReadonlyMap<string, ExportedFile>;
  /** The document being written. */
  readonly source: ExportedFile;
}

const HYPERLINK = "hyperlink";

export { headingSlugs, slugify } from "@/lib/links/slugs";

/** `to` relative to the folder `from` sits in, each segment URL-encoded. */
export function relativePath(from: string, to: string): string {
  const fromDirs = from.split("/").slice(0, -1);
  const toParts = to.split("/");
  let common = 0;
  while (
    common < fromDirs.length &&
    common < toParts.length - 1 &&
    fromDirs[common] === toParts[common]
  ) {
    common += 1;
  }
  return (
    [...fromDirs.slice(common).map(() => ".."), ...toParts.slice(common)]
      // `(` and `)` too: Markdown ends a link destination at `)`.
      .map((part) =>
        part === ".."
          ? part
          : encodeURIComponent(part).replace(
              /[()]/g,
              (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
            ),
      )
      .join("/")
  );
}

/**
 * The document with each text node's hyperlink mark replaced by `relink`'s
 * answer: a new href, or null to drop the mark and keep the text. Nodes
 * without a change keep their identity.
 */
function mapLinks(
  node: JSONContent,
  relink: (href: string) => string | null | undefined,
): JSONContent {
  if (node.type === "text" && node.marks?.length) {
    let changed = false;
    const marks = [];
    for (const mark of node.marks) {
      const href = mark.type === HYPERLINK ? mark.attrs?.href : undefined;
      const next = typeof href === "string" ? relink(href) : undefined;
      if (next === undefined || next === href) {
        marks.push(mark);
        continue;
      }
      changed = true;
      if (next !== null)
        marks.push({ ...mark, attrs: { ...mark.attrs, href: next } });
    }
    if (!changed) return node;
    const { marks: _old, ...rest } = node;
    return marks.length > 0 ? { ...rest, marks } : rest;
  }
  if (!node.content) return node;
  let changed = false;
  const content = node.content.map((child) => {
    const next = mapLinks(child, relink);
    if (next !== child) changed = true;
    return next;
  });
  return changed ? { ...node, content } : node;
}

/** Export all: document links point at the exported files. */
export function relinkForExportAll(
  doc: JSONContent,
  context: ExportAllContext,
): JSONContent {
  const slugCache = new Map<string, Map<string, string>>();
  const slugsOf = (file: ExportedFile) => {
    let slugs = slugCache.get(file.path);
    if (!slugs) {
      slugs = headingSlugs(file.headings);
      slugCache.set(file.path, slugs);
    }
    return slugs;
  };
  return mapLinks(doc, (href) => {
    if (!isOurScheme(href)) return undefined;
    const link = parseDocLink(href);
    if (!link) return null;
    if (link.kind === "here") {
      const slug = slugsOf(context.source).get(link.tocId);
      return slug ? `#${slug}` : null;
    }
    const target = context.files.get(link.key);
    if (!target) return null;
    const file =
      target.path === context.source.path
        ? ""
        : relativePath(context.source.path, target.path);
    const slug = link.tocId ? slugsOf(target).get(link.tocId) : undefined;
    if (!file && !slug) return relativePath(context.source.path, target.path);
    return slug ? `${file}#${slug}` : file;
  });
}
