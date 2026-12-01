/**
 * Tablets with a trackpad or a hardware keyboard (phones and tablets design
 * §5.10, PT-D2, PR M27). A touch-first device (`pointer: coarse`) hides
 * tooltips and shortcut glyphs (`app/globals.css`); this brings them back
 * for the input that can use them, keyed on the event, never the device:
 * - `data-pointer` on <html> is the last pointer's `pointerType`, so an
 *   iPad trackpad (`mouse`) gets tooltips and a finger (`touch`) never does;
 * - `data-hardware-keyboard` appears after the first key press with ⌘,
 *   Ctrl or Alt (an on-screen keyboard sends none), and shortcut glyphs
 *   show in menus from then on, for the session.
 * Installed by the app shell only, never the editor chunk (D41), and only
 * on a touch-first device: a desktop keeps no listener.
 */
export const POINTER_ATTRIBUTE = "data-pointer";
export const HARDWARE_KEYBOARD_ATTRIBUTE = "data-hardware-keyboard";

/** The listeners for one stretch of touch-first use. */
function attach(): () => void {
  const root = document.documentElement;
  // `pointerover` runs before the target's `pointerenter`, so the
  // attribute is set before a tooltip opens on hover.
  const onPointer = (event: PointerEvent) => {
    const type = event.pointerType || "mouse";
    if (root.getAttribute(POINTER_ATTRIBUTE) !== type) {
      root.setAttribute(POINTER_ATTRIBUTE, type);
    }
  };
  const onKey = (event: KeyboardEvent) => {
    if (!event.metaKey && !event.ctrlKey && !event.altKey) return;
    root.setAttribute(HARDWARE_KEYBOARD_ATTRIBUTE, "");
    window.removeEventListener("keydown", onKey, true);
  };
  const options = { capture: true, passive: true } as const;
  window.addEventListener("pointerover", onPointer, options);
  window.addEventListener("pointerdown", onPointer, options);
  window.addEventListener("keydown", onKey, options);
  return () => {
    window.removeEventListener("pointerover", onPointer, options);
    window.removeEventListener("pointerdown", onPointer, options);
    window.removeEventListener("keydown", onKey, options);
  };
}

/**
 * Listens while the primary pointer is coarse, and follows the media
 * query (a Windows tablet folding its keyboard away, an iPad window that
 * changes its primary pointer): listeners attach and detach with it.
 */
export function installInputModality(): () => void {
  const query = window.matchMedia("(pointer: coarse)");
  let detach: (() => void) | null = null;
  const sync = () => {
    if (query.matches && !detach) detach = attach();
    else if (!query.matches && detach) {
      detach();
      detach = null;
    }
  };
  sync();
  query.addEventListener("change", sync);
  return () => {
    query.removeEventListener("change", sync);
    detach?.();
    detach = null;
  };
}
