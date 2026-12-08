import { HocuspocusProvider } from "@hocuspocus/provider";
import type { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

import {
  getHocuspocusToken,
  getSharedHocuspocusSocket,
} from "@/lib/hocuspocus";
import {
  bindLocalCopy,
  getLocalDocStore,
  LOCAL_ORIGIN,
  type LocalBinding,
  OFFLINE_CLEARED_CHANNEL,
  OFFLINE_EDIT_BUDGET_BYTES,
  removeLocalCopy,
} from "@/lib/offline";
import {
  type AcknowledgedClocks,
  claimClientId,
  deviceClocks,
} from "@/lib/sync/acknowledged-clocks";
import { ClientLocks } from "@/lib/sync/client-locks";
import {
  followClientId,
  type OverlapHint,
  parseOverlapHint,
} from "@/lib/sync/overlap-hint";
import { reissueClocks } from "@/lib/sync/overlap-recovery";
import { verifyOnSync } from "@/lib/sync/overlap-verify";
import {
  RETRYABLE_CLOSE_REASONS,
  RETRYABLE_STABLE_MS,
  RETRYABLE_TRIES,
  retryableDelayMs,
} from "@/lib/sync/retryable-refusals";

/** How long an unused session stays open before it detaches. */
const RELEASE_DELAY_MS = 1000;

/** How often a released session with unsynced edits checks whether it can go. */
const DIRTY_RECHECK_MS = 5000;

/** Close reason Hocuspocus sends when an update would exceed the size cap. */
export const DOCUMENT_TOO_LARGE_REASON = "document_too_large";
/** Auth refusal for a document that was deleted (tombstoned). */
export const DOCUMENT_DELETED_REASON = "document_deleted";
/** Local pause: too many edits collected offline (clears on sync). */
export const OFFLINE_BUDGET_REASON = "offline_budget";
/** Auth refusal for a bundle older than the server's minimum client schema. */
export const CLIENT_OUTDATED_REASON = "client_outdated";
/** Close reason for an update naming a node or mark the server does not allow. */
export const SCHEMA_REJECTED_REASON = "schema_rejected";
/**
 * Load refusal and close reason while the server is over its memory budget
 * (`HOCUS_MAX_LOADED_DOC_BYTES`): syncing stops until the person reloads.
 */
export const SERVER_BUSY_REASON = "server_busy";
/**
 * Close reason for an update rewriting clocks the server holds: retried
 * ({@link RETRYABLE_CLOSE_REASONS}), and the reason a document pauses with
 * once the tries run out.
 */
export const UPDATE_OVERLAP_REASON = "update_overlap";

/**
 * Close reasons after which the document stops syncing: every reconnect
 * would resend the refused update, and enough retries get the visitor's IP
 * banned by Throttle. The device copy is kept.
 */
const STOP_SYNC_CLOSE_REASONS = new Set([
  DOCUMENT_TOO_LARGE_REASON,
  SCHEMA_REJECTED_REASON,
  SERVER_BUSY_REASON,
]);

/**
 * How long to wait for the local copy before connecting without it.
 * Applying it after the provider synced would upload the whole copy again,
 * so a copy read later is never applied: saves merge into it on the device,
 * and it loads on the next open.
 */
const HYDRATE_TIMEOUT_MS = 1000;

export type CollabSession = {
  doc: Y.Doc;
  provider: HocuspocusProvider;
  /**
   * Why this document's edits are refused (size, deleted, offline budget,
   * outdated client, schema refusal, server busy).
   */
  rejectedReason: string | null;
  /** The document was rendered from its offline copy before the server synced. */
  hasLocalCopy: boolean;
  /**
   * The document has synced with the server at least once, so its content
   * is real even while the socket is down (the provider resets `isSynced`
   * on every disconnect).
   */
  hasSynced: boolean;
};

type Entry = CollabSession & {
  refs: number;
  /** Local edits the server has not acknowledged yet. */
  dirty: boolean;
  /** Bytes of local edits made while not synced. */
  offlineBytes: number;
  binding: LocalBinding | null;
  listeners: Set<() => void>;
  releaseTimer?: ReturnType<typeof setTimeout>;
  /** Retryable refusals in a row, kept across syncs until a stable stretch. */
  retryTries: number;
  retryTimer?: ReturnType<typeof setTimeout>;
  stableTimer?: ReturnType<typeof setTimeout>;
  /** Which of this document's clocks someone else wrote first (#414). */
  overlapHint: OverlapHint | null;
  /** Clocks the server acknowledged, per id this session owns (#414). */
  acknowledged: AcknowledgedClocks;
  /** The device locks on the ids this session owns (#422). */
  locks: ClientLocks;
};

function notify(entry: Entry): void {
  for (const listener of entry.listeners) listener();
}

function reject(entry: Entry, reason: string): void {
  if (entry.rejectedReason === reason) return;
  entry.rejectedReason = reason;
  notify(entry);
}

const sessions = new Map<string, Entry>();
const unsyncedListeners = new Set<() => void>();

function setDirty(entry: Entry, dirty: boolean): void {
  if (entry.dirty === dirty) return;
  entry.dirty = dirty;
  for (const listener of unsyncedListeners) listener();
}

/** Calls `listener` whenever `hasUnsyncedCollabChanges()` may have changed. */
export function subscribeUnsyncedChanges(listener: () => void): () => void {
  unsyncedListeners.add(listener);
  return () => {
    unsyncedListeners.delete(listener);
  };
}

/**
 * True while any open or recently closed document has local edits the
 * server has not acknowledged (typed offline, or still in flight).
 */
export function hasUnsyncedCollabChanges(): boolean {
  for (const entry of sessions.values()) if (entry.dirty) return true;
  return false;
}

/**
 * One Y.Doc and provider per document name, shared by every component that
 * needs it and multiplexed on the shared WebSocket.
 *
 * Release is deferred: on a shared socket, detaching sends a Close for the
 * document name, and an attach for the same name right after (React
 * StrictMode's mount/unmount/mount, or switching back to a tab) races that
 * Close on the server and loses the connection. Reusing the live session
 * within the delay avoids the round trip entirely.
 */
export function acquireCollabSession(name: string): CollabSession {
  const existing = sessions.get(name);
  if (existing) {
    clearTimeout(existing.releaseTimer);
    existing.releaseTimer = undefined;
    existing.refs++;
    return existing;
  }
  const doc = new Y.Doc();
  const token = getHocuspocusToken();
  const provider = new HocuspocusProvider({
    websocketProvider: getSharedHocuspocusSocket(),
    name,
    document: doc,
    ...(token ? { token } : {}),
  });
  const entry: Entry = {
    doc,
    provider,
    refs: 1,
    rejectedReason: null,
    hasSynced: false,
    hasLocalCopy: false,
    dirty: false,
    offlineBytes: 0,
    binding: null,
    listeners: new Set(),
    retryTries: 0,
    overlapHint: null,
    acknowledged: new Map(),
    locks: new ClientLocks(name),
  };
  provider.on("synced", () => {
    // Save the first server copy now, not after the debounce: the tab list
    // may already be on the device, and a reload offline in between would
    // show this document's tab with nothing to open.
    if (!entry.hasSynced) void entry.binding?.flush();
    entry.hasSynced = true;
    entry.offlineBytes = 0;
    entry.overlapHint = null;
    if (entry.rejectedReason === OFFLINE_BUDGET_REASON) {
      entry.rejectedReason = null;
    }
    // Synced without another retryable refusal for a while: start over.
    clearTimeout(entry.stableTimer);
    entry.stableTimer = setTimeout(() => {
      entry.retryTries = 0;
    }, RETRYABLE_STABLE_MS);
    notify(entry);
  });
  // Local edits (y-prosemirror, seeding, tab list changes) have an origin
  // other than the provider. Restoring the offline copy is not an edit. A
  // refused document can never sync them.
  doc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin === provider || origin === LOCAL_ORIGIN) return;
    if (entry.rejectedReason) return;
    setDirty(entry, true);
    if (provider.isSynced) return;
    entry.offlineBytes += update.byteLength;
    if (entry.offlineBytes > OFFLINE_EDIT_BUDGET_BYTES) {
      reject(entry, OFFLINE_BUDGET_REASON);
    }
  });
  // Yjs takes a fresh client id when a remote update writes at its own,
  // and so does a re-issue (#414): presence moves with it.
  doc.on("afterTransactionCleanup", () => {
    if (provider.awareness) followClientId(provider.awareness, doc);
  });
  // A reconnect re-sends what the server took past its last acknowledgement,
  // so someone writing those clocks first is refused, not skipped. A
  // re-send the server never answers, through every re-sync, pauses the
  // document as a refusal's last try does (#428), unless the server never
  // echoes a check (older than #434: as before it, #443).
  verifyOnSync(provider, doc, entry.acknowledged, {
    onStuck: () => {
      provider.detach();
      setDirty(entry, false);
      reject(entry, UPDATE_OVERLAP_REASON);
    },
  });
  // Sent right before an `update_overlap` close when someone else wrote
  // this document's next clocks first: re-issued before the rejoin.
  provider.on("stateless", ({ payload }: { payload: string }) => {
    const hint = parseOverlapHint(payload);
    if (hint) entry.overlapHint = hint;
  });
  // The provider resets its count to 1 on every (re)connect and counts down
  // as the server acknowledges, so 0 means the server has everything.
  provider.on("unsyncedChanges", ({ number }: { number: number }) => {
    if (number === 0) setDirty(entry, false);
  });
  provider.on("authenticationFailed", ({ reason }: { reason: string }) => {
    if (reason === CLIENT_OUTDATED_REASON) {
      // Re-authenticating on every reconnect would only be refused again.
      // Keep the device copy: the reloaded bundle uploads it. Unsynced
      // edits stay dirty, so the session (and its copy) is not released.
      provider.detach();
      reject(entry, CLIENT_OUTDATED_REASON);
      return;
    }
    // A refused document (deleted tab, rate limit) will never acknowledge.
    setDirty(entry, false);
    if (reason === SERVER_BUSY_REASON) {
      // Every rejoin would be refused again until the server has room.
      // The device copy stays; Reload tries again.
      provider.detach();
      reject(entry, SERVER_BUSY_REASON);
      return;
    }
    if (reason !== DOCUMENT_DELETED_REASON) return;
    // Deleted while this copy was away: never resurrect it from the device.
    provider.detach();
    entry.binding?.destroy();
    removeLocalCopy(name);
    reject(entry, DOCUMENT_DELETED_REASON);
  });
  provider.on("close", ({ event }: { event: { reason?: string } }) => {
    const reason = event.reason ?? "";
    // The offline pause leaves the provider attached; other refusals detach.
    const detached =
      entry.rejectedReason !== null &&
      entry.rejectedReason !== OFFLINE_BUDGET_REASON;
    if (detached) return;
    if (RETRYABLE_CLOSE_REASONS.has(reason)) {
      retryAfterRefusal(entry, name, reason);
      return;
    }
    if (!STOP_SYNC_CLOSE_REASONS.has(reason)) return;
    provider.detach();
    setDirty(entry, false);
    reject(entry, reason);
  });

  attachWithLocalCopy(entry, name);
  sessions.set(name, entry);
  return entry;
}

/**
 * A retryable refusal ({@link RETRYABLE_CLOSE_REASONS}): the server closed
 * this document, so rejoin after a backoff (detach, then attach, which
 * authenticates and syncs again); past {@link RETRYABLE_TRIES} in a row,
 * stop like a refusal, keeping the device copy, until the person reloads.
 */
function retryAfterRefusal(entry: Entry, name: string, reason: string): void {
  clearTimeout(entry.stableTimer);
  clearTimeout(entry.retryTimer);
  entry.retryTries += 1;
  detachClosed(entry.provider);
  const hint = reason === UPDATE_OVERLAP_REASON ? entry.overlapHint : null;
  entry.overlapHint = null;
  if (entry.retryTries > RETRYABLE_TRIES) {
    setDirty(entry, false);
    reject(entry, reason);
    return;
  }
  // Someone else wrote this document's clocks from `hint` on first (#414):
  // re-issued under a fresh client id while detached, so the re-issue goes
  // out with the rejoin's sync step 2. An earlier page load's id is
  // re-issued only once its device lock is this session's (#422).
  if (!hint) {
    rejoinAfter(entry, name);
    return;
  }
  const awareness = (entry.provider.awareness as Awareness | null) ?? null;
  void claimClientId(
    entry.doc,
    entry.acknowledged,
    hint.client,
    awareness,
  ).then(() => {
    if (sessions.get(name) !== entry) return;
    reissueClocks(entry.doc, hint, {
      awareness,
      acknowledged: entry.acknowledged,
    });
    rejoinAfter(entry, name);
  });
}

/** Attaches `entry` again after the refusal backoff. */
function rejoinAfter(entry: Entry, name: string): void {
  clearTimeout(entry.retryTimer);
  entry.retryTimer = setTimeout(() => {
    entry.retryTimer = undefined;
    // Edits made during the wait can run out the offline budget; that
    // pause lifts only on a sync, so rejoin through it.
    const paused =
      entry.rejectedReason !== null &&
      entry.rejectedReason !== OFFLINE_BUDGET_REASON;
    if (sessions.get(name) === entry && !paused) entry.provider.attach();
  }, retryableDelayMs(entry.retryTries));
}

/**
 * Detaches a provider whose document the server has just closed, without
 * asking the server to close it again: on the shared socket, that request
 * waits for the document's next authentication and closes the rejoin
 * (`provider_initiated`), which nothing retries.
 */
function detachClosed(provider: HocuspocusProvider): void {
  provider.configuration.websocketProvider.configuration.providerMap.delete(
    provider.effectiveName,
  );
  provider.detach();
}

/**
 * Drops one reference. A session with edits the server has not acknowledged
 * stays attached, however long the socket is down, so they are not lost: on
 * reconnect the provider's sync step 2 sends them.
 */
export function releaseCollabSession(name: string): void {
  const entry = sessions.get(name);
  if (!entry) return;
  entry.refs--;
  if (entry.refs > 0 || entry.releaseTimer) return;
  const tryRelease = () => {
    entry.releaseTimer = undefined;
    if (entry.refs > 0) return;
    if (entry.dirty) {
      entry.releaseTimer = setTimeout(tryRelease, DIRTY_RECHECK_MS);
      return;
    }
    sessions.delete(name);
    clearTimeout(entry.retryTimer);
    clearTimeout(entry.stableTimer);
    // The last save names the ids it owns before their locks go.
    void (entry.binding?.flush() ?? Promise.resolve()).finally(() => {
      entry.binding?.destroy();
      entry.locks.release();
    });
    entry.provider.destroy();
    entry.doc.destroy();
  };
  entry.releaseTimer = setTimeout(tryRelease, RELEASE_DELAY_MS);
}

/**
 * Restores the offline copy into the empty doc, then attaches the provider,
 * so the sync handshake only exchanges what either side is missing.
 */
function attachWithLocalCopy(entry: Entry, name: string): void {
  const store = getLocalDocStore();
  if (!store) {
    entry.provider.attach();
    return;
  }
  let attached = false;
  const attach = () => {
    if (attached || !sessions.has(name)) return;
    attached = true;
    entry.provider.attach();
  };
  // Every binding of this session saves with the generation it began with,
  // so a removal while the copy is still read also stops the rebind below.
  const generation = store.generation(name);
  // The ids earlier page loads wrote under come back with the copy (#422).
  const clientClocks = deviceClocks(entry.doc, entry.acknowledged, entry.locks);
  entry.binding = bindLocalCopy(entry.doc, name, store, {
    generation,
    clientClocks,
  });
  const timeout = setTimeout(() => {
    if (attached) return;
    // Too slow: connect without the copy; saves merge into it, so its
    // unsynced edits stay on the device and load on the next open.
    entry.binding?.destroy();
    entry.binding = bindLocalCopy(entry.doc, name, store, {
      hydrate: false,
      generation,
      clientClocks,
    });
    attach();
  }, HYDRATE_TIMEOUT_MS);
  void entry.binding.hydrated.then((hasCopy) => {
    if (attached) return;
    clearTimeout(timeout);
    if (hasCopy) {
      entry.hasLocalCopy = true;
      notify(entry);
    }
    attach();
  });
}

/** Ready to render: synced with the server once, or restored from the device. */
export function isSessionReady(session: CollabSession): boolean {
  return session.provider.isSynced || session.hasSynced || session.hasLocalCopy;
}

/** Calls `listener` when the session becomes ready, syncs or is refused. */
export function subscribeSession(
  session: CollabSession,
  listener: () => void,
): () => void {
  const entry = session as Entry;
  entry.listeners.add(listener);
  return () => {
    entry.listeners.delete(listener);
  };
}

/**
 * Deletes a document's offline copy and stops saving it (tab closed or
 * document deleted), so a session still open or releasing cannot write it
 * back.
 */
export function forgetLocalCopy(name: string): void {
  const entry = sessions.get(name);
  if (entry?.binding) {
    entry.binding.destroy();
    entry.binding = null;
  }
  removeLocalCopy(name);
}

/**
 * Writes every pending offline copy now (page hidden or closing, or before
 * a reload); with `force`, every open document's copy, pending or not
 * (another tab deleted the offline copies). Settles once every write has
 * finished or failed.
 */
export async function flushAllLocalCopies(force = false): Promise<void> {
  await Promise.allSettled(
    [...sessions.values()].map((entry) => entry.binding?.flush(force)),
  );
}

if (typeof window !== "undefined") {
  // Another tab deleted the offline copies: write ours again at once.
  if (typeof BroadcastChannel !== "undefined") {
    new BroadcastChannel(OFFLINE_CLEARED_CHANNEL).onmessage = () =>
      void flushAllLocalCopies(true);
  }
  window.addEventListener("pagehide", () => void flushAllLocalCopies());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void flushAllLocalCopies();
  });
}

/** Names of sessions still open or holding unsynced edits. */
export function liveSessionNames(): Set<string> {
  return new Set(sessions.keys());
}

/**
 * Calls `handler` on every sync of the session's provider, and right away
 * if it is already ready: a reused session will not emit `synced` again,
 * one reused while offline still holds its content, and one restored from
 * its offline copy can render before the server answers.
 */
export function onSynced(
  session: CollabSession,
  handler: () => void,
): () => void {
  let ready = isSessionReady(session);
  const onChange = () => {
    if (ready || !isSessionReady(session)) return;
    ready = true;
    handler();
  };
  session.provider.on("synced", handler);
  const unsubscribe = subscribeSession(session, onChange);
  if (ready) handler();
  return () => {
    session.provider.off("synced", handler);
    unsubscribe();
  };
}
