/**
 * App focus for the derive queue (offline data-model revision §4.3): the
 * queue takes at most one document per 250 ms while the app is focused,
 * and runs unthrottled when it is not. Every window is a library window,
 * and the one running the queue is often not the one the person types in,
 * so window focus is not enough: main tells every window whether any of
 * its windows has focus (`app.focusChanged`).
 *
 * A switch between two windows blurs one before it focuses the other, so
 * the answer is read a task later, and sent only when it changed.
 * Electron-free; `index.ts` wires it to `browser-window-focus` and `-blur`.
 */
export type AppFocusDeps = {
  /** Does any of the app's windows have focus now? */
  isFocused: () => boolean;
  broadcast: (focused: boolean) => void;
  /** Runs `task` after the pending focus events (`setTimeout(…, 0)`). */
  defer?: (task: () => void) => void;
};

export function createAppFocus(deps: AppFocusDeps) {
  const defer = deps.defer ?? ((task) => void setTimeout(task, 0));
  let last: boolean | null = null;
  let scheduled = false;
  return {
    /** A window gained or lost focus. */
    changed(): void {
      if (scheduled) return;
      scheduled = true;
      defer(() => {
        scheduled = false;
        const focused = deps.isFocused();
        if (focused === last) return;
        last = focused;
        deps.broadcast(focused);
      });
    },
  };
}
