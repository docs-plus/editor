/**
 * Go to (P4.7, details §8.2): scrolls the editor to a collaborator's
 * cursor. Your own selection doesn't move; their caret, drawn by the
 * caret extension, is what you then see. The cursor is a Yjs relative
 * position in their awareness state, resolved through the editor's sync
 * plugin. Nothing in it is trusted: anything that doesn't resolve to a
 * position inside the document does nothing.
 */
import type { Editor } from "@tiptap/core";
import {
  relativePositionToAbsolutePosition,
  ySyncPluginKey,
} from "@tiptap/y-tiptap";
import * as Y from "yjs";

import type { AwarenessLike } from "@/lib/presence/presence-store";

/** The document position of `clientId`'s cursor head, or null. */
export function cursorPosition(
  editor: Editor,
  awareness: AwarenessLike,
  clientId: number,
): number | null {
  const state = awareness.getStates().get(clientId) as
    | { cursor?: { head?: unknown }; viewer?: unknown }
    | undefined;
  if (!state || state.viewer === true || !state.cursor?.head) return null;
  const sync = ySyncPluginKey.getState(editor.state);
  if (!sync?.binding) return null;
  let head: Y.RelativePosition;
  try {
    head = Y.createRelativePositionFromJSON(state.cursor.head);
  } catch {
    return null;
  }
  let pos: number | null = null;
  try {
    pos = relativePositionToAbsolutePosition(
      sync.doc,
      sync.type,
      head,
      sync.binding.mapping,
    );
  } catch {
    return null;
  }
  if (pos === null || !Number.isInteger(pos)) return null;
  if (pos < 0 || pos > editor.state.doc.content.size) return null;
  return pos;
}

/** Scrolls `clientId`'s cursor into view; false if it can't be found. */
export function goToPerson(
  editor: Editor,
  awareness: AwarenessLike,
  clientId: number,
): boolean {
  const pos = cursorPosition(editor, awareness, clientId);
  if (pos === null) return false;
  let node: Node | null = null;
  try {
    node = editor.view.domAtPos(pos).node;
  } catch {
    return false;
  }
  const element = node instanceof Element ? node : node?.parentElement;
  if (!element) return false;
  const reduce =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  element.scrollIntoView({
    block: "center",
    behavior: reduce ? "auto" : "smooth",
  });
  return true;
}
