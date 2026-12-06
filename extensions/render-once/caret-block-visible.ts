import { Extension } from "@tiptap/core";
import { isChangeOrigin } from "@tiptap/extension-collaboration";
import type { Node as PMNode, ResolvedPos } from "@tiptap/pm/model";
import {
  type EditorState,
  Plugin,
  PluginKey,
  type Transaction,
} from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

import { readEarlier } from "@/extensions/block-direction/read-earlier";
import { changedRanges } from "@/extensions/shared";
import { textDir } from "@/lib/i18n/dir";
import { POINTER_SCROLL_TAKEOVER_EVENTS } from "@/lib/scroll-takeover";

/** Class on the top-level block(s) holding the selection's ends. */
export const CARET_BLOCK_CLASS = "is-caret-block";

/** Class on an empty caret block that continues right-to-left text. */
export const CARET_RTL_CLASS = "is-rtl-caret";

/**
 * Class on the editor root while a top-level block floats (media wrapped
 * left or right). `document-editor.scss` keeps the blocks after a float
 * out of `content-visibility: auto` with a general-sibling combinator
 * (`float ~ *`), and only under this class: ungated, that combinator made
 * every insertion of a top-level block re-style all the blocks after it,
 * 3.4 s on the first key in the title of an 8 MiB document (spike B0,
 * LD1). Without the class Chromium rejects the rule before it looks at
 * siblings.
 */
export const HAS_FLOATS_CLASS = "has-floats";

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
  const dir = readEarlier(
    $from,
    (earlier) => earlier.attrs.dir ?? textDir(earlier.textContent),
  );
  return dir === "rtl" ? $from.before() : -1;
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
 * Counts the local scrolls (`scrollIntoView`) that took the caret to
 * another top-level block. Typing scrolls within the caret's block, and a
 * collaborator's change is not the user's scroll, so neither counts.
 */
const caretScrollPluginKey = new PluginKey<number>("caretScrollSettle");

/** Frames the caret must hold still before a settle ends, and its cap. */
const SETTLE_STILL_FRAMES = 2;
const SETTLE_MAX_FRAMES = 12;

/**
 * The caret's distance from the top of the editor. Layout above the caret
 * changes it, which a scroll does too when it brings never-rendered blocks
 * above the caret on screen.
 */
function caretOffset(view: EditorView): number {
  const { head } = view.state.selection;
  return view.coordsAtPos(head).top - view.dom.getBoundingClientRect().top;
}

/**
 * Settles a scroll to the caret once the blocks around it have rendered.
 * ProseMirror measures the caret right away, past blocks that still take
 * their estimated height (`content-visibility: auto`); a frame later the
 * ones near the screen render at their real height and move the caret,
 * off screen after a long paste (#481). Each frame after such a scroll,
 * if layout moved the caret, the scroll runs again, until the caret holds
 * still. Only a local scroll to another block starts this (not typing,
 * not a collaborator's change). A wheel, touch or pointer press ends it:
 * scrolling up renders blocks above the caret too, and the settle would
 * otherwise pull the page back to the caret.
 */
function caretScrollSettle(): Plugin<number> {
  return new Plugin<number>({
    key: caretScrollPluginKey,
    state: {
      init: () => 0,
      apply(tr, count, oldState, newState) {
        if (!tr.scrolledIntoView || isChangeOrigin(tr)) return count;
        const before = caretBlockPluginKey.getState(oldState)?.starts;
        const after = caretBlockPluginKey.getState(newState)?.starts;
        return before && after && !sameStarts(before, after)
          ? count + 1
          : count;
      },
    },
    view(view) {
      let frame = 0;
      let offset = Number.NaN;
      let still = 0;
      let left = 0;
      let takeover: AbortController | null = null;
      const end = () => {
        cancelAnimationFrame(frame);
        frame = 0;
        takeover?.abort();
        takeover = null;
      };
      const tick = () => {
        frame = 0;
        if (view.isDestroyed) return end();
        left -= 1;
        const now = caretOffset(view);
        // The first frame only takes the offset ProseMirror scrolled to.
        if (!Number.isNaN(offset)) {
          if (Math.abs(now - offset) < 1) {
            still += 1;
          } else {
            still = 0;
            view.dispatch(view.state.tr.scrollIntoView());
          }
        }
        offset = now;
        if (still < SETTLE_STILL_FRAMES && left > 0) {
          frame = requestAnimationFrame(tick);
        } else {
          end();
        }
      };
      const start = () => {
        offset = Number.NaN;
        still = 0;
        left = SETTLE_MAX_FRAMES;
        if (!frame) frame = requestAnimationFrame(tick);
        if (takeover) return;
        takeover = new AbortController();
        const options = {
          capture: true,
          passive: true,
          signal: takeover.signal,
        };
        for (const type of POINTER_SCROLL_TAKEOVER_EVENTS) {
          view.dom.ownerDocument.addEventListener(type, end, options);
        }
      };
      return {
        update(current, prevState) {
          // A new plugin set rebuilds the plugin views without calling
          // `update`, so `prevState` always holds this plugin's count.
          if (
            caretScrollPluginKey.getState(current.state) !==
            caretScrollPluginKey.getState(prevState)
          ) {
            start();
          }
        },
        destroy: end,
      };
    },
  });
}

const floatsPluginKey = new PluginKey<boolean>("caretBlockFloats");

/** A block floated by its own attribute (`float: left` or `right`). */
function floats(node: PMNode): boolean {
  const value = node.attrs.float;
  return typeof value === "string" && value !== "" && value !== "none";
}

function anyTopLevelFloat(doc: PMNode, from = 0, to = doc.content.size) {
  let found = false;
  doc.nodesBetween(from, to, (node) => {
    if (!found && floats(node)) found = true;
    return false;
  });
  return found;
}

/**
 * Whether the document has a floated top-level block. With none, an edit
 * is checked only where it touched (typing costs nothing); with one, any
 * edit re-checks the top-level blocks, since it may remove the last float.
 */
function hasFloats(tr: Transaction, had: boolean): boolean {
  if (!tr.docChanged) return had;
  const ranges = had ? null : changedRanges([tr]);
  if (!ranges) return anyTopLevelFloat(tr.doc);
  return ranges.some(({ from, to }) => anyTopLevelFloat(tr.doc, from, to));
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
 * (`rtlCaretStart`), so the caret starts on the right after Enter, and
 * settles a scroll to the caret once the blocks around it have rendered
 * (`caretScrollSettle`).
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
      new Plugin<boolean>({
        key: floatsPluginKey,
        state: {
          init: (_config, state) => anyTopLevelFloat(state.doc),
          apply: (tr, had) => hasFloats(tr, had),
        },
        props: {
          attributes: (state): Record<string, string> =>
            floatsPluginKey.getState(state) ? { class: HAS_FLOATS_CLASS } : {},
        },
      }),
      caretScrollSettle(),
    ];
  },
});
