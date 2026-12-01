/**
 * "Link imported notes" (search-linking §4.9, LK5): the pure rewrite. An
 * import keeps `[[wikilinks]]` and `[text](Other.md)` as they were written
 * and records each file's relative path (`import_sources`); this turns
 * them into document links once every imported document has its
 * `link_key` and its headings their ids. One document at a time, never a
 * template, as a forward edit outside undo (the caller's transaction).
 *
 * | Source | Becomes |
 * |---|---|
 * | `[[Note]]`, `[[Folder/Note]]` | a link to it, text "Note"; an ambiguous basename goes to the shortest path |
 * | `[[Note\|Alias]]` | a link with the text "Alias" |
 * | `[[Note#Heading]]`, `[[Note#H1#H2]]` | a heading link (found by text, case- and accent-insensitive), else a document link |
 * | `[[#Heading]]` | `tinydocy:here#<id>` |
 * | `[[Note#^block]]` | a document link; counted as a block |
 * | `![[Note]]` | a document link; counted as an embed |
 * | `[text](Other%20note.md)`, `[text](./Other.md#heading)` | the same, by relative path (and heading slug) |
 * | anything not in the import | kept as written, counted |
 *
 * Wikilinks in inline code and code blocks are never rewritten. Image
 * embeds (`![[image.png]]`) are the importer's, not links: left alone.
 */
import type { JSONContent } from "@tiptap/core";

import { docHref, hereHref } from "@/lib/links/doc-link";
import { headingSlugs } from "@/lib/links/export-links";
import { normalizeSearchText } from "@/lib/search/normalize";

export interface ImportedHeading {
  readonly tocId: string;
  readonly text: string;
}

/** One document of the import (an `import_sources` row and its doc). */
export interface ImportedNote {
  readonly docId: string;
  readonly linkKey: string;
  /** Relative to the imported folder, "/" separated: `Work/Q4 budget.md`. */
  readonly relativePath: string;
  /** Its headings in order, title first, with their ids. */
  readonly headings: readonly ImportedHeading[];
}

export interface ImportLinkCounts {
  /** Links between notes that were found (wikilinks and `.md` links). */
  total: number;
  /** Of those, now document links. */
  linked: number;
  /** Kept as text: their target wasn't imported. */
  notImported: number;
  /** `#^block` links now pointing at their notes. */
  blocks: number;
  /** `![[Note]]` embeds now links. */
  embeds: number;
}

export const emptyCounts = (): ImportLinkCounts => ({
  total: 0,
  linked: 0,
  notImported: 0,
  blocks: 0,
  embeds: 0,
});

/** Lower-cased path without ".md", "/" separated. */
const pathKey = (path: string) =>
  path.replace(/\\/g, "/").replace(/\.md$/i, "").toLowerCase();
const baseOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** Finds an imported note by a wikilink target or a relative `.md` path. */
export class NoteMap {
  private readonly byPath = new Map<string, ImportedNote>();
  private readonly byBase = new Map<string, ImportedNote[]>();

  constructor(notes: readonly ImportedNote[]) {
    for (const note of notes) {
      const key = pathKey(note.relativePath);
      this.byPath.set(key, note);
      const base = baseOf(key);
      const list = this.byBase.get(base) ?? [];
      list.push(note);
      this.byBase.set(base, list);
    }
    // Obsidian resolves an ambiguous basename to the shortest path.
    for (const list of this.byBase.values()) {
      list.sort(
        (a, b) =>
          a.relativePath.length - b.relativePath.length ||
          a.relativePath.localeCompare(b.relativePath),
      );
    }
  }

  /** `[[Note]]` or `[[Folder/Note]]`: the path's tail, else the basename. */
  wikilink(target: string): ImportedNote | null {
    const key = pathKey(target.trim());
    if (!key) return null;
    if (key.includes("/")) {
      for (const [path, note] of this.byPath) {
        if (path === key || path.endsWith(`/${key}`)) return note;
      }
      return null;
    }
    return this.byBase.get(key)?.[0] ?? null;
  }

  /** A Markdown link's path, relative to the linking note's folder. */
  relative(from: string, href: string): ImportedNote | null {
    let decoded: string;
    try {
      decoded = decodeURIComponent(href);
    } catch {
      return null;
    }
    const parts = from.replace(/\\/g, "/").split("/").slice(0, -1);
    for (const part of decoded.split("/")) {
      if (part === "..") {
        // Above the imported folder: not one of its notes.
        if (parts.length === 0) return null;
        parts.pop();
      } else if (part && part !== ".") parts.push(part);
    }
    return this.byPath.get(pathKey(parts.join("/"))) ?? null;
  }
}

const textKey = (text: string) => normalizeSearchText(text).trim();

/** The heading whose text matches `wanted`, case- and accent-insensitive. */
function headingByText(
  headings: readonly ImportedHeading[],
  wanted: string,
): ImportedHeading | null {
  const key = textKey(wanted);
  return headings.find((heading) => textKey(heading.text) === key) ?? null;
}

/** A Markdown anchor: a heading's GitHub-style slug, or its text. */
function headingByAnchor(
  headings: readonly ImportedHeading[],
  anchor: string,
): ImportedHeading | null {
  let decoded = anchor;
  try {
    decoded = decodeURIComponent(anchor);
  } catch {
    // Keep it as written.
  }
  const slugs = headingSlugs(headings);
  const wanted = decoded.toLowerCase();
  return (
    headings.find((heading) => slugs.get(heading.tocId) === wanted) ??
    headingByText(headings, decoded.replace(/-/g, " "))
  );
}

/** What one match became: a link, or null to keep the text. */
interface Replacement {
  readonly text: string;
  readonly href: string;
}

/**
 * `!?[[target|alias]]` and `[text](path.md#anchor)`. A target holds no
 * "[", "]" or line break; a Markdown path holds no space or ")".
 */
const LINK_SOURCE =
  /(!?)\[\[([^[\]\n|]+)(?:\|([^[\]\n]+))?\]\]|\[([^[\]\n]+)\]\(([^()\s]+?\.md)(#[^()\s]*)?\)/gi;

export interface LinkImportContext {
  readonly notes: NoteMap;
  /** The note being rewritten. */
  readonly self: ImportedNote;
}

function resolveWikilink(
  embed: boolean,
  target: string,
  alias: string | undefined,
  context: LinkImportContext,
  counts: ImportLinkCounts,
): Replacement | null {
  const [notePart, ...rest] = target.split("#");
  const anchor = rest.filter(Boolean);
  const block = anchor.at(-1)?.startsWith("^") ?? false;
  const heading = block ? undefined : anchor.at(-1);
  // `[[#Heading]]`: a heading of this note.
  if (!notePart.trim()) {
    const found = heading
      ? headingByText(context.self.headings.slice(1), heading)
      : null;
    if (!found) return null;
    return { href: hereHref(found.tocId), text: alias ?? found.text };
  }
  const note = context.notes.wikilink(notePart);
  if (!note) return null;
  const found = heading ? headingByText(note.headings.slice(1), heading) : null;
  if (block) counts.blocks += 1;
  if (embed) counts.embeds += 1;
  const name = baseOf(notePart.trim().replace(/\.md$/i, ""));
  return {
    href: docHref(note.linkKey, found?.tocId),
    text: alias ?? (found ? `${name} › ${found.text}` : name),
  };
}

function resolveMarkdownLink(
  text: string,
  path: string,
  anchor: string | undefined,
  context: LinkImportContext,
): Replacement | null {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path) || path.startsWith("/")) return null;
  const note = context.notes.relative(context.self.relativePath, path);
  if (!note) return null;
  const found =
    anchor && anchor.length > 1
      ? headingByAnchor(note.headings.slice(1), anchor.slice(1))
      : null;
  return { href: docHref(note.linkKey, found?.tocId), text };
}

/** A relative `.md` href, as an importer that kept Markdown links leaves it. */
const RELATIVE_MD = /^([^:?#\s]+?\.md)(#.*)?$/i;

/** Text already linked to a relative `.md` file: the same resolution. */
function relinkMark(
  node: JSONContent,
  mark: NonNullable<JSONContent["marks"]>[number],
  context: LinkImportContext,
  counts: ImportLinkCounts,
): JSONContent[] | null {
  const href = typeof mark.attrs?.href === "string" ? mark.attrs.href : "";
  const match = RELATIVE_MD.exec(href);
  if (!match || href.startsWith("/")) return null;
  counts.total += 1;
  const found = resolveMarkdownLink(
    node.text ?? "",
    match[1],
    match[2],
    context,
  );
  if (!found) {
    counts.notImported += 1;
    return null;
  }
  counts.linked += 1;
  return [
    {
      ...node,
      marks: (node.marks ?? []).map((each) =>
        each === mark
          ? { ...each, attrs: { ...each.attrs, href: found.href } }
          : each,
      ),
    },
  ];
}

const isCode = (node: JSONContent) =>
  node.marks?.some(
    (mark) => mark.type === "inlineCode" || mark.type === "code",
  );

/** One text node, split around the links it holds. */
function rewriteText(
  node: JSONContent,
  context: LinkImportContext,
  counts: ImportLinkCounts,
): JSONContent[] | null {
  const text = node.text ?? "";
  if (isCode(node)) return null;
  const linkMark = node.marks?.find((mark) => mark.type === "hyperlink");
  if (linkMark) return relinkMark(node, linkMark, context, counts);
  if (!text.includes("[")) return null;
  const out: JSONContent[] = [];
  let at = 0;
  let changed = false;
  for (const match of text.matchAll(LINK_SOURCE)) {
    const [whole, bang, target, alias, mdText, mdPath, mdAnchor] = match;
    // An image embed is the importer's, not a link between notes.
    if (
      target &&
      bang &&
      /\.(png|jpe?g|gif|webp|svg|avif|pdf)$/i.test(target)
    ) {
      continue;
    }
    counts.total += 1;
    const replacement = target
      ? resolveWikilink(Boolean(bang), target, alias?.trim(), context, counts)
      : resolveMarkdownLink(mdText, mdPath, mdAnchor, context);
    if (!replacement) {
      counts.notImported += 1;
      continue;
    }
    counts.linked += 1;
    const start = match.index ?? 0;
    if (start > at) out.push({ ...node, text: text.slice(at, start) });
    out.push({
      ...node,
      text: replacement.text,
      marks: [
        ...(node.marks ?? []),
        { type: "hyperlink", attrs: { href: replacement.href } },
      ],
    });
    at = start + whole.length;
    changed = true;
  }
  if (!changed) return null;
  if (at < text.length) out.push({ ...node, text: text.slice(at) });
  return out;
}

/**
 * `doc` with its links between notes made document links, and what was
 * found. Nodes without a change keep their identity; `changed` is false
 * when nothing was rewritten.
 */
export function linkImportedNote(
  doc: JSONContent,
  context: LinkImportContext,
  counts: ImportLinkCounts = emptyCounts(),
): { doc: JSONContent; counts: ImportLinkCounts; changed: boolean } {
  const walk = (node: JSONContent): JSONContent => {
    if (node.type === "codeBlock" || !node.content) return node;
    let changed = false;
    const content: JSONContent[] = [];
    for (const child of node.content) {
      if (child.type === "text") {
        const split = rewriteText(child, context, counts);
        if (split) {
          changed = true;
          content.push(...split);
          continue;
        }
        content.push(child);
        continue;
      }
      const next = walk(child);
      if (next !== child) changed = true;
      content.push(next);
    }
    return changed ? { ...node, content } : node;
  };
  const next = walk(doc);
  return { doc: next, counts, changed: next !== doc };
}

/**
 * The result sheet's lines (search-linking §8; onboarding §5.2's shared
 * strings), in order; empty clauses are left out.
 */
export function linkImportSummary(counts: ImportLinkCounts): string[] {
  const lines = [
    `Linked ${counts.linked} of ${counts.total} ${counts.total === 1 ? "link" : "links"} between notes.`,
  ];
  if (counts.notImported > 0) {
    lines.push(
      `${counts.notImported} ${counts.notImported === 1 ? "points to a note that wasn't" : "point to notes that weren't"} imported. They stay as text.`,
    );
  }
  if (counts.blocks > 0) {
    lines.push(
      `${counts.blocks} ${counts.blocks === 1 ? "link to a block now points to its note" : "links to blocks now point to their notes"}.`,
    );
  }
  if (counts.embeds > 0) lines.push("Embedded notes became links.");
  return lines;
}

/**
 * The import report's offer (§8): how many links between notes were kept
 * as text, with an example, before Link Imported Notes runs.
 */
export function keptAsTextLine(count: number, example: string): string {
  return `${count} ${count === 1 ? "link between notes was" : "links between notes were"} kept as text, like ${example}.`;
}
