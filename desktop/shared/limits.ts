/**
 * Caps the IPC guards enforce (desktop architecture §7). Main refuses a
 * request over a cap with `invalid_argument`; the renderer's batcher and
 * compaction stay well under them.
 */

/** A whole document's compacted state (`doc.compact`). */
export const MAX_DOC_BYTES = 64 * 1024 * 1024;
/** One merged batch of updates (`doc.append`): far above a 1 s batch. */
export const MAX_BATCH_BYTES = 16 * 1024 * 1024;
/** The title the renderer reads from the first heading (engine `MAX_TITLE_LENGTH`). */
export const MAX_TITLE_LENGTH = 200;
/** The list-view snippet (engine `MAX_SNIPPET_LENGTH`). */
export const MAX_SNIPPET_LENGTH = 300;
/** `docs.schema` values the renderer may migrate to. */
export const MAX_DOC_SCHEMA = 1_000;
/** A link the app asks main to open in the browser (`shell.openLink`). */
export const MAX_LINK_LENGTH = 4096;
/** The IPC build id the preload sends (a git SHA or "dev"). */
export const MAX_BUILD_ID_LENGTH = 64;
/** A folder or tag name the renderer sends (the engine trims and cuts it). */
export const MAX_NAME_LENGTH = 200;
/** A pin or Manual-order key (`p000001`, `m000001`, or longer after inserts). */
export const MAX_SORT_KEY_LENGTH = 256;
/**
 * Rows in one library request (a move, a renumbered folder): the size
 * the library is built for (10,000 documents, plan P2.7b). Ids in one
 * request must be distinct.
 */
export const MAX_LIBRARY_ITEMS = 10_000;
/**
 * Each window's budget of library calls (`index.*`): units per
 * {@link LIBRARY_BUDGET_WINDOW_MS}, where a call costs its row count
 * (at least 1). Two whole renumbers of a 10,000-document folder fit
 * (about 35 ms each); the costliest call, a move of 10,000 folders, takes
 * about 430 ms, so a window can hold the worker for about 1 s in 10, never
 * the 19 s one 100,000-row move took.
 */
export const LIBRARY_BUDGET_UNITS = 20_000;
export const LIBRARY_BUDGET_WINDOW_MS = 10_000;
/**
 * Each window's library work, measured: milliseconds per
 * {@link LIBRARY_BUDGET_WINDOW_MS} (`index.*`, `doc.open`, `doc.flush`).
 * A call that would start after the window spent it is refused.
 */
export const LIBRARY_BUDGET_TIME_MS = 2_000;
/**
 * Library calls a window may have queued or running; they run one at a
 * time, so at most one is ever ahead of another window's save.
 */
export const LIBRARY_MAX_PENDING = 32;
/**
 * How long one library call may run before its window's queue moves on
 * (the caller gets the retryable `library_unavailable`): a reply that
 * never comes can't stop a window's library for good.
 */
export const LIBRARY_CALL_TIMEOUT_MS = 30_000;
/** Ids in one `index.snippets` request (the rows a Preview list shows). */
export const MAX_SNIPPET_IDS = 2_000;
/** A Quick Open query sent to storage (`index.searchTitles`). */
export const MAX_QUERY_LENGTH = 200;
/** A list place key (`library`, `tag:<id>`…); the engine checks the form. */
export const MAX_PLACE_LENGTH = 80;
/** A list place's view as JSON (the engine refuses more than 1,000). */
export const MAX_VIEW_JSON_LENGTH = 1_000;
/** A folder's sort, view or group column. */
export const MAX_VIEW_COLUMN_LENGTH = 32;

// ── Images (P2.6b; image store spec §2.2). Mirrors `lib/assets/limits.ts`
// (this folder imports nothing outside itself; a unit test compares them).

/** One stored image (`MAX_ASSET_BYTES`). */
export const MAX_ASSET_BYTES = 2 * 1024 * 1024;
/** The four stored types (`ASSET_MIME_TYPES`): never SVG. */
export const ASSET_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const;
/** Hashes in one `asset.has` or `asset.recount` (a document's images). */
export const MAX_ASSET_HASHES = 10_000;
