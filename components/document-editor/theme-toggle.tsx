"use client";

import { useEffect, useState } from "react";

import { ToolbarButton } from "@/components/ui/toolbar-button";
import { t } from "@/lib/i18n/t-core";
import { MonitorIcon, MoonStarIcon, SunIcon } from "@/lib/icons";
import {
  nextThemePreference,
  readThemePreference,
  setTheme,
  THEME_CHANGE_EVENT,
  type ThemePreference,
} from "@/lib/theme";

/** What a tap switches to, as the visible label. */
function nextLabel(next: ThemePreference): string {
  switch (next) {
    case "system":
      return t("core.theme.toSystem", "Use system theme");
    case "light":
      return t("core.theme.toLight", "Switch to light mode");
    default:
      return t("core.theme.toDark", "Switch to dark mode");
  }
}

/**
 * The cycling button's name: the current theme, then what a tap does
 * (`nextThemePreference`: System → Light → Dark → System), as one sentence.
 */
function cycleName(current: ThemePreference): string {
  switch (current) {
    case "system":
      return t("core.theme.fromSystem", "Theme: System, switch to light mode");
    case "light":
      return t("core.theme.fromLight", "Theme: Light, switch to dark mode");
    default:
      return t("core.theme.fromDark", "Theme: Dark, use system theme");
  }
}

const THEME_ICONS = {
  system: MonitorIcon,
  light: SunIcon,
  dark: MoonStarIcon,
};

/**
 * The row's theme button flips Light and Dark. With `cycle` (the phone's Aa
 * sheet, which has no ⋯ › Appearance) it steps System → Light → Dark →
 * System: the visible label says what comes next, and the name also says
 * the current theme ("Theme: System, switch to light mode"), so the visible
 * text stays inside the accessible name (WCAG 2.5.3).
 */
export function ThemeToggle({ cycle = false }: { cycle?: boolean }) {
  const [isDarkMode, setIsDarkMode] = useState<boolean>(false);
  const [preference, setPreference] = useState<ThemePreference>("system");

  // The inline boot script already applied the stored theme: read it back.
  // ⋯ › Appearance, the palette and the OS (while System) also switch it.
  useEffect(() => {
    const read = () => {
      setIsDarkMode(document.documentElement.classList.contains("dark"));
      setPreference(readThemePreference());
    };
    read();
    window.addEventListener(THEME_CHANGE_EVENT, read);
    return () => window.removeEventListener(THEME_CHANGE_EVENT, read);
  }, []);

  if (cycle) {
    const next = nextThemePreference(preference);
    const Icon = THEME_ICONS[preference];
    const label = nextLabel(next);
    return (
      <ToolbarButton
        onClick={() => setTheme(next)}
        aria-label={cycleName(preference)}
        size="sm"
      >
        <Icon aria-hidden="true" />
        <span>{label}</span>
      </ToolbarButton>
    );
  }

  const toggleDarkMode = () => {
    const next = !document.documentElement.classList.contains("dark");
    setTheme(next ? "dark" : "light");
  };

  const label = nextLabel(isDarkMode ? "light" : "dark");
  return (
    <ToolbarButton onClick={toggleDarkMode} aria-label={label} tooltip={label}>
      {isDarkMode ? <MoonStarIcon /> : <SunIcon />}
    </ToolbarButton>
  );
}
