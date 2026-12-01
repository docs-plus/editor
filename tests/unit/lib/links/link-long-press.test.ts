import { afterEach, describe, expect, it, mock } from "bun:test";

import {
  LIFT_GRACE_MS,
  LONG_PRESS_MS,
  trackLinkLongPress,
} from "@/lib/links/link-long-press";

/**
 * The long-press that opens the link sheet (search-linking §4.5a, Phone):
 * touch only; the platform's `contextmenu` triggers it, a timer stands in
 * on iOS; once fired, the same touch's trailing events on that link are
 * swallowed until its lift however long the hold, and its click and mouse
 * events for a grace after the lift.
 */
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function setup({
  accepts = true,
  timerFallback = true,
}: {
  accepts?: boolean;
  timerFallback?: boolean;
} = {}) {
  const editor = document.createElement("div");
  editor.className = "ProseMirror";
  const link = document.createElement("a");
  link.href = "tinydocy:doc/x";
  link.textContent = "budget";
  editor.append(link);
  document.body.append(editor);
  let clock = 0;
  let pending: { run: () => void; at: number } | null = null;
  const onLongPress = mock((_link: HTMLAnchorElement) => {});
  const stop = trackLinkLongPress(document, {
    accepts: () => accepts,
    onLongPress,
    timerFallback,
    now: () => clock,
    setTimer: (run, ms) => {
      const entry = { run, at: clock + ms };
      pending = entry;
      return () => {
        if (pending === entry) pending = null;
      };
    },
  });
  cleanups.push(() => {
    stop();
    editor.remove();
  });
  const advance = (ms: number) => {
    clock += ms;
    const due = pending;
    if (due && clock >= due.at) {
      pending = null;
      due.run();
    }
  };
  const pointer = (
    type: string,
    init: Partial<PointerEventInit> = {},
    target: Element = link,
  ) =>
    target.dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerType: "touch",
        isPrimary: true,
        pointerId: 1,
        clientX: 10,
        clientY: 10,
        ...init,
      }),
    );
  /** Dispatches `type` on the link; true when it was cancelled. */
  const cancelled = (type: string, target: Element = link) => {
    const event =
      type === "touchend"
        ? new Event(type, { bubbles: true, cancelable: true })
        : new MouseEvent(type, { bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  return { link, onLongPress, advance, pointer, cancelled };
}

describe("the trigger", () => {
  it("a touch hold's contextmenu fires it at once, and the OS menu is cancelled", () => {
    const { link, onLongPress, pointer, cancelled } = setup({
      timerFallback: false,
    });
    pointer("pointerdown");
    expect(cancelled("contextmenu")).toBe(true);
    expect(onLongPress).toHaveBeenCalledWith(link);
  });

  it("without the iOS fallback, holding alone never fires", () => {
    const { onLongPress, advance, pointer } = setup({ timerFallback: false });
    pointer("pointerdown");
    advance(LONG_PRESS_MS * 4);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("the iOS fallback fires after the hold", () => {
    const { link, onLongPress, advance, pointer } = setup();
    pointer("pointerdown");
    advance(LONG_PRESS_MS - 1);
    expect(onLongPress).not.toHaveBeenCalled();
    advance(1);
    expect(onLongPress).toHaveBeenCalledWith(link);
  });

  it("ignores a mouse or pen press, and a right-click's menu", () => {
    const { onLongPress, advance, pointer, cancelled } = setup();
    pointer("pointerdown", { pointerType: "mouse" });
    advance(LONG_PRESS_MS);
    expect(cancelled("contextmenu")).toBe(false);
    pointer("pointerdown", { pointerType: "pen" });
    advance(LONG_PRESS_MS);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("is cancelled by a lift, a scroll or a move past the slop", () => {
    const { onLongPress, advance, pointer, cancelled } = setup();
    pointer("pointerdown");
    pointer("pointerup");
    advance(LONG_PRESS_MS);
    pointer("pointerdown");
    pointer("pointercancel");
    advance(LONG_PRESS_MS);
    pointer("pointerdown");
    pointer("pointermove", { clientX: 30 });
    advance(LONG_PRESS_MS);
    // A moved touch's menu is the platform's, not the sheet's.
    expect(cancelled("contextmenu")).toBe(false);
    expect(onLongPress).not.toHaveBeenCalled();
    // A small wobble keeps it.
    pointer("pointerdown");
    pointer("pointermove", { clientX: 14 });
    advance(LONG_PRESS_MS);
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it("only for links the host accepts", () => {
    const { onLongPress, advance, pointer, cancelled } = setup({
      accepts: false,
    });
    pointer("pointerdown");
    advance(LONG_PRESS_MS);
    expect(cancelled("contextmenu")).toBe(false);
    expect(onLongPress).not.toHaveBeenCalled();
  });
});

describe("one gesture, one result", () => {
  it("a 1.5 s hold: its touchend, menu, mouse events and click never get through", () => {
    const { onLongPress, advance, pointer, cancelled } = setup();
    pointer("pointerdown");
    advance(LONG_PRESS_MS);
    expect(onLongPress).toHaveBeenCalledTimes(1);
    // Still holding, well past any fixed window from the press.
    advance(1_000);
    expect(cancelled("contextmenu")).toBe(true);
    advance(500);
    pointer("pointerup");
    expect(cancelled("touchend")).toBe(true);
    advance(100);
    expect(cancelled("mousedown")).toBe(true);
    expect(cancelled("mouseup")).toBe(true);
    expect(cancelled("click")).toBe(true);
    // The next tap is a tap again.
    expect(cancelled("click")).toBe(false);
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it("the grace counts from the lift, and ends", () => {
    const { advance, pointer, cancelled } = setup();
    pointer("pointerdown");
    advance(LONG_PRESS_MS);
    pointer("pointerup");
    advance(LIFT_GRACE_MS + 1);
    expect(cancelled("click")).toBe(false);
  });

  it("never swallows events aimed elsewhere, such as the sheet's rows", () => {
    const { advance, pointer, cancelled } = setup();
    pointer("pointerdown");
    advance(LONG_PRESS_MS);
    const row = document.createElement("button");
    document.body.append(row);
    cleanups.push(() => row.remove());
    expect(cancelled("click", row)).toBe(false);
    expect(cancelled("touchend", row)).toBe(false);
  });

  it("a scroll after it fired still keeps the gesture until the finger lifts", () => {
    const { advance, pointer, cancelled } = setup({ timerFallback: false });
    pointer("pointerdown");
    cancelled("contextmenu");
    pointer("pointercancel");
    advance(200);
    expect(cancelled("touchend")).toBe(true);
  });
});
