/**
 * Who may pop the application menu (`app.popupMenu`, the Windows ≡ button,
 * Alt and F10): only the focused window, and at most
 * {@link POPUPS_PER_WINDOW} times a second each, so a page can't open
 * menus over another window or in a loop. Electron-free.
 */
import { FixedWindowLimiter } from "./rate-limit";

export const POPUPS_PER_WINDOW = 4;
export const POPUP_WINDOW_MS = 1_000;

export class PopupGuard {
  private readonly limiter: FixedWindowLimiter;

  constructor(now: () => number = () => Date.now()) {
    this.limiter = new FixedWindowLimiter(
      POPUPS_PER_WINDOW,
      POPUP_WINDOW_MS,
      now,
    );
  }

  allow(windowId: number, focused: boolean): boolean {
    if (!focused) return false;
    return this.limiter.take(windowId) === "ok";
  }

  forget(windowId: number): void {
    this.limiter.forget(windowId);
  }
}
