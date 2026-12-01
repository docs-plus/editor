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
