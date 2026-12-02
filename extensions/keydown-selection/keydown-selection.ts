/**
 * Keys act on the selection the user sees (#387). ProseMirror reads a
 * selection the browser moved by itself (Home, End, Shift+arrows) on
 * `selectionchange`, an event Chromium queues behind input: while the main
 * thread is busy the next key's keydown can run first, against the old
 * selection. Shift+Home then ⌘B stored bold at the caret instead of bolding
 * the line, and Shift+Home then Backspace deleted one character instead of
 * the selection. ProseMirror's own keydown flushes pending DOM mutations
 * only, so this handler, which runs before every keymap, makes the read
 * `selectionchange` would have made. Nothing changes when ProseMirror has
 * already seen the selection, so typing pays one DOM selection read.
 */
import { Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

/** ProseMirror's DOM observer: internal, so typed here. */
type ObservedView = EditorView & { domObserver?: { flush(): void } };

export const KeydownSelectionSync = Extension.create({
  name: "keydownSelectionSync",
  // Ahead of every keymap (the highest elsewhere is UniqueID's 10 000).
  priority: 100_000,
  addProseMirrorPlugins: () => [
    new Plugin({
      props: {
        handleKeyDown(view) {
          (view as ObservedView).domObserver?.flush();
          return false;
        },
      },
    }),
  ],
});
