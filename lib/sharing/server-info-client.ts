/**
 * Reads the share server's `GET /api/info` (plan §6; seam S3) for the
 * `/s/` view: whether sharing is on, and the schema floor every client of
 * a share must keep to (`minDesktopSchema`, P4.3 toolbar floor, P4.6).
 * Clients read an unknown `apiVersion` major as "needs a newer TinyDocy",
 * a missing feature as off, and ignore unknown keys.
 */
export type ShareServerInfo =
  | {
      kind: "ok";
      /** `HOCUS_SHARES`: `off` means the server refuses every share. */
      shares: "on" | "readonly" | "off";
      /** The schema floor for share documents. */
      minDesktopSchema: number;
      /**
       * `HOCUS_COMMENTS` (P4.2f-2): `readonly` keeps comments readable but
       * refuses new ones; `off` (or missing) means no comments.
       */
      comments: "on" | "readonly" | "off";
    }
  /** An API major this build doesn't know. */
  | { kind: "newer" }
  /** Unreachable or unreadable: the socket's own refusals still tell. */
  | { kind: "unknown" };

const SHARES_MODES = new Set(["on", "readonly", "off"]);

/** Parses an `/api/info` body. Never throws. */
export function parseShareServerInfo(body: unknown): ShareServerInfo {
  if (!body || typeof body !== "object") return { kind: "unknown" };
  const info = body as Record<string, unknown>;
  if (info.apiVersion !== 1) {
    return typeof info.apiVersion === "number"
      ? { kind: "newer" }
      : { kind: "unknown" };
  }
  const features =
    info.features && typeof info.features === "object"
      ? (info.features as Record<string, unknown>)
      : {};
  const shares =
    typeof features.shares === "string" && SHARES_MODES.has(features.shares)
      ? (features.shares as "on" | "readonly" | "off")
      : "off";
  const comments =
    typeof features.comments === "string" && SHARES_MODES.has(features.comments)
      ? (features.comments as "on" | "readonly" | "off")
      : "off";
  const floor = info.minDesktopSchema;
  if (typeof floor !== "number" || !Number.isInteger(floor) || floor < 1) {
    return { kind: "unknown" };
  }
  return { kind: "ok", shares, minDesktopSchema: floor, comments };
}

/** `GET <origin>/api/info`, without credentials or a referrer. */
export async function fetchShareServerInfo(
  origin: string,
  signal?: AbortSignal,
  fetchFn: typeof fetch = fetch,
): Promise<ShareServerInfo> {
  try {
    const response = await fetchFn(`${origin}/api/info`, {
      credentials: "omit",
      referrerPolicy: "no-referrer",
      cache: "no-store",
      signal,
    });
    if (!response.ok) return { kind: "unknown" };
    return parseShareServerInfo(await response.json());
  } catch {
    return { kind: "unknown" };
  }
}
