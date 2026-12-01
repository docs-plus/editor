/**
 * Where Settings' choices live, for its copy (preferences design §4.6):
 * the desktop app's say "on this computer", the web dialog's (W13) "in
 * this browser", since each browser and each origin keeps its own.
 */
export type SettingsPlace = "computer" | "browser";

export const PLACE_WORDS: Record<SettingsPlace, string> = {
  computer: "on this computer",
  browser: "in this browser",
};
