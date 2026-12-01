/**
 * Suggested replacements (comments design §9.2, P4.12): a thread whose head
 * carries `sg`, a one-line replacement for its anchored text, which Apply
 * writes as one ProseMirror transaction inside the editor's undo.
 *
 * - **Offering one** needs a range inside one textblock whose text fits the
 *   quote unclamped (`q` must equal the text, or the stale guard could
 *   never pass and Apply would replace text the writer never saw).
 * - **Stale guard:** Apply only while the anchored text, cleaned as a quote
 *   is, still equals `q`.
 * - **Formatting:** the range's marks go with it (the suggestion is plain
 *   text); the card says so first.
 *
 * Pure and lazy (the comments chunk): it reads ProseMirror values it is
 * given and imports nothing from the editor chunk.
 */
import type { Node as PMNode } from "@tiptap/pm/model";
import type { EditorState, Transaction } from "@tiptap/pm/state";

import type { CommentRange } from "@/lib/comments/anchors";
import { cleanLine, cleanQuote } from "@/lib/comments/clean";
import { CLIENT_LIMITS } from "@/lib/comments/limits";
import type { Id, ThreadHead } from "@/lib/comments/model";

/**
 * The meta an Apply carries: the thread and its new text's range, so the
 * re-anchor points the thread at the new text (§9.2).
 */
export const COMMENT_APPLY_META = "commentApply";

export interface CommentApply {
  tid: Id;
  from: number;
  to: number;
}

/** Why the draft card's Suggest a change is off for a range. */
export type SuggestRefusal = "spans" | "long";

/** The range's text inside one textblock, or why a suggestion can't be made. */
export function suggestableText(
  doc: PMNode,
  { from, to }: CommentRange,
): { ok: true; text: string } | { ok: false; reason: SuggestRefusal } {
  if (from < 0 || to > doc.content.size || from > to) {
    return { ok: false, reason: "spans" };
  }
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  if (!$from.parent.isTextblock || !$from.sameParent($to)) {
    return { ok: false, reason: "spans" };
  }
  // As `quoteOf` reads it: a leaf (a hard break) is a space.
  const text = doc.textBetween(from, to, " ", " ");
  if (text.length > CLIENT_LIMITS.quote) return { ok: false, reason: "long" };
  return { ok: true, text };
}

/**
 * The head's suggestion when it is one this version would write: a
 * non-empty single clean line within the limit (entry-check's rule for
 * `sg`). Anything else in the shared map is no suggestion at all.
 */
export function suggestionOf(head: ThreadHead | undefined): string | null {
  const sg: unknown = head?.sg;
  return typeof sg === "string" &&
    sg !== "" &&
    sg.length <= CLIENT_LIMITS.suggestion &&
    cleanLine(sg) === sg
    ? sg
    : null;
}

export interface SuggestionView {
  /** Apply would replace exactly the text the suggestion was made on. */
  fresh: boolean;
  /**
   * The plain-text replacement drops something: marks, or a non-text
   * inline node (a hard break, an inline image).
   */
  formatted: boolean;
}

/** Whether `head`'s suggestion still fits `range` in `doc` (§9.2). */
export function viewSuggestion(
  doc: PMNode,
  range: CommentRange | undefined,
  head: ThreadHead,
): SuggestionView {
  if (!suggestionOf(head) || !range || range.to > doc.content.size) {
    return { fresh: false, formatted: false };
  }
  const text = suggestableText(doc, range);
  const fresh = text.ok && cleanQuote(text.text) === head.q;
  let formatted = false;
  doc.nodesBetween(range.from, range.to, (node) => {
    if (node.isInline && (!node.isText || node.marks.length > 0)) {
      formatted = true;
    }
    return !formatted;
  });
  return { fresh, formatted };
}

/**
 * The Apply transaction: the range replaced by `sg` as plain text, with
 * the apply meta. Inside history (one undo step).
 */
export function applyTransaction(
  state: EditorState,
  tid: Id,
  range: CommentRange,
  sg: string,
): Transaction {
  const tr = state.tr.replaceWith(range.from, range.to, state.schema.text(sg));
  return tr.setMeta(COMMENT_APPLY_META, {
    tid,
    from: range.from,
    to: range.from + sg.length,
  } satisfies CommentApply);
}

/** y-tiptap's undo manager, as far as the pill's Undo needs it. */
export interface UndoManagerLike {
  undoStack: unknown[];
  stopCapturing(): void;
}

/**
 * The editor's Yjs undo manager, found by y-tiptap's plugin key name
 * (`y-undo$`): the lazy chunk must not import y-tiptap (contract A16).
 */
export function undoManagerOf(state: EditorState): UndoManagerLike | null {
  for (const plugin of state.plugins) {
    const key = (plugin as unknown as { key?: string }).key;
    if (typeof key === "string" && key.startsWith("y-undo$")) {
      const manager = (
        plugin.getState(state) as { undoManager?: UndoManagerLike } | undefined
      )?.undoManager;
      return manager ?? null;
    }
  }
  return null;
}
