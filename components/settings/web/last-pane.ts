import {
  isWebSettingsPane,
  type WebSettingsPane,
} from "@/lib/prefs/web-settings-panes";
import type { ChoiceSpec } from "@/lib/remembered-choice";

/**
 * The last Settings pane used on the web (`ui.settingsPane`, preferences
 * design §2.2): under `tinydocy-ui`, so Forget keeps it.
 */
export const SETTINGS_PANE_CHOICE: ChoiceSpec<WebSettingsPane> = {
  slot: "settingsPane",
  maxRecent: 0,
  validate: isWebSettingsPane,
  fallback: "general",
};
