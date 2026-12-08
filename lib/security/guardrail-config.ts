/**
 * A whole number from env, or `fallback` when unset, below `min`, or not
 * written as plain digits that fit exactly (up to 2^53 - 1). A suffix is
 * refused, never cut off, and a huge value never rounded: `1G` would
 * otherwise read as 1 (a 1-byte disk floor turns the disk watch off), so
 * it logs one `env_int_invalid` line and keeps the default.
 */
export function parseEnvInt(
  value: string | undefined,
  fallback: number,
  min: number,
): number {
  const raw = value?.trim();
  if (!raw) return fallback;
  const parsed = /^-?\d+$/.test(raw) ? Number.parseInt(raw, 10) : Number.NaN;
  // Not plain digits, or too large to hold exactly: refused, never rounded.
  if (!Number.isSafeInteger(parsed)) {
    console.warn(
      JSON.stringify({
        type: "config",
        event: "env_int_invalid",
        // Only the error path looks the name up.
        names: Object.keys(process.env)
          .filter((key) => process.env[key]?.trim() === raw)
          .slice(0, 5),
        value: raw.slice(0, 40),
        using: fallback,
      }),
    );
    return fallback;
  }
  if (parsed < min) return fallback;
  return parsed;
}

function parseEnvString(value: string | undefined, fallback: string): string {
  const raw = value?.trim();
  return raw && raw.length > 0 ? raw : fallback;
}

export const HTTP_MUTATION_RATE_LIMIT_PER_MINUTE = parseEnvInt(
  process.env.HTTP_MUTATION_RATE_LIMIT,
  30,
  1,
);

export const WS_CONNECTION_LIMIT_PER_IP = parseEnvInt(
  process.env.WS_CONNECTION_LIMIT,
  10,
  1,
);

export const DOC_CREATION_RATE_LIMIT_PER_HOUR = parseEnvInt(
  process.env.DOC_CREATION_RATE_LIMIT,
  10,
  1,
);

export const MAX_TOTAL_DOCUMENTS = parseEnvInt(
  process.env.MAX_TOTAL_DOCUMENTS,
  2000,
  1,
);

export const MAX_DOC_SIZE_BYTES = parseEnvInt(
  process.env.MAX_DOC_SIZE_BYTES,
  1_048_576,
  1,
);

/** Store cap for the shared `playground` document (default 4 MiB). */
export const MAX_PLAYGROUND_DOC_SIZE_BYTES = parseEnvInt(
  process.env.MAX_PLAYGROUND_DOC_SIZE_BYTES,
  4_194_304,
  1,
);

/** Store cap for tab-list documents (`global-tabs`), default 256 KiB. */
export const MAX_TABS_DOC_SIZE_BYTES = parseEnvInt(
  process.env.MAX_TABS_DOC_SIZE_BYTES,
  262_144,
  1,
);

export const RETENTION_DAYS = parseEnvInt(process.env.RETENTION_DAYS, 30, 1);

/**
 * Days a deleted or expired document name stays blocked (default 90). Must
 * outlive every offline copy a browser may still hold, or that copy could
 * recreate the document on reconnect.
 */
export const TOMBSTONE_RETENTION_DAYS = parseEnvInt(
  process.env.TOMBSTONE_RETENTION_DAYS,
  90,
  1,
);

/**
 * Days a closed tab stays restorable (default 7). List and restore treat older
 * closures as gone; the daily retention purge then deletes and tombstones them.
 */
export const CLOSED_RETENTION_DAYS = parseEnvInt(
  process.env.CLOSED_RETENTION_DAYS,
  7,
  1,
);

/** `0` turns off the Recently closed list (restore keeps working). */
export const CLOSED_DOCUMENTS_LIST =
  process.env.CLOSED_DOCUMENTS_LIST?.trim() !== "0";

/**
 * `1` lets clients open per-test `global-tabs-<id>` documents (Playwright
 * isolation). Dev and test only: never set it in production.
 */
export const HOCUS_ALLOW_ISOLATED_TABS_DOCS =
  process.env.HOCUS_ALLOW_ISOLATED_TABS_DOCS?.trim() === "1";

/** Room in a frame for its message header (document name, message types) around the update. */
export const FRAME_HEADER_ROOM_BYTES = 65_536;

/** The largest of the document caps (user documents, Playground, tab lists). */
export const LARGEST_DOC_CAP_BYTES = Math.max(
  MAX_DOC_SIZE_BYTES,
  MAX_PLAYGROUND_DOC_SIZE_BYTES,
  MAX_TABS_DOC_SIZE_BYTES,
);

/**
 * Largest WebSocket frame Hocuspocus accepts; bigger closes with 1009.
 * Default: the largest document cap plus a header's room, at least 2 MiB.
 * A client sends a whole document as one frame (Copy to a new document,
 * a desktop share's first upload, one large paste), so a frame cap below
 * a document cap refuses documents the server would store, and the closed
 * socket reconnects and sends it again.
 */
export const HOCUS_MAX_PAYLOAD_BYTES = parseEnvInt(
  process.env.HOCUS_MAX_PAYLOAD_BYTES,
  Math.max(2_097_152, LARGEST_DOC_CAP_BYTES + FRAME_HEADER_ROOM_BYTES),
  1024,
);

/**
 * Outbound buffer per socket before a slow reader is disconnected.
 * Default: twice the frame cap, at least 8 MiB. A fresh client's first
 * sync is the whole document in one frame; a buffer it fills alone closes
 * the socket at the next small frame (awareness), and the client
 * reconnects into the same close.
 */
export const HOCUS_BACKPRESSURE_LIMIT_BYTES = parseEnvInt(
  process.env.HOCUS_BACKPRESSURE_LIMIT_BYTES,
  Math.max(8_388_608, 2 * HOCUS_MAX_PAYLOAD_BYTES),
  65_536,
);

/**
 * The server's memory budget: the most encoded bytes (stored state plus
 * updates since the last store) every loaded document may hold together.
 * Past it, loading another document and updates that add content are
 * refused with `server_busy` (deletions pass); the tab list and
 * Playground are outside it. A loaded document costs Hocus many times its
 * encoded size (about 60x for ordinary text, about 130x for one-letter
 * paragraphs), so size it to the host's RAM. 0 (default): no budget.
 */
export const HOCUS_MAX_LOADED_DOC_BYTES = parseEnvInt(
  process.env.HOCUS_MAX_LOADED_DOC_BYTES,
  0,
  0,
);

/** Startup warnings for size settings that contradict each other. */
export function sizeConfigWarnings(config: {
  largestDocCapBytes: number;
  maxPayloadBytes: number;
  maxLoadedBytes: number;
}): string[] {
  const warnings: string[] = [];
  if (config.maxPayloadBytes < config.largestDocCapBytes)
    warnings.push(
      `HOCUS_MAX_PAYLOAD_BYTES (${config.maxPayloadBytes}) is below the largest document cap (${config.largestDocCapBytes}): a document near its cap can't be sent in one frame, and the client's socket closes with 1009 and reconnects`,
    );
  if (
    config.maxLoadedBytes > 0 &&
    config.maxLoadedBytes < config.largestDocCapBytes
  )
    warnings.push(
      `HOCUS_MAX_LOADED_DOC_BYTES (${config.maxLoadedBytes}) is below the largest document cap (${config.largestDocCapBytes}): a document near its cap can never load`,
    );
  return warnings;
}

/** Largest awareness (presence) state relayed per client (default 4 KiB). */
export const MAX_AWARENESS_STATE_BYTES = parseEnvInt(
  process.env.MAX_AWARENESS_STATE_BYTES,
  4096,
  256,
);

/** Open WebSockets per IP, counted at upgrade before any auth (default 3x `WS_CONNECTION_LIMIT`). */
export const WS_SOCKETS_PER_IP = parseEnvInt(
  process.env.WS_SOCKETS_PER_IP,
  WS_CONNECTION_LIMIT_PER_IP * 3,
  1,
);

/** Open WebSockets across all clients (default 5000). */
export const MAX_WS_SOCKETS = parseEnvInt(process.env.MAX_WS_SOCKETS, 5000, 1);

/** WebSocket upgrades per IP per minute (default 60). */
export const WS_UPGRADE_RATE_LIMIT_PER_MINUTE = parseEnvInt(
  process.env.WS_UPGRADE_RATE_LIMIT,
  60,
  1,
);

/** A socket that sends nothing within this window is closed (default 10 s). */
export const HOCUS_AUTH_TIMEOUT_MS = parseEnvInt(
  process.env.HOCUS_AUTH_TIMEOUT_MS,
  10_000,
  1000,
);

/**
 * Comma-separated browser origins allowed to open WebSockets, e.g.
 * `https://tiny.docs.plus`. Empty (default) allows any origin. Requests
 * without an `Origin` header (scripts, load tests) are always allowed.
 */
export const HOCUS_ALLOWED_ORIGINS = (process.env.HOCUS_ALLOWED_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim().replace(/\/+$/, ""))
  .filter(Boolean);

/**
 * Raises the lowest client `schema` (sent on the socket URL) allowed to open
 * gated documents. The gate enforces `max(this, SCHEMA_FLOOR)` (see
 * `effectiveMinClientSchema`), so values below the floor of 2, including the
 * default 0, have no effect.
 */
export const HOCUS_MIN_CLIENT_SCHEMA = parseEnvInt(
  process.env.HOCUS_MIN_CLIENT_SCHEMA,
  0,
  0,
);

/** Interface Hocuspocus binds to (default all interfaces). */
export const HOCUS_HOST = parseEnvString(process.env.HOCUS_HOST, "0.0.0.0");

/** Distinct keys an in-memory rate limiter tracks before failing closed (default 50k). */
export const RATE_LIMIT_MAX_KEYS = parseEnvInt(
  process.env.RATE_LIMIT_MAX_KEYS,
  50_000,
  100,
);

/**
 * `1` only when every request arrives through one reverse proxy that appends the
 * client address to `X-Forwarded-For` (default: off). Off, those headers and
 * `X-Real-IP` are ignored: WS uses the socket address, HTTP the shared `unknown` key.
 */
export const TRUSTED_PROXY = process.env.TRUSTED_PROXY?.trim() === "1";

/** `0` disables `@hocuspocus/extension-logger` (default: on). */
export const HOCUS_LOGGER_ENABLED = process.env.HOCUS_LOGGER?.trim() !== "0";

/**
 * `0` disables `@hocuspocus/extension-throttle` (default: on).
 * Throttle counts connection attempts per IP per window (not the same as concurrent `WS_CONNECTION_LIMIT`).
 */
export const HOCUS_THROTTLE_ENABLED =
  process.env.HOCUS_THROTTLE?.trim() !== "0";

/** Max connection attempts per IP within `HOCUS_THROTTLE_WINDOW_SECONDS` before ban. */
export const HOCUS_THROTTLE_MAX_ATTEMPTS = parseEnvInt(
  process.env.HOCUS_THROTTLE_MAX_ATTEMPTS,
  15,
  1,
);

/** Ban duration after threshold exceeded (minutes). */
export const HOCUS_THROTTLE_BAN_MINUTES = parseEnvInt(
  process.env.HOCUS_THROTTLE_BAN_MINUTES,
  5,
  1,
);

/** Rolling window for connection-attempt counting (seconds). */
export const HOCUS_THROTTLE_WINDOW_SECONDS = parseEnvInt(
  process.env.HOCUS_THROTTLE_WINDOW_SECONDS,
  60,
  10,
);

/** `1` enables `@hocuspocus/extension-redis` for multi-instance pub/sub. */
export const HOCUS_REDIS_ENABLED = process.env.HOCUS_REDIS?.trim() === "1";

/**
 * Whether Hocus fills a loaded document's large ragged tables (#423,
 * `lib/table-fill-load.ts`): `1` on, `0` off. The fill assumes this process
 * is the document's only writer, so it defaults to off with `HOCUS_REDIS=1`
 * (more than one instance may hold a document) and on without. A
 * deployment that runs Redis with a single instance sets `1`.
 */
export const HOCUS_TABLE_FILL_ON_LOAD = tableFillOnLoad(
  process.env.HOCUS_TABLE_FILL_ON_LOAD,
  HOCUS_REDIS_ENABLED,
);

/** `HOCUS_TABLE_FILL_ON_LOAD` as read: `1` or `0`, else off under Redis. */
export function tableFillOnLoad(
  value: string | undefined,
  redis: boolean,
): boolean {
  const set = value?.trim();
  if (set === "1") return true;
  if (set === "0") return false;
  return !redis;
}

/** Redis host used by Hocuspocus Redis extension. */
export const HOCUS_REDIS_HOST = parseEnvString(
  process.env.HOCUS_REDIS_HOST,
  "127.0.0.1",
);

/** Redis port used by Hocuspocus Redis extension (non-default to avoid host conflicts). */
export const HOCUS_REDIS_PORT = parseEnvInt(
  process.env.HOCUS_REDIS_PORT,
  6380,
  1,
);

export function parseClientMaxTabsFromEnv(
  env: string | undefined = process.env.NEXT_PUBLIC_MAX_TABS_PER_CLIENT,
): number {
  return parseEnvInt(env, 50, 1);
}
