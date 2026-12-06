/**
 * Pointer and wheel input that means the user has taken a scroll over: a
 * scroll the page settles on its own (a heading pick, the caret after a
 * long paste) stops at the first of these. Keys are left out: typing
 * goes on while the caret's scroll settles.
 */
export const POINTER_SCROLL_TAKEOVER_EVENTS = [
  "wheel",
  "touchstart",
  "pointerdown",
] as const;
