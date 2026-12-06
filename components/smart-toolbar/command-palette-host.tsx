"use client";

import type { Editor } from "@tiptap/core";
import {
  type Selection,
  TextSelection,
  type Transaction,
} from "@tiptap/pm/state";
import { useCurrentEditor } from "@tiptap/react";
import { ySyncPluginKey } from "@tiptap/y-tiptap";
import { lazy, Suspense, useEffect, useSyncExternalStore } from "react";

import { announceLater, dismissLater } from "@/lib/announce-later";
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
 * never the document. A plain Enter, ↑, ↓, Page Up or Page Down is meant
 * for the list, so it is dropped: nothing runs or moves unseen, and the
 * open stays. The palette takes `text` in its first frame
 * (`takeTypedAhead`), which ends the hold; until then keys keep coming
 * here, so none typed while the chunk lands is lost or reaches an
 * unfiltered list.
 *
 * Esc, or Alt+/ again, drops the open and what was held: the writer said
 * never mind. Any other local input drops the open, puts what was held
 * back in the document (`putBack`: a cancel never loses or replaces a
 * character), and keeps its own effect:
 * - a key the hold can't take: ← or →, a shortcut, a modified Enter or
 *   Backspace, a dead key, IME input (`isComposing`, keyCode 229);
 * - an edit or caret move without a key: a click, a paste, dictation, an
 *   undo or redo (the Yjs undo manager's, applied as a sync transaction;
 *   from the keyboard too, so the text goes back after the undo and is
 *   not undone with it), a mark toggled at the caret from the toolbar;
 * - focus moving into another text field or a dialog;
 * - a tab switch (the text goes back into the document left behind) or a
 *   failed load.
 * A collaborator's edit only remaps the caret, so it keeps the open. An
 * open slash menu keeps its own keys (its capture listener comes first).
 * The writer hears "Opening actions…" if the wait passes
 * `OPENING_ANNOUNCE_MS`; its pill goes when the hold ends.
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

/** Where typing goes: the caret, or the end of a selected range. */
const caretOf = (selection: Selection) =>
  selection.empty ? selection.head : selection.to;

/**
 * Puts `text` back in the document, inserted, never over a selection: at
 * `at` (where the caret was, mapped through an edit that moved things),
 * else at the caret or after a selected range, which stays selected. A
 * position an edit left outside text (an undo rewrites whole blocks) falls
 * back to the caret, then to the nearest text. Marks toggled at the caret
 * stay for what the writer types next. After the current event or
 * transaction, so y-tiptap records it (it ignores edits made while it
 * applies one).
 */
function putBack(editor: Editor, text: string, at?: number): void {
  queueMicrotask(() => {
    if (editor.isDestroyed || !editor.isEditable) return;
    const { state } = editor;
    const { doc, selection, storedMarks } = state;
    const caret = caretOf(selection);
    const inText = (pos: number) => {
      const $pos = doc.resolve(Math.min(pos, doc.content.size));
      return $pos.parent.inlineContent ? $pos : null;
    };
    const $pos =
      (at === undefined ? null : inText(at)) ??
      inText(caret) ??
      (
        TextSelection.findFrom(doc.resolve(caret), -1, true) ??
        TextSelection.findFrom(doc.resolve(caret), 1, true)
      )?.$head;
    if (!$pos) return;
    const atCaret = at === undefined && $pos.pos === caret;
    const marks = (atCaret && storedMarks) || $pos.marks();
    const tr = state.tr.insert($pos.pos, state.schema.text(text, marks));
    if (!selection.empty && $pos.pos === caret) {
      tr.setSelection(
        TextSelection.create(tr.doc, selection.anchor, selection.head),
      );
    }
    if (storedMarks) tr.setStoredMarks(storedMarks);
    editor.view.dispatch(atCaret ? tr.scrollIntoView() : tr);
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

/** Keys for the list: dropped while it loads (see the hold). */
const LIST_KEYS = new Set([
  "Enter",
  "ArrowUp",
  "ArrowDown",
  "PageUp",
  "PageDown",
]);

/** Undo or redo from the keyboard: its own transaction ends the hold. */
const isHistoryKey = (event: KeyboardEvent) =>
  (event.ctrlKey || event.metaKey) &&
  !event.altKey &&
  /^[yz]$/i.test(event.key);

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
      cancelOpen(true, transaction.mapping.map(caretOf(selection), -1));
    }
  };
  const onKey = (event: KeyboardEvent) => {
    const { key } = event;
    if (event.defaultPrevented || MODIFIERS.has(key)) return;
    const char = isTextInput(event, mac);
    const plain =
      !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey;
    const held = char || (plain && (key === "Backspace" || LIST_KEYS.has(key)));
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
      if (!isHistoryKey(event)) cancelOpen(true);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (key === "Backspace") current.text = current.text.slice(0, -1);
    else if (char) current.text += key;
  };
  const onFocus = (event: FocusEvent) => {
    if (!shouldHandlePaletteKey(event.target)) {
      cancelOpen(true, caretOf(selection));
    }
  };
  // Closed some other way (Alt+/ again): drop what was held.
  const unsubscribe = subscribePalette(() => {
    if (getPaletteState().editor !== editor) endHold();
  });
  let opening = "";
  const announce = setTimeout(() => {
    opening = t("core.load.paletteOpening", "Opening actions…");
    announceLater(opening);
  }, OPENING_ANNOUNCE_MS);
  editor.on("transaction", onTransaction);
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("focusin", onFocus, true);
  current.stop = () => {
    clearTimeout(announce);
    if (opening) dismissLater(opening);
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
      // A tab switch: what was held goes back into this document.
      if (hold?.editor === editor) endHold(true);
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
