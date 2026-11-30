/** Tablets with a trackpad or hardware keyboard (phones and tablets §5.10, M27). */
import { afterEach, describe, expect, it } from "bun:test";

import {
  HARDWARE_KEYBOARD_ATTRIBUTE,
  installInputModality,
  POINTER_ATTRIBUTE,
} from "@/lib/input-modality";

const realMatchMedia = window.matchMedia;
const root = document.documentElement;

/** A `(pointer: coarse)` query whose answer `setCoarse` can change. */
let coarseNow = false;
const changeListeners = new Set<() => void>();
function coarse(matches: boolean) {
  coarseNow = matches;
  window.matchMedia = ((query: string) => ({
    get matches() {
      return query === "(pointer: coarse)" ? coarseNow : false;
    },
    media: query,
    addEventListener: (_type: string, listener: () => void) =>
      changeListeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) =>
      changeListeners.delete(listener),
  })) as unknown as typeof window.matchMedia;
}
function setCoarse(matches: boolean) {
  coarseNow = matches;
  for (const listener of changeListeners) listener();
}

const pointer = (type: string, pointerType: string) => {
  const event = new Event(type, { bubbles: true });
  Object.defineProperty(event, "pointerType", { value: pointerType });
  document.body.dispatchEvent(event);
};

const key = (init: KeyboardEventInit) =>
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", { bubbles: true, ...init }),
  );

let stop = () => {};
afterEach(() => {
  stop();
  window.matchMedia = realMatchMedia;
  changeListeners.clear();
  root.removeAttribute(POINTER_ATTRIBUTE);
  root.removeAttribute(HARDWARE_KEYBOARD_ATTRIBUTE);
});

describe("installInputModality", () => {
  it("tracks the last pointer's type on a touch-first device", () => {
    coarse(true);
    stop = installInputModality();
    pointer("pointerover", "mouse");
    expect(root.getAttribute(POINTER_ATTRIBUTE)).toBe("mouse");
    pointer("pointerdown", "touch");
    expect(root.getAttribute(POINTER_ATTRIBUTE)).toBe("touch");
    pointer("pointerover", "pen");
    expect(root.getAttribute(POINTER_ATTRIBUTE)).toBe("pen");
  });

  it("marks a hardware keyboard on ⌘, Ctrl or Alt only, once", () => {
    coarse(true);
    stop = installInputModality();
    key({ key: "a" });
    key({ key: "Shift", shiftKey: true });
    expect(root.hasAttribute(HARDWARE_KEYBOARD_ATTRIBUTE)).toBe(false);
    key({ key: "b", metaKey: true });
    expect(root.hasAttribute(HARDWARE_KEYBOARD_ATTRIBUTE)).toBe(true);
    root.removeAttribute(HARDWARE_KEYBOARD_ATTRIBUTE);
    // The listener went with the first press.
    key({ key: "i", ctrlKey: true });
    expect(root.hasAttribute(HARDWARE_KEYBOARD_ATTRIBUTE)).toBe(false);
  });

  it("adds nothing on a fine-pointer device", () => {
    coarse(false);
    stop = installInputModality();
    pointer("pointerover", "mouse");
    key({ key: "b", metaKey: true });
    expect(root.hasAttribute(POINTER_ATTRIBUTE)).toBe(false);
    expect(root.hasAttribute(HARDWARE_KEYBOARD_ATTRIBUTE)).toBe(false);
  });

  it("follows the primary pointer when it changes", () => {
    coarse(false);
    stop = installInputModality();
    pointer("pointerover", "mouse");
    expect(root.hasAttribute(POINTER_ATTRIBUTE)).toBe(false);
    setCoarse(true);
    pointer("pointerdown", "touch");
    expect(root.getAttribute(POINTER_ATTRIBUTE)).toBe("touch");
    setCoarse(false);
    pointer("pointerover", "mouse");
    expect(root.getAttribute(POINTER_ATTRIBUTE)).toBe("touch");
  });

  it("removes its listeners", () => {
    coarse(true);
    installInputModality()();
    pointer("pointerover", "mouse");
    key({ key: "b", altKey: true });
    expect(root.hasAttribute(POINTER_ATTRIBUTE)).toBe(false);
    expect(root.hasAttribute(HARDWARE_KEYBOARD_ATTRIBUTE)).toBe(false);
  });
});
