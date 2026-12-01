import type { Editor } from "@tiptap/core";

import type { AnyAction, Enabled } from "@/lib/editor-actions/types";
import { emitUiIntent } from "@/lib/editor-actions/ui-intents";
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

export const commentActions: readonly AnyAction[] = [addCommentAction];
