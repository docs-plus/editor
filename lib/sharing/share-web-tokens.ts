/**
 * The join tokens a browser derives from a link's secret (seam S1, details
 * §8.2): HKDF-SHA-256 through WebCrypto `deriveBits`, with the labels in
 * `lib/crypto/labels.ts`. The same outputs as Node's `hkdfSync` (frozen
 * vectors in `tests/unit/lib/crypto/labels.test.ts`).
 *
 * - An edit link's `e` gives `auth_edit`, and also `view` → `auth_view`, so
 *   a share made view-only still opens, read-only (`view_only` refusal).
 * - A view link's `v` gives only `auth_view`.
 *
 * The secret and the tokens stay in memory: never stored, logged or put in
 * a URL; tokens go only in the WebSocket auth message or an
 * `Authorization` header. Browser-safe: no `Buffer`.
 */
import {
  HKDF_HASH,
  HKDF_LABELS,
  HKDF_OUTPUT_BYTES,
  HKDF_SALT,
  type HkdfLabel,
} from "@/lib/crypto/labels";
import { isLinkSecret, type LinkRole } from "@/lib/sharing/link";

export type JoinTokens = {
  role: LinkRole;
  /** The token for `role`: `auth_edit` or `auth_view`. */
  token: string;
  /** `auth_view`, for the read-only fallback (equal to `token` for a view link). */
  viewToken: string;
};

const ALPHABET =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** Unpadded base64url of `bytes`. */
export function toBase64url(bytes: Uint8Array): string {
  let out = "";
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 6) {
      bits -= 6;
      out += ALPHABET[(value >> bits) & 63];
    }
  }
  if (bits > 0) out += ALPHABET[(value << (6 - bits)) & 63];
  return out;
}

/** Bytes of unpadded base64url `text`; throws on a character outside it. */
export function fromBase64url(text: string): Uint8Array {
  const out = new Uint8Array(Math.floor((text.length * 6) / 8));
  let bits = 0;
  let value = 0;
  let index = 0;
  for (const char of text) {
    const digit = ALPHABET.indexOf(char);
    if (digit === -1) throw new Error("Not base64url");
    value = ((value << 6) | digit) & 0xffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out[index++] = (value >> bits) & 0xff;
    }
  }
  return out;
}

/** HKDF-SHA-256 of `input` under `label` (S1c parameters), 32 bytes. */
export async function hkdf(
  input: Uint8Array,
  label: HkdfLabel,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    new Uint8Array(input),
    "HKDF",
    false,
    ["deriveBits"],
  );
  const bits = await crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: HKDF_HASH,
      salt: new Uint8Array(HKDF_SALT),
      info: new TextEncoder().encode(label),
    },
    key,
    HKDF_OUTPUT_BYTES * 8,
  );
  return new Uint8Array(bits);
}

/** The tokens for a link's `role` and `secret` (as `parseLinkFragment` read them). */
export async function deriveJoinTokens(
  role: LinkRole,
  secret: string,
): Promise<JoinTokens> {
  if (!isLinkSecret(role, secret)) throw new Error(`Not a ${role} link secret`);
  const input = fromBase64url(secret);
  const view = role === "edit" ? await hkdf(input, HKDF_LABELS.view) : input;
  const viewToken = toBase64url(await hkdf(view, HKDF_LABELS.authView));
  const token =
    role === "edit"
      ? toBase64url(await hkdf(input, HKDF_LABELS.authEdit))
      : viewToken;
  return { role, token, viewToken };
}
