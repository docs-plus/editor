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

// File operations (P2.8b).
/** Files one import job may list (onboarding §4.5: 10,000 entries per import). */
export const MAX_IMPORT_FILES = 10_000;
/** An entry's path inside an import (a manifest path, `lib/import/manifest.ts`). */
export const MAX_IMPORT_PATH_LENGTH = 1024;
/** A plain-text file (onboarding §4.5: 5 MiB per text file). */
export const MAX_IMPORT_TEXT_BYTES = 5 * 1024 * 1024;
/**
 * A Markdown file: lower, because Tiptap's Markdown tokenizers are
 * quadratic on some inputs (`MAX_MARKDOWN_FILE_BYTES` in `lib/import`).
 */
export const MAX_IMPORT_MARKDOWN_BYTES = 1024 * 1024;
/** A `.tinydoc` file, and an imported document's state (the import guard's cap). */
export const MAX_IMPORT_STATE_BYTES = 64 * 1024 * 1024;
/** A file name main shows or suggests (one path component). */
export const MAX_FILE_NAME_LENGTH = 255;
/** Tags an imported document may bring (`MAX_TAGS_PER_DOC`). */
export const MAX_IMPORT_TAGS = 20;
/** An export's bytes (`dialog.export`). */
export const MAX_EXPORT_BYTES = 64 * 1024 * 1024;
/** Inline images a Markdown export sends with its text (P2.8+). */
export const MAX_EXPORT_IMAGES = 500;
/**
 * A single-file export with its images (`.tinydoc`, Web Page, Share…):
 * the document state plus every image, at most the import cap, so every
 * export can be imported again (P2.8+). Markdown writes images as files
 * one at a time and has no total cap.
 */
export const MAX_EXPORT_TOTAL_BYTES = MAX_IMPORT_STATE_BYTES;
/** Link rows and heading rows per document in `derive.put` (offline revision §4.3). */
export const MAX_DERIVED_ROWS = 5000;
/** A derived heading or link text, and a `data-toc-id` (§4.3 step 2). */
export const MAX_DERIVED_TEXT = 160;
/** A derived link's surrounding text (§4.3 step 2). */
export const MAX_DERIVED_CONTEXT = 240;
/** Ids the derive queue skips (`MAX_FAILED` in `lib/links/derive-queue.ts`). */
export const MAX_DERIVE_SKIP = 500;
/** An error code a window reports back (`doc.renamed`); main keeps only known codes. */
export const MAX_ERROR_CODE_LENGTH = 40;
/**
 * The derive queue's own share of the storage worker (`derive.*`, LK4a),
 * apart from a window's library budget: calls and measured milliseconds
 * per {@link DERIVE_BUDGET_WINDOW_MS}. A drain spends at most this much of
 * the worker's time; the renderer waits and retries a `rate_limited`.
 */
export const DERIVE_BUDGET_UNITS = 2_000;
export const DERIVE_BUDGET_TIME_MS = 3_000;
export const DERIVE_BUDGET_WINDOW_MS = 10_000;
/** A derive call (a load of a whole document, up to the 32 MiB cap, or a write) that runs longer fails. */
export const DERIVE_CALL_TIMEOUT_MS = 30_000;
/** The window running the queue loses it after this long without a call, if another window asks. */
export const DERIVE_LEASE_IDLE_MS = 15_000;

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
/** Hashes in one `share.fetchAssets` (P4.4d): the server's `missing` batch. */
export const MAX_SHARE_FETCH_HASHES = 500;

// The update feed (P3.3).
/** The feed URL a build or a test may set. */
export const MAX_UPDATE_FEED_URL_LENGTH = 512;
/** A channel manifest (`latest-linux.yml`); real ones are about 1 KiB. */
export const MAX_UPDATE_MANIFEST_BYTES = 256 * 1024;
/** A manifest's detached signature envelope (`latest-linux.yml.sig`). */
export const MAX_UPDATE_SIGNATURE_BYTES = 4 * 1024;
// ── Identity (P4.0; preferences design §5.12, F2). Mirrors
// `lib/user-identity.ts`; main re-validates with the F2 rules.

/** A display name, in UTF-16 code units (`NAME_MAX_CODE_UNITS`). */
export const MAX_IDENTITY_NAME_LENGTH = 320;
/** A caret colour: `#rrggbb`, one of `CARET_COLORS`. */
export const MAX_IDENTITY_COLOR_LENGTH = 7;

/** A version's name (P4.8; mirrors the engine's `MAX_VERSION_LABEL`). */
export const MAX_VERSION_LABEL = 100;

// ── Sharing (P4.4a). Mirrors `CLIENT_SCHEMA` in `lib/schema-version.ts`
// (a unit test compares them): the schema `POST /api/shares` declares.
export const SHARE_CLIENT_SCHEMA = 3;
