/**
 * Abuse report fields (plan §6 "Abuse reporting", P4.2e): what the `/s/`
 * Report form may send and the share server may store. Pure, shared by the
 * server (`share-reports`, `share-http`) and the clients, so a client never
 * imports server code.
 *
 * A report holds the share id, one reason, and optionally a comment thread
 * id and a contact address. Nothing else: no free text, no IP address, no
 * token. The contact is cleared after `SHARE_REPORT_CONTACT_DAYS`.
 */
export const SHARE_REPORT_REASONS = [
  { code: "illegal", label: "Illegal content" },
  { code: "spam", label: "Spam or scam" },
  { code: "image", label: "An image in this document" },
  { code: "other", label: "Something else" },
] as const;

export type ShareReportReason = (typeof SHARE_REPORT_REASONS)[number]["code"];

export const SHARE_REPORT_REASON_CODES: readonly ShareReportReason[] =
  SHARE_REPORT_REASONS.map((reason) => reason.code);

export function isShareReportReason(
  value: unknown,
): value is ShareReportReason {
  return (
    typeof value === "string" &&
    (SHARE_REPORT_REASON_CODES as readonly string[]).includes(value)
  );
}

/** RFC 5321's path limit; longer addresses are refused, never cut. */
export const SHARE_REPORT_CONTACT_MAX = 254;

/**
 * One address, no spaces, quotes, angle brackets or control characters, so
 * a stored contact can't carry markup or a forged log line.
 */
const CONTACT_REGEX = /^[^\s@<>"'`\\]+@[^\s@<>"'`\\]+\.[^\s@<>"'`\\]+$/;

/**
 * The optional contact: `null` when absent or blank, the trimmed address
 * when valid, `undefined` when present but invalid (the request is refused).
 */
export function parseReportContact(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") return undefined;
  const contact = value.trim();
  if (!contact) return null;
  if (contact.length > SHARE_REPORT_CONTACT_MAX) return undefined;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: refusing them is the point
  if (/[\u0000-\u001f\u007f-\u009f]/.test(contact)) return undefined;
  return CONTACT_REGEX.test(contact) ? contact : undefined;
}

/** A comment thread id (comments design: 22 base64url characters). */
const THREAD_ID_REGEX = /^[A-Za-z0-9_-]{22}$/;

/** `null` when absent, the id when valid, `undefined` when invalid. */
export function parseReportThreadId(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  return typeof value === "string" && THREAD_ID_REGEX.test(value)
    ? value
    : undefined;
}
