import { createHash, hkdfSync, randomBytes } from "node:crypto";

import { HKDF_LABELS, HKDF_OUTPUT_BYTES, HKDF_SALT } from "@/lib/crypto/labels";

/**
 * What a sharing client does before it talks to the server (plan §6 "Link
 * secrets", seam S1), for tests only. Labels and parameters come from the
 * registry (`lib/crypto/labels.ts`, S1c); hashes are SHA-256 of the decoded
 * bytes.
 */
function hkdf(input: Buffer, label: string): Buffer {
  return Buffer.from(
    hkdfSync("sha256", input, HKDF_SALT, label, HKDF_OUTPUT_BYTES),
  );
}

function hash(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("base64url");
}

export type ShareSecrets = {
  /** The 128-bit edit secret: lives in the link fragment only. */
  e: Buffer;
  /** The view secret derived from `e`: lives in the view link fragment only. */
  view: Buffer;
  /** The independent 128-bit owner secret. */
  owner: Buffer;
  authEdit: string;
  authView: string;
  ownerToken: string;
  hashes: { edit_hash: string; view_hash: string; owner_hash: string };
};

export function makeShareSecrets(): ShareSecrets {
  const e = randomBytes(16);
  const owner = randomBytes(16);
  const view = hkdf(e, HKDF_LABELS.view);
  const authEdit = hkdf(e, HKDF_LABELS.authEdit);
  const authView = hkdf(view, HKDF_LABELS.authView);
  return {
    e,
    view,
    owner,
    authEdit: authEdit.toString("base64url"),
    authView: authView.toString("base64url"),
    ownerToken: owner.toString("base64url"),
    hashes: {
      edit_hash: hash(authEdit),
      view_hash: hash(authView),
      owner_hash: hash(owner),
    },
  };
}

/** Every form a raw link secret could leak in (bytes as text encodings). */
export function rawSecretForms(secrets: ShareSecrets): string[] {
  return [secrets.e, secrets.view].flatMap((bytes) => [
    bytes.toString("base64url"),
    bytes.toString("base64"),
    bytes.toString("hex"),
  ]);
}
