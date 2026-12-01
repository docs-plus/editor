/**
 * The Updated marker (P4.8; details spec §7): a document someone else
 * changed since you last opened it. Desktop stamps `remoteChangedAt` on
 * every `remote` update it stores; opening the document, and closing or
 * leaving it, move `openedAt` past it, which clears the marker. The
 * document a window shows is never marked there.
 */
import type { DocumentEntry } from "@/lib/platform/document-index";

export const UPDATED_LABEL = "Updated";
export const UPDATED_HINT = "Someone else changed it since you last opened it";

export function isUpdated(
  entry: DocumentEntry,
  /** The document this window shows: never marked while you watch it. */
  activeId?: string | null,
): boolean {
  const changed = entry.remoteChangedAt;
  return (
    entry.id !== activeId &&
    changed !== undefined &&
    changed > (entry.openedAt ?? 0)
  );
}
