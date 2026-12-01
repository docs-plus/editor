"use client";

/**
 * Web Settings › General (W13; preferences design §4.2, §4.6): Appearance
 * (the theme store, `lib/theme`), Increase contrast and Reduce motion (the
 * prefs store's `a11y` slot), and Your name and colour (`tinydocy-user`).
 * Reset to defaults puts the first three back to System, with Undo, and
 * never touches the name (§4.1).
 */
import { useEffect, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { announce } from "@/lib/announce";
import { startPrefsRuntime } from "@/lib/prefs/runtime";
import {
  type A11yPrefs,
  type Contrast,
  type Motion,
  PREF_DEFAULTS,
} from "@/lib/prefs/schema";
import { getPrefs, setA11y, subscribePrefs } from "@/lib/prefs/store-web";
import {
  readThemePreference,
  setTheme,
  THEME_CHANGE_EVENT,
  type ThemePreference,
} from "@/lib/theme";

import { SettingRadios, SettingRow } from "../controls";
import {
  IDENTITY_HINTS,
  IdentityRow,
  webIdentityStore,
} from "../panes/identity-row";
import { PLACE_WORDS } from "../place";

const APPEARANCE_OPTIONS = [
  ["system", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
] as const satisfies readonly (readonly [ThemePreference, string])[];

const CONTRAST_OPTIONS = [
  ["system", "System"],
  ["more", "Always"],
] as const satisfies readonly (readonly [Contrast, string])[];

const MOTION_OPTIONS = [
  ["system", "System"],
  ["reduce", "Always"],
] as const satisfies readonly (readonly [Motion, string])[];

export const APPEARANCE_HINT = "Follows your device's light or dark setting.";

const subscribeTheme = (listener: () => void) => {
  window.addEventListener(THEME_CHANGE_EVENT, listener);
  return () => window.removeEventListener(THEME_CHANGE_EVENT, listener);
};

const SERVER_THEME: ThemePreference = "system";
const useTheme = () =>
  useSyncExternalStore(subscribeTheme, readThemePreference, () => SERVER_THEME);

const useA11y = (): A11yPrefs =>
  useSyncExternalStore(
    subscribePrefs,
    () => getPrefs().a11y,
    () => PREF_DEFAULTS.a11y,
  );

/** Reset General (§4.6): System for all three, with Undo. */
export function resetWebGeneral(): void {
  startPrefsRuntime();
  const before = { theme: readThemePreference(), a11y: getPrefs().a11y };
  setTheme("system");
  setA11y(PREF_DEFAULTS.a11y);
  announce(`General settings reset ${PLACE_WORDS.browser}.`, {
    done: true,
    action: {
      label: "Undo",
      run: () => {
        setTheme(before.theme);
        setA11y(before.a11y);
      },
    },
  });
}

export function WebGeneralPane() {
  const theme = useTheme();
  const a11y = useA11y();
  // Contrast and motion apply through the runtime's `<html>` attributes.
  useEffect(() => {
    startPrefsRuntime();
  }, []);

  return (
    <>
      <SettingRow
        label="Appearance"
        hint={theme === "system" ? APPEARANCE_HINT : undefined}
      >
        {({ labelId, hintId }) => (
          <SettingRadios
            labelId={labelId}
            hintId={hintId}
            value={theme}
            options={APPEARANCE_OPTIONS}
            onChange={setTheme}
          />
        )}
      </SettingRow>

      <SettingRow
        label="Increase contrast"
        hint="Stronger borders, text and focus rings. “System” follows your device's contrast setting."
      >
        {({ labelId, hintId }) => (
          <SettingRadios
            labelId={labelId}
            hintId={hintId}
            value={a11y.contrast}
            options={CONTRAST_OPTIONS}
            onChange={(contrast) => setA11y({ contrast })}
          />
        )}
      </SettingRow>

      <SettingRow
        label="Reduce motion"
        hint="Menus and scrolling appear without animation."
      >
        {({ labelId, hintId }) => (
          <SettingRadios
            labelId={labelId}
            hintId={hintId}
            value={a11y.motion}
            options={MOTION_OPTIONS}
            onChange={(motion) => setA11y({ motion })}
          />
        )}
      </SettingRow>

      <IdentityRow store={webIdentityStore} hint={IDENTITY_HINTS.web} />

      <div className="st-reset">
        <Button variant="outline" size="sm" onClick={resetWebGeneral}>
          Reset to defaults
        </Button>
      </div>
    </>
  );
}
