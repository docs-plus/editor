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
/** Rows in one library request (a move, a renumbered folder). */
export const MAX_LIBRARY_ITEMS = 100_000;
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
/** Files one import dialog or Open With may hand over (single files; IM1 adds folders). */
export const MAX_IMPORT_FILES = 100;
/** A Markdown or text file (onboarding §4.5: 5 MiB per text file). */
export const MAX_IMPORT_TEXT_BYTES = 5 * 1024 * 1024;
/** A `.tinydoc` file, and an imported document's state (the import guard's cap). */
export const MAX_IMPORT_STATE_BYTES = 64 * 1024 * 1024;
/** A file name main shows or suggests (one path component). */
export const MAX_FILE_NAME_LENGTH = 255;
/** Tags an imported document may bring (`MAX_TAGS_PER_DOC`). */
export const MAX_IMPORT_TAGS = 20;
/** An export's bytes (`dialog.export`). */
export const MAX_EXPORT_BYTES = 64 * 1024 * 1024;
