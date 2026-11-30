/**
 * #203 review: `app.popupMenu` pops the menu only for the focused window,
 * and at most a few times a second.
 */
import { describe, expect, test } from "bun:test";

import { POPUPS_PER_WINDOW, PopupGuard } from "@/desktop/main/popup-guard";

describe("PopupGuard", () => {
  test("refuses a window that isn't focused", () => {
    const guard = new PopupGuard(() => 0);
    expect(guard.allow(1, false)).toBe(false);
    expect(guard.allow(1, true)).toBe(true);
  });

  test("rate-limits each window, then lets it pop again", () => {
    let now = 0;
    const guard = new PopupGuard(() => now);
    for (let i = 0; i < POPUPS_PER_WINDOW; i++)
      expect(guard.allow(7, true)).toBe(true);
    expect(guard.allow(7, true)).toBe(false);
    // Another window has its own budget.
    expect(guard.allow(8, true)).toBe(true);
    now += 1_000;
    expect(guard.allow(7, true)).toBe(true);
  });
});
