/**
 * `BacklinkSource`: which documents link to a document (search-linking §5,
 * SL-8; LK4's Linked from). Read from the derived `links` rows the derive
 * queue keeps for every document, opened or not (LK4a), so it never parses
 * content. Types only.
 *
 * Implementations:
 * - desktop: `RpcLibraryIndex.backlinks` (`index.backlinks`, the engine's
 *   `backlinks` query over `links`, `docs` and `doc_headings`);
 * - tests and the library harness: `MemoryDocumentIndex.backlinks`.
 *
 * Freshness: a `derive.put` changes its source document, so the index's
 * change feed (`index.changed` on desktop) is the signal to read again.
 */

/** One link to the document, from one place in another document. */
export interface Backlink {
  readonly srcDocId: string;
  /** The source's title when the rows were derived. */
  readonly srcTitle: string;
  /** The heading of the section the link sits in; null before the first. */
  readonly srcTocId: string | null;
  readonly srcHeading: string | null;
  /** The link's own text (at most 200 characters). */
  readonly text: string;
  /** Up to 160 characters around the link; never leaves the device. */
  readonly context: string;
}

export interface BacklinkSource {
  /**
   * Links to the document whose link key is `linkKey`, from live,
   * non-template documents, most recently opened source first.
   */
  backlinks(linkKey: string): Promise<readonly Backlink[]>;
}
