import { Extension, isMacOS, type KeyboardShortcutCommand } from "@tiptap/core";
import { isChangeOrigin } from "@tiptap/extension-collaboration";
import {
  Plugin,
  PluginKey,
  type Selection as PmSelection,
  TextSelection,
} from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

import { adoptPendingSelection } from "@/extensions/pending-selection/adopt-pending-selection";

type Alter = "move" | "extend";
type Direction = "backward" | "forward";

/**
 * Whether the last line move went forward, leaving the head at the end of
 * a line, which at a soft wrap is the same position as the next line's
 * start. The DOM keeps that caret's affinity, but a collapse loses it, so
 * a backward move toward the anchor from there steps back a character
 * first. Plugin state rather than a DOM or position match: a
 * collaborator's edit (a y-sync transaction) keeps it wherever their caret
 * splits the text, and any other selection or document change (a click,
 * an arrow key, a selection-handle drag, typing) clears it. Yjs undo and
 * redo are y-sync transactions too, so they keep it; stepping back from
 * a restored head lands on the line the selection ends on. A head put at
 * a wrap some other way (Shift+→, Shift+click) is not known here, and
 * Shift+Home from it stays on the next line: a limit of the macOS path,
 * where the native key selected to the document's start.
 */
const lineEndKey = new PluginKey<boolean>("lineBoundaryEnd");

const isAtLineEnd = (view: EditorView, current: PmSelection): boolean =>
  !!lineEndKey.getState(view.state) && !!current.$head.nodeBefore?.isText;

/**
 * Moves the caret (or the selection's head) to the start or end of the
 * visual line it is on, as `Selection.modify` lays it out (soft wraps, bidi
 * and inline widgets included), then lets ProseMirror read the result at
 * once and scrolls it into view, as the native key does. False, so the
 * browser's own key runs, for a node, cell or gap selection, mid-composition,
 * without `Selection.modify`, or where the DOM selection is not in the
 * editor; on macOS that fallback is still the Cocoa binding (#401's
 * document-wide Shift+Home), accepted for those rare selections.
 */
export function moveToLineBoundary(
  view: EditorView,
  alter: Alter,
  direction: Direction,
): boolean {
  const before = view.state;
  const current = before.selection;
  if (view.composing || !(current instanceof TextSelection)) return false;
  const selection = (view.root as Document).getSelection?.();
  if (
    typeof selection?.modify !== "function" ||
    !selection.anchorNode ||
    !view.dom.contains(selection.focusNode)
  ) {
    return false;
  }
  const { anchor, head } = current;
  const towardAnchor = direction === "backward" ? head > anchor : head < anchor;
  if (alter === "extend" && towardAnchor) {
    // macOS extends a selection from its edge, not its focus, so moving the
    // focus back toward the anchor would grow the other side or swap the
    // anchor. Move the focus alone, then put the anchor back.
    const { anchorNode, anchorOffset } = selection;
    const stepBack = direction === "backward" && isAtLineEnd(view, current);
    selection.collapse(selection.focusNode, selection.focusOffset);
    if (stepBack) selection.modify("move", "backward", "character");
    selection.modify("move", direction, "lineboundary");
    const { focusNode, focusOffset } = selection;
    if (focusNode) {
      selection.setBaseAndExtent(
        anchorNode,
        anchorOffset,
        focusNode,
        focusOffset,
      );
    }
  } else {
    // A caret, or a focus moving away from the anchor: the focus is the
    // edge macOS moves, with its line affinity intact.
    selection.modify(alter, direction, "lineboundary");
  }
  adoptPendingSelection(view);
  // A handled key skips ProseMirror's "key" selection origin, so the read
  // selection would not scroll; the native key brings the caret into view.
  const tr = view.state.tr.setMeta(lineEndKey, direction === "forward");
  view.dispatch(view.state !== before ? tr.scrollIntoView() : tr);
  return true;
}

/**
 * Home and End act on the current visual line on macOS too (#401).
 * Windows and Linux browsers already do, so the keys stay native there;
 * macOS applies the Cocoa bindings, where Home and End only scroll and
 * Shift+Home / Shift+End select to the start or end of the whole
 * document: from the last line of a document with an empty title,
 * Shift+Home selected back into the title. ⌘←/⌘→ and ⌘↑/⌘↓ keep their
 * line and document moves. Runs only on these four keys; every other key
 * costs a keymap lookup. iPadOS Safari reports a Mac platform, so an iPad
 * with a hardware keyboard gets the same line keys.
 */
export const LineBoundaryKeys = Extension.create<{ macOS: boolean }>({
  name: "lineBoundaryKeys",

  addOptions() {
    return { macOS: isMacOS() };
  },

  addProseMirrorPlugins() {
    if (!this.options.macOS) return [];
    return [
      new Plugin<boolean>({
        key: lineEndKey,
        state: {
          init: () => false,
          apply: (tr, atEnd) =>
            tr.getMeta(lineEndKey) ??
            (atEnd &&
              (isChangeOrigin(tr) || (!tr.selectionSet && !tr.docChanged))),
        },
      }),
    ];
  },

  addKeyboardShortcuts(): Record<string, KeyboardShortcutCommand> {
    if (!this.options.macOS) return {};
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
