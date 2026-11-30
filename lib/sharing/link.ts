/**
 * The share link fragment grammar (seam S1b; roadmap §4.1, details §8.2).
 * One parser for the `/s/` handoff page (P4.3), desktop joins (P4.5) and
 * the web library (W10), so every client reads a link the same way.
 *
 * A link is `https://<host>/s/<share_id>#<fragment>`, and the fragment is
 * `key=value&…`:
 *
 * - **Known keys:** `e`, the 128-bit edit secret (16 bytes, 22 base64url
 *   characters), and `v`, the view secret `HKDF(e, "tinydocy/view/v1")`
 *   (32 bytes, 43 characters). Unpadded, canonical base64url (no stray bits).
 * - **Reserved keys:** `k` (a future private-link key), `s` (a server, if
 *   ever needed) and `x`. They are "must understand": a link that holds one
 *   was made for a newer build, so this build refuses it with "Update
 *   TinyDocy", even beside `e` or `v`. It never opens it the old way.
 * - **Any other key** is ignored when `e` or `v` is present. A link that
 *   holds only unknown keys is from a newer build: "Update TinyDocy to open
 *   this link", never "not found".
 *
 * `e` wins over `v` when both are present (the edit secret implies the view
 * one). A repeated known key, a part without `=`, an unparseable key or a
 * malformed secret is "incomplete" (a mail client truncated or mangled the
 * link). Pure and browser-safe: no Node imports, no `Buffer`.
 */

export const LINK_FRAGMENT_KEYS = { edit: "e", view: "v" } as const;

/** Keys a newer build may depend on old builds refusing. */
export const RESERVED_FRAGMENT_KEYS: readonly string[] = ["k", "s", "x"];

export type LinkRole = keyof typeof LINK_FRAGMENT_KEYS;

/** base64url characters of each secret (16 and 32 bytes, unpadded). */
export const LINK_SECRET_LENGTH: Readonly<Record<LinkRole, number>> = {
  edit: 22,
  view: 43,
};

/** Longer fragments are refused unread. */
export const MAX_FRAGMENT_LENGTH = 2048;
/** More parts than this is not a link this grammar will ever write. */
export const MAX_FRAGMENT_PARTS = 16;

export type LinkFragment =
  | { kind: "edit"; secret: string }
  | { kind: "view"; secret: string }
  /** Only unknown keys, or a reserved one: made by a newer TinyDocy. */
  | { kind: "newer" }
  /** Truncated or mangled. */
  | { kind: "incomplete" }
  /** No fragment at all (opened again after the page dropped it). */
  | { kind: "missing" };

export type LinkProblem = Exclude<LinkFragment["kind"], LinkRole>;

/** What each refusal says (sharing details §3.3; roadmap S1b). */
export const LINK_PROBLEM_COPY: Readonly<Record<LinkProblem, string>> = {
  newer: "Update TinyDocy to open this link.",
  incomplete:
    "This link looks incomplete. Copy the whole link, including everything after the #.",
  missing: "To open this document again, use the link you were sent.",
};

/*
 * Canonical base64url: the last character may carry only data bits. 16
 * bytes leave 4 spare bits (last character's index a multiple of 16), and
 * 32 bytes leave 2 (a multiple of 4).
 */
const SECRET_PATTERN: Readonly<Record<LinkRole, RegExp>> = {
  edit: /^[A-Za-z0-9_-]{21}[AQgw]$/,
  view: /^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/,
};

const KEY_PATTERN = /^[A-Za-z0-9_.~-]{1,32}$/;

/** True when `value` is a well-formed secret for `role`. */
export function isLinkSecret(role: LinkRole, value: unknown): value is string {
  return typeof value === "string" && SECRET_PATTERN[role].test(value);
}

/** The fragment (without `#`) for a link, e.g. `e=<secret>`. */
export function formatLinkFragment(role: LinkRole, secret: string): string {
  if (!isLinkSecret(role, secret)) {
    throw new Error(`Not a ${role} link secret`);
  }
  return `${LINK_FRAGMENT_KEYS[role]}=${secret}`;
}

/** Splits `key=value&…` into pairs, or null when a part breaks the grammar. */
function splitPairs(fragment: string): [string, string][] | null {
  const pairs: [string, string][] = [];
  const parts = fragment.split("&");
  if (parts.length > MAX_FRAGMENT_PARTS) return null;
  for (const part of parts) {
    // Tolerate `&&` and a trailing `&`.
    if (part === "") continue;
    const equals = part.indexOf("=");
    if (equals === -1) return null;
    const key = part.slice(0, equals);
    if (!KEY_PATTERN.test(key)) return null;
    pairs.push([key, part.slice(equals + 1)]);
  }
  return pairs;
}

/**
 * A mail client may percent-encode `=` or `&`. Valid keys and secrets never
 * contain `%`, so decoding the whole fragment once is safe; undecodable
 * text is a mangled link.
 */
function decodeOnce(fragment: string): string | null {
  if (!fragment.includes("%")) return fragment;
  try {
    return decodeURIComponent(fragment);
  } catch {
    return null;
  }
}

function roleSecret(
  pairs: readonly [string, string][],
  role: LinkRole,
): string | null | "duplicate" | "absent" {
  const key = LINK_FRAGMENT_KEYS[role];
  const values = pairs.filter(([name]) => name === key);
  if (values.length === 0) return "absent";
  if (values.length > 1) return "duplicate";
  const secret = values[0][1];
  return isLinkSecret(role, secret) ? secret : null;
}

/**
 * Reads a link fragment, with or without its leading `#` (so
 * `location.hash` works as is). Never throws.
 */
export function parseLinkFragment(input: unknown): LinkFragment {
  if (typeof input !== "string") return { kind: "missing" };
  let fragment = input.trim();
  if (fragment.startsWith("#")) fragment = fragment.slice(1);
  if (fragment === "") return { kind: "missing" };
  if (fragment.length > MAX_FRAGMENT_LENGTH) return { kind: "incomplete" };

  const decoded = decodeOnce(fragment);
  if (decoded === null) return { kind: "incomplete" };
  const pairs = splitPairs(decoded);
  if (pairs === null || pairs.length === 0) return { kind: "incomplete" };

  if (pairs.some(([key]) => RESERVED_FRAGMENT_KEYS.includes(key))) {
    return { kind: "newer" };
  }
  for (const role of ["edit", "view"] as const) {
    const secret = roleSecret(pairs, role);
    if (secret === "absent") continue;
    if (secret === null || secret === "duplicate") {
      return { kind: "incomplete" };
    }
    return { kind: role, secret };
  }
  return { kind: "newer" };
}
