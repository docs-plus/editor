import type { Editor } from "@tiptap/core";
import type { ResolvedPos } from "@tiptap/pm/model";
import { yUndoPluginKey } from "@tiptap/y-tiptap";

/**
 * The task item whose text holds `$pos` (the innermost one, for nested
 * tasks), or null. A code block in a task is not its text.
 */
export function taskItemPosAt($pos: ResolvedPos): number | null {
  if ($pos.parent.type.spec.code) return null;
  for (let depth = $pos.depth; depth > 0; depth--) {
    if ($pos.node(depth).type.name === "taskItem") return $pos.before(depth);
  }
  return null;
}

/**
 * Flips the task item at `pos` (default: the one the selection starts
 * in) as an undo step of its own: Yjs merges changes less than 500 ms
 * apart, so a toggle right after typing would undo the typing too.
 * False when there is no task there.
 */
export function toggleTask(
  editor: Editor,
  pos = taskItemPosAt(editor.state.selection.$from),
): boolean {
  const node = pos === null ? null : editor.state.doc.nodeAt(pos);
  if (pos === null || node?.type.name !== "taskItem") return false;
  const undo = yUndoPluginKey.getState(editor.state)?.undoManager;
  undo?.stopCapturing();
  editor.view.dispatch(
    editor.state.tr.setNodeAttribute(pos, "checked", !node.attrs.checked),
  );
  undo?.stopCapturing();
  return true;
}
