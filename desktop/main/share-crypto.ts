/**
 * A share's secrets on desktop (details spec §8.2, seam S1; plan §6 "Link
 * secrets"). Main only: the owner secret never leaves this process.
 *
 * - `e` (the edit secret) and `owner` are 16 bytes each from the OS CSPRNG
 *   (`randomBytes`), made independently: the owner secret is never derived
 *   from `e`.
 * - Derived with HKDF-SHA-256, an empty salt and the registry's labels
 *   (`lib/crypto/labels.ts`), 32 bytes out:
 *   `view = HKDF(e, view)`, `auth_edit = HKDF(e, auth/edit)`,
 *   `auth_view = HKDF(view, auth/view)`.
 * - The server receives only `SHA-256(auth_edit)`, `SHA-256(auth_view)` and
 *   `SHA-256(owner)`, base64url. Never `e`, `view` or `owner`.
 *
 * Nothing here logs, and no value here is ever put in an error message.
 */
import { createHash, hkdfSync, randomBytes } from "node:crypto";

import { HKDF_LABELS, HKDF_OUTPUT_BYTES, HKDF_SALT } from "@/lib/crypto/labels";

/** `e` and the owner secret: 128 bits each. */
export const SECRET_BYTES = 16;

export type ShareKeys = {
  /** The edit secret: the edit link's fragment. */
  e: Uint8Array;
  /** The view secret, derived from `e`: the view link's fragment. */
  view: Uint8Array;
  /** The owner secret: owner calls only, never in a link. */
  owner: Uint8Array;
  /** Bearer tokens (base64url): the WebSocket auth and status reads. */
  authEdit: string;
  authView: string;
  ownerToken: string;
  /** What `POST /api/shares` and `…/reset` receive. */
  hashes: { edit_hash: string; view_hash: string; owner_hash: string };
};

const b64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

function hkdf(input: Uint8Array, label: string): Uint8Array {
  return new Uint8Array(
    hkdfSync("sha256", input, HKDF_SALT, label, HKDF_OUTPUT_BYTES),
  );
}

const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("base64url");

/** `view = HKDF(e, view)`: the view link's secret. */
export const viewFrom = (e: Uint8Array) => hkdf(e, HKDF_LABELS.view);
/** `auth_edit`, base64url: edit connections. */
export const authEditFrom = (e: Uint8Array) =>
  b64url(hkdf(e, HKDF_LABELS.authEdit));
/** `auth_view`, base64url: view connections (a view joiner holds only `view`). */
export const authViewFrom = (view: Uint8Array) =>
  b64url(hkdf(view, HKDF_LABELS.authView));

/** Everything derived from an edit secret and an owner secret. */
export function keysFrom(e: Uint8Array, owner: Uint8Array): ShareKeys {
  if (e.byteLength !== SECRET_BYTES || owner.byteLength !== SECRET_BYTES)
    throw new Error("a share secret is 16 bytes");
  const view = viewFrom(e);
  const authEdit = hkdf(e, HKDF_LABELS.authEdit);
  const authView = hkdf(view, HKDF_LABELS.authView);
  return {
    e,
    view,
    owner,
    authEdit: b64url(authEdit),
    authView: b64url(authView),
    ownerToken: b64url(owner),
    hashes: {
      edit_hash: sha256(authEdit),
      view_hash: sha256(authView),
      owner_hash: sha256(owner),
    },
  };
}

/** Fresh secrets for a new share or a reset (`random` is for tests). */
export function makeShareKeys(
  random: (bytes: number) => Uint8Array = (n) => new Uint8Array(randomBytes(n)),
): ShareKeys {
  return keysFrom(random(SECRET_BYTES), random(SECRET_BYTES));
}

/** A link secret as its fragment value (`e=` 22 chars, `v=` 43 chars). */
export const linkSecret = b64url;
