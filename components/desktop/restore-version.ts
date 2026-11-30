/**
 * Restore This Version (P2.9b; UX §5.5): a daily snapshot's content becomes
 * the document's again, as one forward edit through the editor. y-tiptap
 * turns it into Yjs updates its `UndoManager` tracks, so ⌘Z and the pill's
 * Undo both put the document back in one step (the "Preferred" path of
 * §5.5's open check). Nothing is deleted, and no "are you sure?" is asked:
 * Undo is the safety net.
 *
 * The document opens in this window first; the edit waits for its editor.
 * A lazy desktop module: it adds nothing to the editor chunk.
 */
import type { Editor, JSONContent } from "@tiptap/core";
import { yUndoPluginKey } from "@tiptap/y-tiptap";

import { announce } from "@/lib/announce";

import { dayLabel } from "./file-words";
import { documentEditor } from "./window-chrome";

/** How long to wait for the document's editor after it opened. */
export const EDITOR_WAIT_MS = 10_000;

/** Resolves with the first editor `ready` accepts, or null after `ms`. */
export function waitForEditor(
  ready: (editor: Editor) => boolean,
  ms = EDITOR_WAIT_MS,
): Promise<Editor | null> {
  return new Promise((resolve) => {
    const started = performance.now();
    const look = () => {
      const editor = documentEditor();
      if (editor && ready(editor)) resolve(editor);
      else if (performance.now() - started >= ms) resolve(null);
      else requestAnimationFrame(look);
    };
    look();
  });
}

/**
 * Replaces the editor's content with `json` as one undo step: capture
 * stops before and after, so it never merges with typing around it.
 */
export function applyVersion(editor: Editor, json: JSONContent): boolean {
  const manager = yUndoPluginKey.getState(editor.state)?.undoManager;
  manager?.stopCapturing();
  const applied = editor.commands.setContent(json, { emitUpdate: true });
  manager?.stopCapturing();
  return applied;
}

export type RestoreRequest = {
  docId: string;
  title: string;
  /** The snapshot's day (`YYYY-MM-DD`). */
  date: string;
  json: JSONContent;
  /** The document this window shows now, if any. */
  shownDocId: string | null;
  /** Opens the document in this window; false when it couldn't. */
  open: (docId: string) => Promise<boolean>;
};

/** The pill after a restore (UX §5.5). */
export function restoredMessage(title: string, date: string): string {
  const day = dayLabel(date);
  const when = /^(Today|Yesterday)$/.test(day)
    ? day.toLowerCase()
    : `on ${day}`;
  return `Restored “${title || "Untitled"}” to how it was ${when}.`;
}

export async function restoreVersion(
  request: RestoreRequest,
): Promise<boolean> {
  const before = documentEditor();
  const shown = request.shownDocId === request.docId && before !== null;
  if (!shown && !(await request.open(request.docId))) return false;
  // A newly opened document gets a new editor; wait for it, never the old.
  const editor = shown
    ? before
    : await waitForEditor((candidate) => candidate !== before);
  if (!editor) {
    announce("Couldn't restore that version.");
    return false;
  }
  if (!editor.isEditable) {
    announce("This document can't be changed now, so nothing was restored.");
    return false;
  }
  if (!applyVersion(editor, request.json)) {
    announce("Couldn't restore that version.");
    return false;
  }
  announce(restoredMessage(request.title, request.date), {
    done: true,
    action: {
      label: "Undo",
      run: () => {
        if (!editor.isDestroyed) editor.chain().focus().undo().run();
      },
    },
  });
  return true;
}
