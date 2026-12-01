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
 * (architecture §5.1), and `"remote"` for a live document's server updates
 * (main accepts it only for a document with a share). `"restore"` is
 * written by main and the worker only, on closed documents.
 */
export const RENDERER_ORIGINS = ["local", "migration", "remote"] as const;
