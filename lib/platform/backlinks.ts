/**
 * `BacklinkSource`: which documents link to a document (search-linking §5,
 * SL-8; LK4's Linked from). Read from the derived `links` rows the derive
 * queue keeps for every document, opened or not (LK4a), so it never parses
 * content. Types and one constant only.
 *
 * Implementations:
 * - desktop: `RpcLibraryIndex.backlinks` (`index.linkedFrom`, the engine's
 *   `backlinks` query over `links`, `docs` and `doc_headings`, and its
 *   uncapped document count);
 * - tests and the library harness: `MemoryDocumentIndex.backlinks`.
 *
 * Freshness: a `derive.put` changes its source document, so the index's
 * change feed (`index.changed` on desktop) is the signal to read again.
 */

/** One link to the document, from one place in another document. */
export interface Backlink {
  readonly srcDocId: string;
  /** The source's current title (`docs.title`). */
  readonly srcTitle: string;
  /** The heading of the section the link sits in; null before the first. */
  readonly srcTocId: string | null;
  readonly srcHeading: string | null;
  /** The link's own text (at most 200 characters). */
  readonly text: string;
  /** Up to 160 characters around the link; never leaves the device. */
  readonly context: string;
}

/** At most this many links answer one read (the engine's cap). */
export const MAX_BACKLINKS = 2_000;

/** One read: the links (capped) and how many documents link in all. */
export interface BacklinkPage {
  /** Most recently opened source first, never-opened ones last. */
  readonly links: readonly Backlink[];
  /** Distinct live sources linking here, uncapped (never the target). */
  readonly documents: number;
  /** True when `links` was cut at {@link MAX_BACKLINKS}. */
  readonly capped: boolean;
}

export interface BacklinkSource {
  /**
   * Links to the document whose link key is `linkKey`, from live,
   * non-template documents other than itself.
   */
  backlinks(linkKey: string): Promise<BacklinkPage>;
}
