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

/**
 * Per-OS frame options (UX §2.1, §2.2 "Titlebar"). The traffic lights are
 * 14 px tall, so y = 13 centres them in the 40 px row.
 */
export function chromeOptions(
  platform: ChromePlatform,
  dark: boolean,
): BrowserWindowConstructorOptions {
  if (platform === "darwin")
    return {
      titleBarStyle: "hiddenInset",
      trafficLightPosition: { x: 14, y: 13 },
    };
  if (platform === "win32")
    return {
      titleBarStyle: "hidden",
      titleBarOverlay: {
        height: TITLEBAR_HEIGHT,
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
