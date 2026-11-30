import { applyPrefs } from "@/lib/prefs/apply";
import { setReadingMode } from "@/lib/prefs/reading-mode";
import {
  pageProperties,
  prefsAttributes,
  SYSTEM_CONTRAST_QUERY,
} from "@/lib/prefs/schema";
import * as store from "@/lib/prefs/store-web";

/**
 * The preferences runtime (§5.5), a lazy chunk `PageFrame` loads once
 * the page is idle: the first load carries only the boot script's result. It keeps the
 * `<html>` attributes in step with the store (this tab's changes and other
 * tabs') and with the OS contrast setting. Because the boot script and
 * `applyPrefs` produce the same attributes (the parity test), its first
 * apply changes nothing.
 */

declare global {
  interface Window {
    /** Development builds only: e2e drives preferences without the UI. */
    __tinydocyPrefs?: typeof store & { setReadingMode: typeof setReadingMode };
  }
}

let running: (() => void) | null = null;

/**
 * Starts the runtime once per page: `PageFrame` starts it on idle, and the
 * page controls (`lib/prefs/page-choices.ts`) before their first write, in
 * case they are used first. Returns the stop.
 */
export function startPrefsRuntime(): () => void {
  running ??= run();
  return running;
}

function run(): () => void {
  const contrast =
    typeof window.matchMedia === "function"
      ? window.matchMedia(SYSTEM_CONTRAST_QUERY)
      : null;
  const apply = () => {
    const prefs = store.getPrefs();
    applyPrefs(
      prefsAttributes(prefs, { systemContrast: contrast?.matches ?? false }),
      pageProperties(prefs.page),
    );
  };
  apply();
  const unsubscribe = store.subscribePrefs(apply);
  contrast?.addEventListener("change", apply);
  if (process.env.NODE_ENV !== "production") {
    window.__tinydocyPrefs = { ...store, setReadingMode };
  }
  return () => {
    running = null;
    unsubscribe();
    contrast?.removeEventListener("change", apply);
    delete window.__tinydocyPrefs;
  };
}
