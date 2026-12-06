/**
 * Where the library has the document a window shows (UX §5.3, #446).
 *
 * - `listed`: in the library's lists (or the Playground, or a template,
 *   which the lists never show), or the library isn't loaded yet.
 * - `trashed`: in the Trash: readable here, not editable.
 * - `unlisted`: in neither yet. A document joined or made a moment ago is
 *   stored before the library lists it, so the window waits on the
 *   skeleton; it is never called trashed for that.
 *
 * An index that doesn't list the Trash's documents (`trashed` left out)
 * can't tell the last two apart: a document it doesn't list is trashed.
 */
import type { LibraryIndexSnapshot } from "@/lib/platform/document-index";

export type DocListing = "listed" | "trashed" | "unlisted";

export function docListing(
  snapshot: Pick<LibraryIndexSnapshot, "ready" | "items" | "trashed">,
  id: string,
  isListedElsewhere: boolean,
): DocListing {
  if (!snapshot.ready || isListedElsewhere) return "listed";
  if (snapshot.items.some((doc) => doc.id === id)) return "listed";
  if (!snapshot.trashed) return "trashed";
  return snapshot.trashed.some((doc) => doc.id === id) ? "trashed" : "unlisted";
}
