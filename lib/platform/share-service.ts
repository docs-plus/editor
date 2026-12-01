/**
 * `ShareService` (Live): makes a document live and manages the share
 * (desktop architecture §4, D-A9; plan §5.4, details spec §8.2; P4.0).
 *
 * Adapters:
 * - desktop: main, through `net.fetch` (plan Appendix A, P4.4), so owner
 *   calls never run in a renderer and the owner secret never leaves main;
 * - web library: `fetch` to the same endpoints (`lib/sharing/share-http.ts`,
 *   CORS for the library origin only).
 *
 * The secret model (seam S1, D40), which every adapter keeps:
 * - The client makes the 128-bit edit secret `e` and the 128-bit owner
 *   secret with a CSPRNG (`randomBytes` in main, `getRandomValues` on the
 *   web), independently: the owner secret is never derived from `e`.
 * - Tokens are derived with HKDF under `lib/crypto/labels.ts`; the server
 *   receives only `SHA-256(auth_edit)`, `SHA-256(auth_view)` and
 *   `SHA-256(owner)`, never `e`, `view` or the owner secret itself.
 * - The server mints only `share_id`. The link is shown only once the share
 *   reports **committed**; a failed or interrupted upload publishes nothing.
 * - Nothing here is ever logged: errors carry a code, never a token.
 *
 * Types only: no runtime imports.
 */
import type { SyncRole } from "@/lib/platform/sync-attachment";

/** Why a share call failed (the server's error codes, plus the client's own). */
export type ShareErrorCode =
  /** `HOCUS_SHARES=off` (`/api/info`): Share stays visible but disabled. */
  | "shares_off"
  /** The server can't take this document's size (with its images). */
  | "too_large"
  /** The client schema is below the server's floor. */
  | "client_outdated"
  | "rate_limited"
  | "offline"
  /** An HTML answer or a TLS error: treated as Offline (§6.1). */
  | "captive"
  | "sharing_stopped"
  | "not_found"
  | "forbidden"
  | "server_error";

export type ShareResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: ShareErrorCode };

/** What `/api/info` reports (P4.2d). */
export type ShareServerInfo = {
  shares: boolean;
  /** The server's document cap, in bytes. */
  maxDocBytes: number;
  /** The lowest client schema the server accepts. */
  minClientSchema: number;
  /**
   * Images in live documents (P4.4d, `share-assets-contract.ts`): a
   * server from before them reads as `off`.
   */
  assets: {
    mode: "on" | "readonly" | "off";
    maxAssetBytes: number;
    maxShareAssetBytes: number;
    maxShareAssets: number;
  };
};

/** A committed share, as the sharer's device records it (`remotes`). */
export type ShareRecord = {
  docId: string;
  server: string;
  shareId: string;
  role: SyncRole;
  /** Whether this device holds the owner secret (it shared the document). */
  owner: boolean;
};

/** The link a person copies: shown cut short, copied only with Copy. */
export type ShareLink = { role: SyncRole; url: string };

export interface ShareService {
  /** The server's limits and switch (`offline` when it can't be reached). */
  info(server: string): Promise<ShareResult<ShareServerInfo>>;
  /**
   * Makes `docId` live: secrets, hashes, `POST /api/shares`, the image and
   * document upload, then committed. `signal` cancels it; a cancelled or
   * failed share leaves the document Local and publishes nothing.
   */
  share(
    docId: string,
    server: string,
    signal: AbortSignal,
  ): Promise<ShareResult<ShareRecord>>;
  /** The edit link and, from it, the view link (the view secret is derived). */
  links(docId: string): Promise<ShareResult<ShareLink[]>>;
  /** New secrets and a new share id: both links change. Owner only. */
  resetLink(docId: string): Promise<ShareResult<ShareRecord>>;
  /** Turns the edit hash off for everyone; the view link keeps working. */
  makeViewOnly(docId: string): Promise<ShareResult<null>>;
  /** Ends the share for everyone. Refused offline (`offline`). Owner only. */
  stopSharing(docId: string): Promise<ShareResult<null>>;
  /** This device leaves the share; the document becomes Local. */
  stopSyncingHere(docId: string): Promise<ShareResult<null>>;
}
