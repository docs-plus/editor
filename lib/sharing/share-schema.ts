/**
 * The schema floor for share documents (plan §6): every client of a share
 * knows `asset:` refs (`CLIENT_SCHEMA` 3) from day one. Fixed, so a
 * constant, not a setting. Pure: the server (`share-config`) and the `/s/`
 * view (its fallback when `/api/info` can't be read) share it.
 */
export const SHARE_SCHEMA_FLOOR = 3;
