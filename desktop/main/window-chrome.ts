/**
 * Window chrome per OS (P2.9a, UX §2.1, §2.2 "Titlebar"), as data so a unit
 * test covers every platform. Electron-free apart from types.
 */
import type { BrowserWindowConstructorOptions } from "electron";

/** The title bar row's height (UX §2.1), shared with `desktop-shell.css`. */
export const TITLEBAR_HEIGHT = 40;

/**
 * The Windows caption area: the sidebar's colour (`--sidebar`, flat, no
 * Mica in v1) and the foreground for the buttons Windows draws.
 */
export const CAPTION_COLORS = {
  light: { color: "#fafafa", symbolColor: "#0a0a0a" },
  dark: { color: "#171717", symbolColor: "#fafafa" },
} as const;

export type ChromePlatform = "darwin" | "win32" | "linux";

/** The macOS traffic lights' height, in window points. */
const TRAFFIC_LIGHTS_HEIGHT = 14;

/**
 * The title bar row in window points: 40 CSS px at the interface zoom
 * (Settings › General), which scales the page but not the native chrome.
 */
export function titlebarHeight(zoom = 1): number {
  return Math.round(TITLEBAR_HEIGHT * zoom);
}

/** The traffic lights, centred in the zoomed row (y = 13 at 100 %). */
export function trafficLightPosition(zoom = 1): { x: number; y: number } {
  return {
    x: 14,
    y: Math.round((titlebarHeight(zoom) - TRAFFIC_LIGHTS_HEIGHT) / 2),
  };
}

/** Per-OS frame options (UX §2.1, §2.2 "Titlebar") at the interface zoom. */
export function chromeOptions(
  platform: ChromePlatform,
  dark: boolean,
  zoom = 1,
): BrowserWindowConstructorOptions {
  if (platform === "darwin")
    return {
      titleBarStyle: "hiddenInset",
      trafficLightPosition: trafficLightPosition(zoom),
    };
  if (platform === "win32")
    return {
      titleBarStyle: "hidden",
      titleBarOverlay: {
        height: titlebarHeight(zoom),
        ...CAPTION_COLORS[dark ? "dark" : "light"],
      },
    };
  return { autoHideMenuBar: false };
}

/** This process's OS as the chrome sees it (BSDs read as Linux). */
export const chromePlatform: ChromePlatform =
  process.platform === "darwin" || process.platform === "win32"
    ? process.platform
    : "linux";

/** A window size kept inside a display's work area (#216 review). */
export function fitToWorkArea(
  width: number,
  height: number,
  area: { width: number; height: number },
): { width: number; height: number } {
  return {
    width: Math.min(width, area.width),
    height: Math.min(height, area.height),
  };
}
