"use client";

import { useEffect, useSyncExternalStore } from "react";

/**
 * The on-screen keyboard, measured once for the whole page (phones and
 * tablets design §4.6): one `visualViewport` listener set, shared by every
 * subscriber and removed with the last one. While anything subscribes,
 * `<html>` carries `--keyboard-inset` (the keyboard's height) and
 * `--visual-viewport-height`, written at most once per frame, so CSS-only
 * consumers (bottom sheets) ride the keyboard without re-rendering. With no
 * subscriber both are removed and CSS falls back to 0.
 *
 * Works the same on iOS Safari and Android Chrome: both shrink the visual
 * viewport, not the layout viewport, under the keyboard (Chrome's default
 * `interactive-widget=resizes-visual`). No VirtualKeyboard API.
 */

/** The keyboard's height in px, on `<html>` while subscribed. */
export const KEYBOARD_INSET_VAR = "--keyboard-inset";
/** The visual viewport's height in px: a sheet's `max-height` above the keyboard. */
export const VISUAL_VIEWPORT_HEIGHT_VAR = "--visual-viewport-height";

interface ViewportGeometry {
  height: number;
  offsetTop: number;
}

/**
 * Pixels of the layout viewport hidden under the on-screen keyboard: what
 * the visual viewport leaves uncovered at the bottom. 0 without a visual
 * viewport (old browsers) or when it is taller (pinch zoom out).
 */
export function keyboardInset(
  innerHeight: number,
  viewport: ViewportGeometry | null | undefined,
): number {
  if (!viewport) return 0;
  return Math.max(
    0,
    Math.round(innerHeight - viewport.height - viewport.offsetTop),
  );
}

/** Focus can stay in these without closing the keyboard. */
function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.isContentEditable ||
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement
  );
}

const insetListeners = new Set<() => void>();
const widthListeners = new Set<() => void>();
let users = 0;
let detach: (() => void) | null = null;
let inset = 0;
let viewportHeight = 0;
let layoutWidth = 0;
let frame = 0;
/** Focus left editable content since the last settled frame. */
let resetPending = false;

/**
 * Subscribers that need the CSS variables (sheets, the phone bar). The
 * slash menu reads the store without them (M20a): writing a custom
 * property on <html> restyles the whole page (about 80 ms with 1,000
 * headings), so the variables exist only while something styles with
 * them.
 */
let varUsers = 0;

function writeVars(): void {
  const style = document.documentElement.style;
  style.setProperty(VISUAL_VIEWPORT_HEIGHT_VAR, `${viewportHeight}px`);
  style.setProperty(KEYBOARD_INSET_VAR, `${inset}px`);
}

function clearVars(): void {
  const style = document.documentElement.style;
  style.removeProperty(KEYBOARD_INSET_VAR);
  style.removeProperty(VISUAL_VIEWPORT_HEIGHT_VAR);
}

/** Writes what changed and tells the subscribers if the inset did. */
function apply(nextInset: number, nextHeight: number, force = false): void {
  const style = document.documentElement.style;
  if (force || nextHeight !== viewportHeight) {
    viewportHeight = nextHeight;
    if (varUsers > 0) {
      style.setProperty(VISUAL_VIEWPORT_HEIGHT_VAR, `${nextHeight}px`);
    }
  }
  if (!force && nextInset === inset) return;
  inset = nextInset;
  if (varUsers > 0) style.setProperty(KEYBOARD_INSET_VAR, `${nextInset}px`);
  for (const listener of insetListeners) listener();
}

function measure(viewport: VisualViewport, force = false): void {
  apply(
    keyboardInset(window.innerHeight, viewport),
    Math.round(viewport.height),
    force,
  );
}

/**
 * Adds the one listener set. Every event schedules the same once-per-frame
 * task, so a resize and a focusout in one frame never cancel each other.
 * iOS can leave the visual viewport offset after the keyboard closes, so
 * focus leaving editable content resets the inset to 0 in that frame, even
 * if the viewport scrolled too. A changed layout width (rotation, iPad
 * window resize) is reported once the frame settles, whichever event
 * scheduled it; pinch zoom and the keyboard change only the visual
 * viewport.
 */
function attach(): () => void {
  const viewport = window.visualViewport;
  if (!viewport) return () => {};
  layoutWidth = window.innerWidth;
  const settle = () => {
    frame = 0;
    if (resetPending) {
      resetPending = false;
      // Inset 0 means the sheet reaches the layout bottom: the space it
      // may take is the whole layout viewport.
      apply(0, window.innerHeight);
    } else {
      measure(viewport);
    }
    if (window.innerWidth === layoutWidth) return;
    layoutWidth = window.innerWidth;
    for (const listener of widthListeners) listener();
  };
  const schedule = () => {
    if (frame === 0) frame = requestAnimationFrame(settle);
  };
  const onFocusOut = (event: FocusEvent) => {
    if (isEditable(event.relatedTarget)) return;
    resetPending = true;
    schedule();
  };
  measure(viewport, true);
  viewport.addEventListener("resize", schedule);
  viewport.addEventListener("scroll", schedule);
  document.addEventListener("focusout", onFocusOut);
  return () => {
    cancelAnimationFrame(frame);
    frame = 0;
    resetPending = false;
    viewport.removeEventListener("resize", schedule);
    viewport.removeEventListener("scroll", schedule);
    document.removeEventListener("focusout", onFocusOut);
    clearVars();
    inset = 0;
    viewportHeight = 0;
  };
}

/** Options for a subscriber of the store. */
export interface KeyboardInsetOptions {
  /**
   * Whether this subscriber needs `--keyboard-inset` and
   * `--visual-viewport-height` on <html> (default true). A subscriber that
   * only reads the inset passes false, so it never restyles the page.
   */
  vars?: boolean;
}

/**
 * Holds the listener set (and, with `vars`, the CSS variables) until the
 * returned release runs (once).
 */
function retain(vars = true): () => void {
  users += 1;
  if (users === 1) detach = attach();
  if (vars) {
    varUsers += 1;
    if (varUsers === 1 && detach && window.visualViewport) writeVars();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (vars) {
      varUsers -= 1;
      if (varUsers === 0) clearVars();
    }
    users -= 1;
    if (users > 0) return;
    detach?.();
    detach = null;
  };
}

/** `useSyncExternalStore` subscribe: `listener` runs when the inset changes. */
export function subscribeKeyboardInset(
  listener: () => void,
  { vars = true }: KeyboardInsetOptions = {},
): () => void {
  insetListeners.add(listener);
  const release = retain(vars);
  return () => {
    insetListeners.delete(listener);
    release();
  };
}

/** The keyboard's height in px; 0 with no subscriber. */
export function getKeyboardInset(): number {
  return inset;
}

const getServerInset = () => 0;

/**
 * Runs `listener` after the layout width changes (rotation), once the
 * frame has settled. It holds the listener set like any subscriber.
 */
export function onViewportWidthChange(
  listener: () => void,
  { vars = true }: KeyboardInsetOptions = {},
): () => void {
  const entry = () => listener();
  widthListeners.add(entry);
  const release = retain(vars);
  return () => {
    widthListeners.delete(entry);
    release();
  };
}

export interface RotationScroll {
  /** Runs `scroll` once, a frame from now; a second call in that frame replaces it. */
  schedule(scroll: () => void): void;
  /**
   * Call on mount. Schedules `scroll` when the layout width differs from
   * the one at the last unmount (a page loaded in landscape counts: the
   * first mount always does). The returned cleanup schedules it when the
   * width moved since this mount (a rotation past 768 px).
   */
  mount(scroll: () => void): () => void;
}

/**
 * The phone bar's caret scroll around a rotation that mounts or unmounts
 * it. The width is recorded only at unmount and the pending frame is not
 * cancelled by a cleanup, so a StrictMode remount or an editor switch
 * scrolls once at most (and only if the width moved), never zero times.
 * The scroll itself checks that the editor has focus, so a plain load does
 * nothing.
 */
export function createRotationScroll(): RotationScroll {
  let unmountWidth = 0;
  let frame = 0;
  const schedule = (scroll: () => void) => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      frame = 0;
      scroll();
    });
  };
  return {
    schedule,
    mount(scroll) {
      const mountWidth = window.innerWidth;
      if (mountWidth !== unmountWidth) schedule(scroll);
      return () => {
        unmountWidth = window.innerWidth;
        if (unmountWidth !== mountWidth) schedule(scroll);
      };
    },
  };
}

/** The on-screen keyboard's height, for docking the phone bar above it. */
export function useKeyboardInset(): number {
  return useSyncExternalStore(
    subscribeKeyboardInset,
    getKeyboardInset,
    getServerInset,
  );
}

/** Keeps the CSS variables live while mounted, without re-rendering. */
export function useKeyboardInsetVars(): void {
  useEffect(() => retain(), []);
}
