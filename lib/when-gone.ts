/**
 * Resolves once `element` (a closing menu, sheet or palette) has left the
 * page and handed focus back, at most 1 s: a surface opened earlier would
 * have its focus taken by that return.
 */
export const whenGone = (element: Element | null) =>
  new Promise<void>((resolve) => {
    const start = performance.now();
    const check = () => {
      if (!element?.isConnected || performance.now() - start > 1000) {
        requestAnimationFrame(() => resolve());
      } else requestAnimationFrame(check);
    };
    check();
  });

/** The menu, dialog or sheet that holds focus now, which is about to close. */
export const closingSurface = (): Element | null =>
  document.activeElement?.closest(
    '[role="menu"], [role="dialog"], [data-slot="sheet-content"]',
  ) ?? null;
