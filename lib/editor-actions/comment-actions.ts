import type { Editor } from "@tiptap/core";

import type { AnyAction, Enabled } from "@/lib/editor-actions/types";
import { emitUiIntent, type UiIntent } from "@/lib/editor-actions/ui-intents";
import { MessageSquarePlusIcon } from "@/lib/icons";

/**
 * Comments (P4.9, contract A19). Prefix `comment.`. The comments design
 * §11.1 entry points (bubble, menu, palette) all run `comment.add`; the
 * draft card that answers it is P4.10's. No keywords: within P4.9's
 * 150 B ledger line they don't fit.
 *
 * The bubble's 💬 (bubble design P5, §7.6): the lucide `MessageSquarePlus`
 * icon, only in a build that has comments (`NEXT_PUBLIC_COMMENTS=on`, or
 * dev, as `document-editor.tsx` mounts them). The condition is constant at
 * build time, so the web sandbox, which never offers the action, drops the
 * icon (its import stays: 13 B). A static named import, never `require`:
 * a `require` of the barrel keeps every icon in it (+6,136 B with comments
 * on).
 */
const COMMENTS_BUILT =
  process.env.NEXT_PUBLIC_COMMENTS === "on" ||
  process.env.NODE_ENV !== "production";

const gates = new WeakMap<Editor, () => boolean>();

/**
 * Marks `editor` as one whose document takes comments, with its
 * `canComment()` gate (comments design §6.2); returns the unmark. Nothing
 * on the web sandbox or the Playground calls it, so there the action is
 * neither offered nor enabled.
 */
export function setCommentGate(
  editor: Editor,
  canComment: () => boolean,
): () => void {
  gates.set(editor, canComment);
  return () => {
    if (gates.get(editor) === canComment) gates.delete(editor);
  };
}

const commentGate = (editor: Editor) => gates.get(editor)?.() ?? false;

const NO_COMMENTS: Enabled = { reason: "Comments aren't available here." };

const addCommentAction: AnyAction = {
  id: "comment.add",
  label: "Comment",
  group: "insert",
  contexts: "any",
  ...(COMMENTS_BUILT ? { icon: MessageSquarePlusIcon } : {}),
  // Not a text edit: reading mode allows comments and `canComment()`, not
  // the central read-only gate, refuses view links (§6.2).
  mutates: false,
  offered: (ctx) => ctx.can("comment", commentGate),
  enabled: (ctx) => (ctx.can("comment", commentGate) ? true : NO_COMMENTS),
  run: (editor) =>
    commentGate(editor) && emitUiIntent(editor, { type: "comment.add" }),
};

/**
 * The palette's comment views (§11.5, §11.2), offered wherever comments
 * are mounted, view links included:
 * the panel, Next and Previous comment (no default key), and Hide
 * Comments. Each only asks the comments layer (P4.10) through an intent.
 */
/** Comments are mounted here: a view link reads them too (§6.1). */
const commentsOn = (editor: Editor) => gates.has(editor);

/**
 * Hide Comments is on: the comments layer marks the pane, so this check
 * needs none of its code.
 */
const commentsHidden = (editor: Editor) =>
  !!editor.view.dom
    .closest(".document-editor-wrapper")
    ?.hasAttribute("data-comments-hidden");

const view = (
  id: string,
  label: string,
  intent: UiIntent,
  shown: (editor: Editor) => boolean = commentsOn,
): AnyAction => ({
  id,
  label,
  group: "view",
  contexts: "any",
  mutates: false,
  offered: (ctx) => ctx.can(id, shown),
  enabled: () => true,
  run: (editor) => commentsOn(editor) && emitUiIntent(editor, intent),
});

export const commentActions: readonly AnyAction[] = [
  addCommentAction,
  view("comment.panel", "Comments", { type: "comments.panel" }),
  view("comment.next", "Next comment", { type: "comments.step", dir: 1 }),
  view("comment.prev", "Previous comment", { type: "comments.step", dir: -1 }),
  // One of the two, as the comments are: the label says what it does.
  view(
    "comment.hide",
    "Hide Comments",
    { type: "comments.hide" },
    (editor) => commentsOn(editor) && !commentsHidden(editor),
  ),
  view(
    "comment.show",
    "Show Comments",
    { type: "comments.hide" },
    (editor) => commentsOn(editor) && commentsHidden(editor),
  ),
];
