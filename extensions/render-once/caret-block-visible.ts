import { Extension } from "@tiptap/core";
import type { ResolvedPos } from "@tiptap/pm/model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  Selection,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

import { textDir } from "@/lib/i18n/dir";

/** Class on the top-level block(s) holding the selection's ends. */
export const CARET_BLOCK_CLASS = "is-caret-block";

/** Class on an empty caret block that continues right-to-left text. */
export const CARET_RTL_CLASS = "is-rtl-caret";

export const caretBlockPluginKey = new PluginKey<CaretBlockState>(
  "caretBlockVisible",
);

interface CaretBlockState {
  /** Start positions of the decorated top-level blocks. */
  starts: readonly number[];
  /** Start of the empty block that continues RTL text, or -1. */
  rtl: number;
  decorations: DecorationSet;
}

/** Start of the top-level block containing `$pos`, or null at the doc edge. */
function topLevelStart($pos: ResolvedPos): number | null {
  if ($pos.depth >= 1) return $pos.before(1);
  // A node selection of a top-level block resolves at depth 0.
  return $pos.nodeAfter ? $pos.pos : null;
}

function caretBlockStarts(state: EditorState): number[] {
  const { $from, $to } = state.selection;
  const starts = new Set<number>();
  for (const $pos of [$from, $to]) {
    const start = topLevelStart($pos);
    if (start !== null) starts.add(start);
  }
  return [...starts];
}

/**
 * An empty block has no letter, so `dir="auto"` makes it left to right and
 * the caret jumps sides after Enter in a Persian paragraph (P2.13). While
 * the caret's empty text block has no stored direction, it takes the
 * direction of the nearest text before it that has one, up to 20 text
 * blocks back: the start of the block when that is right to left, else -1.
 * Decoration only, never stored.
 */
function rtlCaretStart(state: EditorState): number {
  const { $from, empty } = state.selection;
  const block = $from.parent;
  // `dir` is undefined where blocks have none (code), set when stored.
  if (!empty || block.content.size || block.attrs.dir !== null) return -1;
  // At most 20 text blocks back: a long run of empty lines is not worth a
  // walk on every caret move.
  for (let $pos = $from, left = 20; left--; ) {
    const previous = Selection.findFrom(
      state.doc.resolve($pos.before()),
      -1,
      true,
    );
    if (!previous) return -1;
    $pos = previous.$from;
    const dir = $pos.parent.attrs.dir ?? textDir($pos.parent.textContent);
    if (dir) return dir === "rtl" ? $from.before() : -1;
  }
  return -1;
}

function build(state: EditorState): CaretBlockState {
  const starts = caretBlockStarts(state);
  const rtl = rtlCaretStart(state);
  const decorations = DecorationSet.create(state.doc, [
    ...starts.flatMap((start) => {
      const node = state.doc.nodeAt(start);
      return node
        ? [
            Decoration.node(start, start + node.nodeSize, {
              class: CARET_BLOCK_CLASS,
            }),
          ]
        : [];
    }),
    // An empty text block's node size is 2.
    ...(rtl < 0
      ? []
      : [Decoration.node(rtl, rtl + 2, { class: CARET_RTL_CLASS })]),
  ]);
  return { starts, rtl, decorations };
}

function sameStarts(a: readonly number[], b: readonly number[]): boolean {
  return a.length === b.length && a.every((start, i) => start === b[i]);
}

/**
 * Marks the top-level block(s) holding the selection so CSS can keep them
 * out of `content-visibility: auto` (see `document-editor.scss`).
 *
 * Chromium misplaces the caret when a character is typed into a block whose
 * content it is still skipping: a block created a moment ago (Enter, a new
 * heading) or one an edit has just switched to `auto`. The character is
 * inserted but the DOM selection reports a spot before it, or in the
 * previous block, and ProseMirror takes that selection: "marker" typed
 * right after Enter becomes "arkerm". It happens with plain contenteditable
 * too, and never without `content-visibility`. Keeping the caret's block
 * rendered avoids it.
 *
 * It also marks an empty caret block that continues right-to-left text
 * (`rtlCaretStart`), so the caret starts on the right after Enter.
 */
export const CaretBlockVisible = Extension.create({
  name: "caretBlockVisible",

  addProseMirrorPlugins() {
    return [
      new Plugin<CaretBlockState>({
        key: caretBlockPluginKey,
        state: {
          init: (_config, state) => build(state),
          apply(tr: Transaction, previous, _oldState, newState) {
            if (!tr.docChanged && !tr.selectionSet) return previous;
            if (
              !tr.docChanged &&
              sameStarts(caretBlockStarts(newState), previous.starts) &&
              rtlCaretStart(newState) === previous.rtl
            ) {
              return previous;
            }
            return build(newState);
          },
        },
        props: {
          decorations: (state) =>
            caretBlockPluginKey.getState(state)?.decorations,
        },
      }),
    ];
  },
});
