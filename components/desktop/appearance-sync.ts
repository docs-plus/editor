/**
 * Appearance on desktop (P2.9b; preferences design §2.1 row 1): main owns
 * it and sets `nativeTheme.themeSource`, which every window's
 * `prefers-color-scheme` follows. So a desktop page keeps the web theme
 * store on "system" (`lib/theme`, whose `watchSystemTheme` repaints on the
 * change, and `paintAppearance` paints it at once), and any other value a page sets (⋯ › Switch theme, or a choice
 * stored before this build) is handed to main as the app's appearance.
 */
import type { TinydocyBridge } from "@/desktop/shared/ipc-contract";
import type { Appearance } from "@/desktop/shared/prefs-contract";
import {
  applyTheme,
  readThemePreference,
  setTheme,
  systemPrefersDark,
  THEME_CHANGE_EVENT,
  THEME_STORAGE_KEY,
} from "@/lib/theme";

/** What this origin stored, if anything: a fallback is not a choice. */
function storedTheme(): string | null {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY);
  } catch {
    return null;
  }
}

/**
 * Hands a page's own theme choice to main, then follows the OS again. The
 * web store's fallback for older browsers ("light", §5.6) is not a choice
 * on desktop: such a page just follows main.
 */
async function handOver(bridge: TinydocyBridge): Promise<void> {
  const chosen = readThemePreference();
  if (chosen === "system") return;
  if (storedTheme() !== chosen) {
    setTheme("system");
    return;
  }
  const result = await bridge.invoke("prefs.set", { appearance: chosen });
  // Main has set `themeSource`; "system" now reads the chosen theme.
  if (result.ok) setTheme("system");
}

/**
 * Paints main's appearance at once. `prefers-color-scheme` follows
 * `themeSource` too, but only once the window renders a frame (a hidden or
 * background window may not), so the page doesn't wait for it.
 */
export function paintAppearance(appearance: Appearance): void {
  if (readThemePreference() !== "system") return;
  applyTheme(
    appearance === "system" ? systemPrefersDark() : appearance === "dark",
  );
}

/**
 * The interface zoom as `--dk-zoom` on `<html>`, for chrome measured in
 * window points (the traffic lights' inset, Windows' caption area), which
 * the page's zoom doesn't scale (#216 review).
 */
export function paintZoom(zoom: number): void {
  document.documentElement.style.setProperty("--dk-zoom", String(zoom / 100));
}

/**
 * Returns the stop. `follow` only paints main's choice: a window that may
 * not write preferences (the consent window) never hands its theme over.
 */
export function installAppearanceSync(
  bridge: TinydocyBridge,
  options: { follow?: boolean } = {},
): () => void {
  const handOverIfAllowed = (target: TinydocyBridge) =>
    options.follow ? Promise.resolve() : handOver(target);
  const onChange = () => void handOverIfAllowed(bridge);
  window.addEventListener(THEME_CHANGE_EVENT, onChange);
  const offChanged = bridge.on("prefs.changed", ({ appearance, zoom }) => {
    paintAppearance(appearance);
    paintZoom(zoom);
  });
  void handOverIfAllowed(bridge).then(async () => {
    const prefs = await bridge.invoke("prefs.get", {});
    if (!prefs.ok) return;
    paintAppearance(prefs.value.appearance);
    paintZoom(prefs.value.zoom);
  });
  return () => {
    window.removeEventListener(THEME_CHANGE_EVENT, onChange);
    offChanged();
  };
}
