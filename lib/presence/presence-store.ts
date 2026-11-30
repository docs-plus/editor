/**
 * The coarse presence store (P4.7; details spec §6 rule 4): it subscribes
 * to awareness and emits only when {@link presenceSignature} changes, so a
 * moving caret never re-renders anything. The toolbar never subscribes to
 * it; the avatar row and the People list do, through
 * `useSyncExternalStore`.
 *
 * The share flow hands it a {@link PresenceSource}: the document's
 * awareness and whether you only view it (your token says so; the server
 * marks viewers only in what it relays to others).
 */
import {
  type Presence,
  presenceSignature,
  readPresence,
} from "@/lib/presence/people";

/** The part of y-protocols' `Awareness` presence reads. */
export type AwarenessLike = {
  readonly clientID: number;
  getStates(): Map<number, unknown>;
  on(event: "change", listener: () => void): void;
  off(event: "change", listener: () => void): void;
};

/** What a share (or the sandbox) gives presence. */
export type PresenceSource = {
  awareness: AwarenessLike;
  /** You hold a view-only link: the row says "View only". */
  readOnly: boolean;
};

export type PresenceSnapshot = Presence & { readOnly: boolean };

export type PresenceStore = {
  subscribe(listener: () => void): () => void;
  getSnapshot(): PresenceSnapshot;
  destroy(): void;
};

/**
 * The store listens to awareness only while something subscribes (React's
 * `useSyncExternalStore` subscribes and unsubscribes as it needs, twice in
 * development's StrictMode), so it never needs tearing down.
 */
export function createPresenceStore(source: PresenceSource): PresenceStore {
  const { awareness } = source;
  const listeners = new Set<() => void>();
  const read = (): PresenceSnapshot => ({
    ...readPresence(awareness.getStates(), awareness.clientID),
    readOnly: source.readOnly,
  });
  let snapshot = read();
  let signature = presenceSignature(snapshot);

  /** Re-reads; true when what presence shows changed. */
  const refresh = (): boolean => {
    const next = read();
    const nextSignature = presenceSignature(next);
    if (nextSignature === signature) return false;
    snapshot = next;
    signature = nextSignature;
    return true;
  };
  const onChange = () => {
    if (!refresh()) return;
    for (const listener of listeners) listener();
  };

  return {
    subscribe(listener) {
      if (listeners.size === 0) {
        awareness.on("change", onChange);
        // Anything that changed while nobody listened.
        refresh();
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) awareness.off("change", onChange);
      };
    },
    getSnapshot: () => snapshot,
    destroy() {
      listeners.clear();
      awareness.off("change", onChange);
    },
  };
}
