/**
 * Writing `library.json`. The output is canonical, so the same library
 * always gives the same bytes on desktop and on the web (the LJ1 identity
 * test compares them): keys in `CARRIED_FIELDS` order (the validator
 * builds every object in that order), and every list sorted by a key
 * that is unique in a valid file, compared by UTF-16 code units, never
 * by locale or by a normalizer whose tables differ between runtimes (tags
 * sort by their raw name).
 */
import { type LibraryJson, LibraryJsonError } from "./schema";
import { validateLibraryJson } from "./validate";

function byKey<T>(key: (item: T) => string) {
  return (a: T, b: T) => {
    const ka = key(a);
    const kb = key(b);
    return ka < kb ? -1 : ka > kb ? 1 : 0;
  };
}

/** The library with every list in canonical order (a copy; the input is untouched). */
export function canonicalLibraryJson(library: LibraryJson): LibraryJson {
  return {
    ...library,
    folders: [...library.folders].sort(byKey((f) => f.id)),
    tags: [...library.tags].sort(byKey((t) => t.name)),
    docs: [...library.docs].sort(byKey((d) => d.id)).map((doc) => ({
      ...doc,
      tags: [...doc.tags].sort(byKey((name) => name)),
    })),
    blobs: [...library.blobs].sort(byKey((b) => b.hash)),
    doc_blobs: [...library.doc_blobs].sort(
      byKey((r) => `${r.doc_id}\u0000${r.hash}\u0000${r.kind}`),
    ),
  };
}

/**
 * Serializes `library` as canonical `library.json` text (two-space
 * indent, a final newline). Throws `invalid` when the library breaks a
 * rule the reader enforces: a writer never makes a file it can't read.
 */
export function writeLibraryJson(library: LibraryJson): string {
  const result = validateLibraryJson(library);
  if (!result.library)
    throw new LibraryJsonError(
      "invalid",
      "refusing to write an invalid library.json",
      result.problems,
    );
  return `${JSON.stringify(canonicalLibraryJson(result.library), null, 2)}\n`;
}
