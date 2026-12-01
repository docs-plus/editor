import { computePosition, offset, shift } from "@floating-ui/dom";

/**
 * Position the drag handle wrapper relative to a heading DOM element
 * using floating-ui. Places the wrapper on the heading's start side, the
 * left of a left-to-right heading and the right of a right-to-left one
 * (`dir="auto"` with Persian text included), vertically centered. The
 * wrapper must have `position: absolute`. Runs once per hover frame,
 * never on a keystroke; floating-ui reads the layout there anyway.
 *
 * Forked from @tiptap/extension-drag-handle v3.20.1 drag-handle-plugin.ts repositionDragHandle
 * Modified: simplified options, heading-specific placement, start side
 */
export async function repositionHandle(
  floatingEl: HTMLElement,
  referenceEl: HTMLElement,
): Promise<void> {
  const rtl = getComputedStyle(referenceEl).direction === "rtl";
  const { x, y } = await computePosition(referenceEl, floatingEl, {
    placement: rtl ? "right" : "left",
    middleware: [offset(4), shift({ padding: 8 })],
  });

  Object.assign(floatingEl.style, {
    left: `${x}px`,
    top: `${y}px`,
  });
}
