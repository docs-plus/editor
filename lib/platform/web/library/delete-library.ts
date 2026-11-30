/**
 * **Delete my library from this browser…** (web library §6.5): the one
 * place the web library deletes its database, and only from the person's
 * own click in that dialog ([Delete everything], after
 * `DELETE_CONFIRM_DELAY_MS`). The kill switch (`NEXT_PUBLIC_LIBRARY=0`,
 * §2.8) never wipes anything: `library-flag.test.ts` checks that this is
 * the only file here that calls `deleteDatabase`, and that the flag's
 * module doesn't import it.
 */
import { LIBRARY_DB_NAME } from "./library-schema";

export type DeleteLibraryResult = "deleted" | "failed";

/**
 * Deletes the library database and its eviction marker. The caller first
 * closes this tab's connection; another tab's open connection gets a
 * `versionchange` (it closes and asks for a reload), and while one stays
 * open the delete waits: `onBlocked` is called once, and the delete still
 * completes when that tab lets go. Clearing the marker first means a
 * half-finished delete reads as a fresh start, never as "removed by the
 * browser".
 */
export function deleteLibrary(input: {
  factory: IDBFactory;
  markerStorage?: Pick<Storage, "removeItem">;
  markerKey: string;
  name?: string;
  onBlocked?: () => void;
}): Promise<DeleteLibraryResult> {
  try {
    input.markerStorage?.removeItem(input.markerKey);
  } catch {
    // Blocked site data: nothing to clear.
  }
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = input.factory.deleteDatabase(input.name ?? LIBRARY_DB_NAME);
    } catch {
      resolve("failed");
      return;
    }
    request.onblocked = () => input.onBlocked?.();
    request.onsuccess = () => resolve("deleted");
    request.onerror = () => resolve("failed");
  });
}
