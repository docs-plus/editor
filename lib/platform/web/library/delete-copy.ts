/**
 * The copy for a delete in another tab (web library §9, W6), in a module of
 * its own: the library's eager banner (`library-problem.tsx`) needs only
 * this, not the rest of `storage-states.ts`.
 */
import type { StateCopy } from "./storage-states";

/**
 * Proposed copy (not in §9; owner to confirm) for the states a delete in
 * another tab causes:
 * - `deletedElsewhere`: this tab gets `library_deleted` (`library-db.ts`);
 *   the root drops its queued edits and disarms `beforeunload`.
 * - `deleteBlocked`: the deleting tab's `onBlocked`, while another tab
 *   holds the library open.
 */
export const DELETE_ELSEWHERE_COPY = {
  deletedElsewhere: {
    lines: [
      "Your documents in this browser were deleted from another tab. Reload to start an empty library.",
    ],
    actions: ["reload"],
  } satisfies StateCopy,
  deleteBlocked: {
    lines: [
      "Close your other TinyDocy tabs to finish deleting. The documents are deleted as soon as they close.",
    ],
    actions: [],
  } satisfies StateCopy,
};
