/**
 * The share link fragment grammar (seam S1b; roadmap §4.1, details §8.2).
 * One parser for the `/s/` handoff page (P4.3), desktop joins (P4.5) and
 * the web library (W10), so every client reads a link the same way.
 *
 * A link is `https://<host>/s/<share_id>#<fragment>`, and the fragment is
 * `key=value&…`:
 *
 * - **Known keys:** `e`, the 128-bit edit secret (16 bytes, 22 base64url
 *   characters), and `v`, the view secret `HKDF(e, HKDF_LABELS.view)`
 *   (`lib/crypto/labels.ts`)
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
 * one). Pairs are split on the raw `&` and `=` before anything is decoded,
 * so an unknown pair can't affect the others, whatever it encodes. A
 * repeated `e` or `v`, or one whose value is malformed or undecodable, is
 * "incomplete" (a mail client truncated or mangled the link). Pure and
 * browser-safe: no Node imports, no `Buffer`.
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
  edit: new RegExp(`^[A-Za-z0-9_-]{${LINK_SECRET_LENGTH.edit - 1}}[AQgw]$`),
  view: new RegExp(
    `^[A-Za-z0-9_-]{${LINK_SECRET_LENGTH.view - 1}}[AEIMQUYcgkosw048]$`,
  ),
};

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

/** Percent-decodes `text`, or null when it can't be decoded. */
function decode(text: string): string | null {
  if (!text.includes("%")) return text;
  try {
    return decodeURIComponent(text);
  } catch {
    return null;
  }
}

/**
 * Splits on the raw `&` and the first raw `=` of each part, then decodes
 * each key and value on its own, so an unknown pair's encoded `%26` or
 * `%3D` (or a broken `%`) can never add, hide or corrupt another pair. A
 * part without `=` is a key with an empty value; an undecodable key stays
 * raw (it can't name a known key). Values stay raw text: only `e` and `v`
 * are decoded, when read. `&&` and a trailing `&` are skipped.
 */
function splitPairs(fragment: string): [string, string][] | null {
  const parts = fragment.split("&");
  if (parts.length > MAX_FRAGMENT_PARTS) return null;
  const pairs: [string, string][] = [];
  for (const part of parts) {
    if (part === "") continue;
    const equals = part.indexOf("=");
    const key = equals === -1 ? part : part.slice(0, equals);
    const value = equals === -1 ? "" : part.slice(equals + 1);
    pairs.push([decode(key) ?? key, value]);
  }
  return pairs;
}

function roleSecret(
  pairs: readonly [string, string][],
  role: LinkRole,
): string | null | "duplicate" | "absent" {
  const key = LINK_FRAGMENT_KEYS[role];
  const values = pairs.filter(([name]) => name === key);
  if (values.length === 0) return "absent";
  if (values.length > 1) return "duplicate";
  const secret = decode(values[0][1]);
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

  // A mail client that encoded the separators (`e%3D…`) leaves no raw
  // `=`: only then is the whole fragment decoded first.
  if (!fragment.includes("=")) {
    const decoded = decode(fragment);
    if (decoded === null) return { kind: "incomplete" };
    fragment = decoded;
  }
  const pairs = splitPairs(fragment);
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
