"use client";

import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { useCurrentEditor } from "@tiptap/react";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { lazy, useEffect, useSyncExternalStore } from "react";

import { announceLater } from "@/lib/announce-later";
import { emitUiIntent, onUiIntent } from "@/lib/editor-actions/ui-intents";
import { loadV11Engine } from "@/lib/editor-actions/v11-actions";
import { lazyWithMessages } from "@/lib/i18n/lazy-messages";
import { t } from "@/lib/i18n/t-core";
import { stylesApplied } from "@/lib/styles-applied";

import { SurfaceBoundary } from "./lazy-surface";
import { shouldHandlePaletteKey } from "./palette/hotkey";
import {
  closePalette,
  getPaletteState,
  getServerPaletteState,
  openPalette,
  registerPaletteEditor,
  subscribePalette,
} from "./palette/palette-store";
import type { SurfaceProps } from "./types";

/**
 * The palette chunk (cmdk included), after the E engine it reads through
 * `getV11Engine()` (usually there already: editors load it on create).
 * Without the engine it still opens, and E's rows run once it lands. It
 * renders once its CSS applies, so Safari never shows it unstyled, and
 * once the ICU formatter is in, so its status line never shows a raw
 * plural.
 */
// Every action's label and reason shows here.
const importPalette = lazyWithMessages(
  ["palette", "actions", "reasons"],
  () => import("./palette/command-palette"),
);
const loadPalette = () =>
  loadV11Engine()
    .catch(() => undefined)
    .then(importPalette)
    .then((module) =>
      Promise.all([module.loadFormatter(), stylesApplied()]).then(() => ({
        default: module.CommandPalette,
      })),
    );

/** Loaded on the first open only. */
let CommandPalette = lazy(loadPalette);

/** What the writer typed while the palette loaded: its search on mount. */
let typedAhead = "";
const readTypedAhead = () => typedAhead;

/** Keys that never cancel a pending open: held for the next key. */
const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta", "CapsLock"]);

/**
 * Mounted only while an open waits for the palette's chunks (the Suspense
 * fallback; #476). Alt+/ asked for the palette, so what the writer types
 * next is its query: characters and Backspace go to a buffer the search
 * starts with, never into the document, and Enter waits for the list
 * (dropped: nothing runs unseen). Esc drops the open (the writer said
 * never mind). So does any other local input, which keeps its own effect:
 * a key that edits or moves the caret (an arrow, a shortcut, IME input, a
 * key in another text field), a click, a paste, an undo or redo (the Yjs
 * undo manager's, applied as a sync transaction) or a mark toggled at the
 * caret from the toolbar, as Repeat pressed before the engine lands is
 * dropped when the selection moves (`runWithEngine`). A collaborator's
 * edit only remaps the selection, so it keeps the open.
 */
function PendingOpen({ editor }: { editor: Editor }) {
  useEffect(() => {
    typedAhead = "";
    let { selection } = editor.state;
    const cancel = () => {
      typedAhead = "";
      closePalette();
    };
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      const sync = transaction.getMeta(ySyncPluginKey) as
        | { isUndoRedoOperation?: boolean }
        | undefined;
      if (sync && !sync.isUndoRedoOperation) {
        selection = editor.state.selection;
      } else if (
        transaction.docChanged ||
        transaction.storedMarksSet ||
        !editor.state.selection.eq(selection)
      ) {
        cancel();
      }
    };
    const onKey = (event: KeyboardEvent) => {
      const { key } = event;
      if (event.defaultPrevented || MODIFIERS.has(key)) return;
      const char =
        key.length === 1 &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !event.isComposing;
      if (
        !shouldHandlePaletteKey(event.target) ||
        !(char || key === "Backspace" || key === "Enter" || key === "Escape")
      ) {
        cancel();
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (key === "Escape") cancel();
      else if (key === "Backspace") typedAhead = typedAhead.slice(0, -1);
      else if (char) typedAhead += key;
    };
    editor.on("transaction", onTransaction);
    window.addEventListener("keydown", onKey, true);
    return () => {
      // Read by the palette's first render, before this runs.
      typedAhead = "";
      editor.off("transaction", onTransaction);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [editor]);
  return null;
}

/**
 * Alt+/ (fallback Alt+Shift+Z) palette host (spec §4.4). Mounted once per
 * editor by `EditorSurfaces`. It registers its editor with the page-wide
 * palette store, which owns the one capture-phase `keydown` listener, and
 * opens on the `palette.open` UI intent ("All actions…"). Nothing from the
 * palette chunk loads before the first open.
 */
export function CommandPaletteHost({ editor: provided }: SurfaceProps) {
  const { editor: contextEditor } = useCurrentEditor();
  const editor = provided ?? contextEditor ?? null;
  const state = useSyncExternalStore(
    subscribePalette,
    getPaletteState,
    getServerPaletteState,
  );

  useEffect(() => {
    if (!editor) return;
    const release = registerPaletteEditor(editor);
    const unsubscribe = onUiIntent(editor, (intent) => {
      if (intent.type !== "palette.open") return false;
      openPalette(editor);
      return true;
    });
    return () => {
      unsubscribe();
      release();
    };
  }, [editor]);

  if (!editor || state.editor !== editor) return null;
  return (
    <SurfaceBoundary
      fallback={<PendingOpen editor={editor} />}
      onError={() => {
        // The chunk did not load (offline, or a deploy replaced it): close
        // the palette, so the next Alt+/ is a fresh open, and swap in a
        // fresh `lazy()` so that open fetches again (React keeps a
        // rejected one for good). Focus never left the editor: the dialog
        // had not rendered. The status pill says so, with Retry.
        CommandPalette = lazy(loadPalette);
        closePalette();
        // Why the palette did not open (design pass §8): never silent.
        announceLater(
          t(
            "core.load.palette",
            "Couldn’t open actions. Check your connection and try again.",
          ),
          {
            action: {
              label: t("core.retry", "Retry"),
              run: () => openPalette(editor),
            },
          },
        );
      }}
    >
      <CommandPalette
        editor={editor}
        mode={state.mode}
        readTypedAhead={readTypedAhead}
        onClose={closePalette}
        onRemoveFormat={() => emitUiIntent(editor, { type: "formats.remove" })}
      />
    </SurfaceBoundary>
  );
}
