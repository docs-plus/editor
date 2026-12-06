/**
 * `PURGE_KEEP_DOCUMENTS`: exact document names the retention purge never
 * deletes or tombstones (the showcase, which nobody edits). Exact names
 * only, no prefixes or patterns, so a visitor can't dodge retention by
 * choosing a name.
 */
import { isValidUserDocumentId } from "@/lib/security/doc-id-validator";

/** At most this many names are kept; the rest are ignored and reported. */
export const PURGE_KEEP_MAX = 64;

export interface PurgeKeepList {
  names: ReadonlySet<string>;
  /** Entries that aren't valid user document names, cut to 80 characters for the log. */
  invalid: string[];
  /** Valid entries past {@link PURGE_KEEP_MAX}. */
  overLimit: string[];
}

export const EMPTY_KEEP: ReadonlySet<string> = new Set();

/**
 * Comma-separated names, trimmed; empty entries and duplicates are dropped.
 * A name must be a valid user document id (system documents are kept
 * anyway, and reserved names are refused).
 */
export function parsePurgeKeepDocuments(
  raw: string | undefined,
): PurgeKeepList {
  const names = new Set<string>();
  const invalid: string[] = [];
  const overLimit: string[] = [];
  for (const entry of (raw ?? "").split(",")) {
    const name = entry.trim();
    if (!name || names.has(name)) continue;
    if (!isValidUserDocumentId(name)) invalid.push(name.slice(0, 80));
    else if (names.size >= PURGE_KEEP_MAX) overLimit.push(name);
    else names.add(name);
  }
  return { names, invalid, overLimit };
}
