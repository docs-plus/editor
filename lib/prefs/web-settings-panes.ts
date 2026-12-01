/**
 * The web Settings dialog's panes (preferences design §4.2, W13), in the
 * order its list shows them. Dependency-free, so the palette's prefs
 * actions and the dialog share them without pulling either into the other.
 * The sandbox's fourth pane is Privacy; the library's Storage pane (W6)
 * arrives with the library.
 */
export const WEB_SETTINGS_PANES = [
  "general",
  "page",
  "writing",
  "privacy",
] as const;
export type WebSettingsPane = (typeof WEB_SETTINGS_PANES)[number];

export const WEB_PANE_LABELS: Record<WebSettingsPane, string> = {
  general: "General",
  page: "Page",
  writing: "Writing",
  privacy: "Privacy",
};

export const isWebSettingsPane = (value: unknown): value is WebSettingsPane =>
  (WEB_SETTINGS_PANES as readonly unknown[]).includes(value);

/** Said when the dialog's chunk can't be fetched (offline, first open). */
export const SETTINGS_LOAD_FAILED =
  "Settings couldn't open. Check your connection and try again.";

declare global {
  interface Window {
    /** Development only: an e2e test turns the dialog on (`next dev`). */
    __TINYDOCY_WEB_SETTINGS?: boolean;
  }
}

/**
 * The web Settings dialog lands dark (W13): on with
 * `NEXT_PUBLIC_WEB_SETTINGS=1`, or in development when a test set
 * `window.__TINYDOCY_WEB_SETTINGS`. Each entry point also guards its
 * `import()` with the inline `process.env` check, so a production build
 * without the flag drops the entry and the dialog's chunk.
 * Client-only: it reads `window`, so in development it throws on the server.
 */
export function webSettingsOn(): boolean {
  return (
    process.env.NEXT_PUBLIC_WEB_SETTINGS === "1" ||
    (process.env.NODE_ENV !== "production" &&
      window.__TINYDOCY_WEB_SETTINGS === true)
  );
}
