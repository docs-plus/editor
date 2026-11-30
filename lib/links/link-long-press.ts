/**
 * A long-press on a document link opens the link card as a bottom sheet
 * (search-linking §4.5a, Phone). Touch only: a mouse or pen press is the
 * extension's (click preview, hover card).
 *
 * - **Trigger.** The platform's own long-press signal: the `contextmenu`
 *   a touch hold sends (Android, Chrome and Firefox). iOS sends none, so
 *   there a timer stands in: {@link LONG_PRESS_MS} within
 *   {@link LONG_PRESS_SLOP_PX} (`timerFallback`, on for Apple touch
 *   devices by default). A move past the slop or a scroll cancels the
 *   timer.
 * - **One gesture, one result.** Once it fired, the same touch's trailing
 *   events on that link are swallowed until the finger lifts, however long
 *   the hold: its `touchend` (on which the Hyperlink extension opens its
 *   preview) and its `contextmenu` (the OS link menu). The compatibility
 *   mouse events and the click that follow the lift are swallowed for
 *   {@link LIFT_GRACE_MS} after it. Events aimed anywhere else, such as
 *   the sheet's own rows, pass.
 *
 * Listeners live on the document in the capture phase, added by the host's
 * lazy chunk and removed by `dispose`; nothing runs per keystroke.
 */
export const LONG_PRESS_MS = 500;
export const LONG_PRESS_SLOP_PX = 10;
/** After the lift, how long its compatibility mouse events and click are swallowed. */
export const LIFT_GRACE_MS = 800;

export interface LinkLongPressOptions {
  /** True for links the sheet is for (document links in an editor). */
  accepts(link: HTMLAnchorElement): boolean;
  onLongPress(link: HTMLAnchorElement): void;
  /**
   * Fire on a held timer too, for platforms whose touch hold sends no
   * `contextmenu` (iOS). Default: Apple touch devices only.
   */
  timerFallback?: boolean;
  /** Tests pass a fake clock. */
  setTimer?(run: () => void, ms: number): () => void;
  now?(): number;
}

const defaultTimer = (run: () => void, ms: number) => {
  const id = setTimeout(run, ms);
  return () => clearTimeout(id);
};

/** iPhone, iPad (which reports itself as a Mac with touch) and iPod. */
function isAppleTouch(): boolean {
  if (typeof navigator === "undefined") return false;
  return (
    /iP(hone|ad|od)/.test(navigator.platform) ||
    (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
  );
}

interface Press {
  readonly link: HTMLAnchorElement;
  readonly id: number;
  readonly x: number;
  readonly y: number;
  moved: boolean;
  cancelTimer: () => void;
}

export function trackLinkLongPress(
  target: Document,
  options: LinkLongPressOptions,
): () => void {
  const setTimer = options.setTimer ?? defaultTimer;
  const now = options.now ?? (() => Date.now());
  const timerFallback = options.timerFallback ?? isAppleTouch();
  /** The touch on an accepted link, from its press to its lift. */
  let press: Press | null = null;
  /** The link a long-press fired on, until its lift's grace is over. */
  let armed: HTMLAnchorElement | null = null;
  /** When the armed touch lifted; null while the finger is still down. */
  let liftedAt: number | null = null;

  const fire = (current: Press) => {
    current.cancelTimer();
    armed = current.link;
    liftedAt = null;
    options.onLongPress(current.link);
  };

  const onPointerDown = (event: PointerEvent) => {
    press?.cancelTimer();
    press = null;
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    const link =
      event.target instanceof Element
        ? event.target.closest<HTMLAnchorElement>(".ProseMirror a[href]")
        : null;
    if (!link || !options.accepts(link)) return;
    const current: Press = {
      link,
      id: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      moved: false,
      cancelTimer: () => {},
    };
    if (timerFallback) {
      current.cancelTimer = setTimer(() => {
        if (press === current && !current.moved) fire(current);
      }, LONG_PRESS_MS);
    }
    press = current;
  };

  const onPointerMove = (event: PointerEvent) => {
    if (!press || event.pointerId !== press.id || press.moved) return;
    const moved = Math.hypot(event.clientX - press.x, event.clientY - press.y);
    if (moved > LONG_PRESS_SLOP_PX) {
      press.moved = true;
      press.cancelTimer();
    }
  };

  // The lift (or a scroll taking the touch over) ends the press; a fired
  // long-press then keeps swallowing for the lift's grace.
  const onPointerEnd = (event: PointerEvent) => {
    if (!press || event.pointerId !== press.id) return;
    press.cancelTimer();
    press = null;
    if (armed) liftedAt = now();
  };

  const onTarget = (event: Event, link: HTMLAnchorElement) =>
    event.target instanceof Node && link.contains(event.target);

  const swallow = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };

  const onContextMenu = (event: Event) => {
    // The platform's long-press on an accepted link: the trigger.
    if (press && !press.moved && onTarget(event, press.link)) {
      swallow(event);
      if (armed !== press.link) fire(press);
      return;
    }
    if (armed && onTarget(event, armed) && inGesture()) swallow(event);
  };

  /** Still the armed touch: the finger is down, or it lifted just now. */
  const inGesture = () =>
    liftedAt === null || now() - liftedAt <= LIFT_GRACE_MS;

  const onTrailing = (event: Event) => {
    if (!armed || !onTarget(event, armed)) return;
    if (!inGesture()) {
      armed = null;
      return;
    }
    swallow(event);
    // The click is the gesture's last event.
    if (event.type === "click") armed = null;
  };

  const listeners: [string, EventListener][] = [
    ["pointerdown", onPointerDown as EventListener],
    ["pointermove", onPointerMove as EventListener],
    ["pointerup", onPointerEnd as EventListener],
    ["pointercancel", onPointerEnd as EventListener],
    ["contextmenu", onContextMenu],
    // The Hyperlink extension opens its preview on a tap's `touchend`.
    ["touchend", onTrailing],
    ["mousedown", onTrailing],
    ["mouseup", onTrailing],
    ["click", onTrailing],
  ];
  // Not passive: a swallowed `touchend` must be able to cancel.
  const listenerOptions = { capture: true, passive: false } as const;
  for (const [type, listener] of listeners) {
    target.addEventListener(type, listener, listenerOptions);
  }
  return () => {
    press?.cancelTimer();
    press = null;
    armed = null;
    for (const [type, listener] of listeners) {
      target.removeEventListener(type, listener, listenerOptions);
    }
  };
}
