/**
 * The iOS first-run card's "for good" (phones and tablets §3.2, M23):
 * [Use in Safari for now] closes it in this library and it never comes
 * back. Kept in the library's own `meta`, so Delete my library clears it
 * with everything else.
 */
import type { LibraryDb } from "./library-db";
import { type MetaRow, STORES } from "./library-schema";

/** `meta` key (the library's own; nothing else writes it). */
export const IOS_CARD_DISMISSED_KEY = "ios_first_run_card_dismissed_at";

/** True once [Use in Safari for now] was chosen in this library. */
export function readIosCardDismissed(library: LibraryDb): Promise<boolean> {
  return library.run<boolean>(
    [STORES.meta],
    "readonly",
    null,
    (tx, { done, guard }) => {
      const request = tx.objectStore(STORES.meta).get(IOS_CARD_DISMISSED_KEY);
      request.onsuccess = guard(() => {
        const row = request.result as MetaRow | undefined;
        done(typeof row?.value === "number");
      });
    },
  );
}

export async function dismissIosCard(
  library: LibraryDb,
  now: number,
): Promise<void> {
  library.assertWritable();
  await library.run([STORES.meta], "readwrite", "relaxed", (tx, { done }) => {
    tx.objectStore(STORES.meta).put({
      key: IOS_CARD_DISMISSED_KEY,
      value: now,
    } satisfies MetaRow);
    done(undefined);
  });
}
