/**
 * Where the library has the document a window shows (UX §5.3, #446).
 *
 * - `listed`: in the library's lists (or the Playground, or a template,
 *   which the lists never show), or the library isn't loaded yet.
 * - `trashed`: in the Trash (a document or a template): readable here,
 *   not editable.
 * - `unlisted`: in neither yet. A document joined or made a moment ago is
 *   stored before the library lists it, so the window waits on the
 *   skeleton (`FirstSyncGate`, at most `UNLISTED_WAIT_MS`); it is never
 *   called trashed for that.
 *
 * An index that doesn't list the Trash's documents (`trashed` left out)
 * can't tell the last two apart: a document it doesn't list is trashed.
 *
 * Until the library's first load, storage's answer when the window loaded
 * the document decides ({@link withTrashAtOpen}, #480): a document reopened
 * at launch from the Trash is read-only from its first frame, and any
 * other is editable at once, never held for the lists.
 */
import { useState, useSyncExternalStore } from "react";

import type { DocStore } from "@/lib/platform/doc-store";
import type { LibraryIndexSnapshot } from "@/lib/platform/document-index";

export type DocListing = "listed" | "trashed" | "unlisted";

type ListingSnapshot = Pick<
  LibraryIndexSnapshot,
  "ready" | "items" | "trash" | "trashed"
>;

/**
 * The document's Trash row, for its title. `trashed` holds documents alone
 * or in trashed folders; `trash` also holds trashed templates, which
 * `trashed` leaves out (they have no link key to show "In Trash" for).
 */
export function trashedEntry(
  snapshot: ListingSnapshot,
  id: string,
): { title: string } | undefined {
  const doc = snapshot.trashed?.find((entry) => entry.id === id);
  if (doc) return doc;
  for (const item of snapshot.trash)
    if (item.kind === "doc" && item.id === id) return item;
  return undefined;
}

export function docListing(
  snapshot: ListingSnapshot,
  id: string,
  isListedElsewhere: boolean,
  trashedAtOpen = false,
): DocListing {
  if (!snapshot.ready) return trashedAtOpen ? "trashed" : "listed";
  if (isListedElsewhere) return "listed";
  if (snapshot.items.some((doc) => doc.id === id)) return "listed";
  if (trashedEntry(snapshot, id)) return "trashed";
  return snapshot.trashed ? "unlisted" : "trashed";
}

/**
 * A document shown as trashed stays trashed while the library lists it
 * nowhere. A guard for a future path, not today's: no desktop control
 * empties the Trash yet, but `RpcLibraryIndex.purgeTrash` drops every
 * Trash row at once, before storage would refuse to delete the open
 * document and a reload list it again.
 */
export function settleListing(
  previous: DocListing,
  next: DocListing,
): DocListing {
  return previous === "trashed" && next === "unlisted" ? "trashed" : next;
}

/** Which documents were in the Trash when this window loaded them. */
export interface TrashAtOpen {
  has(docId: string): boolean;
  /** Calls `listener` when an answer changes. Returns the unsubscribe. */
  subscribe(listener: () => void): () => void;
}

/**
 * `store`, recording each load's `trashed` bit (#480). The bit comes with
 * the content (`doc.open`, one row storage reads anyway), and is recorded
 * before the session sees the content, so the shell knows it before the
 * editor can mount: no extra call, and no wait for a document that isn't
 * trashed.
 */
export function withTrashAtOpen(store: DocStore): {
  store: DocStore;
  trashAtOpen: TrashAtOpen;
} {
  const trashed = new Set<string>();
  const listeners = new Set<() => void>();
  return {
    store: {
      append: (docId, record) => store.append(docId, record),
      compact: (docId, state, upToSeq) => store.compact(docId, state, upToSeq),
      close: (docId) => store.close(docId),
      flush: () => store.flush(),
      async load(docId) {
        const loaded = await store.load(docId);
        const was = trashed.has(docId);
        if (loaded.trashed === true) trashed.add(docId);
        else trashed.delete(docId);
        if (was !== trashed.has(docId))
          for (const listener of listeners) listener();
        return loaded;
      },
    },
    trashAtOpen: {
      has: (docId) => trashed.has(docId),
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  };
}

const NO_TRASH_AT_OPEN: TrashAtOpen = {
  has: () => false,
  subscribe: () => () => {},
};

/** {@link docListing} for the document `id` shows, settled over time. */
export function useDocListing(
  snapshot: ListingSnapshot,
  id: string | null,
  isListedElsewhere: boolean,
  trashAtOpen: TrashAtOpen = NO_TRASH_AT_OPEN,
): DocListing {
  const read = () => id !== null && trashAtOpen.has(id);
  const trashedAtOpen = useSyncExternalStore(trashAtOpen.subscribe, read, read);
  const next =
    id === null
      ? "listed"
      : docListing(snapshot, id, isListedElsewhere, trashedAtOpen);
  const [last, setLast] = useState({ id, listing: next });
  const listing = last.id === id ? settleListing(last.listing, next) : next;
  if (last.id !== id || last.listing !== listing) setLast({ id, listing });
  return listing;
}
