/**
 * Per-window rate limits on the Settings channels (#216 review), so a page
 * can't turn them into a loop: each write reaches storage, Back up now
 * starts a copy, and the reveals open the file manager. Electron-free.
 */
import { FixedWindowLimiter } from "./rate-limit";

/** [calls, per ms] for each limited channel. */
export const SETTINGS_LIMITS: Readonly<Record<string, [number, number]>> = {
  "prefs.set": [20, 1_000],
  "settings.open": [5, 1_000],
  "backup.status": [10, 1_000],
  "backup.now": [3, 60_000],
  "backup.showSnapshots": [3, 10_000],
  "app.about": [5, 1_000],
  // The update feed (P3.3): each check or download reaches the feed host.
  "update.status": [10, 1_000],
  "update.check": [6, 60_000],
  "update.download": [3, 60_000],
  "update.restart": [3, 10_000],
  "update.openDownloadPage": [3, 10_000],
  // Opens (or brings forward) one window.
  "app.whatsNew": [3, 10_000],
  "identity.get": [10, 1_000],
  "identity.set": [20, 1_000],
  // The readable backup folder: a picker and a file manager each.
  "backup.chooseFolder": [3, 10_000],
  "backup.showFolder": [3, 10_000],
  "backup.restore": [3, 10_000],
  // Export all: a picker, a progress poll (4 a second), a reveal.
  "backup.exportAll": [3, 10_000],
  "backup.exportStatus": [10, 1_000],
  "backup.exportCancel": [5, 1_000],
  "backup.showExport": [3, 10_000],
  "backup.releaseHeld": [3, 10_000],
  // Onboarding (OB1): each call reads or writes the library's meta; a page
  // asks once at start and once when the welcome sheet is answered.
  "onboarding.state": [5, 10_000],
  "onboarding.done": [5, 10_000],
  // The What's New pill (OB3): it records a version, or opens one window.
  "onboarding.whatsNewShown": [3, 10_000],
  "onboarding.openWhatsNew": [3, 10_000],
  // Show in Finder for a document: a pass for one document and a reveal.
  "backup.revealDoc": [5, 10_000],
  // File › Export All…'s pill in a document window.
  "app.exportCancel": [5, 1_000],
  "app.showExport": [3, 10_000],
};

export class SettingsLimits {
  private readonly limiters = new Map<string, FixedWindowLimiter>();

  constructor(now: () => number = () => Date.now()) {
    for (const [channel, [limit, ms]] of Object.entries(SETTINGS_LIMITS))
      this.limiters.set(channel, new FixedWindowLimiter(limit, ms, now));
  }

  /** May this window make this call now? Channels without a limit pass. */
  allow(windowId: number, channel: string): boolean {
    const limiter = this.limiters.get(channel);
    return !limiter || limiter.take(windowId) === "ok";
  }
}
