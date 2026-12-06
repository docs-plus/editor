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
 */
import { useState } from "react";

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
): DocListing {
  if (!snapshot.ready || isListedElsewhere) return "listed";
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

/** {@link docListing} for the document `id` shows, settled over time. */
export function useDocListing(
  snapshot: ListingSnapshot,
  id: string | null,
  isListedElsewhere: boolean,
): DocListing {
  const next =
    id === null ? "listed" : docListing(snapshot, id, isListedElsewhere);
  const [last, setLast] = useState({ id, listing: next });
  const listing = last.id === id ? settleListing(last.listing, next) : next;
  if (last.id !== id || last.listing !== listing) setLast({ id, listing });
  return listing;
}
