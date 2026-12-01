/**
 * GitHub-style heading slugs for Markdown exports (search-linking §4.7).
 * No imports, so the Markdown writer (shared with web Download, a chunk
 * that must share no module with the editor's) and Export all use one
 * rule.
 */

/** A heading with its `data-toc-id`. */
export interface SlugHeading {
  readonly tocId: string;
  readonly text: string;
}

/**
 * GitHub's slug: lower case, punctuation dropped (letters, numbers, marks,
 * "-" and "_" kept, in any script), spaces to "-".
 */
export function slugify(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

/**
 * Each heading's slug by `tocId`, unique as github-slugger makes them: a
 * repeated slug takes the next free `-1`, `-2`…, skipping any a heading
 * already has (headings "A", "A", "A-1" give `a`, `a-1`, `a-1-1`).
 */
export function headingSlugs(
  headings: readonly SlugHeading[],
): Map<string, string> {
  const used = new Set<string>();
  const slugs = new Map<string, string>();
  for (const heading of headings) {
    const base = slugify(heading.text);
    let slug = base;
    for (let n = 1; used.has(slug); n++) slug = `${base}-${n}`;
    used.add(slug);
    if (heading.tocId && !slugs.has(heading.tocId)) {
      slugs.set(heading.tocId, slug);
    }
  }
  return slugs;
}
