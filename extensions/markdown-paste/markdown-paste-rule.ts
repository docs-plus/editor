import type { Editor, TiptapEditorHTMLElement } from "@tiptap/core";
import type { Slice } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

import {
  hasMarkdownSyntax,
  MARKDOWN_PASTE_MAX_CHARS,
  type MarkdownModel,
  markdownPasteSlice,
} from "@/lib/markdown/parse";
import {
  createAppPasteConverter,
  type PasteConverter,
} from "@/lib/markdown/paste-worker-client";

/**
 * The lazy half of `MarkdownPaste` (P2.12): Markdown converts off the main
 * thread, so no pasted text can freeze the tab.
 *
 * 1. `parse` (ProseMirror's `clipboardTextParser`) answers null for a text
 *    paste that looks like Markdown and marks it pending; `handlePaste`
 *    then swallows that paste, so nothing is inserted yet.
 * 2. The text goes to the paste worker (`lib/markdown/paste-worker`).
 * 3. Within `PASTE_WORKER_DEADLINE_MS` (150 ms) the answer replays the paste
 *    through `view.pasteText` at the original selection, mapped through
 *    every transaction since (collaborators included); `parse` hands back
 *    the converted slice, so `transformPasted`, the title handler and the
 *    other `handlePaste` props run as for any paste, and it is one undo
 *    step. Late, failed or declined, the same replay pastes plain text.
 *
 * ⌘⇧V (`plain`) never waits. It imports nothing the editor's chunk group
 * loads (`MarkdownModel`). The one-time hint is a chunk of its own,
 * fetched on the first formatted paste.
 */

type Replay = { text: string; slice: Slice | null | "main" };

/** The text of a paste this module swallowed, until `handlePaste` sees it. */
const pending = new WeakMap<EditorView, string>();
/** What the replayed paste of a text inserts. */
const replays = new WeakMap<EditorView, Replay>();

/**
 * Resolves once `view` has no IME composition: the replay never dispatches
 * into one (phones and tablets §5.8), so an answer that lands while the
 * writer composes waits for the composition to end, mapped as usual.
 */
export function afterComposition(view: EditorView): Promise<void> {
  if (!view.composing) return Promise.resolve();
  return new Promise((resolve) => {
    view.dom.addEventListener(
      "compositionend",
      // ProseMirror finishes the composition just after the event.
      () => setTimeout(() => void afterComposition(view).then(resolve), 30),
      { once: true },
    );
  });
}

let converter: PasteConverter | null = null;
const getConverter = () => {
  converter ??= createAppPasteConverter();
  return converter;
};

/**
 * Starts the worker and resolves once it is up. The rule calls it on the
 * first paste that looks like Markdown (not on idle: the worker is about
 * 256 KB gz, and most visitors never paste Markdown); tests call it ahead.
 */
export function warmMarkdownPaste(): Promise<void> {
  return getConverter().warm();
}

/**
 * The one-time hint (P2.12 surfaces) is a chunk of its own, fetched on the
 * first paste that turns into formatting.
 */
function hintOnce(): void {
  import("./paste-hint").then(
    ({ hintMarkdownPaste }) => hintMarkdownPaste(),
    () => undefined,
  );
}

/**
 * The DOM event ProseMirror asks the parser from (`window.event`): a paste
 * always ends in `handlePaste`; a drop asks the same parser but never does.
 * Anything else (a deferred paste on an old mobile clipboard, a test DOM
 * without it) reads undefined.
 */
const currentEvent = () =>
  typeof window === "undefined" ? undefined : window.event?.type;

function editorOf(view: EditorView): Editor | undefined {
  return (view.dom as TiptapEditorHTMLElement).editor;
}

/**
 * The slice a replayed paste inserts: the worker's, or for inline HTML
 * (`"main"`) a main-thread parse, since only the main thread's DOMParser
 * reads it as the editor does (bounded by the same guard). Null pastes the
 * text plain.
 */
function replaySlice(
  replay: Replay,
  text: string,
  view: EditorView,
  model: MarkdownModel,
): Slice | null {
  if (replay.slice !== "main") return replay.slice;
  const editor = editorOf(view);
  if (!editor?.markdown) return null;
  return markdownPasteSlice(editor.markdown, editor.schema, text, model);
}

export const markdownPasteRule = {
  parse(
    text: string,
    plain: boolean,
    view: EditorView,
    model: MarkdownModel,
  ): Slice | null {
    // Only the paste this call belongs to may be held back.
    pending.delete(view);
    // Our own `pasteText` asks synchronously: whatever ProseMirror's
    // `transformPastedText` hooks made of the text, this is the replay.
    const replay = replays.get(view);
    if (replay) {
      replays.delete(view);
      const slice = replaySlice(replay, text, view, model);
      if (slice) hintOnce();
      return slice;
    }
    // A drop is never held back: no `handlePaste` follows it, so its text
    // would stay pending and replace the next paste that skips this parser
    // (an HTML paste, a paste into a code block).
    const event = currentEvent();
    if (
      plain ||
      event === "drop" ||
      text.length > MARKDOWN_PASTE_MAX_CHARS ||
      !hasMarkdownSyntax(text)
    )
      return null;
    pending.set(view, text);
    // `handlePaste` swallows this paste, so give ProseMirror nothing to
    // build: on null it makes a paragraph per line and parses them (13,000
    // for 64 KiB of table rows: 180–220 ms of a Gecko paste event on CI),
    // only for that slice to be dropped. Without an editor `handlePaste`
    // lets the paste through, so ProseMirror keeps its plain-text slice.
    return event === "paste" && editorOf(view) ? model.Slice.empty : null;
  },

  handlePaste(view: EditorView, model: MarkdownModel): boolean {
    const text = pending.get(view);
    if (text === undefined) return false;
    pending.delete(view);
    const editor = editorOf(view);
    if (!editor) return false;

    // Where the paste goes, mapped through every transaction until the
    // worker answers. A caret maps before what is typed at it (assoc -1),
    // so typing or Enter during the wait lands after the paste; a range
    // shrinks away from text inserted at its edges, so a collaborator's
    // insert there is never replaced. Node and cell selections map as
    // ProseMirror maps them.
    const original = view.state.selection;
    const textual = !("node" in original) && !("$anchorCell" in original);
    let selection = original;
    let { from, to } = original;
    const collapsed = from === to;
    const track = ({ transaction }: { transaction: Transaction }) => {
      if (!textual)
        selection = selection.map(transaction.doc, transaction.mapping);
      else if (collapsed) from = to = transaction.mapping.map(from, -1);
      else {
        from = transaction.mapping.map(from, 1);
        to = Math.max(from, transaction.mapping.map(to, -1));
      }
    };
    editor.on("transaction", track);

    void getConverter()
      .convert(text)
      .then((result) => afterComposition(view).then(() => result))
      .then((result) => {
        editor.off("transaction", track);
        // Read-only since (a deleted document, reading mode): drop it;
        // `pasteText` does not check.
        if (editor.isDestroyed || !editor.isEditable) return;
        let slice: Replay["slice"] = null;
        if (result.kind === "main") slice = "main";
        else if (result.kind === "slice") {
          // The worker's JSON is checked against this editor's schema; any
          // block that doesn't fit pastes the text plain instead.
          try {
            const parsed = model.Slice.fromJSON(editor.schema, result.json);
            parsed.content.forEach((node) => {
              node.check();
            });
            slice = parsed;
          } catch {
            slice = null;
          }
        }
        // Where the writer is now. If they moved on (typed or clicked past
        // the paste point while it converted), they get that place back,
        // mapped through the paste; else the caret ends after the paste.
        const live = editor.state.selection;
        const pasteFrom = textual ? from : selection.from;
        const pasteTo = textual ? Math.max(from, to) : selection.to;
        const movedOn = live.from !== pasteFrom || live.to !== pasteTo;
        if (textual) {
          const size = editor.state.doc.content.size;
          editor
            .chain()
            .setMeta("addToHistory", false)
            .setTextSelection({
              from: Math.min(from, size),
              to: Math.min(Math.max(from, to), size),
            })
            .run();
        } else {
          view.dispatch(
            view.state.tr
              .setSelection(selection)
              .setMeta("addToHistory", false),
          );
        }
        replays.set(view, { text, slice });
        let restored = live;
        const follow = ({
          transaction,
          appendedTransactions,
        }: {
          transaction: Transaction;
          appendedTransactions: Transaction[];
        }) => {
          for (const tr of [transaction, ...appendedTransactions])
            restored = restored.map(tr.doc, tr.mapping);
        };
        editor.on("transaction", follow);
        try {
          view.pasteText(text);
        } finally {
          editor.off("transaction", follow);
          // Never left behind for an unrelated paste.
          replays.delete(view);
        }
        if (movedOn && !editor.isDestroyed)
          view.dispatch(
            view.state.tr.setSelection(restored).setMeta("addToHistory", false),
          );
      });
    return true;
  },
};
