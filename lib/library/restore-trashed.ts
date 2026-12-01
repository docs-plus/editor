/**
 * Restores Trash items and words the one announcement for it (details
 * §4, Trash): the Trash list's Restore and a link card's Restore (LK4)
 * both say "Restored “X” to <folder>." or why nothing came back.
 */
import { entryTitle } from "@/lib/library/tree-rows";
import type { LibraryIndex, TrashedItem } from "@/lib/platform/document-index";

export const RESTORE_FAILED =
  "Couldn't restore that. It may have been deleted.";

function quote(text: string): string {
  return `“${text}”`;
}

/** Restores `items` (documents and folders); resolves to the announcement. */
export async function restoreTrashedItems(
  index: Pick<LibraryIndex, "restore" | "restoreFolder" | "snapshot">,
  items: readonly TrashedItem[],
): Promise<string> {
  const docs = items.filter((item) => item.kind === "doc");
  const folders = items.filter((item) => item.kind === "folder");
  const docResults =
    docs.length > 0
      ? ((await index.restore(
          docs.map((doc) => ({ id: doc.id, title: doc.title })),
        )) ?? {})
      : {};
  const folderResults = await Promise.all(
    folders.map((folder) => index.restoreFolder(folder.id)),
  );
  const restoredDocs = docs.filter((doc) => docResults[doc.id] === "restored");
  const restoredFolders = folders.filter(
    (_, at) =>
      folderResults[at] === "restored" ||
      folderResults[at] === "restored_to_root",
  );
  const count = restoredDocs.length + restoredFolders.length;
  if (count === 0) return RESTORE_FAILED;
  if (count > 1) return `Restored ${count} items.`;
  // The index, not a snapshot from before the restore.
  const folderName = (id: string | null) =>
    id === null
      ? "Library"
      : (index.snapshot().folders.find((folder) => folder.id === id)?.name ??
        "Library");
  if (restoredDocs.length === 1) {
    const doc = restoredDocs[0];
    const home = index.snapshot().items.find((entry) => entry.id === doc.id);
    return `Restored ${quote(entryTitle(doc))} to ${folderName(home?.folderId ?? null)}.`;
  }
  const folder = restoredFolders[0];
  return folderResults[folders.indexOf(folder)] === "restored_to_root"
    ? `Restored ${quote(folder.name)} to Library because its folder was deleted.`
    : `Restored ${quote(folder.name)} to ${folderName(folder.parentId)}.`;
}
