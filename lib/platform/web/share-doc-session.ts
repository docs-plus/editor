/**
 * The `/s/[id]` view's `DocSession` (P4.3): one live share document, over
 * its own `HocuspocusProvider` and socket, authenticated with a token the
 * page derived from the link (`share-web-tokens.ts`). Nothing is stored:
 * no device copy, no `global-tabs`, no IndexedDB for the document.
 *
 * The share server's client contract (plan §6, as built):
 * - `share_unavailable` and `busy` are never terminal: reconnect with
 *   backoff and jitter (2 s doubling to 30 s), so a flooded share's valid
 *   token keeps its link, and a reconnect loop never trips Throttle;
 * - `server_busy` (the server's memory budget) refusing the load retries
 *   the same way; closing the document over an edit retries like
 *   `update_overlap`, then pauses until `retry()`;
 * - `view_only` on an edit token: rejoin once with `auth_view`, read-only;
 * - the end reasons (`sharing_stopped`, `link_reset`, `expired`,
 *   `removed`) and `client_outdated` are terminal: the document stays on
 *   screen, read-only, and the socket closes for good.
 *
 * `HocuspocusProvider` stops after `authenticationFailed`, and after the
 * server closes the document (a share stopped, reset or made view-only
 * while open) it only marks itself unauthenticated, so this reconnects
 * itself in both cases and the server says why (web library §8, W10).
 */

import { HocuspocusProvider } from "@hocuspocus/provider";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import type { AssetHex } from "@/lib/assets/asset-ref";
import { assetAvailableHex } from "@/lib/assets/live-assets";
import type {
  DocHandle,
  DocHandleState,
  DocSession,
} from "@/lib/platform/doc-session";
import { DOC_LOADING } from "@/lib/platform/doc-session-context";
import { withClientVersion } from "@/lib/schema-version";
import { shareDocumentName } from "@/lib/sharing/share-name";
import {
  isShareEndReason,
  SHARE_BUSY,
  SHARE_UNAVAILABLE,
  SHARE_VIEW_ONLY,
  type ShareEndReason,
} from "@/lib/sharing/share-reasons";
import type { JoinTokens } from "@/lib/sharing/share-web-tokens";
import {
  followClientId,
  type OverlapHint,
  parseOverlapHint,
} from "@/lib/sync/overlap-hint";
import { reissueClocks } from "@/lib/sync/overlap-recovery";
import { verifyOnSync } from "@/lib/sync/overlap-verify";
import {
  RETRYABLE_CLOSE_REASONS,
  RETRYABLE_TRIES,
} from "@/lib/sync/retryable-refusals";

/**
 * The schema gate's refusal (`lib/security/client-schema-gate.ts`, which
 * imports server config, so it is not imported here; a test keeps the two
 * equal).
 */
export const CLIENT_OUTDATED_REASON = "client_outdated";

/**
 * Close reasons that stop syncing for good (collab-session's
 * `STOP_SYNC_CLOSE_REASONS`, defined there with the sandbox code): the
 * server would refuse the same edits again, and reconnecting every few
 * seconds would get the reader's address banned by Throttle.
 */
export const DOCUMENT_TOO_LARGE_REASON = "document_too_large";
export const SCHEMA_REJECTED_REASON = "schema_rejected";
/**
 * The server is over its memory budget (`hocus-document-guard.ts`'s
 * `SERVER_BUSY`, server code, so not imported; a test keeps them equal).
 */
export const SERVER_BUSY_REASON = "server_busy";
const STOP_SYNC_CLOSE_REASONS: ReadonlySet<string> = new Set([
  DOCUMENT_TOO_LARGE_REASON,
  SCHEMA_REJECTED_REASON,
]);

/** Synced this long without a close, the reconnect backoff starts over. */
export const STABLE_SYNC_MS = 30_000;

export type ShareConnection =
  | { kind: "connecting" }
  | { kind: "live"; readOnly: boolean }
  /** Refused for now (`share_unavailable`, `busy`): retrying. */
  | { kind: "retrying"; reason: string; retryInMs: number }
  | { kind: "ended"; reason: ShareEndReason }
  | { kind: "outdated" }
  /**
   * A retryable refusal still there after {@link RETRYABLE_TRIES} tries
   * (`retryable-refusals.ts`): waits for `retry()`.
   */
  | { kind: "paused"; reason: string }
  /**
   * Stopped for good: a refusal this build doesn't know, or a close the
   * server would repeat (`document_too_large`, `schema_rejected`).
   */
  | { kind: "refused"; reason: string };

export const RETRY_BASE_MS = 2000;
export const RETRY_MAX_MS = 30_000;

/** The delay before reconnect attempt `attempt` (0-based): doubling, capped, jittered to [50%, 100%]. */
export function retryDelay(attempt: number, random = Math.random): number {
  const ceiling = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** attempt);
  return Math.round(ceiling / 2 + (ceiling / 2) * random());
}

/** The parts of a provider the session drives; a fake in tests. */
export type ShareProvider = Pick<
  HocuspocusProvider,
  | "on"
  | "connect"
  | "disconnect"
  | "destroy"
  | "isSynced"
  | "hasUnsyncedChanges"
>;

export type ShareSessionOptions = {
  wsUrl: string;
  shareId: string;
  tokens: JoinTokens;
  /** Tests: a fake provider. Called once, with the token getter. */
  createProvider?: (options: {
    name: string;
    doc: Y.Doc;
    awareness: Awareness;
    token: () => string;
    url: string;
  }) => ShareProvider;
  setTimer?: (run: () => void, ms: number) => () => void;
  random?: () => number;
  /**
   * The server announced an image of this share (P4.4d `asset_available`,
   * a server-originated stateless message; peers' are never relayed).
   */
  onAssetAvailable?: (hex: AssetHex) => void;
  /** Each sync, the first and every reconnect (images retry then). */
  onSynced?: () => void;
};

export type ShareSession = {
  session: DocSession;
  /** The document's name (`share:<id>`), for `DocumentEditor`. */
  docId: string;
  getConnection(): ShareConnection;
  subscribe(listener: () => void): () => void;
  /** The person's Retry after a pause: reconnects with a fresh count. */
  retry(): void;
  destroy(): void;
};

const defaultTimer = (run: () => void, ms: number) => {
  const id = setTimeout(run, ms);
  return () => clearTimeout(id);
};

export function createShareSession(options: ShareSessionOptions): ShareSession {
  const docId = shareDocumentName(options.shareId);
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  const setTimer = options.setTimer ?? defaultTimer;
  let token = options.tokens.token;
  let readOnly = options.tokens.role === "view";
  let connection: ShareConnection = { kind: "connecting" };
  let state: DocHandleState = DOC_LOADING;
  let synced = false;
  let attempt = 0;
  /** Retryable refusals in a row, kept across syncs until a stable stretch. */
  let retryTries = 0;
  let cancelRetry: (() => void) | null = null;
  /** Set while this session's own reconnect is under way. */
  let reconnecting = false;
  /** Resets the backoff once the session has stayed synced a while. */
  let cancelStable: (() => void) | null = null;
  let stopped = false;
  /** Which of this document's clocks someone else wrote first (#414). */
  let overlapHint: OverlapHint | null = null;
  /** Clocks the server acknowledged, per id this session wrote (#414). */
  const acknowledged = new Map<number, number>();
  const listeners = new Set<() => void>();

  const notify = () => {
    const next: DocHandleState = {
      ready: synced,
      authoritative: synced,
      readOnlyReason: readOnly ? "view_only" : null,
      error: null,
    };
    if (
      next.ready !== state.ready ||
      next.authoritative !== state.authoritative ||
      next.readOnlyReason !== state.readOnlyReason
    ) {
      state = next;
    }
    for (const listener of [...listeners]) listener();
  };
  const setConnection = (next: ShareConnection) => {
    connection = next;
    notify();
  };

  const make =
    options.createProvider ??
    ((config) =>
      new HocuspocusProvider({
        url: config.url,
        name: config.name,
        document: config.doc,
        awareness: config.awareness,
        token: config.token,
      }));
  const provider = make({
    name: docId,
    doc,
    awareness,
    token: () => token,
    url: withClientVersion(options.wsUrl),
  });

  const stop = (next: ShareConnection) => {
    stopped = true;
    cancelRetry?.();
    cancelRetry = null;
    cancelStable?.();
    cancelStable = null;
    readOnly = true;
    void provider.disconnect();
    setConnection(next);
  };
  const reconnect = (delayMs: number) => {
    cancelRetry?.();
    reconnecting = true;
    void provider.disconnect();
    cancelRetry = setTimer(() => {
      cancelRetry = null;
      reconnecting = false;
      if (!stopped) void provider.connect();
    }, delayMs);
  };

  /** Out of tries: no more rejoins until the person retries or reloads. */
  const pause = (reason: string) => {
    cancelRetry?.();
    cancelRetry = null;
    reconnecting = true;
    void provider.disconnect();
    setConnection({ kind: "paused", reason });
  };

  provider.on("authenticated", ({ scope }: { scope: string }) => {
    if (scope !== "read-write") readOnly = true;
    setConnection({ kind: "live", readOnly });
  });
  // The server closed the document (or the socket dropped). A close the
  // server would repeat stops syncing; any other rejoins after a backoff,
  // so a stopped or reset share is refused with its reason. The backoff
  // starts over only after a stable stretch, never on authentication, so a
  // close right after every join can't become a reconnect loop.
  provider.on("close", ({ event }: { event?: { reason?: string } }) => {
    if (stopped || reconnecting) return;
    cancelStable?.();
    cancelStable = null;
    const reason = event?.reason ?? "";
    if (STOP_SYNC_CLOSE_REASONS.has(reason))
      return stop({ kind: "refused", reason });
    if (RETRYABLE_CLOSE_REASONS.has(reason) || reason === SERVER_BUSY_REASON) {
      retryTries += 1;
      if (retryTries > RETRYABLE_TRIES) return pause(reason);
      const retryInMs = retryDelay(retryTries - 1, options.random);
      setConnection({ kind: "retrying", reason, retryInMs });
      const hint = reason === "update_overlap" ? overlapHint : null;
      overlapHint = null;
      reconnect(retryInMs);
      // Disconnected, so the re-issue goes out with the rejoin's sync step 2.
      if (hint) reissueClocks(doc, hint, { awareness, acknowledged });
      return;
    }
    setConnection({ kind: "connecting" });
    reconnect(retryDelay(attempt++, options.random));
  });
  // Yjs takes a fresh client id when a remote update writes at its own,
  // and so does a re-issue (#414): presence moves with it.
  doc.on("afterTransactionCleanup", () => followClientId(awareness, doc));
  // A reconnect re-sends what the server took past its last acknowledgement,
  // so someone writing those clocks first is refused, not skipped.
  // A re-send the server never answers, through every re-sync, pauses
  // as a refusal's last try does (#428).
  verifyOnSync(provider as HocuspocusProvider, doc, acknowledged, {
    onStuck: () => pause("update_overlap"),
  });
  provider.on("stateless", ({ payload }: { payload: string }) => {
    const hint = parseOverlapHint(payload);
    if (hint) overlapHint = hint;
    const hex = assetAvailableHex(payload);
    if (hex && !stopped) options.onAssetAvailable?.(hex);
  });
  provider.on("synced", () => {
    synced = true;
    overlapHint = null;
    if (!stopped) options.onSynced?.();
    cancelStable?.();
    cancelStable = setTimer(() => {
      cancelStable = null;
      attempt = 0;
      retryTries = 0;
    }, STABLE_SYNC_MS);
    notify();
  });
  provider.on("authenticationFailed", ({ reason }: { reason: string }) => {
    if (stopped) return;
    if (isShareEndReason(reason)) return stop({ kind: "ended", reason });
    if (reason === CLIENT_OUTDATED_REASON) return stop({ kind: "outdated" });
    if (reason === SHARE_VIEW_ONLY && token !== options.tokens.viewToken) {
      // Made view-only for everyone: the edit link still reads.
      token = options.tokens.viewToken;
      readOnly = true;
      setConnection({ kind: "connecting" });
      return reconnect(0);
    }
    if (
      reason === SHARE_UNAVAILABLE ||
      reason === SHARE_BUSY ||
      reason === SERVER_BUSY_REASON
    ) {
      const retryInMs = retryDelay(attempt++, options.random);
      setConnection({ kind: "retrying", reason, retryInMs });
      return reconnect(retryInMs);
    }
    stop({ kind: "refused", reason });
  });

  const handle: DocHandle = {
    docId,
    doc,
    awareness,
    provider: provider as HocuspocusProvider,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    // Edits go out as they are made; nothing is stored on this device.
    flush: async () => {},
    release: () => {},
  };
  return {
    docId,
    session: {
      open(id) {
        if (id !== docId) throw new Error("Not this share's document");
        return handle;
      },
      flush: async () => {},
    },
    getConnection: () => connection,
    subscribe: handle.subscribe,
    retry() {
      if (stopped || connection.kind !== "paused") return;
      retryTries = 0;
      setConnection({ kind: "connecting" });
      reconnect(0);
    },
    destroy() {
      stopped = true;
      cancelRetry?.();
      cancelStable?.();
      provider.destroy();
      awareness.destroy();
      doc.destroy();
      listeners.clear();
    },
  };
}
