/** The query parameters a shareable filter link uses. */
export interface FilterUrlParams {
  /** The filter words, `|`-separated: `?filter=alpha|beta`. */
  filter: string;
  /** `and` or `or` (the default): `&mode=and`. */
  mode: string;
}

/** `?filter=…&mode=…`: shared links depend on these names. */
export const FILTER_URL_PARAMS: FilterUrlParams = {
  filter: "filter",
  mode: "mode",
};

const DELIMITER = "|";

/** A hand-typed link can hold a bare `%`; keep that slug as typed. */
function decodeSlug(slug: string): string {
  try {
    return decodeURIComponent(slug);
  } catch {
    return slug;
  }
}

/**
 * A link's words are each matched against every section, on load and again
 * on every edit, so a crafted link carrying thousands of them would stall
 * the reader's tab. Real filters are a few short words: keep the first 8
 * distinct ones, at most 64 characters each, and drop the rest.
 */
export const MAX_FILTER_WORDS = 8;
export const MAX_FILTER_WORD_LENGTH = 64;

/** Cut to the cap without splitting a surrogate pair, which cannot encode. */
function capLength(slug: string): string {
  const cut = slug.slice(0, MAX_FILTER_WORD_LENGTH);
  const last = cut.charCodeAt(MAX_FILTER_WORD_LENGTH - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

export function decodeFilterParams(
  searchString: string,
  { filter, mode: modeParam }: FilterUrlParams = FILTER_URL_PARAMS,
): { slugs: string[]; mode: "or" | "and" } | null {
  const params = new URLSearchParams(searchString);
  const raw = params.get(filter);
  if (!raw) return null;
  const slugs: string[] = [];
  for (const part of raw.split(DELIMITER)) {
    const slug = capLength(decodeSlug(part));
    if (slug && !slugs.includes(slug)) slugs.push(slug);
    if (slugs.length === MAX_FILTER_WORDS) break;
  }
  const mode = params.get(modeParam) === "and" ? "and" : "or";
  return slugs.length > 0 ? { slugs, mode } : null;
}

export function updateFilterUrl(
  slugs: string[],
  mode: "or" | "and",
  { filter, mode: modeParam }: FilterUrlParams = FILTER_URL_PARAMS,
): void {
  const url = new URL(window.location.href);
  if (slugs.length === 0) {
    url.searchParams.delete(filter);
    url.searchParams.delete(modeParam);
  } else {
    url.searchParams.set(filter, slugs.map(encodeURIComponent).join(DELIMITER));
    url.searchParams.set(modeParam, mode);
  }
  const next = url.toString();
  if (next === window.location.href) return;
  // Keeps `history.state`: the library keeps its open document there.
  history.replaceState(history.state, "", next);
}

export function readFilterUrl(names?: FilterUrlParams): {
  slugs: string[];
  mode: "or" | "and";
} | null {
  if (typeof window === "undefined") return null;
  return decodeFilterParams(window.location.search, names);
}
