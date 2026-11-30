import { afterEach, describe, expect, it, mock } from "bun:test";

import { LONG_PRESS_MS, trackLinkLongPress } from "@/lib/links/link-long-press";

/**
 * The long-press that opens the link sheet (search-linking §4.5a, Phone):
 * touch only, cancelled by movement or a lifted finger, and it swallows
 * the touch's own click and context menu.
 */
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function setup(accepts = true) {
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
    now: () => clock,
    setTimer: (run, ms) => {
      pending = { run, at: clock + ms };
      return () => {
        pending = null;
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
  return { link, onLongPress, advance, pointer };
}

describe("trackLinkLongPress", () => {
  it("fires after the hold on a document link", () => {
    const { link, onLongPress, advance, pointer } = setup();
    pointer("pointerdown");
    advance(LONG_PRESS_MS - 1);
    expect(onLongPress).not.toHaveBeenCalled();
    advance(1);
    expect(onLongPress).toHaveBeenCalledWith(link);
  });

  it("ignores a mouse or pen press", () => {
    const { onLongPress, advance, pointer } = setup();
    pointer("pointerdown", { pointerType: "mouse" });
    advance(LONG_PRESS_MS);
    pointer("pointerdown", { pointerType: "pen" });
    advance(LONG_PRESS_MS);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("is cancelled by a lift, a scroll or a move past the slop", () => {
    const { onLongPress, advance, pointer } = setup();
    pointer("pointerdown");
    pointer("pointerup");
    advance(LONG_PRESS_MS);
    pointer("pointerdown");
    pointer("pointercancel");
    advance(LONG_PRESS_MS);
    pointer("pointerdown");
    pointer("pointermove", { clientX: 30 });
    advance(LONG_PRESS_MS);
    expect(onLongPress).not.toHaveBeenCalled();
    // A small wobble keeps it.
    pointer("pointerdown");
    pointer("pointermove", { clientX: 14 });
    advance(LONG_PRESS_MS);
    expect(onLongPress).toHaveBeenCalledTimes(1);
  });

  it("only for links the host accepts", () => {
    const { onLongPress, advance, pointer } = setup(false);
    pointer("pointerdown");
    advance(LONG_PRESS_MS);
    expect(onLongPress).not.toHaveBeenCalled();
  });

  it("swallows the touch's click and context menu once it fired", () => {
    const { link, advance, pointer } = setup();
    const after = mock(() => {});
    document.addEventListener("click", after);
    cleanups.push(() => document.removeEventListener("click", after));
    pointer("pointerdown");
    advance(LONG_PRESS_MS);
    const menu = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    link.dispatchEvent(menu);
    expect(menu.defaultPrevented).toBe(true);
    link.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    expect(after).not.toHaveBeenCalled();
    // Events aimed elsewhere (the sheet's rows) were never swallowed.
    const elsewhere = new MouseEvent("click", {
      bubbles: true,
      cancelable: true,
    });
    document.body.dispatchEvent(elsewhere);
    expect(elsewhere.defaultPrevented).toBe(false);
    // The next tap is a tap again.
    link.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    expect(after).toHaveBeenCalledTimes(2);
  });
});
