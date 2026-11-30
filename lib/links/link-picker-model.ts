/**
 * What the ⌘K link picker lists (search-linking §4.2, LK2): pure, so the
 * rows, the URL test and what each pick inserts are unit tested without a
 * DOM. The picker (`link-picker.ts`) renders these rows.
 *
 * - **Documents:** the Quick Open matcher (`searchDocuments`: titles and
 *   folder names through the shared normalizer, never body text, D24) over
 *   the library snapshot. The index never lists templates, and the open
 *   document is left out: its headings are under In this document (§8).
 * - **In this document:** the open document's headings below its title,
 *   matched by the same normalizer.
 * - **The heading step** (⇥ on a document): Whole document, then that
 *   document's headings below its title.
 */
import { searchDocuments } from "@/lib/library/quick-open-search";
import { UNTITLED } from "@/lib/library/tree-rows";
import { docHref, hereHref } from "@/lib/links/doc-link";
import type { DocumentEntry, FolderEntry } from "@/lib/platform/document-index";
import {
  findTerm,
  queryTerms,
  sourceRanges,
  type TermHit,
} from "@/lib/search/match";
import { normalizeWithOffsets } from "@/lib/search/normalize";

export type Range = readonly [start: number, end: number];

/** A heading as the outline or `doc_headings` has it. */
export interface PickerHeading {
  readonly tocId: string;
  readonly text: string;
  readonly level: number;
  /** The document's title (its first block), which Whole document stands for. */
  readonly title?: boolean;
}

export type PickerRow =
  | {
      readonly kind: "doc";
      readonly docId: string;
      readonly key: string;
      readonly title: string;
      readonly ranges: readonly Range[];
      /** Folder names from the Library root down. */
      readonly path: readonly string[];
    }
  | {
      /** A heading of the open document: a `here#` link. */
      readonly kind: "here";
      readonly tocId: string;
      readonly text: string;
      readonly level: number;
      readonly ranges: readonly Range[];
    }
  | {
      /** The heading step's first row: the document itself. */
      readonly kind: "whole";
      readonly docId: string;
      readonly key: string;
      readonly title: string;
    }
  | {
      /** A heading of another document (the heading step). */
      readonly kind: "heading";
      readonly docId: string;
      readonly key: string;
      readonly title: string;
      readonly tocId: string;
      readonly text: string;
      readonly level: number;
      readonly ranges: readonly Range[];
    };

export interface PickerGroup {
  readonly id: "documents" | "here" | "headings";
  readonly label: string;
  readonly rows: readonly PickerRow[];
}

/** Rows per group: the picker is a chooser, not a list view. */
export const PICKER_GROUP_LIMIT = 8;

export interface PickerLibrary {
  readonly items: readonly DocumentEntry[];
  readonly folders: readonly FolderEntry[];
}

/** Whether `query` reads as a web address, so Enter links to it. */
export function looksLikeUrl(query: string): boolean {
  const text = query.trim();
  if (!text || /\s/.test(text)) return false;
  // A scheme ("https:", "mailto:"), a protocol-relative or a "www." start.
  if (/^[a-z][a-z0-9+.-]*:/i.test(text) || /^(\/\/|www\.)/i.test(text)) {
    return true;
  }
  // "example.com", "a.b/c", "me@example.org": a dot before a 2+ letter TLD.
  return /^[^./@][^/]*\.[a-z]{2,}(?:[/:?#].*)?$/i.test(text);
}

/** The heading's text as shown: blank headings read "Untitled". */
const headingLabel = (text: string) => text.trim() || UNTITLED;

function matchHeadings(
  headings: readonly PickerHeading[],
  query: string,
): { heading: PickerHeading; ranges: Range[] }[] {
  const terms = queryTerms(query);
  const out: { heading: PickerHeading; ranges: Range[] }[] = [];
  for (const heading of headings) {
    const label = headingLabel(heading.text);
    if (terms.length === 0) {
      out.push({ heading, ranges: [] });
      continue;
    }
    const normalized = normalizeWithOffsets(label);
    const hits: TermHit[] = [];
    let matched = true;
    for (const term of terms) {
      const hit = findTerm(term, normalized.text);
      if (!hit) {
        matched = false;
        break;
      }
      hits.push(hit);
    }
    if (matched) out.push({ heading, ranges: sourceRanges(normalized, hits) });
  }
  return out;
}

/**
 * Headings that can be linked: those with an id, less the title, which
 * Whole document stands for.
 */
export function linkableHeadings(
  headings: readonly PickerHeading[],
): PickerHeading[] {
  return headings.filter((heading) => heading.tocId && !heading.title);
}

/** Whitespace collapsed, for comparing a heading with a stored title. */
const plain = (text: string) => text.replace(/\s+/g, " ").trim();

/**
 * A closed document's headings (`doc_headings`, title first when the
 * title has an id) with the title marked. A blank title has no id and no
 * row, so the first row is the title only when its text is the
 * document's stored title; an Untitled document keeps its first section.
 */
export function markTitle(
  headings: readonly PickerHeading[],
  storedTitle: string,
): PickerHeading[] {
  const [first, ...rest] = headings;
  if (!first) return [];
  const title = plain(storedTitle);
  return [
    title !== "" && plain(first.text) === title
      ? { ...first, title: true }
      : first,
    ...rest,
  ];
}

/** The open document's top-level headings; its first block is the title. */
export function documentHeadings(doc: {
  forEach(
    f: (
      node: {
        type: { name: string };
        attrs: Record<string, unknown>;
        textContent: string;
      },
      offset: number,
      index: number,
    ) => void,
  ): void;
}): PickerHeading[] {
  const out: PickerHeading[] = [];
  doc.forEach((node, _offset, index) => {
    if (node.type.name !== "heading") return;
    out.push({
      tocId: String(node.attrs["data-toc-id"] ?? ""),
      text: node.textContent,
      level: Number(node.attrs.level ?? 1),
      title: index === 0,
    });
  });
  return out;
}

/**
 * The first step: Documents, then In this document. Groups with no rows
 * are left out. With no query, Documents lists the recently opened ones.
 */
export function pickerGroups(options: {
  library: PickerLibrary;
  query: string;
  /** The open document, never listed under Documents. */
  currentDocId: string | null;
  /** The open document's headings, title first. */
  hereHeadings: readonly PickerHeading[];
  limit?: number;
}): PickerGroup[] {
  const limit = options.limit ?? PICKER_GROUP_LIMIT;
  const keys = new Map<string, string>();
  for (const item of options.library.items) {
    if (item.linkKey && item.id !== options.currentDocId) {
      keys.set(item.id, item.linkKey);
    }
  }
  const docs: PickerRow[] = [];
  for (const result of searchDocuments(options.library, options.query, {
    limit: limit + 1,
  })) {
    const key = keys.get(result.id);
    if (!key) continue;
    docs.push({
      kind: "doc",
      docId: result.id,
      key,
      title: result.title,
      ranges: result.titleRanges,
      path: result.path,
    });
    if (docs.length === limit) break;
  }
  const here: PickerRow[] = matchHeadings(
    linkableHeadings(options.hereHeadings),
    options.query,
  )
    .slice(0, limit)
    .map(({ heading, ranges }) => ({
      kind: "here",
      tocId: heading.tocId,
      text: headingLabel(heading.text),
      level: heading.level,
      ranges,
    }));
  const groups: PickerGroup[] = [];
  if (docs.length > 0) {
    groups.push({ id: "documents", label: "Documents", rows: docs });
  }
  if (here.length > 0) {
    groups.push({ id: "here", label: "In this document", rows: here });
  }
  return groups;
}

/**
 * The heading step for `doc`: Whole document, then its headings matching
 * `query` (all of them while `headings` is null, still loading: then only
 * Whole document).
 */
export function headingStepGroup(
  doc: { docId: string; key: string; title: string },
  headings: readonly PickerHeading[] | null,
  query: string,
): PickerGroup {
  const { docId, key, title } = doc;
  const rows: PickerRow[] = [{ kind: "whole", docId, key, title }];
  for (const { heading, ranges } of matchHeadings(
    linkableHeadings(headings ?? []),
    query,
  )) {
    rows.push({
      kind: "heading",
      docId,
      key,
      title,
      tocId: heading.tocId,
      text: headingLabel(heading.text),
      level: heading.level,
      ranges,
    });
  }
  return { id: "headings", label: doc.title, rows };
}

/** What a pick links to and, without a selection, the text it inserts. */
export function linkFor(row: PickerRow): { href: string; text: string } {
  switch (row.kind) {
    case "doc":
    case "whole":
      return { href: docHref(row.key), text: row.title };
    case "here":
      return { href: hereHref(row.tocId), text: row.text };
    case "heading":
      return {
        href: docHref(row.key, row.tocId),
        text: `${row.title} › ${row.text}`,
      };
  }
}

/**
 * A folder path collapsed from its start, as Quick Open's rows show it:
 * one or two folders whole, deeper paths as "… › Parent › Folder".
 */
export function shortPath(path: readonly string[]): string {
  if (path.length <= 2) return path.join(" › ");
  return ["…", ...path.slice(-2)].join(" › ");
}
