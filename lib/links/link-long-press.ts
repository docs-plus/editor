/**
 * A long-press on a document link opens the link card as a bottom sheet
 * (search-linking §4.5a, Phone). Touch only: a mouse or pen press is the
 * extension's (click preview, hover card). The press must stay within
 * {@link LONG_PRESS_SLOP_PX} for {@link LONG_PRESS_MS}; a scroll cancels it
 * (`pointercancel`). Once it fires, the click and context menu that the
 * same touch would still send (its `touchend`, on which the extension
 * opens the preview, and the compatibility mouse events) are swallowed on
 * that link, so the sheet is the only
 * thing that happens (no preview popover, no OS link menu). Events aimed
 * anywhere else, such as the sheet's own rows, pass.
 *
 * Listeners live on the document in the capture phase, added by the host's
 * lazy chunk and removed by `dispose`; nothing runs per keystroke.
 */
export const LONG_PRESS_MS = 500;
export const LONG_PRESS_SLOP_PX = 10;
/** How long after a long-press its trailing click is swallowed. */
const SWALLOW_MS = 800;

export interface LinkLongPressOptions {
  /** True for links the sheet is for (document links in an editor). */
  accepts(link: HTMLAnchorElement): boolean;
  onLongPress(link: HTMLAnchorElement): void;
  /** Tests pass a fake clock. */
  setTimer?(run: () => void, ms: number): () => void;
  now?(): number;
}

const defaultTimer = (run: () => void, ms: number) => {
  const id = setTimeout(run, ms);
  return () => clearTimeout(id);
};

export function trackLinkLongPress(
  target: Document,
  options: LinkLongPressOptions,
): () => void {
  const setTimer = options.setTimer ?? defaultTimer;
  const now = options.now ?? (() => Date.now());
  let cancel: (() => void) | null = null;
  let start: { x: number; y: number; id: number } | null = null;
  let firedAt = Number.NEGATIVE_INFINITY;
  let pressed: HTMLAnchorElement | null = null;

  const stop = () => {
    cancel?.();
    cancel = null;
    start = null;
  };

  const onPointerDown = (event: PointerEvent) => {
    stop();
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    const link =
      event.target instanceof Element
        ? event.target.closest<HTMLAnchorElement>(".ProseMirror a[href]")
        : null;
    if (!link || !options.accepts(link)) return;
    start = { x: event.clientX, y: event.clientY, id: event.pointerId };
    cancel = setTimer(() => {
      cancel = null;
      start = null;
      firedAt = now();
      pressed = link;
      options.onLongPress(link);
    }, LONG_PRESS_MS);
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!start || event.pointerId !== start.id) return;
    const moved = Math.hypot(event.clientX - start.x, event.clientY - start.y);
    if (moved > LONG_PRESS_SLOP_PX) stop();
  };

  const onPointerEnd = (event: PointerEvent) => {
    if (start && event.pointerId === start.id) stop();
  };

  // The touch's own trailing events on the pressed link.
  const swallow = (event: Event) => {
    if (!pressed || now() - firedAt > SWALLOW_MS) return;
    if (!(event.target instanceof Node) || !pressed.contains(event.target))
      return;
    event.preventDefault();
    event.stopPropagation();
    if (event.type === "click") pressed = null;
  };

  const listeners: [string, EventListener][] = [
    ["pointerdown", onPointerDown as EventListener],
    ["pointermove", onPointerMove as EventListener],
    ["pointerup", onPointerEnd as EventListener],
    ["pointercancel", onPointerEnd as EventListener],
    // The Hyperlink extension opens its preview on a tap's `touchend`.
    ["touchend", swallow],
    ["mousedown", swallow],
    ["mouseup", swallow],
    ["click", swallow],
    ["contextmenu", swallow],
  ];
  // Not passive: a swallowed `touchend` must be able to cancel.
  const listenerOptions = { capture: true, passive: false } as const;
  for (const [type, listener] of listeners) {
    target.addEventListener(type, listener, listenerOptions);
  }
  return () => {
    stop();
    for (const [type, listener] of listeners) {
      target.removeEventListener(type, listener, listenerOptions);
    }
  };
}
