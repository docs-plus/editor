/**
 * The Updated marker (P4.8; details spec §7): a document someone else
 * changed since you last opened it. Desktop stamps `remoteChangedAt` on
 * every `remote` update it stores (format 3); opening the document moves
 * `openedAt` past it, which clears the marker.
 */
import type { DocumentEntry } from "@/lib/platform/document-index";

export const UPDATED_LABEL = "Updated";
export const UPDATED_HINT = "Someone else changed it since you last opened it";

export function isUpdated(entry: DocumentEntry): boolean {
  const changed = entry.remoteChangedAt;
  return changed !== undefined && changed > (entry.openedAt ?? 0);
}
