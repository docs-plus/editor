import { getMarkRange } from "@tiptap/core";
import {
  AllSelection,
  type EditorState,
  NodeSelection,
  TextSelection,
} from "@tiptap/pm/state";

/**
 * Selection bubble rules (spec §4.3): pure, so the view stays thin and the
 * rules are unit tested without a browser.
 */

/**
 * B · I · U · S · ‹› · Tx, text colour, link (spec §7.1). Every one is
 * also in the row: a button, or an item of ⋯ More formatting.
 */
export const BUBBLE_ACTION_IDS = [
  "mark.bold",
  "mark.italic",
  "mark.underline",
  "mark.strike",
  "mark.inlineCode",
  "format.clear",
  "color.text.apply",
  "mark.link",
] as const;

/** What `shouldShowBubble` reads from the editor view. */
export interface BubbleView {
  state: EditorState;
  readonly editable: boolean;
  hasFocus(): boolean;
  /** The editor's DOM: a read-only one never has focus, only a selection. */
  readonly dom?: Element;
}

/**
 * A read-only editor (reading mode) can't take focus, so its "focus" is a
 * document selection inside it (ProseMirror still tracks that selection).
 */
function hasSelectionIn(view: BubbleView): boolean {
  if (!view.dom || typeof document === "undefined") return false;
  const selection = document.getSelection();
  const node = selection?.anchorNode;
  return !!node && view.dom.contains(node);
}

const CODE_BLOCK = "codeBlock";
const HYPERLINK = "hyperlink";

/**
 * A bubble trigger keeps it while its popup (in `body`) is open: the colour
 * dialog and the Formats menu. `aria-expanded`, not `data-popup-open`: Base
 * UI also stamps that on a trigger whose tooltip is open.
 */
export const OPEN_POPOVER_TRIGGER = '[aria-haspopup][aria-expanded="true"]';

/** The popups those triggers open, submenus included. */
export const POPOVER_CONTENT =
  '[data-slot="popover-content"], [data-slot="dropdown-menu-content"], [data-slot="dropdown-menu-sub-content"]';

function isFocusWithBubble(view: BubbleView, root: HTMLElement): boolean {
  if (view.hasFocus()) return true;
  const active =
    typeof document === "undefined" ? null : document.activeElement;
  if (active && root.contains(active)) return true;
  return root.querySelector(OPEN_POPOVER_TRIGGER) !== null;
}

function insideOneLink(state: EditorState, from: number, to: number) {
  const type = state.schema.marks[HYPERLINK];
  if (!type) return false;
  const range = getMarkRange(state.doc.resolve(from), type);
  return range !== undefined && range.from <= from && to <= range.to;
}

/**
 * Whether the bubble shows for this view. An empty selection exits before
 * anything else is read: that is every keystroke while typing.
 *
 * Hidden when read-only (unless `commentOnly`: reading mode with comments,
 * where 💬 shows alone), suppressed (a keystroke or Esc dismissed it),
 * unfocused (neither the editor nor the bubble), on a node selection, on a
 * range with no text or only whitespace, with either end in a code block
 * (code and Mermaid), or with both ends inside one hyperlink (its own
 * preview takes over). Shows for a text range and for select all.
 */
export function shouldShowBubble(
  view: BubbleView,
  root: HTMLElement,
  suppressed: boolean,
  /**
   * A read-only editor that still takes comments (reading mode): the
   * comment-only bubble (spec §7.2, P5). Read lazily: only a non-empty
   * selection in a read-only editor asks.
   */
  commentOnly: () => boolean = () => false,
): boolean {
  const { selection } = view.state;
  if (selection.empty) return false;
  if (suppressed) return false;
  if (view.editable) {
    if (!isFocusWithBubble(view, root)) return false;
  } else if (
    !commentOnly() ||
    !(isFocusWithBubble(view, root) || hasSelectionIn(view))
  ) {
    return false;
  }
  if (selection instanceof NodeSelection) return false;
  // Select all (⌘A) is an `AllSelection` (spec §7.2: it shows).
  if (
    !(selection instanceof TextSelection) &&
    !(selection instanceof AllSelection)
  ) {
    return false;
  }
  const { from, to, $from, $to } = selection;
  const { doc } = view.state;
  if (doc.textBetween(from, to).trim().length === 0) return false;
  if (
    $from.parent.type.name === CODE_BLOCK ||
    $to.parent.type.name === CODE_BLOCK
  ) {
    return false;
  }
  return !insideOneLink(view.state, from, to);
}

/** Keys that never dismiss: modifiers and selection movement. */
const KEEP_KEYS = new Set([
  "Shift",
  "Control",
  "Alt",
  "AltGraph",
  "Meta",
  "OS",
  "Super",
  "Hyper",
  "Fn",
  "FnLock",
  "CapsLock",
  "NumLock",
  "ScrollLock",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

const FUNCTION_KEY = /^F\d{1,2}$/;

/**
 * A keystroke that hides the bubble: Esc, or any key that edits or moves
 * focus. Shortcuts (Ctrl, Meta, Alt: Mod+B, Alt+F10), function keys,
 * modifiers and selection movement keep it.
 */
export function isBubbleDismissKey(event: KeyboardEvent): boolean {
  if (event.key === "Escape") return true;
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  if (KEEP_KEYS.has(event.key)) return false;
  return !FUNCTION_KEY.test(event.key);
}

const SELECT_KEYS = new Set([
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

/**
 * A keystroke that makes a new selection on purpose (Shift+Arrow, select
 * all): the bubble may show again after a dismissal.
 */
export function clearsBubbleSuppression(event: KeyboardEvent): boolean {
  if (event.shiftKey && SELECT_KEYS.has(event.key)) return true;
  return (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "a";
}

export interface BubbleRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
}

export type BubblePlacement = "top" | "bottom";

/** Delay before a non-empty selection shows the bubble (`updateDelay`, :378). */
export const BUBBLE_SHOW_DELAY_MS = 250;
/** Debounce for repositioning on resize and scroll (`resizeDelay`, :379). */
export const BUBBLE_RESIZE_DELAY_MS = 60;
/**
 * A keyboard selection shows once Shift is up and the selection has been
 * still this long, never on auto-repeat (spec §7.2, O7 b).
 */
export const KEYBOARD_SETTLE_MS = 300;

/** Gap between the selection and the bubble, as the plugin's `offset`. */
export const BUBBLE_OFFSET = 8;

/**
 * Above the selection unless the band it would take (centred, bubble-wide,
 * `BUBBLE_OFFSET` above the selection) starts under the sticky toolbar
 * (`topLimit`) or overlaps a remote caret label.
 */
export function chooseBubblePlacement({
  selection,
  bubble,
  obstacles,
  topLimit,
}: {
  selection: BubbleRect;
  bubble: { width: number; height: number };
  obstacles: readonly BubbleRect[];
  topLimit: number;
}): BubblePlacement {
  const centre = (selection.left + selection.right) / 2;
  const band: BubbleRect = {
    top: selection.top - BUBBLE_OFFSET - bubble.height,
    bottom: selection.top,
    left: centre - bubble.width / 2,
    right: centre + bubble.width / 2,
  };
  if (band.top < topLimit) return "bottom";
  const overlaps = (rect: BubbleRect) =>
    rect.top < band.bottom &&
    rect.bottom > band.top &&
    rect.left < band.right &&
    rect.right > band.left;
  return obstacles.some(overlaps) ? "bottom" : "top";
}

/** Two rects are on one line when their tops differ by at most this (px). */
export const BUBBLE_LINE_SLACK = 2;

/** The visible, non-empty rects of `rects`, as the band sees them. */
function visibleRects(
  rects: readonly BubbleRect[],
  band: { top: number; bottom: number },
): BubbleRect[] {
  return rects.filter(
    (rect) =>
      rect.right - rect.left >= 1 &&
      rect.bottom > band.top &&
      rect.top < band.bottom,
  );
}

/** Bounding box of the rects on the line whose top is `lineTop`. */
function unionLine(rects: readonly BubbleRect[], lineTop: number): BubbleRect {
  const line = rects.filter(
    (rect) => Math.abs(rect.top - lineTop) <= BUBBLE_LINE_SLACK,
  );
  return {
    top: Math.min(...line.map((rect) => rect.top)),
    bottom: Math.max(...line.map((rect) => rect.bottom)),
    left: Math.min(...line.map((rect) => rect.left)),
    right: Math.max(...line.map((rect) => rect.right)),
  };
}

/**
 * The first line of a selection that shows inside `band` (the scroll
 * viewport): its client rects on that line, unioned. Null when none show.
 */
export function firstLineRect(
  rects: readonly BubbleRect[],
  band: { top: number; bottom: number },
): BubbleRect | null {
  const visible = visibleRects(rects, band);
  if (visible.length === 0) return null;
  return unionLine(visible, Math.min(...visible.map((rect) => rect.top)));
}

/** Like `firstLineRect`, for the last line that shows inside `band`. */
export function lastLineRect(
  rects: readonly BubbleRect[],
  band: { top: number; bottom: number },
): BubbleRect | null {
  const visible = visibleRects(rects, band);
  if (visible.length === 0) return null;
  return unionLine(visible, Math.max(...visible.map((rect) => rect.top)));
}
