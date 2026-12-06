/**
 * A share's secrets, made with WebCrypto (details spec §8.2, seam S1; plan
 * §6 "Link secrets"): the web library's sharer (W10) and the shared share
 * client (`share-client.ts`), which desktop main also runs. Browser-safe:
 * no `Buffer`, no `node:crypto`.
 *
 * - `e` (the edit secret) and `owner` are 16 bytes each from
 *   `crypto.getRandomValues`, made independently: the owner secret is
 *   never derived from `e`.
 * - Derived with HKDF-SHA-256 under the registry's labels
 *   (`lib/crypto/labels.ts`): `view = HKDF(e, view)`,
 *   `auth_edit = HKDF(e, auth/edit)`, `auth_view = HKDF(view, auth/view)`.
 * - The server receives only `SHA-256(auth_edit)`, `SHA-256(auth_view)` and
 *   `SHA-256(owner)`, base64url: never `e`, `view` or `owner`.
 *
 * The same outputs as desktop main's `share-crypto.ts` (Node `hkdfSync`);
 * `share-keys.test.ts` checks both against the frozen S1c vectors. Nothing
 * here logs, and no value is ever put in an error message.
 */
import { HKDF_LABELS } from "@/lib/crypto/labels";
import { hkdf, toBase64url } from "@/lib/sharing/share-web-tokens";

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

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  return toBase64url(new Uint8Array(digest));
}

/** `view = HKDF(e, view)`: the view link's secret. */
export const viewFrom = (e: Uint8Array) => hkdf(e, HKDF_LABELS.view);

/** `auth_edit`, base64url: edit connections. */
export async function authEditFrom(e: Uint8Array): Promise<string> {
  return toBase64url(await hkdf(e, HKDF_LABELS.authEdit));
}

/** `auth_view`, base64url: view connections (a view joiner holds only `view`). */
export async function authViewFrom(view: Uint8Array): Promise<string> {
  return toBase64url(await hkdf(view, HKDF_LABELS.authView));
}

/** A secret as its link fragment value or bearer token (unpadded base64url). */
export const linkSecret = toBase64url;

/** Everything derived from an edit secret and an owner secret. */
export async function keysFrom(
  e: Uint8Array,
  owner: Uint8Array,
): Promise<ShareKeys> {
  if (e.byteLength !== SECRET_BYTES || owner.byteLength !== SECRET_BYTES)
    throw new Error("a share secret is 16 bytes");
  const view = await viewFrom(e);
  const authEdit = await hkdf(e, HKDF_LABELS.authEdit);
  const authView = await hkdf(view, HKDF_LABELS.authView);
  return {
    e,
    view,
    owner,
    authEdit: toBase64url(authEdit),
    authView: toBase64url(authView),
    ownerToken: toBase64url(owner),
    hashes: {
      edit_hash: await sha256(authEdit),
      view_hash: await sha256(authView),
      owner_hash: await sha256(owner),
    },
  };
}

/** 16 bytes from the platform CSPRNG. */
function randomSecret(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(SECRET_BYTES));
}

/** Fresh secrets for a new share or a reset (`random` is for tests). */
export function makeShareKeys(
  random: () => Uint8Array = randomSecret,
): Promise<ShareKeys> {
  return keysFrom(random(), random());
}

/**
 * Whether two secrets are equal, in time that depends only on their
 * length (secrets of one kind always have the same length).
 */
export function sameSecret(a: Uint8Array | null, b: Uint8Array): boolean {
  if (a === null || a.byteLength !== b.byteLength) return false;
  let difference = 0;
  for (let i = 0; i < a.byteLength; i++)
    difference |= (a[i] as number) ^ (b[i] as number);
  return difference === 0;
}
