"use client";

import type { Editor } from "@tiptap/core";
import { isChangeOrigin } from "@tiptap/extension-collaboration";
import type { Transaction } from "@tiptap/pm/state";
import { useCurrentEditor } from "@tiptap/react";
import { lazy, useEffect, useSyncExternalStore } from "react";

import { announceLater } from "@/lib/announce-later";
import { emitUiIntent, onUiIntent } from "@/lib/editor-actions/ui-intents";
import { loadV11Engine } from "@/lib/editor-actions/v11-actions";
import { lazyWithMessages } from "@/lib/i18n/lazy-messages";
import { t } from "@/lib/i18n/t-core";
import { stylesApplied } from "@/lib/styles-applied";

import { SurfaceBoundary } from "./lazy-surface";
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

/**
 * Mounted only while an open waits for the palette's chunks (the Suspense
 * fallback). A local edit or selection move drops that open (#476): the
 * writer has gone on typing, and a palette landing seconds later would
 * take focus mid-word. Remote edits only remap the selection, so they
 * keep it. Repeat pressed before the engine lands is dropped the same way
 * (`runWithEngine`).
 */
function PendingOpen({ editor }: { editor: Editor }) {
  useEffect(() => {
    let { selection } = editor.state;
    const onTransaction = ({ transaction }: { transaction: Transaction }) => {
      if (isChangeOrigin(transaction)) {
        selection = editor.state.selection;
      } else if (
        transaction.docChanged ||
        !editor.state.selection.eq(selection)
      ) {
        closePalette();
      }
    };
    editor.on("transaction", onTransaction);
    return () => {
      editor.off("transaction", onTransaction);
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
        onClose={closePalette}
        onRemoveFormat={() => emitUiIntent(editor, { type: "formats.remove" })}
      />
    </SurfaceBoundary>
  );
}
