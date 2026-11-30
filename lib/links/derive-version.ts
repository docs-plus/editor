/**
 * Versions everything derived from content (offline data-model revision
 * §4.5): a library whose stored `meta.derive_version` differs re-derives
 * every document. Bump it whenever `deriveDocument`'s output
 * (`extract-links.ts`), or the title or snippet of `lib/headless/derive.ts`,
 * changes for the same content.
 *
 * Its own module, so the storage worker reads it without the extractors.
 */
export const DERIVE_VERSION = 1;
