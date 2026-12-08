/**
 * The desktop `SyncAttachment` (P4.4b; architecture §4): one
 * `HocuspocusProvider` per live document, on its own socket, attached on
 * top of `local-session`. The desktop root `import()`s this module only
 * when a live document opens, so a Local document never loads it.
 *
 * - **The driver dials, not the provider:** the socket makes one attempt
 *   (`maxAttempts: 1`) and never reconnects by itself. `SyncDriver` decides
 *   when to dial again, with jitter and a floor.
 * - **Signals** in the reducer's vocabulary: `synced` → SYNCED (a
 *   `readonly` scope → the view role), `authenticationFailed` → REFUSED
 *   with the server's reason, a close carrying a known server reason or
 *   code 1009 → REFUSED, any other drop → SOCKET_DOWN.
 * - **Remote edits** are stored by `local-session` with origin `remote`
 *   (`registerRemoteOrigin`).
 * - The token goes only in the provider's auth message (never a URL), and
 *   nothing here logs.
 */
import {
  HocuspocusProvider,
  HocuspocusProviderWebsocket,
} from "@hocuspocus/provider";
import {
  Awareness,
  applyAwarenessUpdate,
  encodeAwarenessUpdate,
  removeAwarenessStates,
} from "y-protocols/awareness";
import type * as Y from "yjs";

import { registerRemoteOrigin } from "@/lib/platform/local-session";
import type {
  Detach,
  SyncAttachment,
  SyncAttachOptions,
  SyncSignal,
} from "@/lib/platform/sync-attachment";
import { withClientVersion } from "@/lib/schema-version";
import { type OverlapHint, parseOverlapHint } from "@/lib/sync/overlap-hint";

/** Close reasons the server sends on purpose (`lib/sharing`, Hocus guards). */
export const SERVER_CLOSE_REASONS: ReadonlySet<string> = new Set([
  "document_too_large",
  "client_outdated",
  "schema_rejected",
  "rate_limited",
  "share_unavailable",
  "server_busy",
  "comments_full",
  "update_overlap",
  "comments_unresolved",
  "comment_rate",
  "sharing_stopped",
  "link_reset",
  "expired",
  "removed",
  "not_found",
]);

/** A closed socket as a signal: a server refusal, or just a drop. */
export function closeSignal(event: {
  code?: number;
  reason?: string;
}): SyncSignal {
  if (event.code === 1009) return { type: "REFUSED", reason: "1009" };
  const reason = event.reason ?? "";
  return SERVER_CLOSE_REASONS.has(reason)
    ? { type: "REFUSED", reason }
    : { type: "SOCKET_DOWN" };
}

const BRIDGE = Symbol("tinydocy-awareness-bridge");

type AwarenessChange = {
  added: number[];
  updated: number[];
  removed: number[];
};

/**
 * The provider gets an Awareness of its own, bridged to the editor's
 * (#309 review): `provider.destroy()` destroys the Awareness it holds, and
 * it registers listeners that can't be removed, so it must never hold the
 * document's one stable Awareness (`local-session`). This person's state
 * goes editor → provider; other people's states go provider → editor, and
 * leave the editor when the bridge stops.
 */
export function bridgeAwareness(
  editor: Awareness,
  doc: Y.Doc,
): { awareness: Awareness; stop(): void } {
  const own = new Awareness(doc);
  own.setLocalState(editor.getLocalState());
  const brought = new Set<number>();
  const fromEditor = ({ added, updated }: AwarenessChange, origin: unknown) => {
    if (origin === BRIDGE) return;
    if ([...added, ...updated].includes(editor.clientID))
      own.setLocalState(editor.getLocalState());
  };
  const fromProvider = (
    { added, updated, removed }: AwarenessChange,
    origin: unknown,
  ) => {
    if (origin === BRIDGE) return;
    const changed = [...added, ...updated].filter(
      (client) => client !== own.clientID,
    );
    if (changed.length > 0) {
      for (const client of changed) brought.add(client);
      applyAwarenessUpdate(editor, encodeAwarenessUpdate(own, changed), BRIDGE);
    }
    const gone = removed.filter((client) => client !== own.clientID);
    if (gone.length > 0) {
      for (const client of gone) brought.delete(client);
      removeAwarenessStates(editor, gone, BRIDGE);
    }
  };
  editor.on("update", fromEditor);
  own.on("update", fromProvider);
  return {
    awareness: own,
    stop() {
      editor.off("update", fromEditor);
      own.off("update", fromProvider);
      if (brought.size > 0) removeAwarenessStates(editor, [...brought], BRIDGE);
      brought.clear();
    },
  };
}

export const hocusSyncAttachment: SyncAttachment = {
  attach(options: SyncAttachOptions): Detach {
    const socket = new HocuspocusProviderWebsocket({
      // The server's schema gate reads `?schema=` (share documents need 3).
      url: withClientVersion(options.serverUrl),
      maxAttempts: 1,
      autoConnect: true,
    });
    let done = false;
    const signal = (value: SyncSignal) => {
      if (!done) options.onSignal(value);
    };
    let scopeView = false;
    /** Which of this document's clocks someone else wrote first (#414). */
    let overlapHint: OverlapHint | null = null;
    const presence = bridgeAwareness(options.awareness, options.doc);
    const provider = new HocuspocusProvider({
      websocketProvider: socket,
      name: options.name,
      document: options.doc,
      awareness: presence.awareness,
      token: options.token,
      onAuthenticated: ({ scope }) => {
        scopeView = scope === "readonly";
      },
      onAuthenticationFailed: ({ reason }) =>
        signal({ type: "REFUSED", reason }),
      onSynced: ({ state }) => {
        if (state)
          signal({
            type: "SYNCED",
            role: scopeView || options.role === "view" ? "view" : "edit",
          });
      },
      onClose: ({ event }) => {
        const value = closeSignal(event);
        const hint = overlapHint;
        overlapHint = null;
        signal(value);
        // The driver dials again after a backoff; the re-issue is in the
        // document by then, and its sync step 2 carries it.
        if (
          hint &&
          value.type === "REFUSED" &&
          value.reason === "update_overlap"
        )
          void import("@/lib/sync/overlap-recovery")
            .then(({ reissueClocks }) => {
              if (!options.doc.isDestroyed)
                reissueClocks(options.doc, hint, {
                  awareness: options.awareness,
                  // No acknowledged clocks here yet: an earlier session's
                  // id is this window's unless another live session shows it.
                  owns: (client) =>
                    !options.awareness ||
                    client === options.awareness.clientID ||
                    !options.awareness.getStates().has(client),
                });
            })
            .catch(() => {});
      },
      onStateless: ({ payload }) => {
        const hint = parseOverlapHint(payload);
        if (hint) overlapHint = hint;
        if (!done) options.onStateless?.(payload);
      },
    });
    registerRemoteOrigin(provider);
    // A provider on a socket it was handed doesn't join until attached.
    provider.attach();
    return () => {
      if (done) return;
      done = true;
      provider.destroy();
      presence.stop();
      socket.destroy();
    };
  },
};
