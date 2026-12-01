/**
 * Every comments string of the UI (comments design §11.10), in one place
 * so the e2e suite and the design review read the same copy. Rows owned
 * by later PRs (P4.11 sharing and copies, the Report path) are not here
 * yet.
 */
import type { CommentRefusal } from "@/lib/comments/store";

export const COMMENT_COPY = {
  button: "Comment",
  buttonMac: "Comment (⌥⌘M)",
  draftPlaceholder: "Add a comment…",
  replyPlaceholder: "Reply…",
  post: "Comment",
  postReply: "Reply",
  cancel: "Cancel",
  save: "Save",
  discardTitle: "Discard this comment?",
  keepEditing: "Keep Editing",
  discard: "Discard",
  noText: "Select text to comment on.",
  commentingAs: "Commenting as",
  change: "Change",
  tooLong: "Comments can be up to 2,000 characters.",
  threadsFull:
    "This document has 300 comments, the most it can hold. Delete resolved comments to add more.",
  repliesFull:
    "This thread has 100 replies, the most it can hold. Start a new comment.",
  storageFull:
    "Comments in this document are full. Delete resolved comments to add more.",
  rate: "You're commenting very fast. Wait a moment and try again.",
  offline: "Will be sent when you're back online.",
  viewLink:
    "You can read this document and its comments. Ask for an edit link to comment.",
  newerDocument: "Update TinyDocy to comment on this document.",
  sizeLimit: "This document reached its size limit, so comments are read-only.",
  serverReadOnly: "Comments are read-only on the server right now.",
  /** An edit link on a share made view-only for everyone. */
  shareViewOnly:
    "Editing was turned off for everyone, so comments are read-only too.",
  /** A share that stopped syncing (ended, out of date, refused). */
  stopped: "This document stopped syncing, so comments are read-only.",
  playground: "Comments aren't available in the Playground.",
  emptyOpenMac: "No comments yet. Select text and press ⌥⌘M to comment.",
  emptyOpen: "No comments yet. Select text and choose Comment.",
  emptyResolved: "No resolved comments.",
  noOpen: "No open comments.",
  detached: "Detached",
  /** The New dot's name for assistive tech (§11.9). */
  newThread: "New",
  detachedLine: "The text this comment was on was deleted or changed.",
  reattach: "Re-attach to selection",
  reattachNoSelection: "Select text, then re-attach.",
  resolve: "Resolve",
  reopen: "Reopen",
  resolvedPill: "Resolved.",
  deletedPill: "Comment deleted.",
  undo: "Undo",
  deletedReply: "Reply deleted",
  edited: "(edited)",
  edit: "Edit",
  delete: "Delete",
  threadGone: "Your reply wasn't posted because this comment was deleted.",
  copyReply: "Copy Reply",
  newerThread: "This comment was made in a newer TinyDocy. Update to see it.",
  names: "Names aren't verified.",
  panel: "Comments",
  railLabel: "Comments beside the text",
  closePanel: "Close comments",
  openTab: "Open",
  resolvedTab: "Resolved",
  sortLabel: "Sort",
  sortDocument: "Document order",
  sortNewest: "Newest",
  hide: "Hide Comments",
  show: "Show Comments",
  folded: "In a folded section",
  markerLabel: "Show comments on this line",
  // Suggested replacement (§9.2, P4.12).
  suggestToggle: "Suggest a change",
  suggestSpans: "Select text inside one paragraph to suggest a change.",
  suggestLong: "Select less text to suggest a change.",
  suggestionField: "Suggested text",
  suggestionLabel: "Suggested change",
  apply: "Apply",
  stale: "The text has changed since this suggestion. Edit it by hand.",
  replacesFormatting: "Replaces formatting in this range.",
  appliedPill: "Suggestion applied.",
  alreadyResolved: "This comment is already resolved.",
} as const;

/** "Applied by Ana" (§11.10): a thread resolved by Apply. */
export const appliedBy = (name: string) => `Applied by ${name}`;

/** The suggestion for screen readers: "Replace “old” with “new”." */
export const suggestionDescription = (quote: string, suggestion: string) =>
  `Replace “${quote}” with “${suggestion}”.`;

/** "Delete this comment and its 2 replies?", and the live suffix (§11.10). */
export function deleteThreadQuestion(replies: number, shared: boolean): string {
  const tail =
    replies === 0
      ? "Delete this comment?"
      : replies === 1
        ? "Delete this comment and its reply?"
        : `Delete this comment and its ${replies} replies?`;
  return shared ? `${tail} It's deleted for everyone with the link.` : tail;
}

/** Under the field, from 1,800 characters (§11.10). */
export const charactersLeft = (left: number): string =>
  `${left.toLocaleString("en-US")} ${left === 1 ? "character" : "characters"} left`;

/** "Resolved by Ana · 14:10". */
export const resolvedBy = (name: string, time: string): string =>
  `Resolved by ${name} · ${time}`;

/** The panel tabs: "Open (5)". */
export const tabLabel = (name: string, count: number): string =>
  `${name} (${count})`;

/** A thread's accessible name (§11.5). */
export function threadLabel(
  author: string,
  quote: string,
  replies: number,
): string {
  const tail =
    replies === 0 ? "" : replies === 1 ? ", 1 reply" : `, ${replies} replies`;
  return `Comment by ${author} on “${quote}”${tail}`;
}

/** Why a write was refused, in the words of §11.10. */
export function refusalCopy(reason: CommentRefusal): string {
  switch (reason) {
    case "too-long":
      return COMMENT_COPY.tooLong;
    case "threads-full":
      return COMMENT_COPY.threadsFull;
    case "replies-full":
    case "messages-full":
      return COMMENT_COPY.repliesFull;
    case "storage-full":
      return COMMENT_COPY.storageFull;
    case "rate":
      return COMMENT_COPY.rate;
    case "empty":
      return COMMENT_COPY.noText;
    case "newer":
      return COMMENT_COPY.newerThread;
    case "missing":
      return COMMENT_COPY.threadGone;
    case "not-own":
    case "not-allowed":
      return COMMENT_COPY.viewLink;
    case "stale":
      return COMMENT_COPY.stale;
    case "resolved":
      return COMMENT_COPY.alreadyResolved;
  }
}

/**
 * Why comments can't be written here, for the panel footer and disabled
 * controls, from the editor's read-only reason and role (§11.10).
 */
export function blockedCopy(
  role: "edit" | "view" | "owner",
  readOnlyReason: string | null,
  serverReadOnly = false,
): string | null {
  if (role === "view") return COMMENT_COPY.viewLink;
  if (serverReadOnly) return COMMENT_COPY.serverReadOnly;
  // An edit link on a share made view-only for everyone (the session's
  // reason), not "ask for an edit link": they have one.
  if (readOnlyReason === "view_only") return COMMENT_COPY.shareViewOnly;
  if (readOnlyReason === "stopped") return COMMENT_COPY.stopped;
  if (readOnlyReason === "document_too_large") return COMMENT_COPY.sizeLimit;
  if (readOnlyReason === "outdated") {
    return COMMENT_COPY.newerDocument;
  }
  return null;
}
