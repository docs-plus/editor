import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

import { editorActions } from "@/lib/editor-actions";
import { runAction } from "@/lib/editor-actions/registry";
import { emitUiIntent } from "@/lib/editor-actions/ui-intents";

/**
 * ProseMirror reads native selection changes (Shift+Arrow) on the async
 * `selectionchange` event. Leaving for the toolbar before it fires would
 * keep a stale selection, which Esc then restores; read it now.
 */
function flushDomSelection(view: EditorView): void {
  (view as unknown as { domObserver?: { flush(): void } }).domObserver?.flush();
}

type HeadingFilterKeyEvent = Pick<
  KeyboardEvent,
  "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
>;

/**
 * ⌘⇧F / Ctrl+Shift+F, the heading filter (UX spec §4.6). The letter is
 * `event.key` on Latin layouts (Dvorak's F is F) and the physical key
 * (`KeyF`) on others, where `event.key` is a Persian, Arabic or Cyrillic
 * letter, as Find matches its keys (`components/find/find-keys.ts`).
 */
export function isHeadingFilterKey(event: HeadingFilterKeyEvent): boolean {
  if (!(event.metaKey || event.ctrlKey) || !event.shiftKey || event.altKey)
    return false;
  if (/^[a-z]$/i.test(event.key)) return event.key.toLowerCase() === "f";
  return event.code === "KeyF";
}

/**
 * D1's keys (contract §3.4): each key is bound by exactly one extension.
 * - `Mod-\` runs `format.clear` through the registry gate (read-only safe).
 * - `Alt-F10` asks the shell to move focus to the toolbar (the selection
 *   bubble when it is open, else the row); Esc there returns here.
 * - ⌘⇧F asks the shell to toggle the heading filter, only while the
 *   editor has focus, on any keyboard layout (`isHeadingFilterKey`).
 */
export const EditorActionShortcuts = Extension.create({
  name: "editorActionShortcuts",

  addKeyboardShortcuts() {
    return {
      "Mod-\\": () => {
        const clear = editorActions.get("format.clear");
        return clear ? runAction(this.editor, clear) : false;
      },
      "Alt-F10": () => {
        flushDomSelection(this.editor.view);
        return emitUiIntent(this.editor, { type: "toolbar.focus" });
      },
    };
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin({
        key: new PluginKey("headingFilterKey"),
        props: {
          handleKeyDown: (_view, event) =>
            isHeadingFilterKey(event) &&
            emitUiIntent(editor, { type: "filter.toggle" }),
        },
      }),
    ];
  },
});
