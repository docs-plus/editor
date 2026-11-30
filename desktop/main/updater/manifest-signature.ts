/**
 * Signed Linux update manifests (P3.3; plan §7 "Updates", spike S3 row 4
 * and "Linux manifest signatures must bind their context").
 *
 * Windows and macOS installers carry the OS signature, which the updater
 * checks only on a signed build: Windows against the build's
 * `publisherName` (`TINYDOCY_UPDATE_PUBLISHER_NAME`), macOS through
 * Squirrel.Mac; an unsigned build doesn't install updates at all
 * (`feed-config.ts`). A Linux AppImage has no such signature, so its
 * channel manifest (`latest-linux.yml`, `beta-linux.yml`, …) carries a
 * detached Ed25519 signature in `<file>.sig`, and the app refuses a
 * manifest that fails it before any download.
 *
 * The signature covers an **envelope**, not just the bytes, so a valid
 * manifest can't be replayed somewhere else or later:
 *
 *   tinydocy-update-manifest/v1
 *   <file>        the channel file it was signed as (latest-linux.yml)
 *   <feed>        the feed URL, ending in "/"
 *   <version>     the version the manifest offers
 *   <issuedAt>    an ISO 8601 UTC time
 *   <expiresAt>   an ISO 8601 UTC time, at most 90 days after issuedAt
 *   <sha512>      base64 SHA-512 of the manifest's exact bytes
 *
 * - A wrong-channel manifest fails `file`; another feed's fails `feed`.
 * - An **older** signed manifest (say, the 100 % one from before a halt)
 *   fails the issue time: the app keeps the newest issue time (and digest)
 *   it accepted per channel file and refuses anything older, or a
 *   different manifest with the same time. A new install starts from its
 *   own build time, so it can't be fed one signed before it was built.
 * - **Expiry** bounds a freeze: a feed (or an attacker) that keeps serving
 *   one old manifest stops working when it expires. The owner re-signs at
 *   least every 30 days (`scripts/update-feed.ts`; `stage` re-signs).
 * - A time more than {@link MAX_CLOCK_SKEW_MS} ahead of the clock is
 *   refused, so one bad signature can't lock out every later manifest.
 *
 * Halting a Linux rollout is a re-sign with `stagingPercentage: 0`.
 *
 * Electron-free (`node:crypto` only): the signing script, the unit tests
 * and main share it.
 */
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  type KeyObject,
  sign,
  verify,
} from "node:crypto";

export const ENVELOPE_TAG = "tinydocy-update-manifest/v1";
/** The longest an envelope may be valid. */
export const MAX_VALIDITY_MS = 90 * 24 * 60 * 60 * 1000;
/** What the signing script gives one unless told otherwise. */
export const DEFAULT_VALIDITY_DAYS = 30;
/** How far ahead of this computer's clock an issue time may be. */
export const MAX_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

/** The DER prefix of an Ed25519 SubjectPublicKeyInfo (RFC 8410). */
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/** The build's public key: base64 of the raw 32-byte Ed25519 key. */
export function publicKeyFromBase64(raw: string | undefined): KeyObject | null {
  const value = raw?.trim();
  if (!value) return null;
  const bytes = Buffer.from(value, "base64");
  if (bytes.length !== 32 || bytes.toString("base64") !== value) return null;
  try {
    return createPublicKey({
      key: Buffer.concat([ED25519_SPKI_PREFIX, bytes]),
      format: "der",
      type: "spki",
    });
  } catch {
    return null;
  }
}

/** A raw public key's base64, for `TINYDOCY_UPDATE_PUBLIC_KEY`. */
export function rawPublicKeyBase64(key: KeyObject): string {
  const der = key.export({ format: "der", type: "spki" });
  return Buffer.from(der.subarray(ED25519_SPKI_PREFIX.length)).toString(
    "base64",
  );
}

/** A PEM (PKCS #8) Ed25519 private key, as the signing script reads it. */
export function privateKeyFromPem(pem: string): KeyObject {
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== "ed25519")
    throw new Error("the signing key is not an Ed25519 key");
  return key;
}

export type Envelope = {
  v: 1;
  file: string;
  feed: string;
  version: string;
  issuedAt: string;
  expiresAt: string;
  sha512: string;
};

export type SignatureFile = Envelope & { signature: string };

export function manifestSha512(manifest: Uint8Array): string {
  return createHash("sha512").update(manifest).digest("base64");
}

function message(envelope: Envelope): Buffer {
  return Buffer.from(
    [
      ENVELOPE_TAG,
      envelope.file,
      envelope.feed,
      envelope.version,
      envelope.issuedAt,
      envelope.expiresAt,
      envelope.sha512,
    ].join("\n"),
    "utf8",
  );
}

/** Signs a manifest: the `.sig` file's text. */
export function signManifest(input: {
  manifest: Uint8Array;
  file: string;
  feed: string;
  version: string;
  issuedAt: Date;
  expiresAt: Date;
  privateKey: KeyObject;
}): string {
  const span = input.expiresAt.getTime() - input.issuedAt.getTime();
  if (!(span > 0 && span <= MAX_VALIDITY_MS))
    throw new Error("expiresAt must be after issuedAt, within 90 days");
  const envelope: Envelope = {
    v: 1,
    file: input.file,
    feed: input.feed,
    version: input.version,
    issuedAt: input.issuedAt.toISOString(),
    expiresAt: input.expiresAt.toISOString(),
    sha512: manifestSha512(input.manifest),
  };
  const signature = sign(null, message(envelope), input.privateKey).toString(
    "base64",
  );
  const file: SignatureFile = { ...envelope, signature };
  return `${JSON.stringify(file, null, 2)}\n`;
}

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;

/**
 * An ISO 8601 UTC time as ms, or null: the shape, a finite value, and a
 * real date (`2026-13-45` and `2026-02-30` are refused, not rolled over).
 */
export function parseIsoUtc(value: string): number | null {
  if (!ISO_UTC.test(value)) return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time)) return null;
  return new Date(time).toISOString().slice(0, 19) === value.slice(0, 19)
    ? time
    : null;
}
const FIELD = /^[\x21-\x7e]{1,512}$/;

function parseSignatureFile(text: string): SignatureFile | null {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return null;
  const record = raw as Record<string, unknown>;
  const fields = [
    "file",
    "feed",
    "version",
    "issuedAt",
    "expiresAt",
    "sha512",
    "signature",
  ];
  if (record.v !== 1) return null;
  for (const field of fields) {
    const value = record[field];
    // One printable token per field: no newline can forge the envelope.
    if (typeof value !== "string" || !FIELD.test(value)) return null;
  }
  const issued = parseIsoUtc(record.issuedAt as string);
  const expires = parseIsoUtc(record.expiresAt as string);
  if (issued === null || expires === null) return null;
  if (!(expires > issued && expires - issued <= MAX_VALIDITY_MS)) return null;
  return record as unknown as SignatureFile;
}

export type VerifyRefusal =
  | "malformed"
  | "wrong_file"
  | "wrong_feed"
  | "bad_signature"
  | "digest_mismatch"
  | "wrong_version"
  | "from_the_future"
  | "expired"
  | "before_build"
  | "replayed";

/** The newest manifest accepted for a channel file. */
export type Accepted = { issuedAt: number; sha512: string };

export type VerifyResult =
  | ({ ok: true } & Accepted)
  | { ok: false; reason: VerifyRefusal };

/**
 * Checks a manifest against its `.sig`. `versionOf` reads the version the
 * manifest offers; it runs only on bytes the signature already covers.
 * `newest` is the newest manifest accepted for this file, or null;
 * `notBefore` is this build's time (nothing older is accepted).
 */
export function verifyManifest(input: {
  manifest: Uint8Array;
  signatureText: string;
  publicKey: KeyObject;
  file: string;
  feed: string;
  versionOf: (manifest: Uint8Array) => string | null;
  now: number;
  newest: Accepted | null;
  notBefore: number | null;
}): VerifyResult {
  const sig = parseSignatureFile(input.signatureText);
  if (!sig) return { ok: false, reason: "malformed" };
  if (sig.file !== input.file) return { ok: false, reason: "wrong_file" };
  if (sig.feed !== input.feed) return { ok: false, reason: "wrong_feed" };
  const envelope: Envelope = {
    v: 1,
    file: sig.file,
    feed: sig.feed,
    version: sig.version,
    issuedAt: sig.issuedAt,
    expiresAt: sig.expiresAt,
    sha512: sig.sha512,
  };
  let valid = false;
  try {
    valid = verify(
      null,
      message(envelope),
      input.publicKey,
      Buffer.from(sig.signature, "base64"),
    );
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: "bad_signature" };
  if (manifestSha512(input.manifest) !== sig.sha512)
    return { ok: false, reason: "digest_mismatch" };
  if (sig.version !== input.versionOf(input.manifest))
    return { ok: false, reason: "wrong_version" };
  // Both parsed already (parseSignatureFile).
  const issuedAt = Date.parse(sig.issuedAt);
  const expiresAt = Date.parse(sig.expiresAt);
  if (issuedAt > input.now + MAX_CLOCK_SKEW_MS)
    return { ok: false, reason: "from_the_future" };
  if (input.now > expiresAt) return { ok: false, reason: "expired" };
  if (input.notBefore !== null && issuedAt < input.notBefore)
    return { ok: false, reason: "before_build" };
  const newest = input.newest;
  if (
    newest !== null &&
    (issuedAt < newest.issuedAt ||
      (issuedAt === newest.issuedAt && sig.sha512 !== newest.sha512))
  )
    return { ok: false, reason: "replayed" };
  return { ok: true, issuedAt, sha512: sig.sha512 };
}
