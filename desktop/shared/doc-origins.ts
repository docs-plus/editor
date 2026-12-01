/**
 * The stored update origins, mirrored from `UPDATE_ORIGINS` in
 * `lib/platform/doc-store.ts` (this folder imports nothing outside itself;
 * a unit test keeps the two lists equal).
 */
export const UPDATE_ORIGINS_MIRROR = [
  "local",
  "migration",
  "remote",
  "restore",
] as const;

/**
 * The origins a renderer may append (SEC-011). `local-session` produces
 * exactly these: `"local"` for edits and `"migration"` for the open hook's
 * forward migrations, which run in the renderer before the editor binds
 * (architecture §5.1), and `"remote"` for a live document's server updates.
 * `"restore"` is written by main and the worker only, on closed documents.
 *
 * Every origin a renderer sends is an advisory label: it says where the
 * bytes came from, for the Modified date and diagnostics, and never
 * authorises anything or relaxes a check (the holder check, the size cap
 * and the schema rules apply the same to all). Main stores a `remote`
 * batch for a document without a share as `local`.
 */
export const RENDERER_ORIGINS = ["local", "migration", "remote"] as const;
