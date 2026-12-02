import { Extension } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

import { adoptPendingSelection } from "@/extensions/pending-selection/adopt-pending-selection";

type Alter = "move" | "extend";
type Direction = "backward" | "forward";

/**
 * Moves the caret (or the selection's head) to the start or end of the
 * visual line it is on, as `Selection.modify` lays it out (soft wraps, bidi
 * and inline widgets included), then lets ProseMirror read the result at
 * once. False, so the browser's own key runs, for a node or cell selection,
 * mid-composition, or where the DOM selection is not in the editor.
 */
export function moveToLineBoundary(
  view: EditorView,
  alter: Alter,
  direction: Direction,
): boolean {
  if (view.composing || !(view.state.selection instanceof TextSelection)) {
    return false;
  }
  const selection = (view.root as Document).getSelection?.();
  if (
    typeof selection?.modify !== "function" ||
    !view.dom.contains(selection.focusNode)
  ) {
    return false;
  }
  selection.modify(alter, direction, "lineboundary");
  adoptPendingSelection(view);
  return true;
}

/**
 * Home and End act on the current visual line on every platform (#401).
 * Windows and Linux browsers already do; macOS applies the Cocoa bindings,
 * where Home and End only scroll and Shift+Home / Shift+End select to the
 * start or end of the whole document: from the last line of a document
 * with an empty title, Shift+Home selected back into the title. ⌘←/⌘→ and
 * ⌘↑/⌘↓ (and Ctrl+Home/End elsewhere) keep their line and document moves.
 * Runs only on these four keys; every other key costs a keymap lookup.
 */
export const LineBoundaryKeys = Extension.create({
  name: "lineBoundaryKeys",

  addKeyboardShortcuts() {
    const to = (alter: Alter, direction: Direction) => () =>
      moveToLineBoundary(this.editor.view, alter, direction);
    return {
      Home: to("move", "backward"),
      "Shift-Home": to("extend", "backward"),
      End: to("move", "forward"),
      "Shift-End": to("extend", "forward"),
    };
  },
});
