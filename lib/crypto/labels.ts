/**
 * Every HKDF derivation label TinyDocy uses (seam S1c; details §8.2,
 * plan §6 "Link secrets"). Code that derives a key imports its label from
 * here and never writes one inline, so a later feature (device sync,
 * private links) can't collide with a label already in use.
 *
 * Parameters, the same everywhere: HKDF-SHA-256, an empty salt, the label
 * as `info` (UTF-8), 32 bytes out, base64url (unpadded) when written down.
 * Node's `hkdfSync` (desktop main, the server's tests) and WebCrypto's
 * `deriveBits` (the web library) must agree on the test vectors in
 * `tests/unit/lib/crypto/labels.test.ts`.
 *
 * Rules:
 * - A label is `tinydocy/<purpose>/v<n>`. Changing what a derivation means
 *   takes a new version, never an edit of a label in place.
 * - A label is never reused: one that leaves the registry moves to
 *   {@link RETIRED_HKDF_LABELS} for good.
 * - {@link RESERVED_HKDF_LABEL_PREFIXES} are kept for planned features; no
 *   label lives under one until that feature lands and removes the prefix.
 *
 * Pure data: safe to import from main, the server and the browser.
 */

export const HKDF_HASH = "SHA-256";
/** Bytes each derivation outputs. */
export const HKDF_OUTPUT_BYTES = 32;
/** The salt is empty: every input is a high-entropy random secret. */
export const HKDF_SALT: Uint8Array = new Uint8Array(0);

export const HKDF_LABELS = {
  /** `e` → `view`: the view link's secret. */
  view: "tinydocy/view/v1",
  /** `e` → `auth_edit`: edit connections, asset `PUT`, `missing`. */
  authEdit: "tinydocy/auth/edit/v1",
  /** `view` → `auth_view`: view connections, asset `GET`. */
  authView: "tinydocy/auth/view/v1",
} as const;

export type HkdfLabel = (typeof HKDF_LABELS)[keyof typeof HKDF_LABELS];

/** Labels that once had a meaning. Never registered again. */
export const RETIRED_HKDF_LABELS: readonly string[] = [
  // The v5 view label, renamed to `tinydocy/view/v1` before anything shipped.
  "tinydocy-view",
];

/** Device sync (D37) and private links: the roadmap's later themes. */
export const RESERVED_HKDF_LABEL_PREFIXES: readonly string[] = [
  "tinydocy/sync/",
  "tinydocy/private/",
];

/** The shape every label has. */
export const HKDF_LABEL_PATTERN =
  /^tinydocy(\/[a-z][a-z0-9-]*)+\/v[1-9][0-9]*$/;
