/**
 * Quick Open matching (UX §4.3, search-linking §3.1–3.3, §8, D24): metadata
 * only, never body text. Every query term must match the title, a tag or a
 * folder on the document's path; title matches rank first, word prefixes
 * before substrings, and ties go to the most recently opened. Operators
 * (`tag:`, `in:`, `in:trash`; `lib/search/query.ts`) narrow the results;
 * operators alone list the matches newest-modified first. Trash joins with
 * `in:trash`, or when nothing else matches the words.
 */
import { folderPath, indexFolders } from "@/lib/library/folder-rules";
import { entryTitle, nameCollator } from "@/lib/library/tree-rows";
import type {
  DocumentEntry,
  FolderEntry,
  TagEntry,
} from "@/lib/platform/document-index";
import { findTerm, sourceRanges, type TermHit } from "@/lib/search/match";
import {
  type NormalizedText,
  normalizeWithOffsets,
} from "@/lib/search/normalize";
import {
  compileQuery,
  type ParsedQuery,
  parseQuery,
  type QueryOperator,
} from "@/lib/search/query";

export type Range = [start: number, end: number];

export interface QuickOpenResult {
  readonly id: string;
  /** As shown: "Untitled" for a blank title. */
  readonly title: string;
  /** Matched parts of `title`, for bold. */
  readonly titleRanges: readonly Range[];
  /** Folder names from the root; empty at the Library root. */
  readonly path: readonly string[];
  /** Matched parts of each `path` name. */
  readonly pathRanges: readonly (readonly Range[])[];
  /** A term matched only a folder name. */
  readonly matchedFolder: boolean;
  /** The first tag a term matched, with the match, for the row. */
  readonly tag: {
    readonly name: string;
    readonly ranges: readonly Range[];
  } | null;
  /** In the Trash: the row says so in the path column (§8). */
  readonly inTrash: boolean;
  readonly openedAt: number;
}

export interface QuickOpenLibrary {
  readonly items: readonly DocumentEntry[];
  readonly folders: readonly FolderEntry[];
  readonly tags?: readonly TagEntry[];
  /** Documents in the Trash (`LibraryIndexSnapshot.trashed`). */
  readonly trashed?: readonly DocumentEntry[];
}

interface Candidate extends QuickOpenResult {
  readonly tier: number;
  readonly modifiedAt: number;
}

export const QUICK_OPEN_LIMIT = 50;
export const QUICK_OPEN_RECENT = 8;

// Entries and folders are replaced on every change: caches by object stay right.
const normalizedText = new WeakMap<object, NormalizedText>();
function normalizedOf(owner: object, text: string): NormalizedText {
  let normalized = normalizedText.get(owner);
  if (!normalized) {
    normalized = normalizeWithOffsets(text);
    normalizedText.set(owner, normalized);
  }
  return normalized;
}

function byRecency(a: QuickOpenResult, b: QuickOpenResult): number {
  return b.openedAt - a.openedAt || nameCollator.compare(a.title, b.title);
}

function byModified(a: Candidate, b: Candidate): number {
  return b.modifiedAt - a.modifiedAt || nameCollator.compare(a.title, b.title);
}

/** The better of two hits: a word prefix beats a substring. */
function better<T extends { hit: TermHit }>(found: T | null, next: T): T {
  return !found || (next.hit.prefix && !found.hit.prefix) ? next : found;
}

/**
 * Quick Open's query: the chips as they are, never re-parsed from text, so
 * a tag `5" screws` or a folder "A/B" stays whole, plus the typed words and
 * any operator still in them.
 */
export function quickOpenQuery(
  chips: readonly QueryOperator[],
  words: string,
): ParsedQuery {
  const parsed = parseQuery(words);
  return { ...parsed, operators: [...chips, ...parsed.operators] };
}

export function searchDocuments(
  library: QuickOpenLibrary,
  query: string | ParsedQuery,
  options: { limit?: number } = {},
): QuickOpenResult[] {
  const compiled = compileQuery(query);
  const folders = indexFolders(library.folders);
  const tagsById = new Map((library.tags ?? []).map((tag) => [tag.id, tag]));
  const paths = new Map<string | null, FolderEntry[]>();
  const pathOf = (id: string | null) => {
    let path = paths.get(id);
    if (!path) {
      path = folderPath(folders, id);
      paths.set(id, path);
    }
    return path;
  };
  const tagsOf = (item: DocumentEntry) =>
    (item.tagIds ?? [])
      .map((id) => tagsById.get(id))
      .filter((tag): tag is TagEntry => tag !== undefined);

  const match = (item: DocumentEntry, inTrash: boolean): Candidate | null => {
    const path = pathOf(item.folderId ?? null);
    const tags = tagsOf(item);
    if (
      compiled.narrowed &&
      !compiled.accepts(
        tags.map((tag) => normalizedOf(tag, tag.name).text),
        path.map((folder) => normalizedOf(folder, folder.name).text),
      )
    ) {
      return null;
    }
    const title = entryTitle(item);
    const normalizedTitle = normalizedOf(item, title);
    const titleHits: TermHit[] = [];
    const folderHits: TermHit[][] = path.map(() => []);
    const tagHits = new Map<TagEntry, TermHit[]>();
    let tier = 0;
    for (const term of compiled.terms) {
      const inTitle = findTerm(term, normalizedTitle.text);
      if (inTitle) {
        titleHits.push(inTitle);
        tier = Math.max(tier, inTitle.prefix ? 0 : 1);
        continue;
      }
      let inTag: { tag: TagEntry; hit: TermHit } | null = null;
      for (const tag of tags) {
        const hit = findTerm(term, normalizedOf(tag, tag.name).text);
        if (hit) inTag = better(inTag, { tag, hit });
      }
      let inFolder: { at: number; hit: TermHit } | null = null;
      for (let at = 0; at < path.length; at++) {
        const hit = findTerm(term, normalizedOf(path[at], path[at].name).text);
        if (hit) inFolder = better(inFolder, { at, hit });
      }
      // A tag wins a tie with a folder: it is the document's own.
      if (inTag && (!inFolder || inTag.hit.prefix || !inFolder.hit.prefix)) {
        tagHits.set(inTag.tag, [...(tagHits.get(inTag.tag) ?? []), inTag.hit]);
        tier = Math.max(tier, inTag.hit.prefix ? 2 : 3);
      } else if (inFolder) {
        folderHits[inFolder.at].push(inFolder.hit);
        tier = Math.max(tier, inFolder.hit.prefix ? 2 : 3);
      } else {
        return null;
      }
    }
    const [tagMatch] = tagHits;
    return {
      id: item.id,
      title,
      titleRanges: sourceRanges(normalizedTitle, titleHits),
      path: path.map((folder) => folder.name),
      pathRanges: path.map((folder, at) =>
        sourceRanges(normalizedOf(folder, folder.name), folderHits[at]),
      ),
      matchedFolder: folderHits.some((hits) => hits.length > 0),
      tag: tagMatch
        ? {
            name: tagMatch[0].name,
            ranges: sourceRanges(
              normalizedOf(tagMatch[0], tagMatch[0].name),
              tagMatch[1],
            ),
          }
        : null,
      inTrash,
      openedAt: item.openedAt ?? 0,
      modifiedAt: item.modifiedAt ?? item.createdAt,
      tier,
    };
  };

  const collect = (items: readonly DocumentEntry[], inTrash: boolean) =>
    items
      .map((item) => match(item, inTrash))
      .filter((result): result is Candidate => result !== null);

  const onlyFilters = compiled.terms.length === 0;
  if (onlyFilters && !compiled.narrowed && !compiled.includeTrash) {
    return recent(library.items, collect, options.limit);
  }

  let results = collect(library.items, false);
  if (compiled.includeTrash) {
    results.push(...collect(library.trashed ?? [], true));
  } else if (results.length === 0 && !onlyFilters) {
    // A trashed document still shows when nothing else matches (§3.1).
    results = collect(library.trashed ?? [], true);
  }
  return results
    .sort(
      onlyFilters ? byModified : (a, b) => a.tier - b.tier || byRecency(a, b),
    )
    .slice(0, options.limit ?? QUICK_OPEN_LIMIT)
    .map(({ tier: _tier, modifiedAt: _modifiedAt, ...result }) => result);
}

/** Empty query: the most recently opened. */
function recent(
  items: readonly DocumentEntry[],
  collect: (items: readonly DocumentEntry[], inTrash: boolean) => Candidate[],
  limit = QUICK_OPEN_RECENT,
): QuickOpenResult[] {
  return collect(
    items.filter((item) => item.openedAt !== undefined),
    false,
  )
    .sort(byRecency)
    .slice(0, limit)
    .map(({ tier: _tier, modifiedAt: _modifiedAt, ...result }) => result);
}
