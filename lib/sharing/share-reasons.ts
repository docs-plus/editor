/**
 * Why the share server refuses a token or a connection (plan §6 "As built:
 * P4.1 and P4.2a–d"). Pure constants, shared by the server (`share-auth`,
 * `share-store`) and the clients (the `/s/` view, P4.4, W10), so a client
 * never imports server code to read a refusal.
 *
 * Client contract: `share_unavailable` and `busy` are **never terminal**
 * (retry with backoff: a valid token gets `share_unavailable` for up to a
 * minute while its share is over the failed-token limit); only the
 * {@link SHARE_END_REASONS} are.
 */

/**
 * Refusal for an unknown share and for a wrong token alike, so only token
 * holders ever learn a share's state (ended, expired, view-only).
 */
export const SHARE_UNAVAILABLE = "share_unavailable";

/**
 * The caller's address is over a limit (failed tokens, share connections):
 * the client pauses and retries. Never about a specific share.
 */
export const SHARE_BUSY = "busy";

/** An edit token on a share made view-only for everyone. */
export const SHARE_VIEW_ONLY = "view_only";

/** Why a share ended: each is terminal, and stored as its tombstone. */
export const SHARE_END_REASONS = [
  "sharing_stopped",
  "link_reset",
  "expired",
  "removed",
] as const;

export type ShareEndReason = (typeof SHARE_END_REASONS)[number];

export function isShareEndReason(reason: string): reason is ShareEndReason {
  return (SHARE_END_REASONS as readonly string[]).includes(reason);
}
