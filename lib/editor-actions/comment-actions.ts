import type { Editor } from "@tiptap/core";

import type { AnyAction, Enabled } from "@/lib/editor-actions/types";
import { emitUiIntent, type UiIntent } from "@/lib/editor-actions/ui-intents";

/**
 * Comments (P4.9, contract A19). Prefix `comment.`. The comments design
 * §11.1 entry points (bubble, menu, palette) all run `comment.add`; the
 * draft card that answers it is P4.10's. No icon and no keywords yet:
 * within P4.9's 150 B ledger line they don't fit (the lucide
 * `MessageSquarePlus` icon alone measured 141 B gz); the bubble's 💬
 * (bubble design P5) adds the icon on its own line.
 */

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
