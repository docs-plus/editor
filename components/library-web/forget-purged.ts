import type { UnloadJournal } from "@/lib/platform/web/library/unload-journal";

/** What a purge must clear besides the index rows. */
type PurgedHolders = {
  blobs: { recount(docId: string, hexes: readonly never[]): Promise<unknown> };
  journal: Pick<UnloadJournal, "remove">;
};

/**
 * The index's `onPurged`: a purged document names no image any more, and
 * keeps no unload-journal entry (#479: an import may bring its id back, and
 * the entry would be replayed into it).
 */
export function forgetPurged({
  blobs,
  journal,
}: PurgedHolders): (ids: readonly string[]) => void {
  return (ids) => {
    for (const id of ids) {
      void blobs.recount(id, []).catch(() => {});
      journal.remove(id);
    }
  };
}
