/**
 * DOM reads for the comments layer, batched: the space right of the page,
 * the doc-position window near the viewport, and line tops. Reads only;
 * callers run them in one animation frame, never inside a transaction
 * (comments design §8, "Card positions").
 */
import type { EditorView } from "@tiptap/pm/view";

import type { CommentRange } from "@/lib/comments/anchors";

export interface PageGeometry {
  /** Space between the page card's right edge and the pane's, in px. */
  rightSpace: number;
  /** The rail's left edge, in the scroll container's px. */
  railLeft: number;
  viewportWidth: number;
  /** The panel's top: below the pane's sticky toolbar, in viewport px. */
  panelTop: number;
}

/** The page card (`.document-editor-content`) against its scroll pane. */
export function measurePage(
  wrapper: HTMLElement,
  card: HTMLElement,
): PageGeometry {
  const pane = wrapper.getBoundingClientRect();
  const page = card.getBoundingClientRect();
  // The scrollbar is inside the pane's box but takes no space for cards.
  const scrollbar = wrapper.offsetWidth - wrapper.clientWidth;
  const right = pane.right - scrollbar;
  const toolbar = wrapper.querySelector<HTMLElement>(
    ':scope > [role="toolbar"]',
  );
  return {
    rightSpace: right - page.right,
    railLeft: page.right - pane.left + 16,
    viewportWidth: window.innerWidth,
    panelTop: Math.max(0, pane.top + (toolbar?.offsetHeight ?? 0)),
  };
}

/**
 * The document positions on screen, from the first line under the top
 * edge to the last one above the bottom edge, or `null` when the editor
 * isn't on screen.
 */
export function visibleRange(
  view: EditorView,
  wrapper: HTMLElement,
): CommentRange | null {
  const pane = wrapper.getBoundingClientRect();
  const page = view.dom.getBoundingClientRect();
  const left = Math.min(Math.max(page.left + 48, pane.left), pane.right - 1);
  const top = Math.max(pane.top, page.top) + 1;
  const bottom = Math.min(pane.bottom, page.bottom) - 1;
  if (bottom <= top) return null;
  const from = view.posAtCoords({ left, top })?.pos ?? 0;
  const to =
    view.posAtCoords({ left, top: bottom })?.pos ?? view.state.doc.content.size;
  return { from, to: Math.max(from, to) };
}

/**
 * The top of the line holding `pos`, in the scroll container's content
 * px, or `null` when it has no box (inside a folded or hidden block).
 */
export function lineTop(
  view: EditorView,
  pos: number,
  paneTop: number,
  scrollTop: number,
): number | null {
  try {
    const { top, bottom } = view.coordsAtPos(pos, 1);
    if (top === 0 && bottom === 0) return null;
    return top - paneTop + scrollTop;
  } catch {
    return null;
  }
}
