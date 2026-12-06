/**
 * The stop-sharing key (web library §8.3, Q2 = a, D12): an opt-in copy of
 * a share's owner token, offered in Manage sharing after sharing, so a
 * person whose browser deleted the library (K17) can still stop the link.
 *
 * - **Format:** `tinydocy-stop.1.<share_id>.<owner token>`: the share id
 *   (a lowercase UUID v4) and the 16-byte owner secret as unpadded,
 *   canonical base64url (22 characters). Never a URL, so a link preview or
 *   a mail scanner can't use it by opening it.
 * - **What it can do:** what the owner secret does: stop, reset or make
 *   view-only the link for everyone. The copy says so ("Keep it private,
 *   like a password").
 * - **Never stored by the app** beyond the share's own `remotes` row, and
 *   never logged. Reading one is pure; using it is `stopWithKey`.
 *
 * Browser-safe and pure.
 */
import { isShareId } from "@/lib/sharing/share-name";
import { toBase64url } from "@/lib/sharing/share-web-tokens";

export const STOP_KEY_PREFIX = "tinydocy-stop.1.";

/** The owner token: 16 bytes, unpadded base64url with no stray bits. */
const OWNER_TOKEN = /^[A-Za-z0-9_-]{21}[AQgw]$/;

export type StopKey = { shareId: string; ownerToken: string };

/** The key for a share, from its owner secret. */
export function formatStopKey(shareId: string, owner: Uint8Array): string {
  const ownerToken = toBase64url(owner);
  if (!isShareId(shareId) || !OWNER_TOKEN.test(ownerToken))
    throw new Error("Not a share's owner secret");
  return `${STOP_KEY_PREFIX}${shareId}.${ownerToken}`;
}

/**
 * Reads a pasted key, or null when it isn't one. Whitespace around it (a
 * copied line, a key file's newline) is ignored; anything else is not.
 */
export function parseStopKey(input: unknown): StopKey | null {
  if (typeof input !== "string") return null;
  const text = input.trim();
  if (text.length > 200 || !text.startsWith(STOP_KEY_PREFIX)) return null;
  const rest = text.slice(STOP_KEY_PREFIX.length);
  const dot = rest.indexOf(".");
  if (dot === -1) return null;
  const shareId = rest.slice(0, dot);
  const ownerToken = rest.slice(dot + 1);
  if (!isShareId(shareId) || !OWNER_TOKEN.test(ownerToken)) return null;
  return { shareId, ownerToken };
}

/** The key file's text: what it is, then the key on its own line. */
export function stopKeyFile(key: string, title: string): string {
  return [
    "TinyDocy stop-sharing key",
    "",
    `Document: ${title || "Untitled"}`,
    "",
    "Anyone with this key can stop or reset the link for everyone.",
    "Keep it private, like a password.",
    "",
    "To use it, open My documents and choose Stop a link with a key….",
    "",
    key,
    "",
  ].join("\n");
}

/** The key file's name: no title, so the file name never leaks one. */
export const STOP_KEY_FILE_NAME = "TinyDocy stop-sharing key.txt";
