/**
 * `BrowserShell`: the web library's `AppShell` (web library §7.2, W4). What
 * desktop's main process does for a window, the page does for itself:
 *
 * - **Flush requests** come from `visibilitychange` to hidden, `pagehide`
 *   and `blur`, and from Ctrl/⌘S (§2.3): a crashed or killed tab then loses
 *   at most about the last second.
 * - **The `beforeunload` guard** is armed while edits are unsaved (queued,
 *   in flight or failed). On the web this is right, unlike in Electron.
 * - **External links** open with `noopener`; there is no `reveal`.
 */

export type BrowserShellOptions = {
  /** Saves every open document now. */
  flush: () => Promise<void> | void;
  /** True while an edit is not yet saved; checked on `beforeunload`. */
  hasUnsaved: () => boolean;
  /** Default `window`. */
  target?: Window;
};

export class BrowserShell {
  private readonly stop: (() => void)[] = [];

  constructor(private readonly options: BrowserShellOptions) {
    const target = options.target ?? window;
    const doc = target.document;
    const flush = () => {
      void Promise.resolve()
        .then(() => this.options.flush())
        .catch(() => {});
    };
    const onVisibility = () => {
      if (doc.visibilityState === "hidden") flush();
    };
    const onKey = (event: KeyboardEvent) => {
      const save =
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        event.key.toLowerCase() === "s";
      if (!save) return;
      // Saving is automatic: Ctrl/⌘S only saves sooner, never the page.
      event.preventDefault();
      flush();
    };
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!this.options.hasUnsaved()) return;
      flush();
      event.preventDefault();
      // Older browsers need a value; the browser shows its own text.
      event.returnValue = "";
    };
    doc.addEventListener("visibilitychange", onVisibility);
    target.addEventListener("pagehide", flush);
    target.addEventListener("blur", flush);
    target.addEventListener("keydown", onKey);
    target.addEventListener("beforeunload", onBeforeUnload);
    this.stop.push(
      () => doc.removeEventListener("visibilitychange", onVisibility),
      () => target.removeEventListener("pagehide", flush),
      () => target.removeEventListener("blur", flush),
      () => target.removeEventListener("keydown", onKey),
      () => target.removeEventListener("beforeunload", onBeforeUnload),
    );
  }

  /** Opens an external link in a new tab, without an opener. */
  openExternal(url: string): void {
    window.open(url, "_blank", "noopener,noreferrer");
  }

  dispose(): void {
    for (const off of this.stop.splice(0)) off();
  }
}
