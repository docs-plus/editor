import { getHocuspocusWsUrl } from "@/lib/hocuspocus";
import { deleteShareAssetCache } from "@/lib/sharing/share-asset-db";

import { createIndexedDbBackend, LocalDocStore } from "./local-doc-store";
import { forgetSentClocks } from "./sent-record";

/**
 * Build-time switch for offline copies of documents (default on). `0`
 * disables them and deletes copies already stored in the browser.
 */
export const OFFLINE_CACHE_ENABLED =
  process.env.NEXT_PUBLIC_OFFLINE_CACHE?.trim() !== "0";

/** Offline edits a document may collect before editing pauses (512 KiB). */
export const OFFLINE_EDIT_BUDGET_BYTES = 512 * 1024;

const DB_NAME = "tinydocy-offline";

let store: LocalDocStore | null | undefined;

function serverHost(): string {
  try {
    return new URL(getHocuspocusWsUrl()).host;
  } catch {
    return "unknown";
  }
}

/** The browser's local copy store, or null when disabled or unavailable. */
export function getLocalDocStore(): LocalDocStore | null {
  if (store !== undefined) return store;
  if (typeof window === "undefined") return null;
  if (!OFFLINE_CACHE_ENABLED) {
    store = null;
    try {
      indexedDB.deleteDatabase(DB_NAME);
    } catch {
      // Nothing stored, or storage blocked.
    }
    void deleteShareAssetCache();
    forgetSentClocks();
    return store;
  }
  const backend = createIndexedDbBackend();
  store = backend ? new LocalDocStore(backend, serverHost()) : null;
  return store;
}

/** Deletes the local copy of one document (tab closed or deleted). */
export function removeLocalCopy(name: string): void {
  forgetSentClocks((document) => document !== name);
  void getLocalDocStore()
    ?.remove(name)
    .catch(() => {});
}

/**
 * Drops copies of documents no longer in the tab list, plus expired and
 * excess ones. `keep` names documents still open or with unsynced edits.
 */
export function sweepLocalCopies(
  wanted: ReadonlySet<string>,
  keep: ReadonlySet<string>,
): void {
  forgetSentClocks((document) => wanted.has(document) || keep.has(document));
  void getLocalDocStore()
    ?.prune({ keep, isWanted: (name) => wanted.has(name) })
    .catch(() => {});
}

/**
 * Told on this channel after "Delete offline copies": every tab writes its
 * open documents' copies again at once (`flushAllLocalCopies(true)`).
 */
export const OFFLINE_CLEARED_CHANNEL = "tinydocy-offline-cleared";

/**
 * Deletes the offline copies on this device ("Delete offline copies"),
 * including the images cached by shared-document pages (`/s/`, P4.3+),
 * except `keep` (the same rule as `prune`'s `keep` argument: the documents
 * this tab has open or holds unsynced edits for, `liveSessionNames()`).
 * Then it tells every other tab, which writes its open documents' copies
 * again. Edits made offline in documents open in no tab are lost.
 */
export async function clearOfflineData(
  keep: ReadonlySet<string>,
): Promise<void> {
  forgetSentClocks((document) => keep.has(document));
  await Promise.all([
    getLocalDocStore()?.clearExcept(keep),
    deleteShareAssetCache(),
  ]);
  if (typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(OFFLINE_CLEARED_CHANNEL);
  channel.postMessage("cleared");
  channel.close();
}
