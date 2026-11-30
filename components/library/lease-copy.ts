/**
 * The writer-lease banner's copy (web library §9, W3), apart from the
 * component so tests can import it without React or CSS.
 */
export const LEASE_COPY = {
  openElsewhere:
    "This document is open for editing in another tab. You're seeing live changes, read-only.",
  unanswered:
    "The other tab isn't responding. If you edit here, that tab stops editing and keeps nothing unsaved.",
  moved: "Editing moved to another tab. Your changes from this tab were saved.",
  promoted: "You can edit here now.",
  editingHere: "Editing here.",
  noLocks:
    "Editing in more than one tab at once isn't supported in this browser. Use one tab per document.",
} as const;
