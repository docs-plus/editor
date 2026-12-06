import type { Editor } from "@tiptap/core";
import { TaskItem } from "@tiptap/extension-list";

import { toggleTask } from "./toggle-task";

/**
 * Keys on a focused box: Space toggles it and keeps focus there (Tiptap's
 * own change handler would move focus to the editor's old caret), Escape
 * puts the caret at the end of the task's first line. Tab and Shift-Tab
 * are left to the browser: `stopEvent` keeps every box event away from
 * ProseMirror, so no editor key (indent, list sink) sees them (#503).
 */
function onBoxKey(
  event: KeyboardEvent,
  editor: Editor,
  getPos: () => number | undefined,
): void {
  if (event.altKey || event.ctrlKey || event.metaKey || event.isComposing)
    return;
  if (event.key !== " " && event.key !== "Escape") return;
  event.preventDefault();
  event.stopPropagation();
  const pos = getPos();
  if (pos === undefined) return;
  if (event.key === " ") {
    if (editor.isEditable) toggleTask(editor, pos);
    return;
  }
  const line = editor.state.doc.nodeAt(pos)?.firstChild;
  editor.commands.focus(pos + 1 + (line ? line.nodeSize - 1 : 0));
}

/**
 * Tiptap's task item with keyboard access (#503). The box is out of the
 * Tab order: the editor is one Tab stop (Tab indents inside it), and a
 * long list must not become a run of stops. Mod-Alt-Enter in a task's
 * text toggles it (the registry's `list.toggleTask`; Mod-Enter is the
 * hard break's, and `exitCode`'s in a code block); screen readers still
 * reach and press the boxes. A box focused anyway (a screen reader, a
 * script) takes Tab as a focus move, Space and Escape as above.
 */
export const KeyboardTaskItem = TaskItem.extend({
  addKeyboardShortcuts() {
    return {
      ...this.parent?.(),
      "Mod-Alt-Enter": () => this.editor.isEditable && toggleTask(this.editor),
    };
  },

  addNodeView() {
    const createView = this.parent?.();
    if (!createView) return null;
    return (props) => {
      const view = createView(props);
      const box = view.dom.querySelector("input");
      if (!box) return view;
      box.tabIndex = -1;
      box.addEventListener("keydown", (event) =>
        onBoxKey(event, props.editor, props.getPos),
      );
      return { ...view, stopEvent: (event: Event) => event.target === box };
    };
  },
});
