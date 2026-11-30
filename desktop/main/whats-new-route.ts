/**
 * The What's New window's one page (`whats-new-window.ts`). Electron-free,
 * so the unit tests pin what it may load.
 */
import { APP_ORIGIN, APP_SCHEME } from "../shared/app-identity";

export const WHATS_NEW_PATH = "/whats-new";

/** May the What's New window load this URL? Only its own page. */
export function whatsNewMayLoad(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      parsed.protocol === `${APP_SCHEME}:` &&
      `${parsed.protocol}//${parsed.host}` === APP_ORIGIN &&
      (parsed.pathname === WHATS_NEW_PATH ||
        parsed.pathname === `${WHATS_NEW_PATH}/`)
    );
  } catch {
    return false;
  }
}
