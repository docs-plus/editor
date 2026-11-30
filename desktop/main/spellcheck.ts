/**
 * Spellcheck (#100). macOS and Windows use the OS spellchecker, which
 * downloads nothing. On Linux, Chromium uses Hunspell and would fetch each
 * language's dictionary from Google at startup; even
 * `setSpellCheckerEnabled(false)` alone still started that download on
 * ubuntu-24.04. So on Linux:
 * - the dictionaries ship with the app and are copied into
 *   `<userData>/Dictionaries/` before `ready` (`dictionaries.ts`), where
 *   Chromium finds them and downloads nothing;
 * - the download URL is a closed loopback port, so a missing or stale
 *   dictionary (an Electron upgrade renames it) fails on the machine and
 *   never reaches the network;
 * - spellcheck is on for the bundled languages, or off when none could be
 *   copied.
 */
import { join } from "node:path";

import { app, type Session, session } from "electron";

import { diagnostics } from "./diagnostics";
import { DICTIONARIES_STAGED, seedDictionaries } from "./dictionaries";

/**
 * Port 9 (discard) is on Chromium's restricted-ports list: a request there
 * fails with ERR_UNSAFE_PORT before any connection is tried.
 */
export const CLOSED_DOWNLOAD_URL = "http://127.0.0.1:9/";

/** What main applies to each session; `null` leaves the OS spellchecker. */
export type SpellcheckPlan = {
  downloadUrl: string;
  languages: string[];
  enabled: boolean;
} | null;

export function spellcheckPlan(
  platform: NodeJS.Platform,
  bundledLanguages: readonly string[],
): SpellcheckPlan {
  if (platform !== "linux") return null;
  return {
    downloadUrl: CLOSED_DOWNLOAD_URL,
    languages: [...bundledLanguages],
    enabled: bundledLanguages.length > 0,
  };
}

const configured = new WeakSet<Session>();
let plan: SpellcheckPlan = null;

/**
 * SEC-002: applies the plan to every session as Electron creates it, so
 * the default session is covered before any window, request or later
 * session setup can start a dictionary download. Call it in main before
 * `ready` and after `userData` is final (accessing `session.defaultSession`
 * earlier throws, so it is configured here only if the app is already
 * ready). Idempotent.
 */
export function installSpellcheckGuard(): void {
  let languages: string[] = [];
  if (process.platform === "linux") {
    const { ready, failed } = seedDictionaries(
      join(app.getAppPath(), DICTIONARIES_STAGED),
      join(app.getPath("userData"), "Dictionaries"),
    );
    for (const language of failed)
      diagnostics.log("spellcheck_seed_failed", { language });
    languages = ready;
  }
  plan = spellcheckPlan(process.platform, languages);
  app.on("session-created", configureSpellcheck);
  if (app.isReady()) configureSpellcheck(session.defaultSession);
}

export function configureSpellcheck(ses: Session): void {
  if (configured.has(ses)) return;
  configured.add(ses);
  if (plan) {
    const { downloadUrl, languages, enabled } = plan;
    // Each step on its own, containment first, so one failure can't skip
    // the others; a failure is logged and fails the electron spec.
    const step = (name: string, run: () => void) => {
      try {
        run();
      } catch {
        diagnostics.log("spellcheck_config_failed", { step: name });
      }
    };
    step("download_url", () =>
      ses.setSpellCheckerDictionaryDownloadURL(downloadUrl),
    );
    step("languages", () => ses.setSpellCheckerLanguages(languages));
    step("enabled", () => ses.setSpellCheckerEnabled(enabled));
  }
  // Evidence for #100: a bundled dictionary loads; nothing is downloaded.
  ses.on("spellcheck-dictionary-initialized", (_event, language) =>
    diagnostics.log("spellcheck_dictionary_ready", { language }),
  );
  ses.on("spellcheck-dictionary-download-begin", (_event, language) =>
    diagnostics.log("spellcheck_download_begin", { language }),
  );
  ses.on("spellcheck-dictionary-download-success", (_event, language) =>
    diagnostics.log("spellcheck_download_success", { language }),
  );
  ses.on("spellcheck-dictionary-download-failure", (_event, language) =>
    diagnostics.log("spellcheck_download_failure", { language }),
  );
}
