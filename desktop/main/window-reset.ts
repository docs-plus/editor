/**
 * A window's renderer starts over (architecture §6.2): its page navigated
 * (a same-origin reload or a router fallback) or its renderer died. The
 * old page's documents go to Closing: every claim it held is released in
 * the registry and in the worker (its owner), its hello and any pending
 * flush are forgotten, and only the document the window showed last
 * (`app.showDocument`, else the one main opened it for) is claimed again,
 * for the new page to open. Without this, a reload kept
 * every document the old page had opened held by a page that no longer
 * exists, so no other window could ever open them.
 *
 * Pure: Electron and the worker are injected.
 */
import type { OpenDocRegistry } from "./registry";

export type WindowResetDeps = {
  registry: OpenDocRegistry;
  /** The window must say hello again (`DocHandlers.forgetWindow`). */
  forgetHello: (windowId: number) => void;
  /** Its pending quit or close flush stops waiting for it. */
  forgetFlush: (windowId: number) => void;
  /** The worker forgets the window's owner (`releaseOwner`). */
  releaseOwner: (windowId: number) => void;
  /** The document the window shows (`WindowManager.docOf`). */
  docOf: (windowId: number) => string | null;
};

/** Returns the documents released (the window's own one is claimed again). */
export function resetWindow(windowId: number, deps: WindowResetDeps): string[] {
  const released = deps.registry.releaseWindow(windowId);
  deps.forgetHello(windowId);
  deps.forgetFlush(windowId);
  deps.releaseOwner(windowId);
  // Unless another window took it meanwhile.
  const own = deps.docOf(windowId);
  if (own) deps.registry.claim(own, windowId);
  return released;
}
