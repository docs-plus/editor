/**
 * A document's stored content, read without opening it (web library §6.1:
 * export never mounts editors and never takes a writer's lease). One
 * `readonly` transaction reads the snapshot and every update row, so the
 * result is one consistent moment even while another tab appends or
 * compacts; the rows are merged into one Yjs update.
 */
import * as Y from "yjs";

import type { LibraryDb } from "./library-db";
import { type SnapshotRow, STORES, type UpdateRow } from "./library-schema";

/** The document's stored state as one update, or null when nothing is stored. */
export async function readStoredState(
  library: LibraryDb,
  docId: string,
): Promise<Uint8Array | null> {
  const parts = await library.run<Uint8Array[]>(
    [STORES.snapshots, STORES.updates],
    "readonly",
    null,
    (tx, { done, guard }) => {
      const out: Uint8Array[] = [];
      done(out);
      const snapshot = tx.objectStore(STORES.snapshots).get(docId);
      const updates = tx
        .objectStore(STORES.updates)
        .index("by_doc")
        .getAll(library.docRange(docId));
      // Requests complete in order: the snapshot is read here too.
      updates.onsuccess = guard(() => {
        const snap = snapshot.result as SnapshotRow | undefined;
        if (snap?.data) out.push(snap.data);
        for (const row of updates.result as UpdateRow[]) out.push(row.data);
      });
    },
  );
  if (parts.length === 0) return null;
  return parts.length === 1 ? parts[0] : Y.mergeUpdates(parts);
}
