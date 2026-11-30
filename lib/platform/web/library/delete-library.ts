/**
 * **Delete my library from this browser…** (web library §6.5): the one
 * place the web library deletes its database, and only from the person's
 * own click in that dialog ([Delete everything], after
 * `DELETE_CONFIRM_DELAY_MS`; the dialog owns its [Delete everything] and
 * [Cancel] buttons). The kill switch (`NEXT_PUBLIC_LIBRARY=0`, §2.8) never
 * wipes anything: `library-flag.test.ts` checks, across the app's code,
 * that only this file deletes the library database and that only an
 * allowlisted dialog imports it.
 *
 * Other tabs: each closes its connection on `versionchange` and reports
 * `library_deleted` (`library-db.ts`). One that doesn't let go blocks the
 * delete: `onBlocked` fires, and the delete completes when it closes.
 */
import { LIBRARY_DB_NAME } from "./library-schema";

export type DeleteLibraryResult = "deleted" | "failed";

/** The `localStorage` the eviction marker lives in (`eviction.ts`). */
export type MarkerStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/**
 * Deletes the library database and its eviction marker. The marker goes
 * first, so a delete interrupted half-way reads as a fresh start, never
 * as "Your browser removed the documents"; if the delete fails, the
 * marker is put back, because the library is still there.
 */
export function deleteLibrary(input: {
  factory: IDBFactory;
  markerStorage: MarkerStore | undefined;
  markerKey: string;
  onBlocked?: () => void;
}): Promise<DeleteLibraryResult> {
  const { markerStorage, markerKey } = input;
  let marker: string | null = null;
  try {
    marker = markerStorage?.getItem(markerKey) ?? null;
    markerStorage?.removeItem(markerKey);
  } catch {
    // Blocked site data: there is no marker to clear.
  }
  const restoreMarker = () => {
    if (marker === null) return;
    try {
      markerStorage?.setItem(markerKey, marker);
    } catch {
      // Nothing more to do: the next start reads it as a fresh library.
    }
  };
  return new Promise((resolve) => {
    let request: IDBOpenDBRequest;
    try {
      request = input.factory.deleteDatabase(LIBRARY_DB_NAME);
    } catch {
      restoreMarker();
      resolve("failed");
      return;
    }
    request.onblocked = () => input.onBlocked?.();
    request.onsuccess = () => resolve("deleted");
    request.onerror = () => {
      restoreMarker();
      resolve("failed");
    };
  });
}
