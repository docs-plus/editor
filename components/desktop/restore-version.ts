/**
 * Restore This Version (P2.9b; UX §5.5): a daily snapshot's content becomes
 * the document's again, as one forward edit through the editor. y-tiptap
 * turns it into Yjs updates its `UndoManager` tracks, so ⌘Z and the pill's
 * Undo both put the document back in one step (the "Preferred" path of
 * §5.5's open check). Nothing is deleted, and no "are you sure?" is asked:
 * Undo is the safety net.
 *
 * The document opens in this window first, and the edit goes only to the
 * editor bound to that document (`data-document-id` on its shell wrapper),
 * never to one a later open put on screen. A lazy desktop module: it adds
 * nothing to the editor chunk.
 */
import type {
  Editor,
  JSONContent,
  TiptapEditorHTMLElement,
} from "@tiptap/core";
import { yUndoPluginKey } from "@tiptap/y-tiptap";

import { announce } from "@/lib/announce";

import { dayLabel } from "./file-words";

/** How long to wait for the document's editor after it opened. */
export const EDITOR_WAIT_MS = 10_000;

/** What opening the document in this window came to (`DesktopShell`). */
export type OpenOutcome = "opened" | "already_open" | "failed" | "superseded";

/** The live editor bound to `docId` in this window, if any. */
export function editorOf(docId: string): Editor | null {
  for (const root of document.querySelectorAll<HTMLElement>(
    "[data-document-id]",
  )) {
    if (root.dataset.documentId !== docId) continue;
    const dom = root.querySelector<TiptapEditorHTMLElement>(
      ".document-editor-content .ProseMirror",
    );
    const editor = dom?.editor;
    if (editor && !editor.isDestroyed) return editor;
  }
  return null;
}

/**
 * Resolves with `docId`'s editor once it is there, null after `ms`, or
 * "moved" once `isCurrent` says the window shows something else (the
 * person moved on: the restore stops quietly).
 */
export function waitForEditor(
  docId: string,
  ms = EDITOR_WAIT_MS,
  isCurrent: () => boolean = () => true,
): Promise<Editor | null | "moved"> {
  return new Promise((resolve) => {
    const started = performance.now();
    const look = () => {
      if (!isCurrent()) return resolve("moved");
      const editor = editorOf(docId);
      if (editor) resolve(editor);
      else if (performance.now() - started >= ms) resolve(null);
      else requestAnimationFrame(look);
    };
    look();
  });
}

type UndoManagerLike = { undoStack: unknown[]; stopCapturing(): void };

function undoManagerOf(editor: Editor): UndoManagerLike | null {
  try {
    return (
      (yUndoPluginKey.getState(editor.state)?.undoManager as
        | UndoManagerLike
        | undefined) ?? null
    );
  } catch {
    return null;
  }
}

/**
 * Replaces the editor's content with `json` as one undo step: capture
 * stops before and after, so it never merges with typing around it.
 * Content that doesn't fit the schema throws instead of emptying the
 * document (`errorOnInvalidContent`).
 */
export function applyVersion(editor: Editor, json: JSONContent): boolean {
  const manager = undoManagerOf(editor);
  manager?.stopCapturing();
  try {
    return editor.commands.setContent(json, {
      emitUpdate: true,
      errorOnInvalidContent: true,
    });
  } catch {
    return false;
  } finally {
    manager?.stopCapturing();
  }
}

export type RestoreRequest = {
  docId: string;
  title: string;
  /** The snapshot's day (`YYYY-MM-DD`). */
  date: string;
  json: JSONContent;
  /** The pill after it (default: {@link restoredMessage} for `date`). */
  message?: string;
  /**
   * Runs once the editor is there and editable, before the content
   * changes (version history saves the current text as a version). False
   * stops the restore; it says why itself.
   */
  beforeApply?: () => Promise<boolean>;
  /** Opens the document in this window (or finds it already shown). */
  open: (docId: string) => Promise<OpenOutcome>;
  /** The window still shows the document (the person hasn't moved on). */
  isCurrent?: () => boolean;
  /** Tests: how long to wait for the editor. */
  waitMs?: number;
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
  const name = request.title || "Untitled";
  const outcome = await request.open(request.docId);
  if (outcome === "already_open") {
    announce(`“${name}” is open in another window. Restore it there.`);
    return false;
  }
  // A newer open replaced this one: the person moved on; restore nothing.
  if (outcome === "superseded") return false;
  const editor =
    outcome === "opened"
      ? await waitForEditor(request.docId, request.waitMs, request.isCurrent)
      : null;
  if (editor === "moved") return false;
  if (!editor) {
    announce("Couldn't restore that version.");
    return false;
  }
  if (!editor.isEditable) {
    announce("This document can't be changed now, so nothing was restored.");
    return false;
  }
  if (request.beforeApply && !(await request.beforeApply())) return false;
  // `beforeApply` waited on storage: the person may have moved on.
  if (editor.isDestroyed || (request.isCurrent && !request.isCurrent())) {
    announce(`You left “${name}”, so nothing was restored.`);
    return false;
  }
  const manager = undoManagerOf(editor);
  const before = manager?.undoStack.length;
  if (!applyVersion(editor, request.json)) {
    announce(
      "That version couldn't be restored: it doesn't fit this document.",
    );
    return false;
  }
  // The same content adds no undo step: there is nothing to undo, and
  // Undo would remove the person's own last edit (#216 review).
  if (manager && manager.undoStack.length === before) {
    announce(`“${name}” already matches that version.`, { done: true });
    return true;
  }
  // Undo reverts the restore only while it is still the last step.
  const step = manager?.undoStack.at(-1);
  announce(request.message ?? restoredMessage(request.title, request.date), {
    done: true,
    action: {
      label: "Undo",
      run: () => {
        if (editor.isDestroyed) return;
        if (manager && manager.undoStack.at(-1) !== step) {
          announce(
            "The document changed after the restore. Use Edit › Undo to step back.",
          );
          return;
        }
        editor.chain().focus().undo().run();
      },
    },
  });
  return true;
}
