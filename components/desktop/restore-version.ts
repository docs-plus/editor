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
import { ySyncPluginKey, yUndoPluginKey } from "@tiptap/y-tiptap";
import type * as Y from "yjs";

import { announce } from "@/lib/announce";
import { bringBackComments } from "@/lib/comments/bring-back";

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

type UndoManagerLike = {
  undoStack: unknown[];
  stopCapturing(): void;
  addToScope(type: Y.AbstractType<Y.YEvent<never>>): void;
};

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
 * document (`errorOnInvalidContent`). `alsoInStep` runs after the text
 * changed and inside the same step (bringing back deleted comments).
 */
export function applyVersion(
  editor: Editor,
  json: JSONContent,
  alsoInStep?: () => void,
): boolean {
  const manager = undoManagerOf(editor);
  manager?.stopCapturing();
  try {
    const applied = editor.commands.setContent(json, {
      emitUpdate: true,
      errorOnInvalidContent: true,
    });
    if (applied) alsoInStep?.();
    return applied;
  } catch {
    return false;
  } finally {
    manager?.stopCapturing();
  }
}

export const BRING_BACK_COPY = {
  notAllowed:
    "Comments can't be changed in this document, so only the text was restored.",
  overCap:
    "The deleted comments weren't brought back: this document would have more comments than it can hold.",
} as const;

/**
 * "Also bring back deleted comments" (comments C8): the keys go back in
 * the restore's own undo step, so ⌘Z and the pill's Undo take back the
 * text and the comments together. Only where `canComment()` holds (the
 * comments mount marks the pane) and within the caps; it only adds.
 * Returns the step's work, or why it can't run.
 */
export function commentsStep(
  editor: Editor,
  missing: Map<string, unknown>,
  onOverCap: () => void,
): (() => void) | string {
  const pane = editor.view.dom.closest(".document-editor-wrapper");
  if (pane?.getAttribute("data-can-comment") !== "true")
    return BRING_BACK_COPY.notAllowed;
  const doc = (
    ySyncPluginKey.getState(editor.state) as { doc?: Y.Doc } | undefined
  )?.doc;
  const manager = undoManagerOf(editor);
  if (!doc || !manager) return BRING_BACK_COPY.notAllowed;
  return () => {
    const map = doc.getMap("comments");
    // Tracked like the text: the sync plugin's origin, on a scope that
    // includes the comments for this step (other comment writes carry
    // their own origin, which the undo manager ignores).
    manager.addToScope(map as unknown as Y.AbstractType<Y.YEvent<never>>);
    const outcome: { result: string[] | "over_cap" } = { result: [] };
    doc.transact(() => {
      outcome.result = bringBackComments(map, missing);
    }, ySyncPluginKey);
    if (outcome.result === "over_cap") onOverCap();
  };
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
  /**
   * Deleted comments to bring back with the text (C8), when the person
   * ticked "Also bring back deleted comments".
   */
  comments?: Map<string, unknown> | null;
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
  let commentsNote: string | null = null;
  const step = request.comments?.size
    ? commentsStep(editor, request.comments, () => {
        commentsNote = BRING_BACK_COPY.overCap;
      })
    : null;
  if (typeof step === "string") commentsNote = step;
  if (
    !applyVersion(
      editor,
      request.json,
      typeof step === "function" ? step : undefined,
    )
  ) {
    announce(
      "That version couldn't be restored: it doesn't fit this document.",
    );
    return false;
  }
  // The same content adds no undo step: there is nothing to undo, and
  // Undo would remove the person's own last edit (#216 review).
  if (manager && manager.undoStack.length === before) {
    const same = `“${name}” already matches that version.`;
    // Why the comments didn't come back still matters (#372 review).
    announce(commentsNote ? `${same} ${commentsNote}` : same, { done: true });
    return true;
  }
  // Undo reverts the restore only while it is still the last step.
  const last = manager?.undoStack.at(-1);
  const message =
    request.message ?? restoredMessage(request.title, request.date);
  announce(commentsNote ? `${message} ${commentsNote}` : message, {
    done: true,
    action: {
      label: "Undo",
      run: () => {
        if (editor.isDestroyed) return;
        if (manager && manager.undoStack.at(-1) !== last) {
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
