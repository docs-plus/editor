/**
 * `SyncAttachment` (Live): connects one open document to a share on the
 * server (desktop architecture §4, D-A9; plan P4.0). The editor never
 * imports an adapter: the desktop root `import()`s the provider-backed one
 * only when a live document opens, so a Local document never dials the
 * server and the editor chunk carries no provider code.
 *
 * Adapters:
 * - web sandbox: none (its `collab-session` owns the provider);
 * - web library: `HocuspocusProvider` on the shared socket (W10);
 * - desktop: the same provider on its own socket, attached on top of
 *   `local-session` (§5.1), so every remote update is also appended locally
 *   with origin `remote`.
 *
 * Rules every adapter keeps (§6.1, P4.4's retry contract):
 * - The token is a derived bearer token (details spec §8.2): it goes only in
 *   the WebSocket auth message, never in a URL, a log or an error.
 * - It reports what happened as {@link SyncSignal}s and never decides a
 *   state: `lib/sync/doc-sync-state.ts` does. A refusal carries the
 *   server's reason text unchanged; the reducer treats unknown text as
 *   `refused`.
 * - After `authenticationFailed` the provider stops on its own, so the
 *   adapter never reconnects by itself: the driver redials after
 *   `retryDelayMs`.
 *
 * Types only: no runtime imports.
 */
import type { Awareness } from "y-protocols/awareness";
import type * as Y from "yjs";

/** One share connection's role (the edit or view token it was given). */
export type SyncRole = "edit" | "view";

export type SyncAttachOptions = {
  doc: Y.Doc;
  awareness: Awareness;
  /** The sync server's origin (`wss://…`), from `remotes.server`. */
  serverUrl: string;
  /** The server's document name for this share (`share:<share_id>`). */
  name: string;
  /** `auth_edit` or `auth_view`, base64url; never logged. */
  token: string;
  role: SyncRole;
  /** What happened on the connection; the driver feeds it to the reducer. */
  onSignal: (signal: SyncSignal) => void;
  /**
   * A server-originated stateless message's payload (P4.4d:
   * `asset_available`). Hocuspocus never relays clients' stateless
   * messages to peers, so only the server can send one.
   */
  onStateless?: (payload: string) => void;
};

/** Connection facts, in the reducer's vocabulary (`SyncEvent`). */
export type SyncSignal =
  | { type: "SYNCED"; role: SyncRole }
  | { type: "SOCKET_DOWN" }
  /** An HTML answer or a TLS error: a captive portal, never a refusal. */
  | { type: "CAPTIVE" }
  /** The server's reason text (`authenticationFailed`, a close reason). */
  | { type: "REFUSED"; reason: string };

/** Ends the connection; awareness is cleared. Safe to call twice. */
export type Detach = () => void;

export interface SyncAttachment {
  attach(options: SyncAttachOptions): Detach;
}
