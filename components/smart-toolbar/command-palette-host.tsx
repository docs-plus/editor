"use client";

import type { Editor } from "@tiptap/core";
import type { Transaction } from "@tiptap/pm/state";
import { useCurrentEditor } from "@tiptap/react";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { lazy, Suspense, useEffect, useSyncExternalStore } from "react";

import { announceLater } from "@/lib/announce-later";
import { emitUiIntent, onUiIntent } from "@/lib/editor-actions/ui-intents";
import { loadV11Engine } from "@/lib/editor-actions/v11-actions";
import { lazyWithMessages } from "@/lib/i18n/lazy-messages";
import { t } from "@/lib/i18n/t-core";
import { isMac } from "@/lib/shortcuts";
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

/**
 * The hold (#476): while an open waits for the palette's chunks, Alt+/ has
 * asked for the palette, so what the writer types next is its query.
 * Characters (Option and AltGr ones too) and a plain Backspace edit `text`,
 * never the document, and a plain Enter waits for the list (dropped:
 * nothing runs unseen). The palette takes `text` in its first frame
 * (`takeTypedAhead`), which ends the hold; until then keys keep coming
 * here, so none typed while the chunk lands is lost or reaches an
 * unfiltered list.
 *
 * Esc, or Alt+/ again, drops the open and what was held: the writer said
 * never mind. Any other local input drops the open, puts what was held
 * back in the document where the caret was (so a cancel never loses a
 * character), and keeps its own effect:
 * - a key the hold can't take: an arrow, a shortcut, a modified Enter or
 *   Backspace, a dead key, IME input (`isComposing`, keyCode 229);
 * - an edit or caret move without a key: a click, a paste, dictation, an
 *   undo or redo (the Yjs undo manager's, applied as a sync transaction),
 *   a mark toggled at the caret from the toolbar;
 * - focus moving into another text field or a dialog.
 * A collaborator's edit only remaps the caret, so it keeps the open. An
 * open slash menu keeps its own keys (its capture listener comes first).
 * The writer hears "Opening actions…" if the wait passes
 * `OPENING_ANNOUNCE_MS`.
 */
interface Hold {
  editor: Editor;
  text: string;
  stop: () => void;
}
let hold: Hold | null = null;

/** Keys that never end a hold: they only change the next key. */
const MODIFIERS = new Set([
  "Shift",
  "Control",
  "Alt",
  "AltGraph",
  "Meta",
  "CapsLock",
  "NumLock",
  "ScrollLock",
  "Fn",
  "FnLock",
  "OS",
  "Super",
  "Hyper",
]);
const OPENING_ANNOUNCE_MS = 400;

/**
 * Puts `text` back in the document: at the caret, or at `at` (an edit
 * already moved things), keeping marks toggled at the caret for what the
 * writer types next. After the current event or transaction, so y-tiptap
 * records it (it ignores edits made while it applies one).
 */
function putBack(editor: Editor, text: string, at?: number): void {
  queueMicrotask(() => {
    if (editor.isDestroyed || !editor.isEditable) return;
    const { state } = editor;
    if (at === undefined) {
      editor.view.dispatch(state.tr.insertText(text).scrollIntoView());
      return;
    }
    const $at = state.doc.resolve(Math.min(at, state.doc.content.size));
    if (!$at.parent.inlineContent) return;
    const tr = state.tr.insert($at.pos, state.schema.text(text, $at.marks()));
    if (state.storedMarks) tr.setStoredMarks(state.storedMarks);
    editor.view.dispatch(tr);
  });
}

/**
 * Ends the hold. `back` puts what it held back in the document (at `at`
 * when given); otherwise it is dropped.
 */
function endHold(back = false, at?: number): string {
  const ended = hold;
  if (!ended) return "";
  hold = null;
  ended.stop();
  if (back && ended.text) putBack(ended.editor, ended.text, at);
  return ended.text;
}

/** What was typed while the palette loaded, once; ends the hold. */
const takeTypedAhead = () => endHold();

/** The open's cancel: ends the hold (see `endHold`), then closes. */
function cancelOpen(back: boolean, at?: number): void {
  endHold(back, at);
  closePalette();
}

const isTextInput = (event: KeyboardEvent, mac: boolean) =>
  event.key.length === 1 &&
  !event.isComposing &&
  event.keyCode !== 229 &&
  (event.getModifierState("AltGraph") ||
    (!event.ctrlKey && !event.metaKey && (!event.altKey || mac)));

function startHold(editor: Editor): void {
  if (hold?.editor === editor) return;
  endHold();
  const mac = isMac();
  let { selection } = editor.state;
  const current: Hold = { editor, text: "", stop: () => undefined };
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
      cancelOpen(true, transaction.mapping.map(selection.from, -1));
    }
  };
  const onKey = (event: KeyboardEvent) => {
    const { key } = event;
    if (event.defaultPrevented || MODIFIERS.has(key)) return;
    const char = isTextInput(event, mac);
    const plain =
      !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    const held = char || (plain && (key === "Backspace" || key === "Enter"));
    const target = event.target;
    if (target instanceof Element && target.closest("[data-command-palette]")) {
      // Mounted, before its first frame took the text: keep the order of
      // what is typed; anything else is the palette's.
      if (!held) return;
    } else if (key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      cancelOpen(false);
      return;
    } else if (!held || !shouldHandlePaletteKey(target)) {
      cancelOpen(true);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (key === "Backspace") current.text = current.text.slice(0, -1);
    else if (char) current.text += key;
  };
  const onFocus = (event: FocusEvent) => {
    if (!shouldHandlePaletteKey(event.target)) {
      cancelOpen(true, selection.from);
    }
  };
  // Closed some other way (Alt+/ again, a tab switch): drop what was held.
  const unsubscribe = subscribePalette(() => {
    if (getPaletteState().editor !== editor) endHold();
  });
  const announce = setTimeout(
    () => announceLater(t("core.load.paletteOpening", "Opening actions…")),
    OPENING_ANNOUNCE_MS,
  );
  editor.on("transaction", onTransaction);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("focusin", onFocus, true);
  current.stop = () => {
    clearTimeout(announce);
    unsubscribe();
    editor.off("transaction", onTransaction);
    window.removeEventListener("keydown", onKey, true);
    window.removeEventListener("focusin", onFocus, true);
  };
  hold = current;
}

/**
 * The Suspense fallback while an open waits for the palette's chunks: it
 * starts the hold, which outlives it until the palette takes the text.
 */
function PendingOpen({ editor }: { editor: Editor }) {
  useEffect(() => startHold(editor), [editor]);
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
      onError={() => {
        // The chunk did not load (offline, or a deploy replaced it): close
        // the palette, so the next Alt+/ is a fresh open, and swap in a
        // fresh `lazy()` so that open fetches again (React keeps a
        // rejected one for good). Focus never left the editor: the dialog
        // had not rendered. The status pill says so, with Retry.
        CommandPalette = lazy(loadPalette);
        // What was typed meanwhile goes where it would have gone.
        cancelOpen(true);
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
      {/* Its own Suspense, so the boundary's error render is never the
          hold (the boundary shows `fallback` for a nameless failure). */}
      <Suspense fallback={<PendingOpen editor={editor} />}>
        <CommandPalette
          editor={editor}
          mode={state.mode}
          takeTypedAhead={takeTypedAhead}
          onClose={closePalette}
          onRemoveFormat={() =>
            emitUiIntent(editor, { type: "formats.remove" })
          }
        />
      </Suspense>
    </SurfaceBoundary>
  );
}
