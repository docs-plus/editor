import { Extension } from "@tiptap/core";
import { type EditorState, Plugin, type Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

/** The parts of ProseMirror's view that are internal and untyped. */
interface ViewInternals {
  /** Set by ProseMirror's own focus handler, after plugins' handlers. */
  focused?: boolean;
  domObserver?: { flush?(): void };
}

/**
 * Lets ProseMirror's observer read a selection the browser has moved but
 * ProseMirror hasn't read yet (reached through a cast, as in the comments
 * controller, #381): before a decoration-only transaction (#382) and
 * before a key (#387). Only once ProseMirror has handled focus itself: while
 * a focus event is still with plugins (Tiptap's focus transaction), the
 * DOM caret is wherever the browser put it on focus, which ProseMirror is
 * about to replace with the editor's own, and reading it would jump the
 * caret to the start. Never mid-composition: the IME owns the DOM then.
 */
export function adoptPendingSelection(view: EditorView): void {
  const internals = view as unknown as ViewInternals;
  if (!internals.focused || view.composing || !view.hasFocus()) return;
  internals.domObserver?.flush?.();
}

/**
 * A click moves the DOM selection at mousedown/mouseup, and ProseMirror
 * reads it on the next `selectionchange`, which can come tens of
 * milliseconds later on a busy page (#382). A transaction dispatched in
 * that gap that changes decorations but neither the document nor the
 * selection (a collaborator's caret moving: y-tiptap's
 * `awarenessUpdated`; a decoration layer; an action preview) redraws the
 * decorated DOM, and `updateStateInner` then writes the state's old
 * selection back over the DOM (`selectionToDOM`): the click is lost and
 * the caret stays where it was.
 *
 * Before such a transaction runs, this lets ProseMirror's observer read
 * the pending selection (one selection-only transaction, exactly what the
 * late `selectionchange` would have dispatched), then moves the waiting
 * transaction onto that selection, since it still carries the old one and
 * would otherwise put it back. Typed text is read in the microtask after
 * it lands, so between tasks (a click, a socket message) the observer
 * holds nothing else. Typing changes the document and selection moves
 * set it, so neither does any of this work: two getter reads. The one
 * meta-only transaction a keystroke causes, y-tiptap's redraw for the
 * typist's own caret broadcast a task later, finds the DOM selection
 * already read: a `getSelection()` and a comparison, no layout.
 */
export const AdoptPendingSelection = Extension.create({
  name: "adoptPendingSelection",
  // Its key handler must run before every keymap (the highest elsewhere
  // is UniqueID's 10,000), or a shortcut would act on the old selection.
  // Safe at the head of the dispatch chain too: the middleware only reads
  // the DOM selection and re-aims a step-less transaction at it.
  priority: 100_000,

  /**
   * Keys act on the selection the user sees (#387). The browser moves the
   * selection by itself for Home, End and Shift+arrows, and Chromium queues
   * the `selectionchange` behind input, so on a busy page the next key's
   * keydown ran against the old selection: Shift+Home then ⌘B stored bold
   * at the caret instead of bolding the line, and Shift+Home then
   * Backspace deleted one character. ProseMirror's own keydown flushes
   * DOM changes only (`forceFlush`), so this reads the selection first.
   * When ProseMirror already has it nothing changes: one DOM selection
   * read per key. Key 229 is an IME's; ProseMirror skips its flush too.
   */
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handleKeyDown(view, event) {
            if (event.keyCode === 229) return false;
            adoptPendingSelection(view);
            return false;
          },
        },
      }),
    ];
  },

  dispatchTransaction({ transaction, next }) {
    const { editor } = this;
    if (
      transaction.docChanged ||
      transaction.selectionSet ||
      editor.isCapturingTransaction
    ) {
      next(transaction);
      return;
    }
    const { view } = editor;
    const before = view.state;
    adoptPendingSelection(view);
    const after = view.state;
    if (after === before || rebase(transaction, after)) next(transaction);
  },
});

/**
 * Moves a step-less transaction onto the state the selection read made;
 * false when it no longer applies. It keeps its own stored marks (⌘B at a
 * caret clicked a moment ago), which `setSelection` would clear. Should
 * the read change the document after all (DOM changes still queued in the
 * same task, or a plugin's `appendTransaction`), ProseMirror would throw on
 * the waiting transaction, whose metas may hold positions in the old
 * document, so it is dropped: every `appendTransaction` here waits for a
 * document change, so only a meta-only transaction (a caret broadcast, a
 * decoration layer, a Find or slash meta) dispatched while DOM changes are
 * still queued could be lost, and the next one redraws it.
 */
function rebase(transaction: Transaction, state: EditorState): boolean {
  if (state.doc !== transaction.doc) return false;
  const marks = transaction.storedMarksSet
    ? transaction.storedMarks
    : state.storedMarks;
  transaction.setSelection(state.selection);
  if (marks) transaction.setStoredMarks(marks);
  return true;
}
