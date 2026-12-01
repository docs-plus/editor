/**
 * Keeping `doc_blobs` true to what is stored (image store spec §3.4, I10).
 * A recount is the FULL set a document references, so it must never be
 * read from a state that might not be stored, and never drop an image this
 * window stored a moment ago whose node isn't in a stored state yet:
 *
 *   put (provisional row) → recount (compaction) → insert the node → crash
 *
 * would otherwise leave the stored document referencing a dropped row,
 * collected 30 days later.
 *
 * - {@link withPendingRefs}: every hash this window `put` for a document is
 *   "pending" until a recount names it (a stored state referenced it), and
 *   every recount for that document sends the pending hashes too, so they
 *   stay current. A pending hash the document never uses is dropped at the
 *   first recount of a later session (or after this one, never re-sent).
 * - {@link recountStoredStates}: `local-session`'s `onStoredState` hook. It
 *   reads the refs of the hydrated state at open and of each compaction's
 *   encoded state, then recounts once that state is stored. Recounting at
 *   open repairs rows a crash left behind.
 *
 * Pure: the desktop root wires both around its `IpcBlobStore`; the web
 * library (W11) will do the same.
 */
import type * as Y from "yjs";

import type { AssetHex } from "@/lib/assets/asset-ref";
import { collectAssetRefs } from "@/lib/assets/doc-asset-refs";
import type { BlobStore } from "@/lib/platform/blob-store";

export type PendingRefsStore = BlobStore & {
  /** Hashes stored for `docId` that no recount has named yet (tests). */
  pending(docId: string): ReadonlySet<AssetHex>;
};

export function withPendingRefs(store: BlobStore): PendingRefsStore {
  const pending = new Map<string, Set<AssetHex>>();
  const of = (docId: string) => {
    let set = pending.get(docId);
    if (!set) {
      set = new Set();
      pending.set(docId, set);
    }
    return set;
  };
  const wrapped: PendingRefsStore = {
    pending: (docId) => pending.get(docId) ?? new Set(),
    async put(docId, bytes, mime, origin) {
      const stored = await store.put(docId, bytes, mime, origin);
      of(docId).add(stored.hex);
      return stored;
    },
    url: (hex) => store.url(hex),
    get: (hex) => store.get(hex),
    has: (hexes) => store.has(hexes),
    async recount(docId, hexes) {
      const waiting = of(docId);
      await store.recount(docId, [...new Set([...hexes, ...waiting])]);
      // Named by a stored state: its row stays current from now on.
      for (const hex of hexes) waiting.delete(hex);
      if (waiting.size === 0) pending.delete(docId);
    },
    gc: (now) => store.gc(now),
  };
  const { ensure, missingReason, watchMissing } = store;
  if (ensure) wrapped.ensure = (hex, docId) => ensure.call(store, hex, docId);
  if (missingReason)
    wrapped.missingReason = (hex) => missingReason.call(store, hex);
  if (watchMissing)
    wrapped.watchMissing = (hex, listener) =>
      watchMissing.call(store, hex, listener);
  return wrapped;
}

/**
 * `local-session`'s `onStoredState` for an image store: the refs are read
 * from the state as it is stored, and recounted once it is.
 */
export function recountStoredStates(store: BlobStore) {
  return (docId: string, doc: Y.Doc) => {
    const refs = collectAssetRefs(doc);
    return () => store.recount(docId, refs);
  };
}
